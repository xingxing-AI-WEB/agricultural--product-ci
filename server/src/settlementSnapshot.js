/**
 * 结算快照（settlement_snapshot）
 *
 * 目的：把「订单成交那一刻」的分账口径整体定格——命中哪几层配置、每层取了哪些字段、
 * 每个明细行的三科目金额、T+N、状态机。之后无论配置怎么改，这笔订单都按快照执行。
 *
 * 状态机：
 *   0 未配置挂起 —— 三科目比例还没配齐，订单照常成交，等超管填配置后可补算（T6）
 *   1 已配置     —— 快照口径完整，等待确认收货 + T+N 自动分账（T6）
 *   2 已分账     —— T6 写台账后置位
 *   3 已回冲     —— 退款按快照比例回冲后置位
 *
 * 一单一快照（订单号唯一），订单内多品类时按明细行各算各的，行级留痕。
 */

const util = require('./util');
const rules = require('./rules');
const settlementConfig = require('./settlementConfig');
const { bizError } = require('./http');

const STATUS = {
  PENDING_CONFIG: 0,
  CONFIGURED: 1,
  SETTLED: 2,
  REVERSED: 3,
};

const STATUS_TEXT = { 0: '未配置挂起', 1: '已配置', 2: '已分账', 3: '已回冲' };

function categoryOf(goodsId) {
  const g = rules.findGoods(goodsId);
  return g ? String(g.categoryKey || '') : '';
}

/**
 * 为订单生成并挂上快照（由下单链路调用）
 *
 * - 明细行各算各的：多品类订单每行命中各自的 L2/L3，行级保留 chain 与 T+N
 * - 整单 chain = 各行链去重合并（US30「命中配置链整体序列化」）
 * - 整单 T+N = 各行中的最大值（保守：等最长的那个）
 * - 未配置时 T+N 留 null（不固化默认值，补算时按当时配置回填）
 * - 幂等：同一订单重复调用返回已有快照，不再追加
 */
function record(d, order) {
  const existed = find(d, order.orderNo);
  if (existed) return existed;

  const amountFen = Math.max(0, (order.payAmount || 0) - (order.freightAmount || 0));
  const lines = [];
  let configured = true;
  let settleDays = null;
  const chainMap = {};
  const chain = [];
  let lineSumFen = 0;

  (order.items || []).forEach(function (it) {
    const categoryKey = categoryOf(it.goodsId);
    const eff = settlementConfig.effective(d, { categoryKey: categoryKey, skuId: it.skuId });
    const lineAmount = Math.round((it.price || 0) * (it.qty || 0));
    lineSumFen += lineAmount;
    const canSplit = settlementConfig.isConfigured(eff.config);
    if (!canSplit) configured = false;
    eff.chain.forEach(function (step) {
      const key = step.level + ':' + step.scopeId;
      if (!chainMap[key]) {
        chainMap[key] = true;
        chain.push(step);
      }
    });
    if (canSplit) {
      const days = Number(eff.config.settleDays);
      settleDays = settleDays === null ? days : Math.max(settleDays, days);
    }
    const bd = canSplit
      ? settlementConfig.breakdown(lineAmount, eff.config)
      : { supplierFen: null, platformFen: null, promoterFen: null, poolFen: null };
    lines.push({
      goodsId: it.goodsId,
      skuId: it.skuId,
      goodsName: it.goodsName,
      categoryKey: categoryKey,
      amountFen: lineAmount,
      sourceLevel: eff.sourceLevel,
      chain: eff.chain,
      supplierFen: bd.supplierFen,
      platformFen: bd.platformFen,
      promoterFen: bd.promoterFen,
      poolFen: bd.poolFen,
    });
  });

  const sumOf = function (field) {
    if (!configured) return null;
    return lines.reduce(function (s, l) { return s + (l[field] || 0); }, 0);
  };

  const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  const rec = {
    orderNo: order.orderNo,
    userId: order.userId || 0,
    shopId: order.shopId || 0,
    amountFen: amountFen,
    freightFen: order.freightAmount || 0,
    // 行合计与实付（不含运费）的差额：将来有整单优惠时用于对账，正常为 0
    amountMismatchFen: amountFen - lineSumFen,
    supplierFen: sumOf('supplierFen'),
    platformFen: sumOf('platformFen'),
    promoterFen: sumOf('promoterFen'),
    poolFen: sumOf('poolFen'),
    subsidyFen: 0,           // 自购抵扣额，T4 写入
    settleDays: configured ? settleDays : null,
    status: configured ? STATUS.CONFIGURED : STATUS.PENDING_CONFIG,
    chain: chain,
    lines: lines,
    createTime: now,
    updateTime: now,
  };
  d.settlementSnapshots.push(rec);
  return rec;
}

function find(d, orderNo) {
  return (d.settlementSnapshots || []).filter(function (s) {
    return String(s.orderNo) === String(orderNo);
  })[0] || null;
}

function viewOf(rec) {
  if (!rec) return null;
  const configured = rec.status !== STATUS.PENDING_CONFIG;
  return {
    orderNo: rec.orderNo, userId: rec.userId, shopId: rec.shopId,
    amountFen: rec.amountFen, freightFen: rec.freightFen,
    amountMismatchFen: rec.amountMismatchFen || 0,
    supplierFen: rec.supplierFen, platformFen: rec.platformFen,
    promoterFen: rec.promoterFen, poolFen: rec.poolFen, subsidyFen: rec.subsidyFen,
    settleDays: rec.settleDays,
    status: rec.status, statusText: STATUS_TEXT[rec.status] || '',
    configured: configured,
    chain: rec.chain || [], lines: rec.lines || [],
    createTime: rec.createTime, updateTime: rec.updateTime,
  };
}

/** 分页列表（按创建时间倒序；沿用全仓 rules.paginate 契约：list/total/pageNum/pageSize/hasMore） */
function list(d, q) {
  let filtered = (d.settlementSnapshots || []).slice();
  const status = q && q.status;
  if (status !== undefined && status !== '' && status !== null && status !== 'all') {
    filtered = filtered.filter(function (s) { return s.status === Number(status); });
  }
  filtered.sort(function (a, b) { return String(b.createTime).localeCompare(String(a.createTime)); });
  const page = rules.paginate(filtered, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(viewOf);
  return page;
}

function detail(d, orderNo) {
  const rec = find(d, orderNo);
  if (!rec) throw bizError(40067, '该订单暂无结算快照');
  return viewOf(rec);
}

module.exports = { STATUS, STATUS_TEXT, record, find, viewOf, list, detail };

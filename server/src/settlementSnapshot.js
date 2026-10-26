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
 * 自购判定：买家已是爱心推广员，且本单没有上级（无推荐人）。
 *
 * 首单时买家还不是推广员（支付成功才自动成为，见 mp.trade 支付链路），
 * 所以首单全价、复购才享抵扣 —— 与「复购享折扣」的对外口径一致。
 * 被他人邀请来的推广员下单不算自购（那一单要给上级记账）。
 */
function isSelfBuy(d, input) {
  const userId = Number(input.userId || 0);
  if (!userId) return false;
  const inviter = Number(input.inviterUserId || 0);
  if (inviter && inviter !== userId) return false;
  return (d.distributors || []).some(function (x) { return Number(x.userId) === userId; });
}

/**
 * 下单前试算：自购时逐行算「佣金池全额抵扣」，供 create 先得出实付金额。
 *
 * 抵扣只抵货款、不抵运费；逐行按该行命中的佣金池比例算，行级取整后再相加，
 * 保证「抵扣合计 = 各行抵扣之和」，不会出现整单取整导致的对不上账。
 * 佣金池未配置（null）时抵扣为 0 —— 未配置期间自购不打折。
 *
 * @returns {{selfBuy:boolean, deductFen:number, deductLines:number[]}}
 */
function quote(d, input) {
  const items = input.items || [];
  const selfBuy = isSelfBuy(d, input);
  let deductFen = 0;
  const deductLines = items.map(function (it) {
    if (!selfBuy) return 0;
    const lineAmount = Math.round((it.price || 0) * (it.qty || 0));
    if (lineAmount <= 0) return 0;
    const eff = settlementConfig.effective(d, {
      categoryKey: categoryOf(it.goodsId),
      skuId: it.skuId,
    });
    if (!settlementConfig.isConfigured(eff.config)) return 0;
    const poolBp = eff.config.commissionPoolRateBp;
    if (poolBp === null || poolBp === undefined) return 0;
    const dv = Math.round(lineAmount * Number(poolBp) / 10000);
    deductFen += dv;
    return dv;
  });
  return { selfBuy: selfBuy, deductFen: deductFen, deductLines: deductLines };
}

/**
 * 为订单生成并挂上快照（由下单链路调用）
 *
 * - 明细行各算各的：多品类订单每行命中各自的 L2/L3，行级保留 chain 与 T+N
 * - 整单 chain = 各行链去重合并（US30「命中配置链整体序列化」）
 * - 整单 T+N = 各行中的最大值（保守：等最长的那个）
 * - 未配置时 T+N 留 null（不固化默认值，补算时按当时配置回填）
 * - 自购抵扣逐行定格（plan 由下单前的 quote 传入），三科目按「抵扣后实付」拆分
 * - 拆分比例（自卖分配比 / 推荐奖励比）一并定格：确认收货分账时不再读当时配置
 * - 幂等：同一订单重复调用返回已有快照，不再追加
 *
 * @param {object} [plan] quote() 的结果；不传则现算（自购为 false 的历史调用路径）
 */
function record(d, order, plan) {
  const existed = find(d, order.orderNo);
  if (existed) return existed;

  const p = plan || quote(d, {
    items: order.items || [],
    userId: order.userId,
    inviterUserId: order.inviterUserId,
  });

  const amountFen = Math.max(0, (order.payAmount || 0) - (order.freightAmount || 0));
  const lines = [];
  let configured = true;
  let settleDays = null;
  const chainMap = {};
  const chain = [];
  let lineSumFen = 0;
  let subsidyFen = 0;

  (order.items || []).forEach(function (it, idx) {
    const categoryKey = categoryOf(it.goodsId);
    const eff = settlementConfig.effective(d, { categoryKey: categoryKey, skuId: it.skuId });
    const listFen = Math.round((it.price || 0) * (it.qty || 0));
    const deductFen = Number((p.deductLines && p.deductLines[idx]) || 0);
    // 行实付 = 原价 − 自购抵扣：三科目按实付拆分，抵扣从推广员科目自身消化
    const lineAmount = Math.max(0, listFen - deductFen);
    lineSumFen += lineAmount;
    subsidyFen += deductFen;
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
      listFen: listFen,
      deductFen: deductFen,
      amountFen: lineAmount,
      sourceLevel: eff.sourceLevel,
      chain: eff.chain,
      supplierFen: bd.supplierFen,
      platformFen: bd.platformFen,
      promoterFen: bd.promoterFen,
      poolFen: bd.poolFen,
      // 佣金池在「直接推广员 / 直属上级」之间的拆分口径，此处一并定格
      selfShareRateBp: canSplit ? eff.config.selfShareRateBp : null,
      referrerRateBp: canSplit ? eff.config.referrerRateBp : null,
      // 爱心值汇率（1 元 = N 爱心值）：解冻计入时按此换算，事后改汇率不影响已成交订单
      loveRate: canSplit ? eff.config.loveRate : null,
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
    // 自购抵扣额（T4）：从推广员科目自身消化，不是平台补贴
    subsidyFen: subsidyFen,
    selfBuy: !!p.selfBuy,
    // 整单换算汇率（取首个有配置的明细行；汇率是全局口径，行级差异仅在货品单独配了 L2/L3 时出现）
    loveRate: (function () {
      const hit = lines.filter(function (l) { return l.loveRate !== null && l.loveRate !== undefined; })[0];
      return hit ? hit.loveRate : null;
    })(),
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
    selfBuy: !!rec.selfBuy,
    loveRate: rec.loveRate === undefined ? null : rec.loveRate,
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

module.exports = { STATUS, STATUS_TEXT, record, find, viewOf, list, detail, isSelfBuy, quote };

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
const merchantOwnership = require('./merchantOwnership');
const { bizError } = require('./http');

const STATUS = {
  PENDING_CONFIG: 0,
  CONFIGURED: 1,
  SETTLED: 2,
  REVERSED: 3,
};

const STATUS_TEXT = { 0: '未配置挂起', 1: '已配置', 2: '已分账', 3: '已回冲' };

/**
 * 取商品品类 key（L2 就近生效的前提）
 * 只读作用域快照里的 d.goods，不绕 store.load()：快照模块因此是纯函数，
 * 下单链路、补算、单测都可以直接算，不必先建数据作用域。
 */
function categoryOf(d, goodsId) {
  const g = (d && d.goods ? d.goods : []).filter(function (x) {
    return String(x.goodsId) === String(goodsId);
  })[0];
  return g ? String(g.categoryKey || '') : '';
}

function goodsOf(d, goodsId) {
  return (d && d.goods ? d.goods : []).filter(function (x) {
    return String(x.goodsId) === String(goodsId);
  })[0] || null;
}

/**
 * 自购判定：买家是有效推广员、本单没有推荐人，且整单商品都属于买家。
 *
 * 仅有推广员身份、没有推荐人但购买别人商品，只是普通购买，不能享受自购抵扣。
 * 混合购物车只要有一件不属于本人，整单也不按自购处理。
 */
function isSelfBuy(d, input) {
  const userId = Number(input.userId || 0);
  if (!userId) return false;
  const inviter = Number(input.inviterUserId || 0);
  if (inviter !== 0) return false;
  const distributor = (d.distributors || []).some(function (x) {
    return Number(x.userId) === userId && Number(x.status) === 1;
  });
  if (!distributor) return false;
  const items = input.items || [];
  if (!items.length) return false;
  return items.every(function (item) {
    const goods = goodsOf(d, item.goodsId);
    return !!goods && merchantOwnership.ownsGoods(d, userId, goods);
  });
}

function ownershipMismatchOf(d, rec) {
  if (!rec || !rec.selfBuy) return false;
  const lines = rec.lines || [];
  const hasSelfDeduction = Number(rec.subsidyFen || 0) > 0 ||
    lines.some(function (line) { return Number(line.deductFen || 0) > 0; });
  if (!hasSelfDeduction) return false;
  if (!lines.length) return false;
  return lines.some(function (line) {
    const goods = goodsOf(d, line.goodsId);
    return !goods || !merchantOwnership.ownsGoods(d, Number(rec.userId || 0), goods);
  });
}

/**
 * 下单前试算：自购时逐行算「佣金池全额抵扣」，供 create 先得出实付金额。
 *
 * 抵扣只抵货款、不抵运费；逐行按该行命中的佣金池比例算，行级取整后再相加，
 * 保证「抵扣合计 = 各行抵扣之和」，不会出现整单取整导致的对不上账。
 * 佣金池未配置（null）时抵扣为 0 —— 未配置期间自购不打折。
 * 行抵扣额以该行「推广员科目」为上限：抵扣定义上就是佣金池全额，而佣金池长在推广员科目里，
 * 正常配置（池 ≤ 推广员科目）下永远打不到上限，只有跨层配错时才封顶兜底。
 *
 * @returns {{selfBuy:boolean, deductFen:number, deductLines:number[]}}
 */
function quote(d, input) {
  const items = input.items || [];
  const selfBuy = isSelfBuy(d, input);
  let deductFen = 0;
  const deductLines = items.map(function (it) {
    if (!selfBuy) return 0;
    const listFen = Math.round((it.price || 0) * (it.qty || 0));
    if (listFen <= 0) return 0;
    const eff = settlementConfig.effective(d, {
      categoryKey: categoryOf(d, it.goodsId),
      skuId: it.skuId,
    });
    if (!settlementConfig.isConfigured(eff.config)) return 0;
    const poolBp = eff.config.commissionPoolRateBp;
    if (poolBp === null || poolBp === undefined) return 0;
    // 抵扣只能从推广员科目里出：跨层配置把池配得比推广员科目还大时，按推广员科目封顶，
    // 与 record() 的兜底同口径 —— 两处不同口径就会出现「报价减 20、落账减 10」
    const promoterBp = eff.config.promoterRateBp;
    const cap = promoterBp === null || promoterBp === undefined
      ? Infinity : Math.round(listFen * Number(promoterBp) / 10000);
    const dv = Math.min(Math.round(listFen * Number(poolBp) / 10000), cap);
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
 * - 自购抵扣逐行定格（plan 由下单前的 quote 传入），三科目按「行原价」拆分、抵扣只减推广员科目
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
  let loveSubsidyFen = 0;

  (order.items || []).forEach(function (it, idx) {
    const categoryKey = categoryOf(d, it.goodsId);
    const eff = settlementConfig.effective(d, { categoryKey: categoryKey, skuId: it.skuId });
    const listFen = Math.round((it.price || 0) * (it.qty || 0));
    const canSplit = settlementConfig.isConfigured(eff.config);
    /*
     * 三科目按「行原价」拆分，抵扣只从推广员科目自身出（2026-10-27 客户拍板）。
     *
     * 曾经的错法：先算「原价 − 抵扣」再按三科目比例切，等于让供货方与平台按比例
     * 分摊买家的折扣（100 元自购单里供货方少拿 14 元），客户明确要求「不从供货方身上扣钱」。
     * 现在供货方与平台按原价拿满，推广员科目扣净额 —— 抵扣额的定义就是佣金池全额，
     * 而佣金池本来就长在推广员科目里，所以扣完通常正好为 0，三方合计仍等于行实付。
     */
    const bd = canSplit
      ? settlementConfig.breakdown(listFen, eff.config)
      : { supplierFen: null, platformFen: null, promoterFen: null, poolFen: null, roundingFen: 0 };
    // 抵扣上限 = 推广员科目：跨层配置不匹配（L1 池 20% + L2 推广员 10%）时兜底，
    // 否则推广员科目会被扣成负数，settlementEngine 的「三科目合计 = 实付」校验直接挂起
    const rawDeductFen = Number((p.deductLines && p.deductLines[idx]) || 0);
    const deductFen = bd.promoterFen === null
      ? rawDeductFen : Math.min(rawDeductFen, Math.max(0, bd.promoterFen));
    const loveDeductFen = bd.platformFen === null
      ? 0 : Math.min(
        Math.max(0, Number((p.loveDeductLines && p.loveDeductLines[idx]) || 0)),
        Math.max(0, bd.platformFen)
      );
    const lineAmount = Math.max(0, listFen - deductFen - loveDeductFen);
    lineSumFen += lineAmount;
    subsidyFen += deductFen;
    loveSubsidyFen += loveDeductFen;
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
    lines.push({
      goodsId: it.goodsId,
      skuId: it.skuId,
      goodsName: it.goodsName,
      categoryKey: categoryKey,
      listFen: listFen,
      deductFen: deductFen,
      loveDeductFen: loveDeductFen,
      amountFen: lineAmount,
      sourceLevel: eff.sourceLevel,
      chain: eff.chain,
      supplierFen: bd.supplierFen,
      // 爱心值抵扣由平台科目承担；供货方和推广员科目保持原价拆分。
      platformFen: bd.platformFen === null ? null : bd.platformFen - loveDeductFen,
      // 推广员科目落「扣过抵扣后的净额」：台账与爱心值都按净额走，不另存毛额再减一次
      promoterFen: bd.promoterFen === null ? null : bd.promoterFen - deductFen,
      poolFen: bd.poolFen,
      // 三科目取整尾差（已按最大余额法重分配；0 = 正好平）
      roundingFen: bd.roundingFen || 0,
      // 尾差承担方：0 供货方 / 1 平台 / 2 推广员；-1 = 无
      roundingOwner: bd.roundingOwner === undefined ? -1 : bd.roundingOwner,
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
    // 三科目取整尾差合计（负数表示从三方合计里减掉的尾差；正常已重分配后仍保留供对账）
    roundingFen: configured ? lines.reduce(function (s, l) { return s + Number(l.roundingFen || 0); }, 0) : 0,
    // 自购抵扣额（T4）：从推广员科目自身消化，不是平台补贴
    subsidyFen: subsidyFen,
    loveSubsidyFen: loveSubsidyFen,
    selfBuy: !!p.selfBuy,
    // 整单换算汇率（取首个有配置的明细行；汇率是全局口径，行级差异仅在货品单独配了 L2/L3 时出现）
    loveRate: (function () {
      const hit = lines.filter(function (l) { return l.loveRate !== null && l.loveRate !== undefined; })[0];
      return hit ? hit.loveRate : null;
    })(),
    settleDays: configured ? settleDays : null,
    status: configured ? STATUS.CONFIGURED : STATUS.PENDING_CONFIG,
    version: 0,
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

/**
 * 补算：把「未配置挂起」的快照按**当前**配置回填（T6）
 *
 * 口径边界（重要）：
 *   - 只补三科目拆分、佣金池、T+N、汇率、命中链，不改订单已收的钱
 *     （用户当初按全价付的款，事后配置生效不能倒推优惠）
 *   - 所以自购抵扣（subsidyFen）与 selfBuy 不追溯，保持 0 / false
 *   - 仍在补算时点取「当前生效配置」，并在快照上留 recalcAt 说明这不是成交时点口径
 *
 * @returns {boolean} 是否补算成功（三科目已配齐）
 */
function recalc(d, rec) {
  if (!rec || rec.status !== STATUS.PENDING_CONFIG) return false;
  const order = (d.orders || []).filter(function (o) {
    return String(o.orderNo) === String(rec.orderNo);
  })[0];
  if (!order) return false;

  const lines = [];
  const chainMap = {};
  const chain = [];
  let configured = true;
  let settleDays = null;
  let lineSumFen = 0;
  let loveRate = null;

  (order.items || []).forEach(function (it) {
    const categoryKey = categoryOf(d, it.goodsId);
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
      if (loveRate === null) loveRate = eff.config.loveRate;
    }
    const bd = canSplit
      ? settlementConfig.breakdown(lineAmount, eff.config)
      : { supplierFen: null, platformFen: null, promoterFen: null, poolFen: null, roundingFen: 0 };
    lines.push({
      goodsId: it.goodsId,
      skuId: it.skuId,
      goodsName: it.goodsName,
      categoryKey: categoryKey,
      listFen: lineAmount,
      deductFen: 0,
      loveDeductFen: 0,
      amountFen: lineAmount,
      sourceLevel: eff.sourceLevel,
      chain: eff.chain,
      supplierFen: bd.supplierFen,
      platformFen: bd.platformFen,
      promoterFen: bd.promoterFen,
      poolFen: bd.poolFen,
      roundingFen: bd.roundingFen || 0,
      roundingOwner: bd.roundingOwner === undefined ? -1 : bd.roundingOwner,
      selfShareRateBp: canSplit ? eff.config.selfShareRateBp : null,
      referrerRateBp: canSplit ? eff.config.referrerRateBp : null,
      loveRate: canSplit ? eff.config.loveRate : null,
    });
  });

  if (!configured) return false;

  const sumOf = function (field) {
    return lines.reduce(function (s, l) { return s + (l[field] || 0); }, 0);
  };
  const ts = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  rec.amountFen = Math.max(0, (order.payAmount || 0) - (order.freightAmount || 0));
  rec.freightFen = order.freightAmount || 0;
  rec.amountMismatchFen = rec.amountFen - lineSumFen;
  rec.supplierFen = sumOf('supplierFen');
  rec.platformFen = sumOf('platformFen');
  rec.promoterFen = sumOf('promoterFen');
  rec.poolFen = sumOf('poolFen');
  rec.roundingFen = lines.reduce(function (s, l) { return s + Number(l.roundingFen || 0); }, 0);
  rec.settleDays = settleDays;
  rec.loveRate = loveRate;
  rec.chain = chain;
  rec.lines = lines;
  rec.status = STATUS.CONFIGURED;
  rec.version = Number(rec.version || 0) + 1;
  rec.recalcAt = ts;
  rec.updateTime = ts;
  return true;
}

function viewOf(rec, d) {
  if (!rec) return null;
  const configured = rec.status !== STATUS.PENDING_CONFIG;
  /*
   * 三科目恒等式：实付（不含运费） = 供货方 + 平台 + 爱心推广员（净额）。
   * 非 0 即异常（正常尾差已在 breakdown 里按最大余额法分配），运营端红色告警。
   * 注意不要再把「佣金池 / 自购抵扣」加到等式右边：佣金池是推广员科目的子集，
   * 自购抵扣已经从实付与推广员净额里扣掉，重复加会算成两遍。
   */
  const balanceDiffFen = configured
    ? Number(rec.amountFen || 0) - (
      Number(rec.supplierFen || 0) + Number(rec.platformFen || 0) + Number(rec.promoterFen || 0)
    )
    : 0;
  return {
    orderNo: rec.orderNo, userId: rec.userId, shopId: rec.shopId,
    amountFen: rec.amountFen, freightFen: rec.freightFen,
    amountMismatchFen: rec.amountMismatchFen || 0,
    balanceDiffFen: balanceDiffFen,
    roundingFen: Number(rec.roundingFen || 0),
    supplierFen: rec.supplierFen, platformFen: rec.platformFen,
    promoterFen: rec.promoterFen, poolFen: rec.poolFen, subsidyFen: rec.subsidyFen,
    loveSubsidyFen: rec.loveSubsidyFen || 0,
    selfBuy: !!rec.selfBuy,
    ownershipMismatch: d ? ownershipMismatchOf(d, rec) : false,
    loveRate: rec.loveRate === undefined ? null : rec.loveRate,
    settleDays: rec.settleDays,
    status: rec.status, statusText: STATUS_TEXT[rec.status] || '',
    configured: configured,
    holdReason: rec.holdReason || '',
    settleTime: rec.settleTime || '',
    recalcAt: rec.recalcAt || '',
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
  page.list = page.list.map(function (rec) { return viewOf(rec, d); });
  return page;
}

function detail(d, orderNo) {
  const rec = find(d, orderNo);
  if (!rec) throw bizError(40067, '该订单暂无结算快照');
  return viewOf(rec, d);
}

module.exports = {
  STATUS, STATUS_TEXT, record, recalc, find, viewOf, list, detail,
  isSelfBuy, ownershipMismatchOf, quote,
};

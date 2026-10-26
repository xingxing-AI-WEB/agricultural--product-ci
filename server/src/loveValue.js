/**
 * 爱心值账户与流水（T5）
 *
 * 单轨口径下的唯一可变现资产：佣金池份额不发现金，解冻时按金额 × 汇率（默认 10：1）
 * 计入爱心值账户；换零钱是唯一现金出口（兑换接口属批次 3，本期只留能力与枚举）。
 *
 * 计入时机（与佣金同步解冻，避免回冲）：
 *   ① 卖货佣金       —— 佣金记录冻结期满（确认收货 + T+N）时按本人份额计入
 *   ② 推荐奖励       —— 直属上级的份额同样在冻结期满时计入，来源类型单列
 *   ③ 自购抵扣       —— 自购单的抵扣额在「确认收货 + T+N」时按同汇率计入
 *   ④ 买货赠送       —— 买货赠送系数（配置，万分比）留空则完全不发放
 *
 * 硬约束：
 *   - 退款 / 售后置为失效（status=3）的佣金永不产生爱心值（扫描时直接跳过）
 *   - 已发放的不回冲：爱心值只有「收入/支出」正向流水，不做负数冲正（规格要求）
 *   - 幂等键 = (userId, type, refNo)：同一单同一来源只入账一次
 *   - 余额 = 累计发放 − 累计消耗，任何写操作后都能对平（verify 可核对）
 *
 * 换算快照：流水记下入账当时的汇率与基数金额，事后改汇率不影响已入账记录。
 */

const config = require('./config');
const rules = require('./rules');
const util = require('./util');
const notify = require('./notify');
const settlementConfig = require('./settlementConfig');

const BIZ = config.BIZ;
const DAY_MS = 24 * 3600 * 1000;

/** 流水来源/去向类型 */
const TX_TYPE = {
  COMMISSION: 'commission',      // 卖货佣金（直接推广员本人份额）
  REFERRAL: 'referral',          // 推荐奖励（直属上级份额）
  SELF_DEDUCT: 'self_deduct',    // 自购抵扣额计入
  BUY_BONUS: 'buy_bonus',        // 买货赠送（系数配置，留空不发放）
  EXCHANGE: 'exchange',          // 兑换消耗（去向；接口属批次 3，本期不开放）
};

const TX_TYPE_TEXT = {
  commission: '卖货佣金',
  referral: '推荐奖励',
  self_deduct: '自购抵扣',
  buy_bonus: '买货赠送',
  exchange: '兑换消耗',
};

/** 方向：1 收入 / -1 支出（爱心值恒为非负，只有这两个方向，无负数冲正） */
const DIRECTION = { IN: 1, OUT: -1 };

const DIRECTION_TEXT = { 1: '收入', '-1': '支出' };

function nowText(ts) {
  return util.formatTime(ts, 'YYYY-MM-DD HH:mm:ss');
}

function accountsOf(d) {
  if (!d.loveAccounts) d.loveAccounts = [];
  return d.loveAccounts;
}

function txsOf(d) {
  if (!d.loveTransactions) d.loveTransactions = [];
  return d.loveTransactions;
}

/** 取账户（不存在则建，余额 0） */
function accountOf(d, userId) {
  const id = Number(userId || 0);
  if (!id) return null;
  const list = accountsOf(d);
  let acc = list.filter(function (a) { return Number(a.userId) === id; })[0];
  if (!acc) {
    const ts = nowText(Date.now());
    acc = { userId: id, balance: 0, totalIn: 0, totalOut: 0, createTime: ts, updateTime: ts };
    list.push(acc);
  }
  return acc;
}

/** 只读取账户（查询接口用，不因一次浏览就凭空建行） */
function findAccount(d, userId) {
  const id = Number(userId || 0);
  if (!id) return null;
  return accountsOf(d).filter(function (a) { return Number(a.userId) === id; })[0] || null;
}

/** 幂等：同一单同一来源只入账一次 */
function hasTx(d, userId, type, refNo) {
  return txsOf(d).some(function (t) {
    return Number(t.userId) === Number(userId) &&
      t.type === type &&
      String(t.refNo) === String(refNo);
  });
}

/**
 * 汇率：优先取该单结算快照定格的汇率（成交时点口径），
 * 老单没有快照时退回当前生效配置，再退回默认 10。
 */
function loveRateOf(d, orderNo) {
  const snap = (d.settlementSnapshots || []).filter(function (s) {
    return String(s.orderNo) === String(orderNo);
  })[0];
  if (snap && snap.status !== 0 && snap.loveRate !== null && snap.loveRate !== undefined) {
    return Number(snap.loveRate);
  }
  const eff = settlementConfig.effective(d, {});
  const v = Number(eff.config.loveRate);
  return Number.isFinite(v) && v > 0 ? v : Number(settlementConfig.DEFAULTS.loveRate);
}

/** 分 → 爱心值：1 元 = loveRate 爱心值，故 分 × 汇率 ÷ 100 */
function loveOfFen(baseFen, loveRate) {
  const fen = Number(baseFen || 0);
  const rate = Number(loveRate || 0);
  if (!(fen > 0) || !(rate > 0)) return 0;
  return Math.round(fen * rate / 100);
}

/**
 * 入账（收入方向）
 * @returns {object|null} 生成的流水；金额为 0 或已入账则返回 null
 */
function credit(d, input) {
  const userId = Number(input.userId || 0);
  if (!userId) return null;
  const type = input.type;
  if (!TX_TYPE_TEXT[type]) return null;
  const loveRate = Number(input.loveRate || 0);
  const baseFen = Math.max(0, Number(input.baseFen || 0));
  const amount = loveOfFen(baseFen, loveRate);
  if (amount <= 0) return null;
  if (input.refNo && hasTx(d, userId, type, input.refNo)) return null;

  const acc = accountOf(d, userId);
  const ts = nowText(Date.now());
  acc.balance += amount;
  acc.totalIn += amount;
  acc.updateTime = ts;

  d.seq.loveTx = (d.seq.loveTx || 0) + 1;
  const tx = {
    id: d.seq.loveTx,
    userId: userId,
    type: type,
    typeText: TX_TYPE_TEXT[type],
    direction: DIRECTION.IN,
    directionText: DIRECTION_TEXT[1],
    amount: amount,
    balanceAfter: acc.balance,
    // 换算快照：金额基数与当时汇率，事后改汇率不影响已入账
    baseFen: baseFen,
    loveRate: loveRate,
    refNo: input.refNo || '',
    remark: input.remark || '',
    createTime: ts,
  };
  txsOf(d).unshift(tx);

  // 到账提醒：单轨下爱心值是佣金唯一的可见形态。
  // 解冻发生在定时扫描里，用户不会在看某个页面时「顺手发现」，
  // 不推这条消息，推广员永远不知道自己赚到了。
  // 幂等已由上面的 hasTx 保证，同单同来源不会重复提醒。
  notify.push(
    d, userId, notify.TYPE.FUND,
    tx.typeText + ' 爱心值 +' + amount,
    '订单 ' + (tx.refNo || '本单') + ' 已按 1 元 = ' + loveRate +
      ' 爱心值折算入账，当前余额 ' + acc.balance +
      ' 爱心值。爱心值可在平台内兑换零钱或捐赠助残项目。'
  );
  return tx;
}

/**
 * 出账（支出方向，仅兑换用；本期不开放接口，留能力给批次 3）
 * 余额不足直接拒，保证不会出现负余额。
 */
function debit(d, input) {
  const userId = Number(input.userId || 0);
  const amount = Math.round(Number(input.amount || 0));
  if (!userId || !(amount > 0)) return null;
  const acc = accountOf(d, userId);
  if (acc.balance < amount) {
    const { bizError } = require('./http');
    throw bizError(40072, '爱心值余额不足');
  }
  const ts = nowText(Date.now());
  acc.balance -= amount;
  acc.totalOut += amount;
  acc.updateTime = ts;

  d.seq.loveTx = (d.seq.loveTx || 0) + 1;
  const tx = {
    id: d.seq.loveTx,
    userId: userId,
    type: TX_TYPE.EXCHANGE,
    typeText: TX_TYPE_TEXT[TX_TYPE.EXCHANGE],
    direction: DIRECTION.OUT,
    directionText: DIRECTION_TEXT[-1],
    amount: amount,
    balanceAfter: acc.balance,
    baseFen: 0,
    loveRate: 0,
    refNo: input.refNo || '',
    remark: input.remark || '',
    createTime: ts,
  };
  txsOf(d).unshift(tx);
  return tx;
}

function orderOf(d, orderNo) {
  return (d.orders || []).filter(function (o) { return String(o.orderNo) === String(orderNo); })[0] || null;
}

/**
 * 是否已到解冻点：确认收货（status=3）且满 T+N 天
 * @returns {object|null} 到点的订单
 */
function maturedOrder(d, orderNo, days, now) {
  const o = orderOf(d, orderNo);
  if (!o || o.status !== BIZ.enums.orderStatus.DONE) return null;
  const base = Number(o.receiveTime || o.finishTime || 0);
  if (!base) return null;
  const n = days === null || days === undefined ? Number(BIZ.dist.freezeDays) : Number(days);
  if (base + n * DAY_MS > now) return null;
  return o;
}

/**
 * 跑一遍到点计入（幂等，可重复执行）
 *
 * 由定时扫描器调用；也供补账与自测直接调用。
 * @returns {object} 各来源本次入账条数
 */
function runDue(d, now) {
  const t = now || Date.now();
  const out = { commission: 0, referral: 0, selfDeduct: 0, buyBonus: 0 };

  // ① 佣金解冻：失效（status=3）直接跳过 —— 退款佣金永不产生爱心值
  (d.commissionRecords || []).forEach(function (c) {
    if (Number(c.status) === BIZ.enums.commissionStatus.INVALID) return;
    if (!c.freezeUntil || Number(c.freezeUntil) > t) return;
    if (!(Number(c.amountFen) > 0)) return;
    const type = c.shareRole === 'upline' ? TX_TYPE.REFERRAL : TX_TYPE.COMMISSION;
    const tx = credit(d, {
      userId: c.toUserId,
      type: type,
      baseFen: c.amountFen,
      loveRate: loveRateOf(d, c.orderNo),
      refNo: c.orderNo,
      remark: '订单 ' + c.orderNo + (type === TX_TYPE.REFERRAL ? ' 推荐奖励解冻' : ' 佣金解冻'),
    });
    if (tx) out[type === TX_TYPE.REFERRAL ? 'referral' : 'commission'] += 1;
  });

  // ② 自购抵扣：自购单的钱变成了货款抵扣，但仍按同汇率计入爱心值
  (d.settlementSnapshots || []).forEach(function (s) {
    if (!s.selfBuy || !(Number(s.subsidyFen) > 0)) return;
    if (!maturedOrder(d, s.orderNo, s.settleDays, t)) return;
    const tx = credit(d, {
      userId: s.userId,
      type: TX_TYPE.SELF_DEDUCT,
      baseFen: s.subsidyFen,
      loveRate: loveRateOf(d, s.orderNo),
      refNo: s.orderNo,
      remark: '订单 ' + s.orderNo + ' 自购抵扣计入',
    });
    if (tx) out.selfDeduct += 1;
  });

  // ③ 买货赠送：系数留空（null/0）= 不发放
  const eff = settlementConfig.effective(d, {});
  const bonusBp = eff.config.buyLoveRateBp;
  if (bonusBp !== null && bonusBp !== undefined && Number(bonusBp) > 0) {
    (d.settlementSnapshots || []).forEach(function (s) {
      if (!maturedOrder(d, s.orderNo, s.settleDays, t)) return;
      if (!(Number(s.amountFen) > 0)) return;
      const tx = credit(d, {
        userId: s.userId,
        type: TX_TYPE.BUY_BONUS,
        // 系数 = 实付金额中参与赠送的部分（万分比），再由 credit 按汇率换算
        baseFen: Math.round(Number(s.amountFen) * Number(bonusBp) / 10000),
        loveRate: loveRateOf(d, s.orderNo),
        refNo: s.orderNo,
        remark: '订单 ' + s.orderNo + ' 买货赠送',
      });
      if (tx) out.buyBonus += 1;
    });
  }

  return out;
}

/** 账户视图（C 端与服务端共用口径）；纯查询，不建账户 */
function summaryOf(d, userId) {
  const acc = findAccount(d, userId);
  const monthKey = util.formatTime(Date.now(), 'YYYY-MM');
  const mine = txsOf(d).filter(function (t) { return Number(t.userId) === Number(userId); });
  const monthIn = mine.filter(function (t) {
    return t.direction === DIRECTION.IN && String(t.createTime).slice(0, 7) === monthKey;
  }).reduce(function (s, t) { return s + t.amount; }, 0);

  const eff = settlementConfig.effective(d, {});
  return {
    userId: Number(userId),
    balance: acc ? acc.balance : 0,
    totalIn: acc ? acc.totalIn : 0,
    totalOut: acc ? acc.totalOut : 0,
    monthIn: monthIn,
    // 展示参数：汇率与兑换开关（兑换接口批次 3 才开放）
    loveRate: eff.config.loveRate,
    exchangeEnabled: !!eff.config.exchangeEnabled,
    withdrawEnabled: false,
    records: mine.length,
  };
}

function txView(t) {
  return {
    id: t.id,
    type: t.type,
    typeText: t.typeText || TX_TYPE_TEXT[t.type] || '',
    direction: t.direction,
    directionText: t.directionText || DIRECTION_TEXT[t.direction] || '',
    amount: t.amount,
    balanceAfter: t.balanceAfter,
    baseFen: t.baseFen,
    baseText: (Number(t.baseFen || 0) / 100).toFixed(2),
    loveRate: t.loveRate,
    refNo: t.refNo,
    remark: t.remark,
    createTime: t.createTime,
  };
}

/** 我的流水（分页 + 按来源筛选） */
function myRecords(d, userId, q) {
  let list = txsOf(d).filter(function (t) { return Number(t.userId) === Number(userId); });
  const type = q && q.type;
  if (type && type !== 'all') {
    list = list.filter(function (t) { return t.type === type; });
  }
  const page = rules.paginate(list, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(txView);
  return page;
}

/** 运营端账户列表 */
function listAccounts(d, q) {
  let list = accountsOf(d).slice();
  const kw = q && q.keyword ? String(q.keyword).trim() : '';
  if (kw) {
    list = list.filter(function (a) { return String(a.userId).indexOf(kw) > -1; });
  }
  list.sort(function (a, b) { return b.balance - a.balance; });
  const page = rules.paginate(list, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(function (a) {
    return {
      userId: a.userId,
      balance: a.balance,
      totalIn: a.totalIn,
      totalOut: a.totalOut,
      // 账户自身恒等式：不平即数据异常
      balanced: Number(a.balance) === Number(a.totalIn) - Number(a.totalOut),
      createTime: a.createTime,
      updateTime: a.updateTime,
    };
  });
  return page;
}

/** 运营端全量流水 */
function listTransactions(d, q) {
  let list = txsOf(d).slice();
  if (q && q.userId) {
    list = list.filter(function (t) { return Number(t.userId) === Number(q.userId); });
  }
  if (q && q.type && q.type !== 'all') {
    list = list.filter(function (t) { return t.type === q.type; });
  }
  const page = rules.paginate(list, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(function (t) {
    const v = txView(t);
    v.userId = t.userId;
    return v;
  });
  return page;
}

/**
 * 余额校验（US36）：账户余额 = 累计发放 − 累计消耗，且 = 流水累计
 * 不平的账户逐条列出，供运营对账告警。
 */
function verify(d) {
  const mismatch = [];
  let totalBalance = 0;
  let totalIn = 0;
  let totalOut = 0;
  accountsOf(d).forEach(function (a) {
    const uid = Number(a.userId);
    const mine = txsOf(d).filter(function (t) { return Number(t.userId) === uid; });
    const flowIn = mine.filter(function (t) { return t.direction === DIRECTION.IN; })
      .reduce(function (s, t) { return s + t.amount; }, 0);
    const flowOut = mine.filter(function (t) { return t.direction === DIRECTION.OUT; })
      .reduce(function (s, t) { return s + t.amount; }, 0);
    totalBalance += Number(a.balance);
    totalIn += Number(a.totalIn);
    totalOut += Number(a.totalOut);
    const okSelf = Number(a.balance) === Number(a.totalIn) - Number(a.totalOut);
    const okFlow = Number(a.balance) === flowIn - flowOut &&
      Number(a.totalIn) === flowIn && Number(a.totalOut) === flowOut;
    if (!okSelf || !okFlow) {
      mismatch.push({
        userId: uid,
        balance: a.balance,
        totalIn: a.totalIn,
        totalOut: a.totalOut,
        flowIn: flowIn,
        flowOut: flowOut,
        reason: !okSelf ? '余额 ≠ 累计发放 − 累计消耗' : '账户累计与流水累计不一致',
      });
    }
  });
  return {
    accounts: accountsOf(d).length,
    transactions: txsOf(d).length,
    totalBalance: totalBalance,
    totalIn: totalIn,
    totalOut: totalOut,
    balanced: mismatch.length === 0 && totalBalance === totalIn - totalOut,
    mismatch: mismatch,
  };
}

module.exports = {
  TX_TYPE: TX_TYPE,
  TX_TYPE_TEXT: TX_TYPE_TEXT,
  DIRECTION: DIRECTION,
  DIRECTION_TEXT: DIRECTION_TEXT,
  loveOfFen: loveOfFen,
  loveRateOf: loveRateOf,
  accountOf: accountOf,
  findAccount: findAccount,
  credit: credit,
  debit: debit,
  runDue: runDue,
  summaryOf: summaryOf,
  txView: txView,
  myRecords: myRecords,
  listAccounts: listAccounts,
  listTransactions: listTransactions,
  verify: verify,
};

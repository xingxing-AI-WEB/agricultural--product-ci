/**
 * Mock · 一级分销规则（只记账）
 *
 * 口径与后端 server/src/distribute.js 严格一致：
 *   - 一级分销，佣金 5%，计佣基数为商品金额（不含运费）
 *   - 邀请关系一级永久绑定，绑定后不可改；不能自绑；不能成环
 *   - 订单「完成」时计提佣金，随后冻结 7 天
 *   - 退款 → 该单佣金置失效
 *   - 本期只记账，不打款（WITHDRAW_ENABLED = false）
 */

const config = require('../config/index');
const util = require('../utils/util');

const D = config.const.DIST;

/** 邀请码字符集：去掉 0/O/1/I/L 等易混字符，减少口播与截图误读 */
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/**
 * 生成邀请码
 * 用「时间戳 + 步进」派生而非 Math.random：随机源可被预测，枚举后即可伪造他人邀请码。
 */
function genInviteCode(d, seed) {
  const used = {};
  (d.distributors || []).forEach(function (x) { used[x.inviteCode] = true; });
  if (d.user && d.user.inviteCode) used[d.user.inviteCode] = true;

  const base = Math.floor(seed || Date.now());
  const mod = Math.pow(CODE_ALPHABET.length, D.CODE_LENGTH);
  for (let i = 0; i < 2000; i++) {
    let n = (base + i * 7919) % mod; // 7919 是质数，乘法打散避免相邻时间戳产生相邻码
    let code = '';
    for (let k = 0; k < D.CODE_LENGTH; k++) {
      code += CODE_ALPHABET[n % CODE_ALPHABET.length];
      n = Math.floor(n / CODE_ALPHABET.length);
    }
    if (!used[code]) return code;
  }
  return '';
}

/** 确保当前用户有分销身份（首次进入惰性创建） */
function ensureDistributor(d) {
  if (!d.distributors) d.distributors = [];
  const me = d.user || (d.user = {});
  const userId = me.userId || 1;

  let row = d.distributors.filter(function (x) { return x.userId === userId; })[0];
  if (row) {
    if (!row.inviteCode) {
      row.inviteCode = genInviteCode(d);
      me.inviteCode = row.inviteCode;
    }
    return row;
  }

  const code = (me.inviteCode && !isCodeTaken(d, me.inviteCode)) ? me.inviteCode : genInviteCode(d);
  row = {
    userId: userId,
    inviteCode: code,
    inviterUserId: Number(me.inviterUserId || 0),
    bindTime: Number(me.inviterBindTime || 0),
    bindSource: me.inviterUserId ? 'code' : '',
    isLocked: true,
    status: 1,
  };
  d.distributors.push(row);
  me.inviteCode = code;
  return row;
}

function isCodeTaken(d, code) {
  return (d.distributors || []).some(function (x) { return x.inviteCode === code; });
}

/**
 * 绑定邀请码（一级、永久）
 * @returns {string} 错误码（'' 表示成功）
 */
function bindInvite(d, input) {
  const self = ensureDistributor(d);
  const code = String(input || '').trim().toUpperCase();
  const me = d.user || {};

  if (!code) return '请输入邀请码';
  if (self.inviterUserId) return '已绑定邀请人，不能更改';

  const inviter = (d.distributors || []).filter(function (x) { return x.inviteCode === code; })[0];
  if (!inviter) return '邀请码不存在，请核对';
  if (inviter.userId === self.userId) return '不能填写自己的邀请码';
  if (Number(inviter.status) !== 1) return '该邀请码已停用';
  if (inviter.inviterUserId === self.userId) return '不能绑定自己的下级邀请码';

  self.inviterUserId = inviter.userId;
  self.bindTime = Date.now();
  self.bindSource = 'code';
  me.inviterUserId = inviter.userId;
  me.inviterBindTime = self.bindTime;
  return '';
}

/** 计佣基数：商品金额，不含运费 */
function calcBaseFen(order) {
  const goods = Number(order.totalAmount || 0);
  if (D.INCLUDE_FREIGHT) return goods + Number(order.freightAmount || 0);
  return goods;
}

/**
 * 订单完成 → 计提佣金（冻结 7 天）
 * 幂等：同一订单只生成一次；自购、无邀请人、风控锁定均不计佣。
 */
function createCommissionOnDone(d, order) {
  if (!d.commissionRecords) d.commissionRecords = [];
  const inviterUserId = Number(order.inviterUserId || 0);
  if (!inviterUserId) return null;
  if (inviterUserId === order.userId) return null;

  const dup = d.commissionRecords.filter(function (c) {
    return c.orderNo === order.orderNo && c.commissionType === 1;
  })[0];
  if (dup) return null;

  const inviter = (d.distributors || []).filter(function (x) { return x.userId === inviterUserId; })[0];
  if (inviter && (Number(inviter.status) !== 1 || inviter.isLocked === false)) return null;

  const baseFen = calcBaseFen(order);
  if (baseFen <= 0) return null;

  const amountFen = Math.round(baseFen * D.COMMISSION_RATE);
  if (amountFen <= 0) return null;

  const now = Date.now();
  d.seq.commission = (d.seq.commission || 0) + 1;
  const rec = {
    id: d.seq.commission,
    orderNo: order.orderNo,
    fromUserId: order.userId,
    toUserId: inviterUserId,
    commissionType: 1,
    distLevel: D.LEVEL,
    baseFen: baseFen,
    rate: D.COMMISSION_RATE,
    amountFen: amountFen,
    status: 0, // 冻结中
    freezeUntil: now + D.FREEZE_DAYS * 24 * 3600 * 1000,
    createTime: util.formatTime(now, 'YYYY-MM-DD HH:mm:ss'),
  };
  d.commissionRecords.unshift(rec);
  return rec;
}

/** 退款 → 该单佣金置失效（幂等：已失效的不重复计数） */
function invalidateByOrder(d, orderNo) {
  if (!d.commissionRecords) return 0;
  let n = 0;
  d.commissionRecords.forEach(function (c) {
    if (c.orderNo !== orderNo) return;
    if (c.status === 2 || c.status === 3) return;
    c.status = 3;
    n += 1;
  });
  return n;
}

/** 冻结到期 → 转可提现（只转状态，不打款） */
function sweepFreeze(d) {
  if (!d.commissionRecords) return 0;
  const now = Date.now();
  let n = 0;
  d.commissionRecords.forEach(function (c) {
    if (c.status !== 0) return;
    if (c.freezeUntil && c.freezeUntil <= now) {
      c.status = 1;
      n += 1;
    }
  });
  return n;
}

/** 佣金记录视图 */
function commissionView(c) {
  const st = config.const.COMMISSION_STATUS[c.status] || { text: '' };
  return {
    id: c.id,
    orderNo: c.orderNo,
    type: c.commissionType,
    typeName: config.const.COMMISSION_TYPE_LABEL[c.commissionType] || '佣金',
    baseFen: c.baseFen,
    rate: c.rate,
    amountFen: c.amountFen,
    status: c.status,
    statusText: st.text,
    freezeUntil: c.freezeUntil,
    freezeUntilText: c.freezeUntil ? util.formatTime(c.freezeUntil, 'YYYY-MM-DD HH:mm') : '',
    createTime: c.createTime,
  };
}

/** 我的佣金汇总 */
function summaryOf(d, userId) {
  sweepFreeze(d);
  const list = (d.commissionRecords || []).filter(function (c) { return c.toUserId === userId; });
  const sum = function (arr) { return arr.reduce(function (s, c) { return s + c.amountFen; }, 0); };
  const by = function (st) { return list.filter(function (c) { return c.status === st; }); };
  const frozen = by(0);
  const withdrawable = by(1);
  const settled = by(2);
  const invalid = by(3);
  return {
    totalFen: sum(list),
    frozenFen: sum(frozen),
    frozenCount: frozen.length,
    withdrawableFen: sum(withdrawable),
    settledFen: sum(settled),
    invalidFen: sum(invalid),
    rate: D.COMMISSION_RATE,
    rateText: (D.COMMISSION_RATE * 100).toFixed(0) + '%',
    freezeDays: D.FREEZE_DAYS,
    // 本期只记账，不开放提现
    withdrawEnabled: !!D.WITHDRAW_ENABLED,
    records: list.length,
  };
}

module.exports = {
  genInviteCode: genInviteCode,
  ensureDistributor: ensureDistributor,
  isCodeTaken: isCodeTaken,
  bindInvite: bindInvite,
  calcBaseFen: calcBaseFen,
  createCommissionOnDone: createCommissionOnDone,
  invalidateByOrder: invalidateByOrder,
  sweepFreeze: sweepFreeze,
  commissionView: commissionView,
  summaryOf: summaryOf,
};

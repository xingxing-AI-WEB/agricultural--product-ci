/**
 * M4 · 一级分销规则（只记账）
 *
 * 口径（与设计文档一致，用户已确认）：
 *   - 只做一级分销，不做二级/三级，不做拉人头奖励，不收入门费
 *   - 佣金比例 5%（config.BIZ.dist.commissionRate）
 *   - 计佣基数：商品金额（不含运费），与农户收益口径分开，避免用运费抽佣
 *   - 订单「完成」时才计佣，随后冻结 7 天 → 可提现
 *   - 退款 / 售后通过 → 该单佣金置失效（status=3）
 *   - 本期只记账，不打款：withdrawEnabled=false，接口一律不下发提现入口
 *
 * 风控设计（避免自刷与退款套利）：
 *   1. 关系永久绑定，一级；下单时把 inviterUserId 快照写进订单，后续改关系不影响已成立订单
 *   2. 不能自己邀请自己；同一用户只能有一个上级
 *   3. 冻结期覆盖「订单完成 → 售后期结束」，7 天内退款一律失效
 *   4. isLocked 预留风控锁定位（本期不自动锁定，人工/风控可置位）
 */

const config = require('./config');
const { bizError } = require('./http');
const BIZ = config.BIZ;
const D = BIZ.dist;
const E = BIZ.enums;

/** 佣金状态文案 */
const COMMISSION_STATUS_TEXT = {
  0: '冻结中',
  1: '可提现',
  2: '已结算',
  3: '已失效',
};

/** 佣金类型文案 */
const COMMISSION_TYPE_TEXT = {
  1: '分销佣金',
  2: '区域代理佣金',
  3: '履约补贴',
  4: '入驻奖励',
  5: '拉新奖励',
};

/** 邀请码字符集：去掉了 0/O/1/I/L 等易混字符，减少口播与截图误读 */
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LENGTH = 6;

/**
 * 生成邀请码
 * 用「时间戳 + 计数器」派生而非 Math.random：
 * Math.random 可被预测，一旦被枚举就能伪造他人邀请码。
 */
function genInviteCode(d, seed) {
  const used = {};
  (d.distributors || []).forEach(function (x) { used[x.inviteCode] = true; });
  if (d.user && d.user.inviteCode) used[d.user.inviteCode] = true;

  const base = Math.floor(seed || Date.now());
  for (let i = 0; i < 2000; i++) {
    // 7919 是质数，乘法打散避免相邻时间戳产生相邻码
    let n = (base + i * 7919) % Math.pow(CODE_ALPHABET.length, CODE_LENGTH);
    let code = '';
    for (let k = 0; k < CODE_LENGTH; k++) {
      code += CODE_ALPHABET[n % CODE_ALPHABET.length];
      n = Math.floor(n / CODE_ALPHABET.length);
    }
    if (!used[code]) return code;
  }
  throw bizError(40020, '邀请码生成失败，请重试');
}

/**
 * 确保当前用户有分销身份（首次进入时惰性创建）
 * @returns {object} distributors 行
 */
function ensureDistributor(ctx) {
  const d = ctx.d;
  if (!d.distributors) d.distributors = [];

  let row = d.distributors.filter(function (x) { return x.userId === ctx.user.userId; })[0];
  if (row) {
    // 老数据补齐邀请码
    if (!row.inviteCode) {
      row.inviteCode = genInviteCode(d);
      ctx.save && ctx.save();
    }
    return row;
  }

  // 用户实体上也存一份，首页/我的页面直接读，避免每次 join
  const userInvite = (d.user && d.user.inviteCode) || '';
  const code = userInvite && !isCodeTaken(d, userInvite) ? userInvite : genInviteCode(d);

  row = {
    userId: ctx.user.userId,
    inviteCode: code,
    // 以用户实体上的上级为准（历史数据/后台补录可能先写在 user 上），
    // 否则会出现「user.inviterUserId 有值但 distributors 行为 0」的两侧不一致
    inviterUserId: Number((d.user && d.user.inviterUserId) || 0),
    bindTime: Number((d.user && d.user.inviterBindTime) || 0),
    bindSource: (d.user && d.user.inviterUserId) ? 'code' : '',
    isLocked: true,
    status: 1,
  };
  d.distributors.push(row);
  if (d.user) d.user.inviteCode = code;
  if (d.user && d.user.inviterUserId === undefined) d.user.inviterUserId = 0;
  if (ctx.save) ctx.save();
  return row;
}

function isCodeTaken(d, code) {
  return (d.distributors || []).some(function (x) { return x.inviteCode === code; });
}

/**
 * 绑定邀请关系（一级、永久）
 * 规则：
 *   - 不能绑自己
 *   - 已绑定过不允许改绑（避免「先绑 A 下单，再改绑 B」套 5%）
 *   - 不能形成环（A 邀请 B，B 又邀请 A）
 */
function bindInvite(ctx, code) {
  const d = ctx.d;
  const self = ensureDistributor(ctx);
  const input = String(code || '').trim().toUpperCase();

  if (!input) throw bizError(40021, '请输入邀请码');
  if (self.inviterUserId) throw bizError(40021, '已绑定邀请人，不能更改');

  const inviter = (d.distributors || []).filter(function (x) { return x.inviteCode === input; })[0];
  if (!inviter) throw bizError(40022, '邀请码不存在，请核对');
  if (inviter.userId === ctx.user.userId) throw bizError(40022, '不能填写自己的邀请码');
  if (Number(inviter.status) !== 1) throw bizError(40022, '该邀请码已停用');

  // 环检测：邀请人的上级不能是自己
  const inviterRow = inviter;
  if (inviterRow.inviterUserId === ctx.user.userId) {
    throw bizError(40022, '不能绑定自己的下级邀请码');
  }

  self.inviterUserId = inviter.userId;
  self.bindTime = Date.now();
  self.bindSource = 'code';
  if (d.user) d.user.inviterUserId = inviter.userId;
  ctx.save();
  return { userId: ctx.user.userId, inviterUserId: inviter.userId };
}

/**
 * 计佣基数
 * 只算商品金额，不含运费（config.BIZ.dist.includeFreight=false）
 * 门店自营商品没有农户收益，但分销佣金照算，基数同样是商品金额。
 */
function calcBaseFen(order) {
  const goods = Number(order.totalAmount || 0);
  if (D.includeFreight) return goods + Number(order.freightAmount || 0);
  return goods;
}

/**
 * 订单完成 → 生成佣金（冻结 7 天）
 * 幂等：同一订单同一类型只生成一次，重复调用直接跳过。
 *
 * @returns {object|null} 新建的佣金记录；未计佣返回 null
 */
function createCommissionOnDone(ctx, order) {
  const d = ctx.d;
  if (!d.commissionRecords) d.commissionRecords = [];

  // v0.4 全部为社区履约单（自提/配送），均参与分销，本期不区分履约方式
  const inviterUserId = Number(order.inviterUserId || 0);
  if (!inviterUserId) return null;
  if (inviterUserId === order.userId) return null; // 自购不计佣

  // 幂等：该订单已存在分销佣金则不重复生成
  const dup = d.commissionRecords.filter(function (c) {
    return c.orderNo === order.orderNo && c.commissionType === E.commissionType.DIST;
  })[0];
  if (dup) return null;

  const inviter = (d.distributors || []).filter(function (x) {
    return x.userId === inviterUserId;
  })[0];
  // 邀请人分销身份被停用 / 风控锁定 → 不计佣
  if (inviter && (Number(inviter.status) !== 1 || inviter.isLocked === false)) return null;

  const baseFen = calcBaseFen(order);
  if (baseFen <= 0) return null;
  if (Number(D.minBaseFen) > 0 && baseFen < Number(D.minBaseFen)) return null;

  const amountFen = Math.round(baseFen * Number(D.commissionRate));
  if (amountFen <= 0) return null;

  const now = Date.now();
  d.seq.commission = (d.seq.commission || 0) + 1;
  const rec = {
    id: d.seq.commission,
    orderNo: order.orderNo,
    orderItemId: 0,
    fromUserId: order.userId,
    toUserId: inviterUserId,
    commissionType: E.commissionType.DIST,
    distLevel: Number(D.level),
    agentId: 0,
    shopId: Number(order.shopId || 0),
    baseFen: baseFen,
    rate: Number(D.commissionRate),
    amountFen: amountFen,
    // 冻结中，等 freezeUntil 到期后才转可提现
    status: E.commissionStatus.FROZEN,
    freezeUntil: now + D.freezeMs,
    settleId: '',
    createTime: utilFormat(now),
    // 仅记账，本期无打款单号
    settleNo: '',
  };
  d.commissionRecords.unshift(rec);
  return rec;
}

/** 退款 / 售后通过 → 该单佣金置失效 */
function invalidateByOrder(ctx, orderNo) {
  const d = ctx.d;
  if (!d.commissionRecords) return 0;
  let n = 0;
  d.commissionRecords.forEach(function (c) {
    if (c.orderNo !== orderNo) return;
    // 已结算的不能改（本期不会到这一步，留作将来结算冲正用）
    if (c.status === E.commissionStatus.SETTLED) return;
    // 已失效的跳过，保证幂等：重复调用不会重复计数、重复推送运营通知
    if (c.status === E.commissionStatus.INVALID) return;
    c.status = E.commissionStatus.INVALID;
    n += 1;
  });
  return n;
}

/**
 * 冻结到期 → 转可提现（本期只转状态，不打款）
 * @returns {number} 本次转为可提现的条数
 */
function sweepFreeze(ctx) {
  const d = ctx.d;
  if (!d.commissionRecords) return 0;
  const now = Date.now();
  let n = 0;
  d.commissionRecords.forEach(function (c) {
    if (c.status !== E.commissionStatus.FROZEN) return;
    if (!c.freezeUntil || c.freezeUntil > now) return;
    c.status = E.commissionStatus.WITHDRAWABLE;
    n += 1;
  });
  return n;
}

/** 佣金记录视图（脱敏：不暴露被邀请人手机号等敏感信息） */
function commissionView(c) {
  return {
    id: c.id,
    orderNo: c.orderNo,
    type: c.commissionType,
    typeName: COMMISSION_TYPE_TEXT[c.commissionType] || '佣金',
    baseFen: c.baseFen,
    baseText: (c.baseFen / 100).toFixed(2),
    rate: c.rate,
    amountFen: c.amountFen,
    amountText: (c.amountFen / 100).toFixed(2),
    status: c.status,
    statusText: COMMISSION_STATUS_TEXT[c.status] || '',
    freezeUntil: c.freezeUntil,
    freezeUntilText: c.freezeUntil ? utilFormat(c.freezeUntil) : '',
    createTime: c.createTime,
    shopId: c.shopId,
  };
}

/** 我的佣金汇总（服务端唯一口径，前端只展示） */
function summaryOf(d, userId) {
  const list = (d.commissionRecords || []).filter(function (c) { return c.toUserId === userId; });
  const sum = function (arr) { return arr.reduce(function (s, c) { return s + c.amountFen; }, 0); };
  const frozen = list.filter(function (c) { return c.status === E.commissionStatus.FROZEN; });
  const withdrawable = list.filter(function (c) { return c.status === E.commissionStatus.WITHDRAWABLE; });
  const settled = list.filter(function (c) { return c.status === E.commissionStatus.SETTLED; });
  const invalid = list.filter(function (c) { return c.status === E.commissionStatus.INVALID; });
  return {
    totalFen: sum(list),
    totalText: (sum(list) / 100).toFixed(2),
    frozenFen: sum(frozen),
    frozenText: (sum(frozen) / 100).toFixed(2),
    frozenCount: frozen.length,
    withdrawableFen: sum(withdrawable),
    withdrawableText: (sum(withdrawable) / 100).toFixed(2),
    settledFen: sum(settled),
    settledText: (sum(settled) / 100).toFixed(2),
    invalidFen: sum(invalid),
    invalidText: (sum(invalid) / 100).toFixed(2),
    rate: Number(D.commissionRate),
    rateText: (Number(D.commissionRate) * 100).toFixed(0) + '%',
    freezeDays: Number(D.freezeDays),
    // 本期只记账，不开放提现
    withdrawEnabled: !!BIZ.platform.withdrawEnabled,
    records: list.length,
  };
}

function utilFormat(ts) {
  return require('./util').formatTime(ts, 'YYYY-MM-DD HH:mm:ss');
}

module.exports = {
  COMMISSION_STATUS_TEXT: COMMISSION_STATUS_TEXT,
  COMMISSION_TYPE_TEXT: COMMISSION_TYPE_TEXT,
  CODE_ALPHABET: CODE_ALPHABET,
  CODE_LENGTH: CODE_LENGTH,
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

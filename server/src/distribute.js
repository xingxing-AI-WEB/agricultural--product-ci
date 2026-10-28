/**
 * M4 · 一级分销规则（只记账，转爱心值）
 *
 * 口径（与设计文档一致，用户已确认）：
 *   - 只做一级分销，不做二级/三级，不做拉人头奖励，不收入门费
 *   - 佣金比例没有硬编码：一律读结算配置层（三科目 + 佣金池，三层就近生效）
 *   - 计佣基数：商品金额（不含运费），与农户收益口径分开，避免用运费抽佣
 *   - 订单「完成」时才计佣，随后冻结 T+N 天 → 解冻转爱心值（单轨，不发现金）
 *   - 退款 / 售后通过 → 该单佣金置失效（status=3）
 *   - 本期只记账，不打款：withdrawEnabled=false，接口一律不下发任何现金出款入口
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

/** 佣金状态文案（C 端可见：单轨下 status=1 表示「已解冻」，即已折算爱心值，不是可出款） */
const COMMISSION_STATUS_TEXT = {
  0: '冻结中',
  1: '已解冻',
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

/**
 * C 端回馈类型文案（原型红线：卖货人端不出现「佣金」）
 * 运营端台账仍用 COMMISSION_TYPE_TEXT，两套分开，互不影响。
 */
const COMMISSION_TYPE_TEXT_MP = {
  1: '卖货回馈',
  2: '区域回馈',
  3: '履约补贴',
  4: '入驻奖励',
  5: '邀请奖励',
};

/** 佣金池份额角色（单轨口径）
 *   self   —— 直接推广员自己的份额（无上级时拿全额）
 *   upline —— 直属上级的推荐奖励（只此一层）
 * 两者都只是「爱心值计算基数 + 冻结期控制」，不发现金。
 */
const SHARE_ROLE_TEXT = { self: '推广份额', upline: '推荐奖励' };

/** 邀请码字符集：去掉了 0/O/1/I/L 等易混字符，减少口播与截图误读 */
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LENGTH = 6;

/**
 * 生成邀请码
 * 用「时间戳 + 计数器」派生而非 Math.random：
 * Math.random 可被预测，一旦被枚举就能伪造他人邀请码。
 */
function genInviteCode(d, seed, excludeCode) {
  const used = {};
  (d.distributors || []).forEach(function (x) { used[x.inviteCode] = true; });
  if (excludeCode) used[excludeCode] = true;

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
      row.inviteCode = genInviteCode(d, 0, ctx.user.inviteCode);
      ctx.save && ctx.save();
    }
    return row;
  }

  // 用户实体上也存一份，首页/我的页面直接读，避免每次 join
  const userInvite = ctx.user.inviteCode || '';
  const code = userInvite && !isCodeTaken(d, userInvite) ? userInvite : genInviteCode(d, 0, userInvite);

  row = {
    userId: ctx.user.userId,
    inviteCode: code,
    // 以用户实体上的上级为准（历史数据/后台补录可能先写在 user 上），
    // 否则会出现「user.inviterUserId 有值但 distributors 行为 0」的两侧不一致
    inviterUserId: Number(ctx.user.inviterUserId) || 0,
    bindTime: Number(ctx.user.inviterBindTime) || 0,
    bindSource: Number(ctx.user.inviterUserId) ? 'code' : '',
    isLocked: true,
    status: 1,
  };
  d.distributors.push(row);
  ctx.user.inviteCode = code;
  if (ctx.user.inviterUserId === undefined) ctx.user.inviterUserId = 0;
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
  // user 实体同步存一份（首页/我的页直读）；bindTime 此前从未落过 user 上，一并补齐
  ctx.user.inviterUserId = inviter.userId;
  ctx.user.inviterBindTime = Date.now();
  ctx.save();
  return { userId: ctx.user.userId, inviterUserId: inviter.userId };
}

function distOf(d, userId) {
  const id = Number(userId || 0);
  if (!id) return null;
  return (d.distributors || []).filter(function (x) { return Number(x.userId) === id; })[0] || null;
}

function isValidDist(row) {
  return !!row && Number(row.status) === 1 && row.isLocked !== false;
}

/** 同一订单同一受益人的分销佣金是否已记账（幂等键含受益人与角色） */
function hasCommission(d, orderNo, toUserId, shareRole) {
  return (d.commissionRecords || []).some(function (c) {
    return c.orderNo === orderNo &&
      c.commissionType === E.commissionType.DIST &&
      Number(c.toUserId) === Number(toUserId) &&
      String(c.shareRole || '') === String(shareRole || '');
  });
}

function pushCommission(d, fields, now, freezeUntil) {
  d.seq.commission = (d.seq.commission || 0) + 1;
  const rec = {
    id: d.seq.commission,
    orderNo: fields.orderNo,
    orderItemId: 0,
    fromUserId: fields.fromUserId,
    toUserId: fields.toUserId,
    commissionType: E.commissionType.DIST,
    distLevel: Number(D.level),
    shareRole: fields.shareRole || '',
    agentId: 0,
    shopId: fields.shopId || 0,
    baseFen: fields.baseFen,
    rate: fields.rate,
    amountFen: fields.amountFen,
    // 冻结中，等 freezeUntil 到期后才转「已解冻」（单轨：解冻即折算爱心值，T5）
    status: E.commissionStatus.FROZEN,
    freezeUntil: freezeUntil,
    settleId: '',
    createTime: utilFormat(now),
    // 单轨口径：不发现金，settleNo 永远为空（唯一现金出口是爱心值换零钱）
    settleNo: '',
  };
  d.commissionRecords.unshift(rec);
  return rec;
}

/**
 * 单行佣金池拆分（纯整数运算，唯一取整口径）
 *
 * 两个比例互补（`selfShareRateBp + referrerRateBp === 10000`），两边都正算，
 * 再把取整残差补给本人 —— 这样 selfShareRateBp 真的参与计算，同时保证
 * `self + up === pool`，永远不会多出或漏掉一分钱。
 * 若只靠「池 − 上级」倒算，本人份额比填什么都不影响结果，配置就成了摆设。
 *
 * @param {number} poolFen 行佣金池
 * @param {number} rBp 推荐奖励比（万分比）
 * @param {number} sBp 本人份额比（万分比）
 * @param {boolean} hasUpline 是否存在有效上级；没有时整池归本人
 * @returns {{self:number, up:number}}
 */
function splitPoolFen(poolFen, rBp, sBp, hasUpline) {
  const pool = Number(poolFen) || 0;
  if (!(pool > 0)) return { self: 0, up: 0 };
  if (!hasUpline) return { self: pool, up: 0 };
  const up = Math.round(pool * (Number(rBp) || 0) / 10000);
  const selfPart = Math.round(pool * (Number(sBp) || 0) / 10000);
  return { self: selfPart + (pool - up - selfPart), up: up };
}

/**
 * 佣金池在「直接推广员 / 直属上级」之间的拆分口径（纯函数，不写库）
 *
 * 两个比例互补（合计 100%，2026-10-27 客户拍板）：
 *   `selfShareRateBp` = 本人份额，`referrerRateBp` = 上级推荐奖励。
 *   快照缺某一列时按互补推出来，不会拿「池 − 上级」反算本人份额。
 *
 * 抽出来的原因：真实记账（createPoolSplit）和「支付成功 · 助农凭证」的预计金额
 * 必须用同一套算法。两处各写一遍，早晚会出现「凭证说 32 爱心值、到账 30」的对不上账。
 *
 * @returns {{selfFen:number, upFen:number, selfToUserId:number, upToUserId:number, hasUpline:boolean}}
 */
function splitOf(d, order, snap) {
  const out = { selfFen: 0, upFen: 0, selfToUserId: 0, upToUserId: 0, hasUpline: false };
  const poolFen = Number(snap && snap.poolFen);
  if (!(poolFen > 0)) return out;

  const inviterUserId = Number(order.inviterUserId || 0);
  if (!inviterUserId || inviterUserId === Number(order.userId)) return out; // 自购不计佣
  const inviter = distOf(d, inviterUserId);
  if (!isValidDist(inviter)) return out;

  const upId = Number(inviter.inviterUserId || 0);
  const upline = (upId && upId !== inviterUserId && upId !== Number(order.userId)) ? distOf(d, upId) : null;
  const hasUpline = isValidDist(upline);

  let selfFen = 0;
  let upFen = 0;
  let anyLine = false;
  (snap.lines || []).forEach(function (l) {
    const pool = Number(l.poolFen || 0);
    if (!pool) return;
    anyLine = true;
    const rBp = l.referrerRateBp === null || l.referrerRateBp === undefined
      ? Number(D.referrerRateBp) : Number(l.referrerRateBp);
    // 本人份额与推荐奖励比互补（合计 100%），老快照没落这一列时按 100% − 推荐奖励比 推出来
    const sBp = l.selfShareRateBp === null || l.selfShareRateBp === undefined
      ? 10000 - rBp : Number(l.selfShareRateBp);
    const row = splitPoolFen(pool, rBp, sBp, hasUpline);
    selfFen += row.self;
    upFen += row.up;
  });

  // 老快照可能只有整单 poolFen、没有行级金额：退回整单口径
  if (!anyLine) {
    const rBp = Number(D.referrerRateBp);
    const row = splitPoolFen(poolFen, rBp, 10000 - rBp, hasUpline);
    selfFen = row.self;
    upFen = row.up;
  }

  out.selfFen = selfFen;
  out.upFen = upFen;
  out.hasUpline = hasUpline;
  out.selfToUserId = inviterUserId;
  out.upToUserId = hasUpline ? upId : 0;
  return out;
}

/**
 * 订单完成 → 按结算快照的佣金池份额记账（唯一计佣口径）
 *
 *   P（直接推广员）有有效直属上级 U → P 按本人份额、U 按推荐奖励比，两边正算
 *   P 无上级 / 上级失效           → P 记佣金池全额（钱不会凭空消失）
 *
 * 拆分比例读快照（成交时点口径），不读当前配置。两个比例**互补，合计 100%**
 * （2026-10-27 客户拍板，保存时由 settlementConfig.validate 强制）：
 *   上级份额 = round(行池 × 推荐奖励比)
 *   本人份额 = round(行池 × 本人份额比) + 逐行取整残差
 * 两边都正算而不是「池 − 上级」倒算，selfShareRateBp 才真的参与计算；
 * 残差补给本人（通常 0 或 ±1 分），保证两条记录合计恒等于佣金池，不多不少一分钱。
 *
 * 快照已配置但佣金池没配（poolFen 为空）→ 不计佣，返回 null。
 *
 * @param {number} [baseTime] 冻结期起算点（默认当前时间）；补算补记时传确认收货时间，
 *                            避免「配置晚上线 → 爱心值凭空多冻 T+N 天」
 * @returns {Array|null} 本次新建的佣金记录
 */
function createPoolSplit(ctx, order, snap, baseTime) {
  const d = ctx.d;
  const poolFen = Number(snap && snap.poolFen);
  if (!(poolFen > 0)) return null;

  const inviterUserId = Number(order.inviterUserId || 0);
  if (!inviterUserId || inviterUserId === Number(order.userId)) return null; // 自购不计佣
  const inviter = distOf(d, inviterUserId);
  if (!isValidDist(inviter)) return null;

  const sp = splitOf(d, order, snap);
  const selfFen = sp.selfFen;
  const upFen = sp.upFen;
  const hasUpline = sp.hasUpline;
  const upId = sp.upToUserId;

  if (selfFen <= 0 && upFen <= 0) return null;

  const now = Date.now();
  const days = snap.settleDays === null || snap.settleDays === undefined
    ? Number(D.freezeDays) : Number(snap.settleDays);
  const start = Number(baseTime || 0) || now;
  const freezeUntil = start + days * 24 * 3600 * 1000;
  const created = [];

  if (selfFen > 0 && !hasCommission(d, order.orderNo, inviterUserId, 'self')) {
    created.push(pushCommission(d, {
      orderNo: order.orderNo,
      fromUserId: order.userId,
      toUserId: inviterUserId,
      shareRole: 'self',
      shopId: order.shopId,
      baseFen: poolFen,
      rate: Math.round(selfFen / poolFen * 10000) / 10000,
      amountFen: selfFen,
    }, now, freezeUntil));
  }
  if (upFen > 0 && hasUpline && !hasCommission(d, order.orderNo, upId, 'upline')) {
    created.push(pushCommission(d, {
      orderNo: order.orderNo,
      fromUserId: order.userId,
      toUserId: upId,
      shareRole: 'upline',
      shopId: order.shopId,
      baseFen: poolFen,
      rate: Math.round(upFen / poolFen * 10000) / 10000,
      amountFen: upFen,
    }, now, freezeUntil));
  }
  return created.length ? created : null;
}

/**
 * 订单完成 → 计提佣金（唯一入口，T7 已删过渡期 5% 旧口径）
 *
 * 口径派发：
 *   快照已配置 → 按佣金池拆分记账（单轨：只作爱心值基数 + 冻结控制）
 *   快照挂起   → 不记账，等配置补齐后由分账引擎在补算成功时补记
 *   无快照 / 已回冲 → 不记账
 *
 * 为什么「挂起不记账」而不是兜一个默认比例：
 *   兜底比例会让账上多出一笔事后无法解释的佣金；补算路径
 *   （settlementEngine.runDue → recalc → createPoolSplit）能用成交时点口径补记，
 *   且冻结期从确认收货起算，不会因为配置晚上线而二次冻结。
 *
 * @returns {Array|null} 新建的佣金记录；不满足计佣条件返回 null
 */
function createCommissionOnDone(ctx, order, baseTime) {
  const snap = require('./settlementSnapshot').find(ctx.d, order.orderNo);
  if (!snap) return null;
  const S = require('./settlementSnapshot').STATUS;
  if (snap.status !== S.CONFIGURED && snap.status !== S.SETTLED) return null;
  return createPoolSplit(ctx, order, snap, baseTime);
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
 * 冻结到期 → 转「已解冻」（单轨：解冻即折算爱心值，全程不发现金）
 * @returns {number} 本次转为已解冻的条数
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
    shareRole: c.shareRole || '',
    shareRoleText: SHARE_ROLE_TEXT[c.shareRole] || '',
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

/** C 端视图：类型名换成爱心值口径，并补一份爱心值金额（前端不再自己换算） */
function commissionViewMp(d, c) {
  const lv = require('./loveValue');
  const v = commissionView(c);
  v.typeName = COMMISSION_TYPE_TEXT_MP[c.commissionType] || '回馈';
  // 汇率读成交时快照，不用当前配置 —— 否则事后改汇率会把老订单的爱心值算歪
  v.amountLove = lv.loveOfFen(c.amountFen, lv.loveRateOf(d, c.orderNo));
  return v;
}

/**
 * 当前生效的推广员科目比例（万分比，L1 全局口径）
 *
 * T7 起不再有 dist.commissionRate 这个硬编码常量：对外展示与费率校验
 * 一律读结算配置层；未配置返回 null，由调用方显示「未配置」而不是兜默认值。
 */
function promoterRateBpOf(d) {
  const bp = require('./settlementConfig').effective(d, {}).config.promoterRateBp;
  if (bp === null || bp === undefined) return null;
  const n = Number(bp);
  return isFinite(n) ? n : null;
}

/** 比例文案：万分比 → '20%' / '12.5%'；未配置返回 '未配置' */
function promoterRateText(d) {
  const bp = promoterRateBpOf(d);
  if (bp === null) return '未配置';
  return (bp / 100).toFixed(2).replace(/\.?0+$/, '') + '%';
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
    // 比例不再来自硬编码常量：读结算配置层，未配置时 rate=null / rateText='未配置'
    rate: promoterRateBpOf(d) === null ? null : promoterRateBpOf(d) / 10000,
    rateText: promoterRateText(d),
    freezeDays: Number(D.freezeDays),
    // 单轨：佣金份额不发现金，恒 false；页面据此不渲染任何出款入口
    // （字段名保持 withdrawEnabled 仅为兼容运营端既有契约，语义是「是否允许现金出款」）
    withdrawEnabled: !!BIZ.platform.withdrawEnabled,
    records: list.length,
  };
}

function utilFormat(ts) {
  return require('./util').formatTime(ts, 'YYYY-MM-DD HH:mm:ss');
}

/**
 * 「去分享」选品：在售商品 + 成交约可得爱心值
 *
 * 估算口径与记账完全一致（同一个 splitOf 思路）：行实付 × 佣金池比例（三层就近生效），
 * 若我本人有推荐人，再扣掉推荐人那一份，最后按汇率折成爱心值。
 *
 * 比例没配置时返回 love = null —— 页面显示「比例待配置」，不猜一个好看的数：
 * 一个猜出来的「约赚 320」在配置落地后变成 180，比不显示更伤信任。
 */
function shareGoodsOf(d, self, limit) {
  const sc = require('./settlementConfig');
  const lv = require('./loveValue');
  const rules = require('./rules');
  const inviterUserId = Number((self && self.inviterUserId) || 0);
  const cap = Number(limit) > 0 ? Number(limit) : 4;
  const out = [];

  const list = (d.goods || []).filter(function (g) {
    // 售罄即停止分发（与列表/详情/下单三处同源判定），不给分享入口
    return Number(g.status) === 1 && !rules.isSoldOut(d, g.goodsId);
  }).sort(function (a, b) {
    return Number(b.soldCount || 0) - Number(a.soldCount || 0);
  });

  for (let i = 0; i < list.length && out.length < cap; i++) {
    const g = list[i];
    const sku = (g.skus || [])[0] || null;
    const priceFen = Number((sku && sku.price) || g.price || 0);
    const eff = sc.effective(d, {
      categoryKey: g.categoryKey,
      skuId: sku ? sku.skuId : null,
    });
    const poolBp = Number(eff.config.commissionPoolRateBp);
    const refBp = Number(eff.config.referrerRateBp) || 0;
    const loveRate = Number(eff.config.loveRate) || 0;

    let love = null;
    if (priceFen > 0 && poolBp > 0 && loveRate > 0) {
      const poolFen = Math.round(priceFen * poolBp / 10000);
      // 与真实记账同一套拆分（splitPoolFen）：本人份额按 selfShareRateBp 正算、残差归本人。
      // 这里若写「池 − 上级」也能凑出同样的数字，但两套算法并存迟早会走岔
      const selfBpNum = Number(eff.config.selfShareRateBp);
      const myBp = Number.isFinite(selfBpNum) ? selfBpNum : 10000 - refBp;
      const row = splitPoolFen(poolFen, refBp, myBp, !!inviterUserId);
      love = lv.loveOfFen(row.self, loveRate);
    }

    out.push({
      goodsId: g.goodsId,
      name: g.name,
      mainImage: g.mainImage,
      farmerName: g.farmerName || '',
      priceFen: priceFen,
      priceText: (priceFen / 100).toFixed(2),
      love: love,
      loveText: love === null ? '' : String(love),
      // 让我知道这个估算是在什么比例下调出来的
      poolRateText: poolBp > 0 ? (poolBp / 100).toFixed(2).replace(/\.?0+$/, '') + '%' : '',
    });
  }
  return out;
}

module.exports = {
  COMMISSION_STATUS_TEXT: COMMISSION_STATUS_TEXT,
  COMMISSION_TYPE_TEXT: COMMISSION_TYPE_TEXT,
  SHARE_ROLE_TEXT: SHARE_ROLE_TEXT,
  CODE_ALPHABET: CODE_ALPHABET,
  CODE_LENGTH: CODE_LENGTH,
  genInviteCode: genInviteCode,
  ensureDistributor: ensureDistributor,
  isCodeTaken: isCodeTaken,
  bindInvite: bindInvite,
  distOf: distOf,
  splitOf: splitOf,
  // 单行拆分（纯函数）：真实记账 / 助农凭证 / 小摊预计爱心值三处共用同一取整口径
  splitPoolFen: splitPoolFen,
  createPoolSplit: createPoolSplit,
  createCommissionOnDone: createCommissionOnDone,
  promoterRateBpOf: promoterRateBpOf,
  promoterRateText: promoterRateText,
  invalidateByOrder: invalidateByOrder,
  sweepFreeze: sweepFreeze,
  commissionView: commissionView,
  summaryOf: summaryOf,
  shareGoodsOf: shareGoodsOf,
};

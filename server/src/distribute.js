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
  // 2 区域代理佣金已下线：历史数据在查询层硬过滤，不再展示
  3: '发货补贴',
  4: '入驻奖励',
  5: '拉新奖励',
};

/**
 * C 端回馈类型文案（原型红线：卖货人端不出现「佣金」）
 * 运营端台账仍用 COMMISSION_TYPE_TEXT，两套分开，互不影响。
 */
const COMMISSION_TYPE_TEXT_MP = {
  1: '卖货回馈',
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

  /*
   * 业务定稿（方案 B）：佣金池只在「出单人（直接推广员）」和
   * 「出单人的直接邀请人」之间拆。
   *
   * 只取一层：直接邀请人的邀请人（A）不再参与。
   * 这里严禁改成 while (parentId) 向上递归 —— 一旦多查一层就是二级分佣。
   * 现有 A→B→C→D 测试已断言：D 成交时 C 记 self、B 记 upline、A 无记录。
   */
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
  /*
   * 只有真正完成的订单才计佣。
   *
   * 分账引擎每轮扫描会对所有「已配置」快照调用本函数；若这里不校验订单状态，
   * 未支付、待发货、已取消的订单都会在第一次扫描时生成佣金，
   * 冻结期满后还会被 loveValue 折算成爱心值 —— 等于下单不付款就能刷爱心值。
   */
  if (!order || Number(order.status) !== E.orderStatus.DONE) return null;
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
    /*
     * 已结算也要冲回：历史 status=2 的佣金如果退款时不置失效，
     * 对应爱心值会永久留在用户账上。标记 reversalRequired 供离线对账找出来。
     */
    if (c.status === E.commissionStatus.SETTLED) {
      c.status = E.commissionStatus.INVALID;
      c.reversalRequired = true;
      n += 1;
      return;
    }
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
    // 与 sweep.js / loveValue.runDue 同口径：只推进一级佣金且订单已完成、快照未回冲
    if (Number(c.commissionType) !== E.commissionType.DIST) return;
    const order = (d.orders || []).filter(function (o) {
      return String(o.orderNo) === String(c.orderNo);
    })[0];
    if (!order || Number(order.status) !== E.orderStatus.DONE) return;
    const snap = (d.settlementSnapshots || []).filter(function (s) {
      return String(s.orderNo) === String(c.orderNo);
    })[0];
    if (snap && Number(snap.status) === 3) return;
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
  /*
   * C 端文案按份额角色区分：
   *   self   = 直接推广员（出单人）自己拿的，叫「卖货回馈」；
   *   upline = 直接推广员的邀请人拿的，叫「推荐奖励」。
   * 两者都是同一条佣金池里的钱，但对用户是两种不同的收益来源。
   */
  v.typeName = c.shareRole === 'upline'
    ? '推荐奖励'
    : (COMMISSION_TYPE_TEXT_MP[c.commissionType] || '回馈');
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
  const list = (d.commissionRecords || []).filter(function (c) {
    // 一级分销口径：历史代理佣金（type=2）不进入用户侧汇总
    return c.toUserId === userId && Number(c.commissionType) === E.commissionType.DIST;
  });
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

/** 分享口径单价（分）：与下单同源，取首个 SKU 的价，没有 SKU 才回落到 goods.price */
function sharePriceFenOf(g) {
  const sku = (g.skus || [])[0] || null;
  return Number((sku && sku.price) || g.price || 0);
}

/**
 * 单件商品的「预计回馈」估算（纯计算，列表 / 货架 / 未来详情页三处共用）
 *
 * 估算口径与记账完全一致（同一个 splitOf 思路）：行实付 × 佣金池比例（三层就近生效），
 * 若我本人有推荐人，再扣掉推荐人那一份，最后按汇率折成爱心值。
 *
 * 比例没配置时返回 love = null —— 页面显示「比例待配置」，不猜一个好看的数：
 * 一个猜出来的「约赚 320」在配置落地后变成 180，比不显示更伤信任。
 */
function estimateShareLove(d, self, g) {
  const sc = require('./settlementConfig');
  const lv = require('./loveValue');
  const inviterUserId = Number((self && self.inviterUserId) || 0);
  const sku = (g.skus || [])[0] || null;
  const priceFen = sharePriceFenOf(g);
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
  return { priceFen: priceFen, love: love, poolBp: poolBp };
}

/**
 * 安全版卡片视图：单件商品的数据异常不能把整页货架打成 500。
 * 生产数据里一条脏商品（缺 SKU、异常配置等）就足以让「我的小摊」只剩顶部 4 个精选，
 * 这里跳过坏行并留日志，其余商品照常展示。
 */
function safeShareGoodsView(d, self, g, soldMap) {
  try {
    return shareGoodsView(d, self, g, soldMap);
  } catch (e) {
    console.error('[distribute] 选品卡片计算失败，已跳过 goodsId=' +
      (g && g.goodsId) + '：' + (e && e.message));
    return null;
  }
}

/** 回馈估算异常日志限流：一页 20 件，不能每件都刷一条 error */
let estimateWarnedAt = 0;

/** 选品卡片视图：精选与货架共用同一套字段，避免两处各长一样 */
function shareGoodsView(d, self, g, soldMap) {
  /*
   * 回馈估算依赖结算配置。生产上一条异常配置可能让单件商品估算抛错；
   * 之前 safeShareGoodsView 会把整件商品跳过，结果「去分享」全部为空。
   * 这里降级为「配置后可见」，商品本身仍然要展示出来。
   */
  let est;
  try {
    est = estimateShareLove(d, self, g);
  } catch (e) {
    if (Date.now() - estimateWarnedAt > 60000) {
      estimateWarnedAt = Date.now();
      console.error('[distribute] 回馈估算失败，按“配置后可见”展示 goodsId=' +
        (g && g.goodsId) + '：' + (e && e.message));
    }
    est = { priceFen: sharePriceFenOf(g), love: null, poolBp: 0 };
  }
  let soldCount = 0;
  try {
    const map = soldMap || require('./rules').monthSoldMap(d);
    soldCount = Number(map[String(g.goodsId)] || 0);
  } catch (e) {
    soldCount = 0;
  }
  return {
    goodsId: g.goodsId,
    name: g.name,
    mainImage: g.mainImage,
    farmerId: Number(g.farmerId || 0),
    farmerName: g.farmerName || '',
    categoryKey: g.categoryKey || '',
    soldCount: soldCount,
    priceFen: est.priceFen,
    priceText: (est.priceFen / 100).toFixed(2),
    love: est.love,
    loveText: est.love === null ? '' : String(est.love),
    // 让我知道这个估算是在什么比例下调出来的
    poolRateText: est.poolBp > 0 ? (est.poolBp / 100).toFixed(2).replace(/\.?0+$/, '') + '%' : '',
  };
}

/** 小摊「去分享」精选：卖得最好的 N 件（全量入口是下面的选品货架） */
function shareGoodsOf(d, self, limit) {
  const rules = require('./rules');
  const cap = Number(limit) > 0 ? Number(limit) : 4;
  const soldMap = rules.monthSoldMap(d);
  return (d.goods || [])
    .filter(function (g) { return Number(g.status) === 1 && !rules.isSoldOut(d, g.goodsId); })
    .sort(function (a, b) {
      return Number(soldMap[String(b.goodsId)] || 0) - Number(soldMap[String(a.goodsId)] || 0);
    })
    .slice(0, cap)
    .map(function (g) { return safeShareGoodsView(d, self, g, soldMap); })
    .filter(Boolean);
}

/**
 * 选品货架（分页 + 组合筛选）
 *
 * 为什么不是「一次返回全部」：商品上千件时前端罗列等于让用户盲滑 250 屏。
 * 服务端只做「收窄 + 排序」，前端每次拿 20 条结果页。
 *
 * 契约：
 *   keyword               商品名 / 农户名模糊匹配
 *   farmerId              只看某位农户的货（本平台的主要选品维度）
 *   categoryKey           分类
 *   priceMin / priceMax   价格区间（元；0 或空 = 不限）
 *   sort                  love_desc(默认) | sales | price_asc | price_desc | new
 *   pageNum / pageSize    页号 / 每页条数（1~50，默认 20）
 *
 * 成本：每件算一次回馈估算（配置层内存查表），单页排序 O(n log n)；
 * 1000 件量级在 10ms 级，真到 1 万件再上预计算，别提前优化。
 */
function shareGoodsPage(d, self, q) {
  const rules = require('./rules');
  const query = q || {};
  const pageNum = Math.max(1, Number(query.pageNum) || 1);
  const pageSize = Math.min(50, Math.max(1, Number(query.pageSize) || 20));
  const kw = String(query.keyword || '').trim().toLowerCase();
  const farmerId = Number(query.farmerId || 0);
  const categoryKey = String(query.categoryKey || '');
  const priceMin = Number(query.priceMin) > 0 ? Math.round(Number(query.priceMin) * 100) : 0;
  const priceMax = Number(query.priceMax) > 0 ? Math.round(Number(query.priceMax) * 100) : 0;
  const SORTS = ['love_desc', 'sales', 'price_asc', 'price_desc', 'new'];
  const sort = SORTS.indexOf(String(query.sort || '')) > -1 ? String(query.sort) : 'love_desc';

  // 底池：在售且未售罄（售罄不给分享入口，与列表/详情/下单三处同源）
  const onSale = (d.goods || []).filter(function (g) {
    return Number(g.status) === 1 && !rules.isSoldOut(d, g.goodsId);
  });

  /*
   * 2026-11-26（修复①结构性不一致）：
   * 原来「分面件数」按 raw onSale 算，而「列表」经 safeShareGoodsView 跳过坏商品后
   * 可能变少 —— 于是农户 chip 显示「1件」，点进去却是空列表且无提示。
   * 现在把「能生成有效卡片的商品」作为唯一口径：先对底池逐件生成视图
   * （坏商品在这里被剔除），分面与筛选后的列表都基于这份 safePool，
   * 保证「显示 N 件」与「点进去有 N 件」永远一致。
   *
   * 单件商品异常只跳过该件，不把整页货架打成 500（见 safeShareGoodsView）。
   */
  const soldMap = rules.monthSoldMap(d);
  const safePool = onSale.map(function (g) {
    const view = safeShareGoodsView(d, self, g, soldMap);
    return view ? { goods: g, view: view } : null;
  }).filter(Boolean);

  /*
   * 2026-12-14（问题5 修复）：分面件数必须与「列表在同样的筛选条件下」一致。
   *
   * 原来的实现：farmerCount / catCount 都按 **未叠加任何筛选** 的 safePool 算。
   * 这样虽然保住了「农户条不会被自己选中的那个农户收窄」（这是对的），
   * 但代价是：用户一旦同时带分类/关键词/价格条件，chip 显示「4 件」、
   * 列表却是 0 件 —— 截图反馈的「选中星云卖瓜显示 1 件，下面却说没有匹配商品」。
   *
   * 正确口径（两全）：
   *   · 农户分面：按「除 farmerId 以外的其他筛选」算 —— 保留所有农户可选，
   *     但每人的件数反映「当前分类/关键词/价格下他还有几件」。
   *   · 分类分面：按「除 categoryKey 以外的其他筛选」算 —— 同理。
   * 这样点了 chip 之后，列表件数 == chip 件数。
   */
  function matchesFacet(e, opts) {
    const g = e.goods;
    if (opts.skipFarmer !== true && farmerId && Number(g.farmerId) !== farmerId) return false;
    if (opts.skipCategory !== true && categoryKey && String(g.categoryKey || '') !== categoryKey) return false;
    if (kw) {
      const hay = (String(g.name || '') + ' ' + String(g.farmerName || '')).toLowerCase();
      if (hay.indexOf(kw) === -1) return false;
    }
    if (priceMin || priceMax) {
      const p = e.view.priceFen;
      if (priceMin && p < priceMin) return false;
      if (priceMax && p > priceMax) return false;
    }
    return true;
  }

  const farmerCount = {};
  const catCount = {};
  safePool.forEach(function (entry) {
    const g = entry.goods;
    const fid = Number(g.farmerId || 0);
    // 农户分面：不要求 farmerId 命中（否则只剩当前选中的那一个），但其他筛选要生效
    if (matchesFacet(entry, { skipFarmer: true })) {
      farmerCount[fid] = (farmerCount[fid] || 0) + 1;
    }
    // 分类分面：不要求 categoryKey 命中，其他筛选生效
    if (matchesFacet(entry, { skipCategory: true })) {
      const ck = g.categoryKey || '';
      catCount[ck] = (catCount[ck] || 0) + 1;
    }
  });

  // 列表：所有筛选全生效（与用户看到的 chip 件数同源）
  const list = safePool.filter(function (e) { return matchesFacet(e, {}); });

  const items = list.map(function (e) { return e.view; });

  if (sort === 'sales') items.sort(function (a, b) { return Number(b.soldCount || 0) - Number(a.soldCount || 0); });
  else if (sort === 'price_asc') items.sort(function (a, b) { return a.priceFen - b.priceFen; });
  else if (sort === 'price_desc') items.sort(function (a, b) { return b.priceFen - a.priceFen; });
  else if (sort === 'new') items.sort(function (a, b) { return Number(b.goodsId) - Number(a.goodsId); });
  else {
    items.sort(function (a, b) {
      // 未配置比例的商品（love = null）永远排最后：不能把 null 当 0 再靠后，
      // 也不能当大数顶到最前 —— 它不是一个「赚得少」，而是「算不出来」
      const av = a.love === null ? -1 : Number(a.love);
      const bv = b.love === null ? -1 : Number(b.love);
      if (av !== bv) return bv - av;
      return Number(b.soldCount || 0) - Number(a.soldCount || 0);
    });
  }

  const total = items.length;
  const start = (pageNum - 1) * pageSize;

  // 分面只在第 1 页下发：翻页时重发纯属浪费流量
  const farmers = pageNum === 1
    ? (d.farmers || [])
        .filter(function (f) { return farmerCount[Number(f.farmerId)] > 0; })
        .map(function (f) {
          const n = String(f.name || '');
          return {
            farmerId: Number(f.farmerId),
            name: n,
            initial: n ? Array.from(n)[0] : '农',
            goodsCount: farmerCount[Number(f.farmerId)],
          };
        })
        .sort(function (a, b) { return b.goodsCount - a.goodsCount; })
    : [];

  const categories = pageNum === 1
    ? (d.categories || [])
        .filter(function (c) { return catCount[c.categoryKey] > 0; })
        .sort(function (a, b) { return Number(a.sort || 0) - Number(b.sort || 0); })
        .map(function (c) {
          return { categoryKey: c.categoryKey, name: c.name, goodsCount: catCount[c.categoryKey] || 0 };
        })
    : [];

  return {
    list: items.slice(start, start + pageSize),
    total: total,
    pageNum: pageNum,
    pageSize: pageSize,
    hasMore: start + pageSize < total,
    sort: sort,
    /**
     * 回馈比例没配置时，所有 love 都是 null，love_desc 实际退化成「按销量」。
     * 前端据此把排序标签改成「销量」并给一句解释 —— 挂个「回馈优先」却按销量排，
     * 用户看不出区别，只会觉得排序是假的。
     */
    loveRankAvailable: items.some(function (g) { return g.love !== null; }),
    filters: {
      keyword: String(query.keyword || ''),
      farmerId: farmerId,
      categoryKey: categoryKey,
      priceMin: Number(query.priceMin) > 0 ? Number(query.priceMin) : 0,
      priceMax: Number(query.priceMax) > 0 ? Number(query.priceMax) : 0,
    },
    farmers: farmers,
    categories: categories,
  };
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
  shareGoodsPage: shareGoodsPage,
  estimateShareLove: estimateShareLove,
};

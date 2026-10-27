/**
 * Mock · 一级分销规则（单轨：只记账，解冻转爱心值）
 *
 * 口径与后端 server/src/distribute.js 一致：
 *   - 佣金比例没有硬编码：读结算配置层的佣金池比例（Mock 见 mock/settlement.js）
 *   - 计佣基数 = 订单商品实付（不含运费）
 *   - 佣金池在「直接推广员 / 直属上级」之间拆分：上级 = round(池 × 推荐奖励比)，本人 = 池 − 上级
 *     只此一层；上级失效或不存在时本人拿全额（钱不会凭空消失）
 *   - 邀请关系一级永久绑定，绑定后不可改；不能自绑；不能成环
 *   - 订单「完成」时计提佣金，随后冻结 T+N 天，解冻后按汇率转爱心值（不发现金）
 *   - 退款 → 该单佣金置失效，且永不产生爱心值
 */

const config = require('../config/index');
const util = require('../utils/util');
const SET = require('./settlement');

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

/** 计佣基数：商品实付，不含运费（单轨下不再有「是否含运费」开关） */
function calcBaseFen(order) {
  return Number(order.totalAmount || 0);
}

/**
 * 自购判定（与 server/src/settlementSnapshot.js 的 isSelfBuy 同义）
 * 买家已有推广员身份、且本单没有上级 → 视为自购复购。
 * 所以首单是全价的（付款后才成为推广员），复购才打折。
 */
function isSelfBuy(d, input) {
  const userId = Number(input.userId || 0);
  if (!userId) return false;
  const inviter = Number(input.inviterUserId || 0);
  if (inviter && inviter !== userId) return false;
  return (d.distributors || []).some(function (x) { return Number(x.userId) === userId; });
}

/**
 * 下单前试算：自购时逐行「佣金池全额抵扣」，只抵货款不抵运费。
 * 与后端 settlementSnapshot.quote 同口径：逐行取整后再相加，保证合计 = 各行之和。
 * 佣金池未配置（null）时抵扣恒为 0 —— 未配置期间自购不打折。
 *
 * @returns {{selfBuy:boolean, deductFen:number, deductLines:number[]}}
 */
function selfBuyQuote(d, input) {
  const items = input.items || [];
  const selfBuy = isSelfBuy(d, input);
  const poolBp = SET.poolRateBp();
  let deductFen = 0;
  const deductLines = items.map(function (it) {
    if (!selfBuy || poolBp === null) return 0;
    const lineAmount = Math.round(Number(it.price || 0) * Number(it.qty || 0));
    if (lineAmount <= 0) return 0;
    const dv = Math.round(lineAmount * Number(poolBp) / 10000);
    deductFen += dv;
    return dv;
  });
  return { selfBuy: selfBuy, deductFen: deductFen, deductLines: deductLines };
}

/**
 * 订单完成 → 计提佣金（冻结 T+N 天，解冻后转爱心值）
 *
 * 幂等：同一订单同一受益人同一角色只生成一次；自购、无邀请人、风控锁定均不计佣。
 * @returns {Array|null} 新建的佣金记录
 */
function createCommissionOnDone(d, order) {
  if (!d.commissionRecords) d.commissionRecords = [];
  const poolBp = SET.poolRateBp();
  if (poolBp === null) return null; // 运营端未配置佣金池：不计佣（等配置生效后补算）

  const inviterUserId = Number(order.inviterUserId || 0);
  if (!inviterUserId) return null;
  if (inviterUserId === Number(order.userId)) return null;

  const inviter = (d.distributors || []).filter(function (x) { return Number(x.userId) === inviterUserId; })[0];
  if (inviter && (Number(inviter.status) !== 1 || inviter.isLocked === false)) return null;

  const baseFen = calcBaseFen(order);
  if (baseFen <= 0) return null;

  // 佣金池：商品实付 × 佣金池比例（逐行逐单，Mock 单行即可）
  const poolFen = Math.round(baseFen * poolBp / 10000);
  if (poolFen <= 0) return null;

  const upId = Number((inviter && inviter.inviterUserId) || 0);
  const upline = upId && upId !== inviterUserId && upId !== Number(order.userId)
    ? (d.distributors || []).filter(function (x) { return Number(x.userId) === upId; })[0]
    : null;
  const hasUpline = !!upline && Number(upline.status) === 1 && upline.isLocked !== false;
  const referrerBp = Number(SET.cfg().referrerRateBp || 2000);
  const upFen = hasUpline ? Math.round(poolFen * referrerBp / 10000) : 0;
  const selfFen = poolFen - upFen;

  const now = Date.now();
  const days = Number(SET.settleDays() || D.FREEZE_DAYS);
  const freezeUntil = now + days * 24 * 3600 * 1000;
  const created = [];

  const push = function (toUserId, shareRole, amountFen) {
    const dup = d.commissionRecords.filter(function (c) {
      return c.orderNo === order.orderNo && c.commissionType === 1 &&
        Number(c.toUserId) === Number(toUserId) && String(c.shareRole || '') === shareRole;
    })[0];
    if (dup || amountFen <= 0) return;
    d.seq.commission = (d.seq.commission || 0) + 1;
    const rec = {
      id: d.seq.commission,
      orderNo: order.orderNo,
      fromUserId: order.userId,
      toUserId: toUserId,
      commissionType: 1,
      distLevel: D.LEVEL,
      shareRole: shareRole,
      baseFen: poolFen,       // 基数 = 佣金池（与后端口径一致）
      rate: Math.round(amountFen / poolFen * 10000) / 10000,
      amountFen: amountFen,
      // 解冻后按快照汇率折算爱心值：汇率在入账时定格，事后改配置不影响已入账
      loveRate: SET.loveRate(),
      status: 0,              // 冻结中
      freezeUntil: freezeUntil,
      createTime: util.formatTime(now, 'YYYY-MM-DD HH:mm:ss'),
    };
    d.commissionRecords.unshift(rec);
    created.push(rec);
  };

  push(inviterUserId, 'self', selfFen);
  if (hasUpline) push(upId, 'upline', upFen);
  return created.length ? created : null;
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

/** 冻结到期 → 转已解冻（只转状态，不打款） */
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
    // 只此一层：self = 直接推广员的份额，upline = 直属上级的推荐奖励
    shareRole: c.shareRole || 'self',
    shareRoleText: config.const.COMMISSION_SHARE_ROLE[c.shareRole || 'self'] || '',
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

/** C 端回馈类型文案（红线：卖货人端不出现「佣金」） */
const TYPE_TEXT_MP = { 1: '卖货回馈', 2: '区域回馈', 3: '履约补贴', 4: '入驻奖励', 5: '邀请奖励' };

/** C 端视图：类型名与爱心值金额都由服务端口径给，前端不自己换算 */
function commissionViewMp(d, c) {
  const LOVE = require('./love');
  const v = commissionView(c);
  v.typeName = TYPE_TEXT_MP[c.commissionType] || '回馈';
  v.amountLove = LOVE.loveOfFen(c.amountFen, LOVE.loveRateOf(d, c.orderNo));
  return v;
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
    // 比例来自结算配置层；未配置时 null /「未配置」，不兜默认值
    rate: SET.isConfigured() ? SET.promoterRateBp() / 10000 : null,
    rateText: SET.promoterRateText(),
    rateConfigured: SET.isConfigured(),
    loveRate: SET.loveRate(),
    freezeDays: SET.settleDays() || D.FREEZE_DAYS,
    // 单轨：佣金永不发现金，爱心值的唯一出口是兑换（批次 3）
    withdrawEnabled: false,
    records: list.length,
  };
}

/**
 * 「去分享」选品：在售商品 + 成交约可得爱心值
 *
 * 与后端 shareGoodsOf 同口径：行实付 × 佣金池比例（三层就近）→ 扣掉推荐人那份 → 折爱心值。
 * 比例没配置时 love = null，页面显示「比例待配置」，不猜一个数。
 */
function shareGoodsOf(d, self, limit) {
  const LOVE = require('./love');
  const inviterUserId = Number((self && self.inviterUserId) || 0);
  const cap = Number(limit) > 0 ? Number(limit) : 4;
  const out = [];

  const list = (d.goods || []).filter(function (g) {
    return Number(g.status) === 1 && !isSoldOut(d, g.goodsId);
  }).sort(function (a, b) {
    return Number(b.soldCount || 0) - Number(a.soldCount || 0);
  });

  for (let i = 0; i < list.length && out.length < cap; i++) {
    const g = list[i];
    const sku = (g.skus || [])[0] || null;
    const priceFen = Number((sku && sku.price) || g.price || 0);
    const c = SET.cfg();
    const poolBp = Number(SET.poolRateBp());
    const refBp = Number(c.referrerRateBp) || 0;
    const loveRate = Number(SET.loveRate()) || 0;

    let love = null;
    if (priceFen > 0 && poolBp > 0 && loveRate > 0) {
      const poolFen = Math.round(priceFen * poolBp / 10000);
      const upFen = inviterUserId ? Math.round(poolFen * refBp / 10000) : 0;
      love = LOVE.loveOfFen(poolFen - upFen, loveRate);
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
      poolRateText: poolBp > 0 ? (poolBp / 100).toFixed(2).replace(/\.?0+$/, '') + '%' : '',
    });
  }
  return out;
}

/** 是否售罄（全部 SKU 无货）—— 与后端 rules.isSoldOut 同口径 */
function isSoldOut(d, goodsId) {
  const skus = (d.skus || []).filter(function (s) { return Number(s.goodsId) === Number(goodsId); });
  if (!skus.length) {
    const g = (d.goods || []).filter(function (x) { return Number(x.goodsId) === Number(goodsId); })[0];
    return !g || Number(g.stock || 0) <= 0;
  }
  return skus.every(function (s) { return Number(s.stock || 0) <= 0; });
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
  commissionViewMp: commissionViewMp,
  summaryOf: summaryOf,
  isSelfBuy: isSelfBuy,
  selfBuyQuote: selfBuyQuote,
  shareGoodsOf: shareGoodsOf,
  isSoldOut: isSoldOut,
};

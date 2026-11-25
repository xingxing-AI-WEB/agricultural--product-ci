/**
 * 商家版身份判定（唯一入口）
 *
 * 为什么单独抽出来
 * ----------------
 * 小程序商家版有两个入口都要回答同一个问题「这个微信在商家版里是谁」：
 *   - `merchantContext()`（mp.merchant.js）—— 只读，决定能不能进工作台、显示什么状态
 *   - `currentMerchant()`（mp.merchant.js）—— 写操作，构造 actor 决定数据域
 *
 * 两处各写一遍的结果是**必然改错一处**：只改 context 会让代管人「能进工作台、一发货就 40030」；
 * 只改 currentMerchant 会让代管人「看得到入口、点进去空白」。所以判定只在这里写一次。
 *
 * 判定顺序（改动时不要调换）
 * --------------------------
 *   1. userId 为 0 → none。不能用 farmerSelf 兜底：历史单例 userId 也是 0，
 *      会把「没有登录用户」误判成「这个用户就是那个农户」（曾导致数据清空后
 *      「我的」页凭空显示「商家资料待确认」）。
 *   2. farmers.user_id 命中 → 店主本人。
 *   3. farmerSelf 历史单例命中 → 店主本人（老演示账号的认证状态挂在单实体上）。
 *   4. merchant_members 命中 status=1 → 代管人（plans/009）。**归属店主的 farmer**，
 *      自己的 userId 不变 —— 代管人自身不是 farmer，数据域按店主的 farmerId/shopId 走。
 *
 * 所有对 `d.merchantMembers` 的读取都必须 `|| []` 兜底：老库没跑迁移时集合是 undefined，
 * 这里抛错会把**所有**商家接口和下单单据打成 500。
 */

const farmerProfile = require('./farmerProfile');
const { bizError } = require('./http');

/** 身份状态。'invalid_cert' 单列，因为两个消费方对它的展示口径不同（见下） */
const STATE = {
  NONE: 'none',                 // 没有登录用户 / 不是任何店的店主或代管人
  CERT_PENDING: 'cert_pending', // certStatus=0 审核中
  CERT_REJECTED: 'cert_rejected', // certStatus=2 已驳回
  INVALID_CERT: 'invalid_cert', // certStatus=-1/undefined/非法：未入驻
  SHOP_MISSING: 'shop_missing', // 认证过了但店铺还没开
  OK: 'ok',
};

/** 店主本人的 farmer 记录（含历史单例兼容） */
function ownerFarmer(d, uid) {
  let farmer = farmerProfile.findByUserId(d, uid);
  if (!farmer && d.farmerSelf && Number(d.farmerSelf.userId) === uid) {
    farmer = d.farmerSelf;
  }
  return farmer || null;
}

/** 当前微信的有效代管关系（一个微信同一时刻最多一条 status=1） */
function activeMembership(d, uid) {
  const list = d.merchantMembers || [];
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (Number(m.status) !== 1) continue;
    if (Number(m.mpUserId || 0) !== uid) continue;
    return m;
  }
  return null;
}

/**
 * 代管关系指向的店主 farmer。
 *
 * 三级判定（P2-8，2026-11-25 收紧，改动前请读完）：
 *   ① member.farmerId 有值且能查到 → 用它（**代管授权关系绑定的就是这个人**）；
 *   ② member.farmerId 有值但查不到 → **返回 null**（fail closed）。
 *      绝不能退到 shop.farmerId：店铺可以换绑 farmer（tools/link_shop_farmers.js
 *      就是干这个的），换绑后 shop.farmerId 指向**新店主**，退过去等于让老代管人
 *      拿到新店主的数据域 —— 授权关系被静默改写。
 *   ③ member.farmerId 为空（历史行，该字段是后加的）→ 按 member.shopId 查店铺
 *      farmerId。这是唯一的兜底路径，只服务老数据。
 *   都找不到 → null，调用方按「无身份」处理，不要在这里抛错。
 */
function farmerOfMembership(d, member) {
  if (!member) return null;
  const boundId = Number(member.farmerId || 0);
  if (boundId) return farmerProfile.findById(d, boundId) || null;
  if (!member.shopId) return null;
  const shop = (d.shops || []).filter(function (s) {
    return Number(s.shopId) === Number(member.shopId);
  })[0];
  if (!shop || !shop.farmerId) return null;
  return farmerProfile.findById(d, shop.farmerId) || null;
}

/**
 * 解析当前用户在商家版里的身份。
 *
 * @returns {{ state:string, farmer:object|null, shop:object|null,
 *             delegatedFrom:object|null, isOwner:boolean }}
 *   delegatedFrom 非空 = 代管人；null 且 state=ok = 店主本人。
 */
function resolve(d, userId) {
  const uid = Number(userId || 0);
  const none = { state: STATE.NONE, farmer: null, shop: null, delegatedFrom: null, isOwner: false };
  if (!uid) return none;

  let farmer = ownerFarmer(d, uid);
  let delegatedFrom = null;

  if (!farmer) {
    // 不是店主 → 看是不是代管人（plans/009）
    const member = activeMembership(d, uid);
    if (!member) return none;
    farmer = farmerOfMembership(d, member);
    if (!farmer) return none;
    delegatedFrom = member;
  }

  const certStatus = Number(farmer.certStatus);
  const base = { farmer: farmer, shop: null, delegatedFrom: delegatedFrom, isOwner: !delegatedFrom };
  // 店主认证状态对代管人同样生效：店本身不该被操作时，代管人也该被挡（统一逻辑，不跳校验）
  if (certStatus === 0) return Object.assign({ state: STATE.CERT_PENDING }, base);
  if (certStatus === 2) return Object.assign({ state: STATE.CERT_REJECTED }, base);
  if (certStatus !== 1) return Object.assign({ state: STATE.INVALID_CERT }, base);

  const shop = farmerProfile.shopOfFarmer(d, farmer.farmerId);
  if (!shop) return Object.assign({ state: STATE.SHOP_MISSING }, base);
  // shop 必须写在 base **之后**：base.shop 是 null，反过来写会把刚查到的 shop 抹掉
  return Object.assign({}, base, { state: STATE.OK, shop: shop });
}

/**
 * 写操作用的 actor。
 *
 * kind 必须显式写：merchantScope.ownsGoods/orderItemsFor 直接读 m.kind，
 * 只传 roleCodes+farmerId 会让它们落进 platform 分支（越权）。
 * shopId 固定 0：商品/订单按 farmerId 归属，save 时再显式写 shopId。
 */
function actorOf(farmer) {
  return {
    kind: 'farmer',
    adminId: 0,
    name: (farmer && farmer.name) || '',
    roleCodes: [require('./merchantScope').MERCHANT_ROLE],
    farmerId: Number(farmer && farmer.farmerId),
    shopId: 0,
  };
}

/**
 * 把「不能进商家版」的状态翻成写操作该抛的业务错误。
 *
 * 文案逐条对齐改造前的 currentMerchant()，不要合并：
 * 「认证审核中」和「认证未通过」对商家的下一步动作完全不同（等 vs 补资料）。
 * INVALID_CERT 走「未通过」口径 —— 与改造前一致（那时 -1 落到 else 分支）。
 */
function requireError(r) {
  if (r.state === STATE.NONE) return bizError(40030, '请先提交农户入驻申请');
  if (r.state === STATE.CERT_PENDING) return bizError(40030, '认证审核中，通过后即可切换商家版');
  if (r.state === STATE.SHOP_MISSING) {
    return bizError(40030, '店铺尚未开通，请联系平台完成商家开通');
  }
  // CERT_REJECTED / INVALID_CERT 同一口径：与改造前的 else 分支逐字一致
  return bizError(40030, '认证未通过，请先完成农户认证');
}

module.exports = { STATE, resolve, actorOf, requireError, activeMembership, farmerOfMembership, ownerFarmer };

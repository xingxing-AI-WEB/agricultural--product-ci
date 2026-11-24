/**
 * 商家购买自己商品的身份识别。
 *
 * **真正生效**的身份来源有三条：
 * - farmers.user_id：农户本人微信账号
 * - shops.owner_user_id：门店直接绑定的店主微信账号
 * - merchant_members（status=1）：家人的代管关系（plans/009）——
 *   助残农户常由家人代为管店，家人用自己的微信，但身份等同于店家一方。
 *
 * 只要当前登录人对应的任一身份命中商品所属农户或门店，就禁止购买。
 * 店主本人的自购拦截靠前两条，代管人靠第三条；三条都生产可用。
 *
 * ── 下面这些分支是**预留/死代码**，生产上不会命中，改动前务必读完 ──
 *
 * adminUsers.mp_user_id / user_id / wx_user_id
 *   后台账号与微信用户的绑定。**已被 merchant_members 取代**（plans/009）：
 *   没有任何接口、任务或迁移会写它，生产库里恒为 0，所以 identityOf 里读它的分支永远不成立。
 *   admin_users 表确实有 mp_user_id 列（plans/008 补的），那只是把「能落库」这条路修通，
 *   ≠ 客服子账号的自购拦截已生效。唯一让它非 0 的地方是 smoke_own_purchase_guard
 *   用 runInScope 直接注入——那是测试夹具，不是生产能力。**不要新增写入方。**
 *
 * merchantStaff / merchantAccounts
 *   merchant_staff 表不存在，全项目只有本文件引用，永远遍历空数组。
 *
 * users.admin_id
 *   users 表没有 admin_id 列，numericId(user.adminId) 恒为 0，是死代码。
 *
 * 为什么仍然没有「客服子账号」：产品口径是**一家店一个工号**
 * （merchantAccount.openForSubject 同主体复用、异主体报 40031）。
 * 「同店第二个人」的需求由 merchant_members 单独承担（不是后台账号），
 * 所以不需要在 admin_users 上再叠一层绑定。
 */

const { bizError } = require('./http');

function numericId(value) {
  const id = Number(value || 0);
  return Number.isFinite(id) && id > 0 ? id : 0;
}

function identityOf(d, userId) {
  const uid = numericId(userId);
  const farmerIds = {};
  const shopIds = {};
  const adminIds = {};

  function addFarmer(value) {
    const id = numericId(value);
    if (id) farmerIds[id] = true;
  }

  function addShop(value) {
    const id = numericId(value);
    if (id) shopIds[id] = true;
  }

  function addAdmin(admin) {
    if (!admin) return;
    const adminId = numericId(admin.adminId);
    if (adminId) adminIds[adminId] = true;
    addShop(admin.shopId || admin.merchantShopId);
    addFarmer(admin.farmerId || admin.merchantFarmerId);
  }

  if (!uid) return { userId: 0, farmerIds: [], shopIds: [], adminIds: [] };

  const user = (d.users || []).filter(function (row) {
    return Number(row.userId) === uid;
  })[0] || {};
  addFarmer(user.farmerId || user.merchantFarmerId);
  addShop(user.shopId || user.merchantShopId);
  if (numericId(user.adminId)) adminIds[numericId(user.adminId)] = true;

  (d.farmers || []).forEach(function (farmer) {
    if (Number(farmer.userId || 0) === uid) addFarmer(farmer.farmerId);
  });
  if (d.farmerSelf && Number(d.farmerSelf.userId || 0) === uid) {
    addFarmer(d.farmerSelf.farmerId);
  }

  (d.shops || []).forEach(function (shop) {
    if (Number(shop.ownerUserId || 0) === uid) addShop(shop.shopId);
  });

  /*
   * 代管人（plans/009）：**生效路径**，与 farmers.user_id / shops.owner_user_id 同级。
   *
   * 家人用自己微信代管店铺后，若不加这一条，他能直接下单自家商品 ——
   * 等于绕开自购风控刷单 / 自己给自己刷销量，进而污染爱心值统计与结算口径。
   * 这条放在下面 adminUsers 预留分支**之前**：那个分支是历史预留（零写入方），
   * 这个是真实生效的身份来源。
   *
   * `|| []` 兜底不能省：老库没跑迁移时集合是 undefined，抛错会把**所有**下单请求打成 500。
   */
  (d.merchantMembers || []).forEach(function (m) {
    if (Number(m.status) !== 1) return;
    if (Number(m.mpUserId || 0) !== uid) return;
    addShop(m.shopId);
    addFarmer(m.farmerId);
  });

  /*
   * 历史预留分支：后台账号显式绑定微信用户 → 复用主店铺数据域。
   * ⚠️ 已被 merchant_members 取代（plans/009）：mp_user_id 恒为 0、无任何写入方，
   * 保留这段只为兼容存量数据，**不要在这里加新的写入方**。
   * 测试里由 smoke_own_purchase_guard 用 runInScope 注入来覆盖，
   * 它验的是「绑定后的判定逻辑正确」，不是「绑定功能存在」。
   */
  (d.adminUsers || []).forEach(function (admin) {
    const linkedUserId = numericId(
      admin.userId || admin.mpUserId || admin.mp_user_id || admin.wxUserId || admin.wx_user_id
    );
    if (linkedUserId === uid || adminIds[numericId(admin.adminId)]) addAdmin(admin);
  });

  // 历史/未来映射集合，存在时一并识别；没有该集合不影响主流程。
  (d.merchantStaff || d.merchantAccounts || []).forEach(function (staff) {
    if (Number(staff.userId || staff.mpUserId || 0) !== uid) return;
    addShop(staff.shopId || staff.mainShopId);
    addFarmer(staff.farmerId || staff.mainFarmerId);
  });

  // 农户与门店一一对应时，从任一侧补齐另一侧。
  (d.shops || []).forEach(function (shop) {
    if (farmerIds[numericId(shop.farmerId)]) addShop(shop.shopId);
    if (shopIds[numericId(shop.shopId)]) addFarmer(shop.farmerId);
  });
  (d.farmers || []).forEach(function (farmer) {
    if (!farmerIds[numericId(farmer.farmerId)]) return;
    (d.shops || []).forEach(function (shop) {
      if (Number(shop.farmerId || 0) === Number(farmer.farmerId)) addShop(shop.shopId);
    });
  });

  return {
    userId: uid,
    farmerIds: Object.keys(farmerIds).map(Number),
    shopIds: Object.keys(shopIds).map(Number),
    adminIds: Object.keys(adminIds).map(Number),
  };
}

function ownsGoods(d, userId, goods) {
  if (!goods) return false;
  const identity = identityOf(d, userId);
  if (!identity.userId) return false;
  if (identity.shopIds.indexOf(numericId(goods.shopId)) > -1) return true;
  if (identity.farmerIds.indexOf(numericId(goods.farmerId)) > -1) return true;
  if (identity.userId === numericId(goods.ownerUserId || goods.merchantUserId)) return true;
  const shop = (d.shops || []).filter(function (row) {
    return Number(row.shopId) === numericId(goods.shopId);
  })[0];
  return !!(shop && (
    identity.shopIds.indexOf(numericId(shop.shopId)) > -1 ||
    identity.farmerIds.indexOf(numericId(shop.farmerId)) > -1
  ));
}

function canPurchase(d, userId, goods) {
  if (process.env.NODE_ENV === 'test' &&
      process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD === 'true') {
    return true;
  }
  return !ownsGoods(d, userId, goods);
}

function assertCanPurchase(d, userId, goods) {
  if (!canPurchase(d, userId, goods)) {
    throw bizError(40036, '禁止购买自己店铺的商品');
  }
  return true;
}

module.exports = {
  identityOf,
  ownsGoods,
  canPurchase,
  assertCanPurchase,
};

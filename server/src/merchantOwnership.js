/**
 * 商家购买自己商品的身份识别。
 *
 * 商家身份可能来自：
 * - farmers.user_id：农户本人微信账号
 * - shops.owner_user_id：门店直接绑定的店主微信账号
 * - adminUsers.shop_id / farmer_id：商家后台账号
 * - adminUsers.user_id / mp_user_id / wx_user_id：后续客服等子账号与微信账号的绑定
 *
 * 只要当前登录人对应的任一身份命中商品所属农户或门店，就禁止购买。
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

  // 子账号：当前后台账号若显式绑定了微信用户，也复用同一个主店铺数据域。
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

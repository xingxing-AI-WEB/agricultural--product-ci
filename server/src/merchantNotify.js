/**
 * 商家侧站内信投递（订单 / 售后 / 结算 / 门店审核）
 *
 * 平台口径：商家 = 门店 = 助残农户，同一个主体可能同时有：
 *   - shops.owner_user_id（店主 C 端用户）
 *   - farmers.user_id（农户 C 端用户）
 *   - admin_users 里绑定 shop_id / farmer_id 的商家后台账号（mp_user_id/user_id）
 *
 * 通知必须发到“人”的 userId 上，不能只发运营端 admin_messages；
 * 否则商家工作台的未读数（mp.merchant/workbench 读 d.messages）永远是 0。
 *
 * 这里统一做接收人解析 + 去重：同一主体同时命中多个来源时只推一条。
 */

const notify = require('./notify');

function addUser(ids, userId) {
  const id = Number(userId || 0);
  if (id > 0) ids[id] = true;
}

function shopOf(d, shopId) {
  return (d.shops || []).filter(function (s) {
    return Number(s.shopId) === Number(shopId);
  })[0] || null;
}

function farmerOf(d, farmerId) {
  return (d.farmers || []).filter(function (f) {
    return Number(f.farmerId) === Number(farmerId);
  })[0] || null;
}

/** 门店相关接收人：店主、农户本人、绑定该门店/农户的商家后台账号 */
function userIdsOfShop(d, shopId) {
  const ids = {};
  const shop = shopOf(d, shopId);
  if (!shop) return [];
  addUser(ids, shop.ownerUserId);
  const farmer = farmerOf(d, shop.farmerId);
  if (farmer) addUser(ids, farmer.userId);
  if (d.farmerSelf && Number(d.farmerSelf.farmerId) === Number(shop.farmerId)) {
    addUser(ids, d.farmerSelf.userId);
  }
  (d.adminUsers || []).forEach(function (admin) {
    const belongs = (Number(admin.shopId || 0) === Number(shop.shopId)) ||
      (shop.farmerId && Number(admin.farmerId || 0) === Number(shop.farmerId));
    if (!belongs) return;
    addUser(ids, admin.mpUserId || admin.userId || admin.wxUserId);
  });
  return Object.keys(ids).map(Number);
}

/** 订单相关接收人：订单门店 + 每个商品行归属农户 */
function userIdsOfOrder(d, order) {
  const ids = {};
  userIdsOfShop(d, order && order.shopId).forEach(function (uid) { ids[uid] = true; });
  ((order && order.items) || []).forEach(function (it) {
    const farmer = farmerOf(d, it.farmerId);
    if (farmer) addUser(ids, farmer.userId);
    if (d.farmerSelf && Number(d.farmerSelf.farmerId) === Number(it.farmerId)) {
      addUser(ids, d.farmerSelf.userId);
    }
    (d.adminUsers || []).forEach(function (admin) {
      if (Number(admin.farmerId || 0) !== Number(it.farmerId)) return;
      addUser(ids, admin.mpUserId || admin.userId || admin.wxUserId);
    });
  });
  return Object.keys(ids).map(Number);
}

function pushToUsers(d, userIds, type, title, content, keyPrefix) {
  const list = Array.isArray(userIds) ? userIds : [];
  const prefix = String(keyPrefix || '');
  list.forEach(function (uid) {
    // 商家经营消息统一进商家工作台，不混入买家消息中心
    const opts = { scope: 'merchant' };
    if (prefix) opts.noticeKey = prefix + ':' + uid;
    notify.push(d, uid, type, title, content, opts);
  });
  return list.length;
}

function pushToShop(d, shopId, type, title, content, keyPrefix) {
  return pushToUsers(d, userIdsOfShop(d, shopId), type, title, content, keyPrefix);
}

function pushToOrder(d, order, type, title, content, keyPrefix) {
  return pushToUsers(d, userIdsOfOrder(d, order), type, title, content, keyPrefix);
}

module.exports = {
  userIdsOfShop,
  userIdsOfOrder,
  pushToUsers,
  pushToShop,
  pushToOrder,
};

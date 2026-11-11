const util = require('./util');

const STATUS = {
  OFF: 0,
  ON: 1,
  PLATFORM_OFF: 2,
};

function statusMeta(goods) {
  const status = Number(goods && goods.status);
  const reviewStatus = String(goods && goods.reviewStatus || '');
  if (status === STATUS.PLATFORM_OFF) {
    return { status: status, statusText: '平台下架', tone: 'r' };
  }
  if (status === STATUS.OFF && reviewStatus === 'pending') {
    return { status: status, statusText: '等待平台复核', tone: 'o' };
  }
  if (status === STATUS.ON) {
    return { status: status, statusText: '在售', tone: 'g' };
  }
  return { status: status, statusText: '已下架', tone: 'n' };
}

function merchantUserIdsOfGoods(d, goods) {
  const ids = {};
  const farmerId = Number(goods && goods.farmerId || 0);
  const shopId = Number(goods && goods.shopId || 0);
  const farmer = (d.farmers || []).filter(function (row) {
    return Number(row.farmerId) === farmerId;
  })[0] || null;
  const shop = (d.shops || []).filter(function (row) {
    return Number(row.shopId) === shopId;
  })[0] || null;

  if (farmer && Number(farmer.userId || 0) > 0) ids[Number(farmer.userId)] = true;
  if (shop && Number(shop.ownerUserId || 0) > 0) ids[Number(shop.ownerUserId)] = true;
  if (d.farmerSelf && Number(d.farmerSelf.farmerId) === farmerId &&
      Number(d.farmerSelf.userId || 0) > 0) {
    ids[Number(d.farmerSelf.userId)] = true;
  }

  (d.adminUsers || []).forEach(function (admin) {
    const belongs = (shopId && Number(admin.shopId || 0) === shopId) ||
      (farmerId && Number(admin.farmerId || 0) === farmerId);
    if (!belongs) return;
    const linked = Number(admin.mpUserId || admin.userId || admin.wxUserId || 0);
    if (linked > 0) ids[linked] = true;
  });
  return Object.keys(ids).map(Number);
}

function notifyMerchantOffline(d, goods, reason, suggestion) {
  if (!d.messages) d.messages = [];
  let maxId = d.messages.reduce(function (max, row) {
    return Math.max(max, Number(row.msgId) || 0);
  }, Number(d.seq && d.seq.message || 0));
  const userIds = merchantUserIdsOfGoods(d, goods);
  const nowText = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm');
  userIds.forEach(function (userId) {
    maxId += 1;
    d.messages.unshift({
      msgId: maxId,
      userId: userId,
      type: 'goods',
      title: '商品被平台下架',
      content: '商品「' + goods.name + '」因「' + reason + '」被平台下架。整改建议：' + suggestion,
      time: nowText,
      read: false,
      goodsId: Number(goods.goodsId),
    });
  });
  if (!d.seq) d.seq = {};
  d.seq.message = maxId;
  return userIds;
}

module.exports = {
  STATUS,
  statusMeta,
  merchantUserIdsOfGoods,
  notifyMerchantOffline,
};

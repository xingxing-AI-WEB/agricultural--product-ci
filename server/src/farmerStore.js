/**
 * 线上专属店铺与线下履约点。
 *
 * 兼容策略：当前商品、订单和结算仍引用 shops.shop_id。farmer_stores.store_id
 * 与自动生成的 shop_id 保持一致，先完成概念拆分，后续再迁移订单外键。
 */

const util = require('./util');

function storesOf(d) {
  if (!d.farmerStores) d.farmerStores = [];
  return d.farmerStores;
}

function pointsOf(d) {
  if (!d.pickupPoints) d.pickupPoints = [];
  return d.pickupPoints;
}

/**
 * 旧规则：联系人姓名 + 的小店。
 *
 * 入驻表单的第一个字段早年叫「农户 / 农场名称」，建店时不能直接拿来当店名，
 * 所以要剥掉「家庭农场 / 合作社 / 基地」这类主体后缀，再拼「X的小店」。
 * 现在这个字段已经改叫「店铺名称」，新数据不再走这里，只为老数据和修复脚本保留。
 */
function contactStoreName(farmer, fallbackId) {
  const person = String(farmer && (farmer.contactName || farmer.name) || '')
    .replace(/家庭农场|合作社|生产基地|基地|生态养殖场|养殖场|养蜂场|竹编工坊|工坊|农家院|果品行|蛋铺|瓜果摊|鲜果篮|蔬菜公社|豆坊|小灶/g, '')
    .trim();
  if (!person) return '农户' + (fallbackId || '') + '的小店';
  return /小(店|铺)$/.test(person) ? person : person + '的小店';
}

/**
 * 店铺展示名。
 *
 * farmers.name 现在就是「店铺名称」（如「星云卖瓜」），是用户自己起的名字，
 * 必须原样使用 —— 取联系人拼「肖作龙的小店」等于把商家起的名字丢掉了。
 * 只有没填店铺名的老数据才回落到「联系人姓名的小店」。
 */
function defaultStoreName(farmer, fallbackId) {
  const shopName = String(farmer && farmer.name || '').trim();
  if (shopName) return shopName.slice(0, 64);
  return contactStoreName(farmer, fallbackId);
}

/**
 * 商家在店铺设置里改名（shops.name 是买家可见的准确来源）→ 同步门店名。
 * 只有门店名与改名前一致时才跟随，运营手工改过的名字不覆盖。
 */
function syncStoreNameOfShop(d, shop, name, prevName) {
  if (!shop) return 0;
  const next = String(name || '').trim().slice(0, 64);
  if (!next) return 0;
  const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  let changed = 0;
  storesOf(d).forEach(function (row) {
    if (Number(row.storeId) !== Number(shop.shopId) &&
        Number(row.farmerId) !== Number(shop.farmerId)) return;
    const cur = String(row.storeName || '').trim();
    if (cur && cur !== String(prevName || '').trim()) return;
    row.storeName = next;
    row.updateTime = now;
    changed += 1;
  });
  return changed;
}

/**
 * 运营在店铺管理里改名（farmer_stores.store_name）→ 同步 shops.name。
 * 买家端（商品详情 / 下单 / 订单）读的是 shops.name，不同步会出现
 * 运营端叫「星云卖瓜」、小程序里还是旧名。
 */
function syncShopNameOfStore(d, store, name, prevName) {
  if (!store) return false;
  const shop = (d.shops || []).filter(function (row) {
    return Number(row.shopId) === Number(store.storeId) ||
      Number(row.farmerId) === Number(store.farmerId);
  })[0];
  if (!shop) return false;
  const cur = String(shop.name || '').trim();
  if (cur && cur !== String(prevName || '').trim()) return false;
  shop.name = String(name || '').trim().slice(0, 60);
  shop.updateTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  return true;
}

function storeOfFarmer(d, farmerId) {
  return storesOf(d).filter(function (row) {
    return Number(row.farmerId) === Number(farmerId);
  })[0] || null;
}

function pointOfShop(d, shopId) {
  return pointsOf(d).filter(function (row) {
    return Number(row.legacyShopId) === Number(shopId);
  })[0] || null;
}

function createStoreForShop(d, farmer, shop, options) {
  const opts = options || {};
  if (!farmer || !shop) return null;
  const existed = storeOfFarmer(d, farmer.farmerId);
  if (existed) {
    /*
     * 旧名迁移：早年店名是把「X家庭农场」剥成「X的小店」得来的，现在店名就是
     * 用户填的店铺名称，这类名字要跟着改。只在新旧名确实不同时写库，
     * 否则每次进入都会 bump updateTime（名字里带「基地」的店会天天“被修改”）。
     */
    const want = defaultStoreName(farmer, farmer.farmerId);
    const legacyPattern = /家庭农场|农场|合作社|生产基地|基地|养殖场|养蜂场|工坊|农家院|果品行|蛋铺|瓜果摊|鲜果篮|蔬菜公社|豆坊|小灶/;
    if (want && want !== String(existed.storeName || '').trim() && legacyPattern.test(existed.storeName || '')) {
      existed.storeName = want;
      existed.updateTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
    }
    if (want && want !== String(shop.name || '').trim() && legacyPattern.test(shop.name || '')) {
      shop.name = want;
    }
    return existed;
  }
  const now = util.formatTime(Number(opts.now || Date.now()), 'YYYY-MM-DD HH:mm:ss');
  const store = {
    storeId: Number(shop.shopId),
    farmerId: Number(farmer.farmerId),
    storeName: opts.storeName || defaultStoreName(farmer, farmer.farmerId),
    logo: shop.logo || '',
    intro: shop.intro || String(farmer.story || '').slice(0, 200),
    dispatchContactName: farmer.contactName || farmer.name || '',
    dispatchPhone: farmer.phone || '',
    dispatchRegion: farmer.regionFull || farmer.region || '',
    dispatchAddress: shop.address || farmer.regionFull || '',
    status: Number(shop.status) === 3 ? 'suspended' : 'active',
    onboardTime: now,
    createTime: now,
    updateTime: now,
  };
  storesOf(d).push(store);
  return store;
}

function createShipFromPointForShop(d, farmer, shop, options) {
  const opts = options || {};
  if (!farmer || !shop) return null;
  const existed = pointOfShop(d, shop.shopId);
  if (existed) return existed;
  const address = String(shop.address || farmer.regionFull || '').trim();
  if (!address) return null;
  const now = util.formatTime(Number(opts.now || Date.now()), 'YYYY-MM-DD HH:mm:ss');
  const row = {
    pickupPointId: Number(shop.shopId),
    storeId: Number(shop.shopId),
    farmerId: Number(farmer.farmerId),
    legacyShopId: Number(shop.shopId),
    name: (farmer.contactName || farmer.name || '农户') + '发货点',
    pointType: 'ship_from',
    contactName: farmer.contactName || farmer.name || '',
    contactPhone: farmer.phone || '',
    province: shop.province || '',
    city: shop.city || '',
    district: shop.district || '',
    address: address,
    lng: Number(shop.lng || 0),
    lat: Number(shop.lat || 0),
    geoHash: shop.geoHash || '',
    businessHours: shop.businessHours || '',
    pickupEnabled: 0,
    status: Number(shop.status) === 3 ? 'suspended' : 'active',
    auditStatus: 'approved',
    auditReason: '',
    createTime: now,
    updateTime: now,
  };
  pointsOf(d).push(row);
  return row;
}

function syncLegacyStores(d) {
  let stores = 0;
  let points = 0;
  (d.shops || []).forEach(function (shop) {
    const farmer = (d.farmers || []).filter(function (row) {
      return Number(row.farmerId) === Number(shop.farmerId);
    })[0];
    if (!farmer) return;
    const beforeStores = storesOf(d).length;
    const beforePoints = pointsOf(d).length;
    createStoreForShop(d, farmer, shop);
    createShipFromPointForShop(d, farmer, shop);
    if (storesOf(d).length > beforeStores) stores += 1;
    if (pointsOf(d).length > beforePoints) points += 1;
  });
  return { stores: stores, points: points };
}

function nextPointId(d) {
  const max = pointsOf(d).reduce(function (m, row) {
    return Math.max(m, Number(row.pickupPointId) || 0);
  }, 0);
  if (!d.seq) d.seq = {};
  d.seq.pickupPoint = Math.max(Number(d.seq.pickupPoint || 0), max) + 1;
  return d.seq.pickupPoint;
}

module.exports = {
  storesOf,
  pointsOf,
  defaultStoreName,
  contactStoreName,
  syncStoreNameOfShop,
  syncShopNameOfStore,
  storeOfFarmer,
  createStoreForShop,
  createShipFromPointForShop,
  syncLegacyStores,
  nextPointId,
};

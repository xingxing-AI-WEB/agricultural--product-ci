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

function defaultStoreName(farmer, fallbackId) {
  const person = String(farmer && (farmer.contactName || farmer.name) || '')
    .replace(/家庭农场|合作社|生产基地|基地|生态养殖场|养殖场|养蜂场|竹编工坊|工坊|农家院|果品行|蛋铺|瓜果摊|鲜果篮|蔬菜公社|豆坊|小灶/g, '')
    .trim();
  if (!person) return '农户' + (fallbackId || '') + '的小店';
  return /小(店|铺)$/.test(person) ? person : person + '的小店';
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
    if (/家庭农场|农场|合作社|生产基地|基地|养殖场|养蜂场|工坊|农家院|果品行|蛋铺|瓜果摊|鲜果篮|蔬菜公社|豆坊|小灶/.test(existed.storeName || '')) {
      existed.storeName = defaultStoreName(farmer, farmer.farmerId);
      existed.updateTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
    }
    if (/家庭农场|农场|合作社|生产基地|基地|养殖场|养蜂场|工坊|农家院|果品行|蛋铺|瓜果摊|鲜果篮|蔬菜公社|豆坊|小灶/.test(shop.name || '')) {
      shop.name = existed.storeName || defaultStoreName(farmer, farmer.farmerId);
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
  storeOfFarmer,
  createStoreForShop,
  createShipFromPointForShop,
  syncLegacyStores,
  nextPointId,
};

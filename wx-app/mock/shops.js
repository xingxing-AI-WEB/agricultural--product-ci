/**
 * Mock 门店与 LBS 数据（v0.4 社区电商）
 *
 * 与后端 seed 保持同一口径：
 *   - 坐标 GCJ-02，与 wx.getLocation(type:'gcj02') 一致
 *   - 距离分层：≤1km / 1–2km / >2km
 *   - 门店 12 家（含 1 个纯自提点），商品 8 件门店自营
 */

const IMG = require('./data').IMG;

const SHOPS = [
  { shopId: 9, name: '鲜果园·麓山店', shopType: 1, city: '长沙', district: '岳麓区', address: '岳麓区麓山南路 168 号', lng: 112.948, lat: 28.171, businessHours: '07:00-22:00', avgPrepareMin: 15, score: 4.9, deliveryFeeFen: 300, deliveryRangeM: 2000, pickupEnabled: 1, deliveryEnabled: 1, status: 1 },
  { shopId: 10, name: '社区自提点·金星中路', shopType: 4, city: '长沙', district: '岳麓区', address: '岳麓区金星中路 288 号 1 楼', lng: 112.950, lat: 28.175, businessHours: '08:00-21:00', avgPrepareMin: 10, score: 4.8, deliveryFeeFen: 300, deliveryRangeM: 2000, pickupEnabled: 1, deliveryEnabled: 0, status: 1 },
  { shopId: 11, name: '好邻居便利店·梅溪湖店', shopType: 2, city: '长沙', district: '岳麓区', address: '岳麓区梅溪湖街道枫林三路 32 号', lng: 112.9481, lat: 28.1873, businessHours: '07:00-23:00', avgPrepareMin: 12, score: 4.7, deliveryFeeFen: 200, deliveryRangeM: 1500, pickupEnabled: 1, deliveryEnabled: 1, status: 1 },
  { shopId: 12, name: '果鲜生·观沙岭店', shopType: 1, city: '长沙', district: '岳麓区', address: '岳麓区观沙岭路 66 号', lng: 112.9481, lat: 28.1819, businessHours: '07:00-22:00', avgPrepareMin: 15, score: 4.6, deliveryFeeFen: 300, deliveryRangeM: 2000, pickupEnabled: 1, deliveryEnabled: 1, status: 1 },
  { shopId: 13, name: '李大哥家庭农场·社区直供点', shopType: 3, city: '长沙', district: '岳麓区', address: '岳麓区西湖街道十八洞村直供点', lng: 112.930, lat: 28.220, businessHours: '06:00-20:00', avgPrepareMin: 30, score: 4.9, deliveryFeeFen: 300, deliveryRangeM: 3000, pickupEnabled: 1, deliveryEnabled: 1, status: 1 },
  { shopId: 14, name: '王阿姨蔬菜基地·社区直供点', shopType: 3, city: '长沙', district: '雨花区', address: '雨花区侯家塘潭头村直供点', lng: 112.998, lat: 28.137, businessHours: '06:00-20:00', avgPrepareMin: 25, score: 4.8, deliveryFeeFen: 300, deliveryRangeM: 3000, pickupEnabled: 1, deliveryEnabled: 1, status: 1 },
  { shopId: 15, name: '赵大叔果园·社区直供点', shopType: 3, city: '长沙', district: '天心区', address: '天心区坡子街梁家河村直供点', lng: 112.973, lat: 28.190, businessHours: '07:00-21:00', avgPrepareMin: 40, score: 4.9, deliveryFeeFen: 300, deliveryRangeM: 3000, pickupEnabled: 1, deliveryEnabled: 1, status: 1 },
  { shopId: 16, name: '陈大哥合作社·社区直供点', shopType: 3, city: '长沙', district: '开福区', address: '开福区芙蓉北路民乐村直供点', lng: 112.985, lat: 28.245, businessHours: '07:00-20:00', avgPrepareMin: 30, score: 4.7, deliveryFeeFen: 300, deliveryRangeM: 3000, pickupEnabled: 1, deliveryEnabled: 1, status: 1 },
  { shopId: 17, name: '刘姐生态养殖场·社区直供点', shopType: 3, city: '长沙', district: '芙蓉区', address: '芙蓉区五一大道郝堂村直供点', lng: 113.018, lat: 28.196, businessHours: '06:00-19:00', avgPrepareMin: 20, score: 4.8, deliveryFeeFen: 300, deliveryRangeM: 3000, pickupEnabled: 1, deliveryEnabled: 1, status: 1 },
  { shopId: 18, name: '孙叔山货坊·社区直供点', shopType: 3, city: '长沙', district: '望城区', address: '望城区高塘岭街道洒渔村直供点', lng: 112.815, lat: 28.295, businessHours: '08:00-19:00', avgPrepareMin: 30, score: 4.6, deliveryFeeFen: 400, deliveryRangeM: 5000, pickupEnabled: 1, deliveryEnabled: 1, status: 1 },
  { shopId: 19, name: '周叔养蜂场·社区直供点', shopType: 3, city: '长沙', district: '岳麓区', address: '岳麓区梅溪湖红举村直供点', lng: 112.880, lat: 28.180, businessHours: '08:00-20:00', avgPrepareMin: 30, score: 4.9, deliveryFeeFen: 300, deliveryRangeM: 3000, pickupEnabled: 1, deliveryEnabled: 1, status: 1 },
  { shopId: 20, name: '张大姐竹编工坊·社区直供点', shopType: 3, city: '长沙', district: '雨花区', address: '雨花区洞井街道兰沟村直供点', lng: 113.020, lat: 28.105, businessHours: '09:00-18:00', avgPrepareMin: 60, score: 4.8, deliveryFeeFen: 400, deliveryRangeM: 5000, pickupEnabled: 1, deliveryEnabled: 1, status: 1 },
];

/** 门店自营商品（挂 9/11/12 号城市门店，用于演示 LBS 商品流） */
const RAW_SHOP_GOODS = [
  { id: 101, shopId: 9, cat: 'fruit', name: '当季赣南脐橙（现摘现发）', price: 1980, origin: 2980, img: 'apple', sold: 268, stock: 160, specs: [['3斤装', 1980, 60], ['5斤装', 2980, 70], ['9斤装', 4980, 30]] },
  { id: 102, shopId: 9, cat: 'fruit', name: '海南贵妃芒 5 斤', price: 2580, origin: 3580, img: 'apple', sold: 194, stock: 90, specs: [['5斤装', 2580, 60], ['10斤装', 4580, 30]] },
  { id: 103, shopId: 9, cat: 'fruit', name: '本地水蜜桃（当日现摘）', price: 3280, origin: 4280, img: 'apple', sold: 87, stock: 40, specs: [['4个装', 3280, 25], ['6个装', 4580, 15]] },
  { id: 104, shopId: 9, cat: 'veg', name: '现摘小青菜 500g', price: 680, origin: 980, img: 'tomato', sold: 512, stock: 200, specs: [['500g', 680, 120], ['1kg', 1280, 80]] },
  { id: 105, shopId: 11, cat: 'veg', name: '土鸡蛋 10 枚装', price: 1980, origin: 2580, img: 'eggs', sold: 336, stock: 150, specs: [['10枚', 1980, 100], ['20枚', 3580, 50]] },
  { id: 106, shopId: 11, cat: 'veg', name: '农家西红柿 2 斤', price: 1180, origin: 1580, img: 'tomato', sold: 221, stock: 110, specs: [['2斤', 1180, 80], ['5斤', 2580, 30]] },
  { id: 107, shopId: 12, cat: 'fruit', name: '进口车厘子 500g', price: 3980, origin: 4980, img: 'apple', sold: 156, stock: 60, specs: [['500g', 3980, 40], ['1kg', 6980, 20]] },
  { id: 108, shopId: 12, cat: 'fruit', name: '麒麟西瓜（整果 8 斤+）', price: 1580, origin: 2280, img: 'apple', sold: 289, stock: 120, specs: [['单个', 1580, 90], ['两个', 2980, 30]] },
];

/** 生成门店商品实体（不含 farmer 字段，farmerId=0 表示门店自营） */
function buildShopGoods() {
  return RAW_SHOP_GOODS.map(function (g) {
    const shop = SHOPS.filter(function (s) { return s.shopId === g.shopId; })[0];
    const mainImage = IMG[g.img];
    return {
      goodsId: g.id,
      name: g.name,
      categoryId: g.cat,
      categoryKey: g.cat,
      farmerId: 0,
      farmerName: shop.name,
      price: g.price,
      originPrice: g.origin,
      mainImage: mainImage,
      images: [mainImage, IMG.basket, IMG.honey],
      tags: ['门店现拣', '坏果包赔', '同城即时'],
      isCharity: 0,
      isHandmade: 0,
      soldCount: g.sold,
      soldText: '月销' + g.sold,
      stock: g.stock,
      status: 1,
      sort: 100 - (g.id % 100),
      services: ['门店现拣', '坏果包赔', '支持到店自提'],
      desc: shop.name + ' 在售，' + shop.district + '门店自提或同城配送，下单后约 ' + shop.avgPrepareMin + ' 分钟可取。',
      shopId: shop.shopId,
      lng: shop.lng,
      lat: shop.lat,
      geoHash: '',
      // 纯自提点只支持自提
      fulfillTypes: shop.deliveryEnabled === 0 ? ['pickup'] : ['pickup', 'delivery'],
      skus: g.specs.map(function (s, i) {
        return {
          skuId: g.id * 100 + i + 1,
          goodsId: g.id,
          specName: s[0],
          price: s[1],
          stock: s[2],
          soldCount: Math.round(g.sold / g.specs.length),
        };
      }),
    };
  });
}

/** 门店自营商品的独立 SKU 表（与 GOODS_SKU 同结构） */
function buildShopSkus() {
  return buildShopGoods().reduce(function (acc, g) {
    return acc.concat(g.skus);
  }, []);
}

module.exports = {
  SHOPS: SHOPS,
  SHOP_GOODS: buildShopGoods(),
  SHOP_SKUS: buildShopSkus(),
  buildShopGoods: buildShopGoods,
  buildShopSkus: buildShopSkus,
};

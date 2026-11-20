/**
 * Mock 门店与 LBS 数据（v0.4 社区电商）
 *
 * 与后端 seed 保持同一口径：
 *   - 坐标 GCJ-02，与 wx.getLocation(type:'gcj02') 一致
 *   - 距离分层：≤1km / 1–2km / >2km
 *   - 店铺 12 家（批次 4：统一全国快递发货），商品 8 件店铺自营
 */

const IMG = require('./data').IMG;

const SHOPS = [
  { shopId: 9, name: '鲜果园·麓山店', shopType: 1, city: '长沙', district: '岳麓区', address: '岳麓区麓山南路 168 号', lng: 112.948, lat: 28.171, businessHours: '07:00-22:00', avgPrepareMin: 15, score: 4.9, deliveryFeeFen: 300, deliveryEnabled: 1, status: 1 },
  { shopId: 10, name: '农场直供点·金星中路', shopType: 4, city: '长沙', district: '岳麓区', address: '岳麓区金星中路 288 号 1 楼', lng: 112.950, lat: 28.175, businessHours: '08:00-21:00', avgPrepareMin: 10, score: 4.8, deliveryFeeFen: 300, deliveryEnabled: 0, status: 1 },
  { shopId: 11, name: '好邻居便利店·梅溪湖店', shopType: 2, city: '长沙', district: '岳麓区', address: '岳麓区梅溪湖街道枫林三路 32 号', lng: 112.9481, lat: 28.1873, businessHours: '07:00-23:00', avgPrepareMin: 12, score: 4.7, deliveryFeeFen: 200, deliveryEnabled: 1, status: 1 },
  { shopId: 12, name: '果鲜生·观沙岭店', shopType: 1, city: '长沙', district: '岳麓区', address: '岳麓区观沙岭路 66 号', lng: 112.9481, lat: 28.1819, businessHours: '07:00-22:00', avgPrepareMin: 15, score: 4.6, deliveryFeeFen: 300, deliveryEnabled: 1, status: 1 },
  // 农户店（13–20）的 city/district/address 必须与 mock/data.js FARMERS 的 region/village 同地，
  // 否则订单详情里的「产地」和农户故事页说的省份互相打脸。之前这 8 行还留着自提时代的
  // 「长沙各行政区」地址，那是社区直供点（已下线的门店浏览）留下的，与农户真实产地无关。
  { shopId: 13, name: '李大哥家庭农场', shopType: 3, city: '湘西州', district: '花垣县', address: '花垣县双龙镇十八洞村', lng: 109.643, lat: 28.351, businessHours: '06:00-20:00', avgPrepareMin: 30, score: 4.9, deliveryFeeFen: 300, deliveryEnabled: 1, status: 1 },
  { shopId: 14, name: '王阿姨蔬菜基地', shopType: 3, city: '赣州市', district: '于都县', address: '于都县潭头村', lng: 115.416, lat: 25.952, businessHours: '06:00-20:00', avgPrepareMin: 25, score: 4.8, deliveryFeeFen: 300, deliveryEnabled: 1, status: 1 },
  { shopId: 15, name: '赵大叔果园', shopType: 3, city: '延安市', district: '延川县', address: '延川县文安驿镇梁家河村', lng: 110.053, lat: 36.662, businessHours: '07:00-21:00', avgPrepareMin: 40, score: 4.9, deliveryFeeFen: 300, deliveryEnabled: 1, status: 1 },
  { shopId: 16, name: '陈大哥合作社', shopType: 3, city: '哈尔滨市', district: '五常市', address: '五常市民乐村', lng: 127.163, lat: 44.933, businessHours: '07:00-20:00', avgPrepareMin: 30, score: 4.7, deliveryFeeFen: 300, deliveryEnabled: 1, status: 1 },
  { shopId: 17, name: '刘姐生态养殖场', shopType: 3, city: '信阳市', district: '浉河区', address: '浉河区董家河镇郝堂村', lng: 113.981, lat: 32.054, businessHours: '06:00-19:00', avgPrepareMin: 20, score: 4.8, deliveryFeeFen: 300, deliveryEnabled: 1, status: 1 },
  { shopId: 18, name: '孙叔山货坊', shopType: 3, city: '昭通市', district: '昭阳区', address: '昭阳区洒渔镇洒渔村', lng: 103.684, lat: 27.356, businessHours: '08:00-19:00', avgPrepareMin: 30, score: 4.6, deliveryFeeFen: 400, deliveryEnabled: 1, status: 1 },
  { shopId: 19, name: '周叔养蜂场', shopType: 3, city: '神农架林区', district: '木鱼镇', address: '神农架林区红举村', lng: 110.678, lat: 31.742, businessHours: '08:00-20:00', avgPrepareMin: 30, score: 4.9, deliveryFeeFen: 300, deliveryEnabled: 1, status: 1 },
  { shopId: 20, name: '张大姐竹编工坊', shopType: 3, city: '眉山市', district: '青神县', address: '青神县兰沟村', lng: 103.838, lat: 29.813, businessHours: '09:00-18:00', avgPrepareMin: 60, score: 4.8, deliveryFeeFen: 400, deliveryEnabled: 1, status: 1 },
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
      tags: ['产地现发', '坏果包赔', '快递配送'],
      isCharity: 0,
      isHandmade: 0,
      soldCount: g.sold,
      soldText: '本月卖出 ' + g.sold + ' 份',
      stock: g.stock,
      status: 1,
      sort: 100 - (g.id % 100),
      services: ['产地现发', '坏果包赔', '快递配送'],
      desc: shop.name + ' 在售，产地直发快递配送，' + (shop.deliveryEnabled === 0
        ? '当前快递配送暂停'
        : (Number(shop.freeDeliveryFen) > 0 ? '满 ' + (shop.freeDeliveryFen / 100) + ' 元包邮' : '快递费 ' + (shop.deliveryFeeFen / 100) + ' 元')) + '。',
      shopId: shop.shopId,
      lng: shop.lng,
      lat: shop.lat,
      geoHash: '',
      fulfillTypes: shop.deliveryEnabled === 0 ? [] : ['delivery'],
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

/**
 * 主体证照（与后端 seed 同口径）
 *
 *   社区水果店 / 便利店（shopType 1、2）→ 个体工商户，持营业执照
 *   农场直供点 / 农户店（shopType 3、4）→ 个人销售自产农副产品，
 *                                       依《电子商务法》第十条免于市场主体登记
 *
 * 演示数据刻意做成三种公示态，否则看不出这套东西在做什么：
 *   9 / 11 已核验 → 公示营业执照
 *   12     未核验 → 不公示（商品详情页不出现「经营主体」入口）
 *   其余   豁免户已核验 → 公示「依法无需办理市场主体登记」
 */
const LICENSE = {
  9: {
    entityType: 'individual_business',
    licenseNo: '92430104MA4L3K2X09',
    licenseName: '长沙市岳麓区鲜果园水果店',
    licenseExpire: '长期',
    verified: true,
  },
  11: {
    entityType: 'individual_business',
    licenseNo: '92430104MA4L3K2X11',
    licenseName: '长沙市岳麓区好邻居便利店',
    licenseExpire: '2028-06-30',
    verified: true,
  },
  12: {
    entityType: 'individual_business',
    licenseNo: '92430104MA4L3K2X12',
    licenseName: '长沙市岳麓区果鲜生水果店',
    licenseExpire: '长期',
    // 录了但还没核验：用来演示「未核验不公示」
    verified: false,
  },
};

/** 演示用核验时间（固定值，避免每次刷新时间都在变） */
const VERIFIED_AT = Date.parse('2026-10-08T10:00:00');
const VERIFIED_DATE = '2026-10-08';

/**
 * 主体信息公示视图（《电子商务法》第十五条）
 *
 * mock 只负责「给出结果」，不复制服务端的判定逻辑 —— 真实环境由
 * server/src/shopLicense.js 的 publicView 计算，两边口径由 smoke 用例守。
 */
function publicLicenseOf(shopId) {
  const id = Number(shopId);
  const s = SHOPS.filter(function (x) { return x.shopId === id; })[0];
  if (!s) return { disclosed: false };

  const fixed = LICENSE[id];
  if (fixed && fixed.verified) {
    return {
      disclosed: true,
      exempt: false,
      entityType: fixed.entityType,
      entityTypeLabel: '个体工商户',
      licenseName: fixed.licenseName,
      licenseNo: fixed.licenseNo,
      licenseExpire: fixed.licenseExpire,
      title: '营业执照',
      note: '以上主体信息由平台核验登记，与营业执照登记信息一致。',
      verifiedAt: VERIFIED_AT,
      verifiedDate: VERIFIED_DATE,
    };
  }
  if (fixed) return { disclosed: false }; // 已录入未核验

  // 不在 LICENSE 表里的都是农户店 / 直供点：个人自销自产农副产品
  return {
    disclosed: true,
    exempt: true,
    entityType: 'individual',
    entityTypeLabel: '个人（自产农副产品直销）',
    licenseName: '',
    licenseNo: '',
    licenseExpire: '',
    title: '依法无需办理市场主体登记',
    note: '本店销售农户自产的农副产品，依《电子商务法》第十条免于办理市场主体登记；' +
      '经营者身份已由平台核验，并已关联实名认证农户。',
    verifiedAt: VERIFIED_AT,
    verifiedDate: VERIFIED_DATE,
  };
}

module.exports = {
  SHOPS: SHOPS,
  SHOP_GOODS: buildShopGoods(),
  SHOP_SKUS: buildShopSkus(),
  buildShopGoods: buildShopGoods,
  buildShopSkus: buildShopSkus,
  publicLicenseOf: publicLicenseOf,
};

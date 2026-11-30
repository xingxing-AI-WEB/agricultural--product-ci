/**
 * Mock 数据集（模拟服务端）
 * 金额一律以「分」为整数；图片使用本地 assets（离线可跑）
 */

/** 结算配置（农户到手等比例口径不再写死在这里） */
const SET = require('./settlement');

const IMG = {
  tomato: '/assets/images/goods-tomato.jpg',
  greens: '/assets/images/goods-greens.jpg',
  apple: '/assets/images/goods-apple.jpg',
  rice: '/assets/images/goods-rice.jpg',
  eggs: '/assets/images/goods-eggs.jpg',
  fungus: '/assets/images/goods-fungus.jpg',
  honey: '/assets/images/goods-honey.jpg',
  basket: '/assets/images/goods-basket.jpg',
  catVeg: '/assets/images/cat-veg.jpg',
  catFruit: '/assets/images/cat-fruit.jpg',
  catGrain: '/assets/images/cat-grain.jpg',
  catEgg: '/assets/images/cat-egg.jpg',
  catDry: '/assets/images/cat-dry.jpg',
  catHoney: '/assets/images/cat-honey.jpg',
  catHand: '/assets/images/cat-hand.jpg',
};

/** 农户（残疾人农户，敏感信息一律不落前端，仅保留脱敏字段） */
const FARMERS = [
  { farmerId: 1, name: '李大哥家庭农场', region: '湖南湘西', village: '十八洞村', regionFull: '湖南湘西·十八洞村', disabilityType: '肢体', businessType: '种植', certStatus: 1, incomeTotal: 3865000, story: '李大哥因工致残后回乡务农，把自家山坡地改造成有机菜园。如今他带着村里 6 户残疾人家庭一起种菜，订单收益直接打进每户的账户。' },
  { farmerId: 2, name: '王阿姨蔬菜基地', region: '江西赣州', village: '潭头村', regionFull: '江西赣州·潭头村', disabilityType: '听力', businessType: '种植', certStatus: 1, incomeTotal: 2748000, story: '王阿姨听力不便，靠着一手好菜园把两个女儿送出大山。她的菜心清晨现摘，当天发出。' },
  { farmerId: 3, name: '赵大叔果园', region: '陕西延安', village: '梁家河村', regionFull: '陕西延安·梁家河村', disabilityType: '言语', businessType: '种植', certStatus: 1, incomeTotal: 2210000, story: '赵大叔说不了话，但种出的苹果又脆又甜。他把果园当作自己的语言，用果实和顾客交流。' },
  { farmerId: 4, name: '陈大哥合作社', region: '黑龙江五常', village: '民乐村', regionFull: '黑龙江五常·民乐村', disabilityType: '肢体', businessType: '种植', certStatus: 1, incomeTotal: 1965000, story: '陈大哥联合 12 户残疾人家庭成立合作社，种五常稻花香，从育秧到碾米全程自己盯。' },
  { farmerId: 5, name: '刘姐生态养殖场', region: '河南信阳', village: '郝堂村', regionFull: '河南信阳·郝堂村', disabilityType: '视力', businessType: '养殖', certStatus: 1, incomeTotal: 1652000, story: '刘姐视力受损，却记得住每一只鸡的叫声。她在林下散养土鸡，鸡蛋当天捡当天发。' },
  { farmerId: 6, name: '孙叔山货坊', region: '云南昭通', village: '洒渔村', regionFull: '云南昭通·洒渔村', disabilityType: '肢体', businessType: '加工', certStatus: 1, incomeTotal: 1387000, story: '孙叔拄着拐杖上山收木耳、采香菇，回来自家晾晒分装，把山里的味道送到城里。' },
  { farmerId: 7, name: '周叔养蜂场', region: '湖北神农架', village: '红举村', regionFull: '湖北神农架·红举村', disabilityType: '听力', businessType: '养殖', certStatus: 1, incomeTotal: 1124000, story: '周叔在神农架林区放蜂三十多年，一年只取一次蜜，蜜色深、味道醇。' },
  { farmerId: 8, name: '张大姐竹编工坊', region: '四川青神', village: '兰沟村', regionFull: '四川青神·兰沟村', disabilityType: '肢体', businessType: '手作', certStatus: 1, incomeTotal: 986000, story: '张大姐双腿不便，坐在工作台前编竹编已有二十年。每一只竹篮都出自她一个人之手。' },
];

/** 分类（一级，7 类） */
const CATEGORIES = [
  { categoryKey: 'veg', name: '时令蔬菜', heroImage: IMG.catVeg, sort: 1 },
  { categoryKey: 'fruit', name: '新鲜水果', heroImage: IMG.catFruit, sort: 2 },
  { categoryKey: 'grain', name: '生态粮油', heroImage: IMG.catGrain, sort: 3 },
  { categoryKey: 'egg', name: '散养禽蛋', heroImage: IMG.catEgg, sort: 4 },
  { categoryKey: 'dry', name: '山野干货', heroImage: IMG.catDry, sort: 5 },
  { categoryKey: 'honey', name: '天然蜂蜜', heroImage: IMG.catHoney, sort: 6 },
  { categoryKey: 'hand', name: '手作工艺', heroImage: IMG.catHand, sort: 7 },
];

/** 商品（16 个，覆盖 7 个一级分类） */
const RAW_GOODS = [
  { id: 1, cat: 'veg', name: '高山有机番茄 3斤装', price: 1280, origin: 1580, img: 'tomato', farmerId: 1, sold: 326, stock: 356, specs: [['3斤装', 1280, 200], ['5斤装', 2080, 156]] },
  { id: 2, cat: 'veg', name: '现摘菜心 2斤装', price: 890, origin: 1090, img: 'greens', farmerId: 2, sold: 214, stock: 320, specs: [['2斤装', 890, 240], ['4斤装', 1680, 80]] },
  { id: 3, cat: 'fruit', name: '红富士苹果 5斤装', price: 1990, origin: 2490, img: 'apple', farmerId: 3, sold: 189, stock: 270, specs: [['5斤装', 1990, 180], ['10斤装', 3680, 90]] },
  { id: 4, cat: 'grain', name: '生态五常大米 5kg', price: 3990, origin: 4990, img: 'rice', farmerId: 4, sold: 152, stock: 180, specs: [['5kg', 3990, 120], ['10kg', 7580, 60]] },
  { id: 5, cat: 'egg', name: '散养土鸡蛋 30枚', price: 2580, origin: 3280, img: 'eggs', farmerId: 5, sold: 278, stock: 290, specs: [['30枚装', 2580, 200], ['60枚装', 4980, 90]] },
  { id: 6, cat: 'dry', name: '野生黑木耳 250g', price: 2250, origin: 2690, img: 'fungus', farmerId: 6, sold: 96, stock: 220, specs: [['250g', 2250, 150], ['500g', 4280, 70]] },
  { id: 7, cat: 'honey', name: '深山土蜂蜜 500g', price: 5800, origin: 6800, img: 'honey', farmerId: 7, sold: 143, stock: 150, specs: [['500g', 5800, 100], ['1000g', 10800, 50]] },
  { id: 8, cat: 'hand', name: '手工竹编收纳篮', price: 4500, origin: 5500, img: 'basket', farmerId: 8, sold: 67, stock: 65, handmade: true, specs: [['标准款', 4500, 40], ['加大款', 5800, 25]] },
  { id: 9, cat: 'veg', name: '有机小白菜 1.5斤装', price: 690, origin: 890, img: 'greens', farmerId: 2, sold: 132, stock: 260, specs: [['1.5斤装', 690, 160], ['3斤装', 1280, 100]] },
  { id: 10, cat: 'fruit', name: '山地蜜桔 5斤装', price: 1680, origin: 2180, img: 'apple', farmerId: 3, sold: 201, stock: 240, specs: [['5斤装', 1680, 150], ['10斤装', 3180, 90]] },
  { id: 11, cat: 'fruit', name: '高山脆桃 3斤装', price: 2380, origin: 2980, img: 'apple', farmerId: 3, sold: 88, stock: 120, specs: [['3斤装', 2380, 80], ['6斤装', 4480, 40]] },
  { id: 12, cat: 'grain', name: '农家自磨面粉 2.5kg', price: 1880, origin: 2380, img: 'rice', farmerId: 4, sold: 76, stock: 160, specs: [['2.5kg', 1880, 110], ['5kg', 3480, 50]] },
  { id: 13, cat: 'egg', name: '流油咸鸭蛋 20枚', price: 2980, origin: 3580, img: 'eggs', farmerId: 5, sold: 118, stock: 140, specs: [['20枚装', 2980, 100], ['40枚装', 5680, 40]] },
  { id: 14, cat: 'dry', name: '深山干香菇 200g', price: 2680, origin: 3180, img: 'fungus', farmerId: 6, sold: 64, stock: 130, specs: [['200g', 2680, 90], ['400g', 4980, 40]] },
  { id: 15, cat: 'honey', name: '蜂巢蜜 350g', price: 8800, origin: 9800, img: 'honey', farmerId: 7, sold: 41, stock: 60, specs: [['350g', 8800, 40], ['700g', 16800, 20]] },
  { id: 16, cat: 'hand', name: '手工竹编果盘', price: 6800, origin: 8000, img: 'basket', farmerId: 8, sold: 53, stock: 44, handmade: true, specs: [['标准款', 6800, 28], ['加大款', 8600, 16]] },
];

/** 展开为商品表 + SKU 表（同规格同价，Q3） */
const GOODS = [];
const GOODS_SKU = [];
RAW_GOODS.forEach(function (g) {
  const farmer = FARMERS.filter(function (f) { return f.farmerId === g.farmerId; })[0] || FARMERS[0];
  const mainImage = IMG[g.img];
  const skus = g.specs.map(function (s, i) {
    const sku = {
      skuId: g.id * 100 + i + 1,
      goodsId: g.id,
      specName: s[0],
      price: s[1],
      stock: s[2],
      soldCount: Math.round(g.sold / g.specs.length),
    };
    GOODS_SKU.push(sku);
    return sku;
  });
  GOODS.push({
    goodsId: g.id,
    name: g.name,
    categoryId: g.cat,
    categoryKey: g.cat,
    farmerId: g.farmerId,
    farmerName: farmer.name,
    farmerRegion: farmer.regionFull,
    farmerDisability: farmer.disabilityType,
    farmerBusiness: farmer.businessType,
    price: g.price,
    originPrice: g.origin,
    mainImage: mainImage,
    images: [mainImage, IMG[g.img === 'basket' ? 'fungus' : 'basket'], IMG['honey']],
    tags: g.handmade ? ['助残手作', '乡村振兴', '产地直发'] : ['助残直供', '乡村振兴', '产地直发'],
    isCharity: 1,
    isHandmade: g.handmade ? 1 : 0,
    soldCount: g.sold,
    soldText: '本月卖出 ' + g.sold + ' 份',
    stock: g.stock,
    status: 1,
    sort: 100 - g.id,
    services: ['快递配送', '坏果包赔'],
    desc: '来自' + farmer.regionFull + '的' + farmer.name + '，' + farmer.businessType + '直供，订单收益直达农户。',
    skus: skus,
    // v0.4 社区电商：挂农户自己的店铺（shopId = farmerId + 12，与 mock/shops.js 对齐）
    shopId: g.farmerId > 0 && g.farmerId <= 8 ? g.farmerId + 12 : 0,
    fulfillTypes: ['delivery'],
  });
});

/**
 * 收货地址
 *
 * 批次 4 起履约只剩全国快递：不再做距离/坐标校验，经纬度仅作留档
 * （快照里保留原始选点，方便排查与演示）。
 * 开福区的远地址保留，用于验证「全国快递不看距离，远地址照样能发」。
 */
const ADDRESSES = [
  { addressId: 1, name: '杨小满', phone: '13800001234', region: '湖南省 长沙市 岳麓区', detail: '麓谷大道 88 号 创客大厦 12F', lng: 112.9455, lat: 28.1785, isDefault: 1 },
  { addressId: 2, name: '杨小满', phone: '13800001234', region: '湖南省 长沙市 开福区', detail: '湘江北路 66 号 2 栋 1803', lng: 112.9905, lat: 28.2386, isDefault: 0 },
];

/** 消息中心（仅 3 类：认证 / 订单 / 资金） */
const MESSAGES = [
  { msgId: 1, type: 'order', title: '商家已发货', content: '您的订单 20260927003 已由中通快递揽收，运单号 ZT27003881，请注意查收。', time: '2026-09-28 18:20', read: false },
  { msgId: 2, type: 'fund', scope: 'merchant', title: '农户收益已结算', content: '本期助农增收 ¥1,286.30 已由平台在次日人工打款完成。', time: '2026-09-28 09:00', read: false },
  { msgId: 3, type: 'cert', scope: 'merchant', title: '农户认证通过', content: '「李大哥家庭农场」的助残农户认证已通过审核，感谢您的支持。', time: '2026-09-26 15:42', read: true },
  { msgId: 4, type: 'order', title: '待付款提醒', content: '订单 20260930001 将在 15 分钟内自动取消，请尽快完成支付。', time: '2026-09-29 10:13', read: true },
];

/** 搜索热词 */
const HOT_KEYWORDS = ['土鸡蛋', '五常大米', '竹编', '土蜂蜜', '有机番茄', '黑木耳', '苹果'];

/**
 * 初始订单（演示数据）
 * 批次 4：履约只剩全国快递（fulfillType 恒 2），express 为真实快递轨迹。
 */
function buildInitialOrders() {
  const now = Date.now();
  const min = 60 * 1000;
  function mkItem(goodsId, skuIndex, qty) {
    const g = GOODS.filter(function (x) { return x.goodsId === goodsId; })[0];
    const sku = g.skus[skuIndex] || g.skus[0];
    return {
      goodsId: g.goodsId,
      skuId: sku.skuId,
      goodsName: g.name,
      spec: sku.specName,
      image: g.mainImage,
      price: sku.price,
      qty: qty,
      farmerId: g.farmerId,
      farmerName: g.farmerName,
      farmerIncome: Math.round(sku.price * qty * 0.75),
    };
  }
  function sumItems(items) {
    return items.reduce(function (s, i) { return s + i.price * i.qty; }, 0);
  }
  function mk(o) {
    const total = sumItems(o.items);
    // 快递费按店铺口径（演示单统一 ¥3）
    const deliveryFee = 300;
    return {
      orderNo: o.orderNo,
      userId: 1,
      status: o.status,
      createTime: o.createTime,
      payTime: o.payTime || null,
      shipTime: o.shipTime || null,
      receiveTime: o.receiveTime || null,
      finishTime: o.finishTime || null,
      cancelTime: o.cancelTime || null,
      totalAmount: total,
      freightAmount: deliveryFee,
      payAmount: total + deliveryFee,
      remark: '',
      receiverName: '杨小满',
      receiverPhone: '13800001234',
      receiverAddress: '湖南省长沙市岳麓区 麓谷大道 88 号 创客大厦 12F',
      // 批次 4 快递履约字段
      shopId: o.shopId,
      fulfillType: 2,
      deliverTime: o.deliverTime || null,
      deliveryFee: deliveryFee,
      parentOrderNo: '',
      inviterUserId: 0,
      express: o.express || null,
      refund: o.refund || null,
      items: o.items,
    };
  }
  return [
    // 待付款：快递单，创建于 3 分钟前，倒计时剩余约 12 分钟
    mk({
      orderNo: '20260930001', status: 0, createTime: now - 3 * min,
      shopId: 14,
      items: [mkItem(2, 0, 2)],
    }),
    // 待接单：快递单（超 24h 未接单，演示运营端逾期提醒）
    mk({
      orderNo: '20260928002', status: 1, createTime: now - 2 * 24 * 60 * min, payTime: now - 2 * 24 * 60 * min + 90 * 1000,
      shopId: 14,
      items: [mkItem(2, 0, 1), mkItem(9, 0, 2)],
    }),
    // 待收货：快递单，商家已发货，运输中
    mk({
      orderNo: '20260927003', status: 2, createTime: now - 3 * 24 * 60 * min, payTime: now - 3 * 24 * 60 * min + 60 * 1000,
      shipTime: now - 3 * 24 * 60 * min + 6 * 60 * min,
      deliverTime: now - 3 * 24 * 60 * min + 6 * 60 * min,
      shopId: 17,
      items: [mkItem(5, 0, 2)],
      express: {
        company: '中通快递',
        no: 'ZT60927003',
        traces: [
          { time: '2026-09-27 20:12', text: '【运输中】包裹已到达长沙转运中心，即将派送' },
          { time: '2026-09-27 18:40', text: '【已发货】包裹已交中通快递揽收' },
        ],
      },
    }),
    // 已完成：快递单，用户已确认收货
    mk({
      orderNo: '20260925004', status: 3, createTime: now - 5 * 24 * 60 * min, payTime: now - 5 * 24 * 60 * min + 60 * 1000,
      shipTime: now - 4 * 24 * 60 * min, receiveTime: now - 2 * 24 * 60 * min, finishTime: now - 2 * 24 * 60 * min,
      deliverTime: now - 4 * 24 * 60 * min,
      shopId: 19,
      items: [mkItem(7, 0, 1)],
    }),
    // 已完成：快递单，已送达
    mk({
      orderNo: '20260922005', status: 3, createTime: now - 8 * 24 * 60 * min, payTime: now - 8 * 24 * 60 * min + 30 * 1000,
      shipTime: now - 8 * 24 * 60 * min + 4 * 60 * min, receiveTime: now - 5 * 24 * 60 * min, finishTime: now - 5 * 24 * 60 * min,
      deliverTime: now - 8 * 24 * 60 * min + 4 * 60 * min,
      shopId: 15,
      items: [mkItem(3, 0, 1), mkItem(10, 0, 1)],
      express: {
        company: '韵达快递',
        no: 'YD60922005',
        traces: [
          { time: '2026-09-22 17:20', text: '【已签收】包裹已送达，感谢您的信任' },
          { time: '2026-09-22 16:45', text: '【派送中】快递员正在派送，请保持电话畅通' },
          { time: '2026-09-22 16:10', text: '【已发货】包裹已交韵达快递揽收' },
        ],
      },
    }),
    // 已退款：快递单，完成后申请售后退款
    mk({
      orderNo: '20260915006', status: 6, createTime: now - 15 * 24 * 60 * min, payTime: now - 15 * 24 * 60 * min + 30 * 1000,
      shipTime: now - 14 * 24 * 60 * min, receiveTime: now - 12 * 24 * 60 * min, finishTime: now - 12 * 24 * 60 * min,
      deliverTime: now - 14 * 24 * 60 * min,
      shopId: 18,
      items: [mkItem(6, 0, 1)],
      refund: { refundNo: 'RF20260916001', reason: '商品变质或损坏', desc: '到家后发现木耳受潮。', amount: 2250, status: 3, applyTime: '2026-09-16 10:20' },
    }),
  ];
}

/** 用户初始信息 */
const USER = {
  userId: 1,
  nickname: '爱心用户 1234',
  avatar: '',
  roleTag: '助残同行者',
  couponCount: 2,
  isLogin: false,
  // 旧口径的两列（与 server seed 同值）：只做历史留档，不参与爱心值计算 ——
  // 爱心值现在是可变现资产，存量不追溯（2026-10-27 拍板），旧值不并入新账户余额
  loveOrderCountBase: 5,
  lovePointBase: 123,
};

/* ==================================================================
 * 农户侧（助残农户端，M8）
 * 小程序端只承载「农户本人」的认证材料提交、认证状态、只读收益账单
 * 与材料访问记录；审核动作在运营端 admin-web 完成（一级审核，提交人不可自审）。
 * 合规红线：身份证号 / 残疾证号一律不入前端数据，证件材料认证通过后 24h 内删除。
 * ================================================================== */

/** 当前登录用户绑定的农户档案（默认未入驻，可完整走「提交认证 → 待审核 → 已认证」） */
const FARMER_SELF = {
  farmerId: 1,
  name: '',
  contactName: '',
  phone: '',
  region: [],
  regionText: '',
  disabilityType: '',
  disabilityLevel: 0,
  // 经营类型已删除；字段保留空串兼容旧 mock
  manageType: '',
  certStatus: -1, // -1 未入驻 / 0 待审核 / 1 已认证 / 2 已驳回
  submitTime: 0,
  certTime: 0,
  rejectReason: '',
  materialDeleted: false,
  materials: [], // [{ type, name, uploadTime }]
};

/** 收益明细种子（只读；农户到手 = 订单实付 × 供货方科目比例，与结算配置同源） */
const FARMER_INCOME_SEED = [
  { orderNo: '20260928150231', date: '2026-09-28', goodsName: '高山有机番茄 3斤装', spec: '3斤装', qty: 2, amountFen: 2560, settleStatus: 0, settleDate: '' },
  { orderNo: '20260928104412', date: '2026-09-28', goodsName: '现摘菜心 2斤装', spec: '2斤装', qty: 3, amountFen: 2670, settleStatus: 0, settleDate: '' },
  { orderNo: '20260927193005', date: '2026-09-27', goodsName: '有机小白菜 1.5斤装', spec: '1.5斤装', qty: 4, amountFen: 2760, settleStatus: 0, settleDate: '' },
  { orderNo: '20260927151220', date: '2026-09-27', goodsName: '高山有机番茄 3斤装', spec: '5斤装', qty: 1, amountFen: 2080, settleStatus: 0, settleDate: '' },
  { orderNo: '20260926180833', date: '2026-09-26', goodsName: '现摘菜心 2斤装', spec: '4斤装', qty: 2, amountFen: 3360, settleStatus: 1, settleDate: '2026-09-27' },
  { orderNo: '20260926112207', date: '2026-09-26', goodsName: '高山有机番茄 3斤装', spec: '3斤装', qty: 5, amountFen: 6400, settleStatus: 1, settleDate: '2026-09-27' },
  { orderNo: '20260925164059', date: '2026-09-25', goodsName: '有机小白菜 1.5斤装', spec: '3斤装', qty: 2, amountFen: 2560, settleStatus: 1, settleDate: '2026-09-26' },
  { orderNo: '20260925093318', date: '2026-09-25', goodsName: '现摘菜心 2斤装', spec: '2斤装', qty: 6, amountFen: 5340, settleStatus: 1, settleDate: '2026-09-26' },
  { orderNo: '20260924175902', date: '2026-09-24', goodsName: '高山有机番茄 3斤装', spec: '5斤装', qty: 3, amountFen: 6240, settleStatus: 1, settleDate: '2026-09-25' },
  { orderNo: '20260924120541', date: '2026-09-24', goodsName: '有机小白菜 1.5斤装', spec: '1.5斤装', qty: 2, amountFen: 1380, settleStatus: 1, settleDate: '2026-09-25' },
  { orderNo: '20260923182116', date: '2026-09-23', goodsName: '现摘菜心 2斤装', spec: '4斤装', qty: 1, amountFen: 1680, settleStatus: 1, settleDate: '2026-09-24' },
  { orderNo: '20260923140903', date: '2026-09-23', goodsName: '高山有机番茄 3斤装', spec: '3斤装', qty: 4, amountFen: 5120, settleStatus: 1, settleDate: '2026-09-24' },
  { orderNo: '20260922152744', date: '2026-09-22', goodsName: '有机小白菜 1.5斤装', spec: '3斤装', qty: 3, amountFen: 3840, settleStatus: 1, settleDate: '2026-09-23' },
  { orderNo: '20260922103827', date: '2026-09-22', goodsName: '现摘菜心 2斤装', spec: '2斤装', qty: 2, amountFen: 1780, settleStatus: 1, settleDate: '2026-09-23' },
  { orderNo: '20260921154403', date: '2026-09-21', goodsName: '高山有机番茄 3斤装', spec: '5斤装', qty: 12, amountFen: 24960, settleStatus: 1, settleDate: '2026-09-22' },
  { orderNo: '20260921093310', date: '2026-09-21', goodsName: '现摘菜心 2斤装', spec: '4斤装', qty: 10, amountFen: 16800, settleStatus: 1, settleDate: '2026-09-22' },
  { orderNo: '20260920162945', date: '2026-09-20', goodsName: '高山有机番茄 3斤装', spec: '3斤装', qty: 15, amountFen: 19200, settleStatus: 1, settleDate: '2026-09-21' },
  { orderNo: '20260919174002', date: '2026-09-19', goodsName: '有机小白菜 1.5斤装', spec: '1.5斤装', qty: 20, amountFen: 13800, settleStatus: 1, settleDate: '2026-09-20' },
  { orderNo: '20260919100833', date: '2026-09-19', goodsName: '现摘菜心 2斤装', spec: '2斤装', qty: 16, amountFen: 14240, settleStatus: 1, settleDate: '2026-09-20' },
  { orderNo: '20260918153921', date: '2026-09-18', goodsName: '高山有机番茄 3斤装', spec: '5斤装', qty: 8, amountFen: 16640, settleStatus: 1, settleDate: '2026-09-19' },
  { orderNo: '20260830112840', date: '2026-08-30', goodsName: '现摘菜心 2斤装', spec: '2斤装', qty: 9, amountFen: 8010, settleStatus: 1, settleDate: '2026-08-31' },
  { orderNo: '20260828094512', date: '2026-08-28', goodsName: '高山有机番茄 3斤装', spec: '3斤装', qty: 11, amountFen: 14080, settleStatus: 1, settleDate: '2026-08-29' },
  /*
   * 问题5（2026-11-27 客户拍板「切」）：补齐农户 3~8 的收益台账。
   *
   * 农户列表的「累计增收」现在按台账算，若只有农户 1/2 有流水，
   * 其余 6 户会显示 ¥0，离线演示像坏了一样。这里按各自商品补几笔真实感的单，
   * 让「各农户之和 === 平台总数」这条恒等式在演示数据里也成立。
   * 每户各带 1 笔待结算（settleStatus=0），好让「待结算/已结算」两栏都有数。
   */
  // 赵大叔果园（farmerId=3）
  { orderNo: '20260927110233', date: '2026-09-27', goodsName: '红富士苹果 5斤装', spec: '5斤装', qty: 3, amountFen: 5970, settleStatus: 0, settleDate: '' },
  { orderNo: '20260925143812', date: '2026-09-25', goodsName: '山地蜜桔 5斤装', spec: '5斤装', qty: 2, amountFen: 3360, settleStatus: 1, settleDate: '2026-09-26' },
  { orderNo: '20260918094411', date: '2026-09-18', goodsName: '高山脆桃 3斤装', spec: '3斤装', qty: 4, amountFen: 9520, settleStatus: 1, settleDate: '2026-09-19' },
  // 陈大哥合作社（farmerId=4）
  { orderNo: '20260926173320', date: '2026-09-26', goodsName: '生态五常大米 5kg', spec: '5kg', qty: 1, amountFen: 3990, settleStatus: 0, settleDate: '' },
  { orderNo: '20260920112233', date: '2026-09-20', goodsName: '农家自磨面粉 2.5kg', spec: '2.5kg', qty: 3, amountFen: 5640, settleStatus: 1, settleDate: '2026-09-21' },
  // 刘姐生态养殖场（farmerId=5）
  { orderNo: '20260925193344', date: '2026-09-25', goodsName: '散养土鸡蛋 30枚', spec: '30枚装', qty: 2, amountFen: 5160, settleStatus: 0, settleDate: '' },
  { orderNo: '20260919120455', date: '2026-09-19', goodsName: '流油咸鸭蛋 20枚', spec: '20枚装', qty: 1, amountFen: 2980, settleStatus: 1, settleDate: '2026-09-20' },
  // 孙叔山货坊（farmerId=6）
  { orderNo: '20260924150506', date: '2026-09-24', goodsName: '野生黑木耳 250g', spec: '250g', qty: 2, amountFen: 4500, settleStatus: 0, settleDate: '' },
  { orderNo: '20260917163322', date: '2026-09-17', goodsName: '深山干香菇 200g', spec: '200g', qty: 1, amountFen: 2680, settleStatus: 1, settleDate: '2026-09-18' },
  // 周叔养蜂场（farmerId=7）
  { orderNo: '20260923174411', date: '2026-09-23', goodsName: '深山土蜂蜜 500g', spec: '500g', qty: 1, amountFen: 5800, settleStatus: 0, settleDate: '' },
  { orderNo: '20260916101122', date: '2026-09-16', goodsName: '蜂巢蜜 350g', spec: '350g', qty: 1, amountFen: 8800, settleStatus: 1, settleDate: '2026-09-17' },
  // 张大姐竹编工坊（farmerId=8）
  { orderNo: '20260922183311', date: '2026-09-22', goodsName: '手工竹编收纳篮', spec: '标准款', qty: 1, amountFen: 4500, settleStatus: 0, settleDate: '' },
  { orderNo: '20260915140022', date: '2026-09-15', goodsName: '手工竹编果盘', spec: '加大款', qty: 1, amountFen: 8600, settleStatus: 1, settleDate: '2026-09-16' },
];

const FARMER_INCOME = FARMER_INCOME_SEED.map(function (r, i) {
  /*
   * 问题5（2026-11-27 客户拍板「切」）：给每条收益补 farmerId，
   * 让农户列表/详情的「累计增收」也能按台账算 —— 与服务端 farmerFund 同口径，
   * 离线演示不能比真实后端多出一笔「对不上账」的静态数字。
   * 按 goodsName 反查 GOODS 得到归属农户，查不到就归到 farmerSelf（farmerId=1）。
   */
  const g = GOODS.filter(function (x) { return x.name === r.goodsName; })[0];
  return {
    incomeId: i + 1,
    farmerId: g ? g.farmerId : 1,
    orderNo: r.orderNo,
    date: r.date,
    goodsName: r.goodsName,
    spec: r.spec,
    qty: r.qty,
    amountFen: r.amountFen,
    // 供货方科目比例来自结算配置层（默认 70%）；不再有 0.68 硬编码
    incomeFen: Math.round(r.amountFen * SET.supplierRateBp() / 10000),
    settleStatus: r.settleStatus,
    settleDate: r.settleDate,
  };
});

/** 材料访问记录（合规留痕；初始为空，认证提交后由审核动作写入） */
const FARMER_MATERIAL_LOGS = [];

/** 图片曝光卡已下线；曝光集合只承载视频加热订单。 */
const EXPOSURES = [];

/** 首页纯视频流的演示记录：每条绑定一个商家和一个商品。 */
const STORY_VIDEOS = [
  {
    storyVideoId: 1, farmerId: 1, shopId: 13, goodsId: 1,
    displayName: '李大哥高山有机番茄', title: '清晨果园里的第一筐番茄',
    description: '演示视频记录，实际视频由运营端批量上传并转码。',
    sourceName: 'demo-1.mp4', sourceUrl: '/uploads/demo-1.mp4',
    videoUrl: '/uploads/demo-1.mp4', posterUrl: '/assets/images/goods-tomato.jpg',
    durationSec: 18, width: 720, height: 1280, bytes: 0,
    status: 'ready', enabled: true, sort: 20, errorMessage: '', attemptCount: 1,
    uploadAdminName: '超级管理员', publishTime: 1,
    createTime: '2026-11-06 09:00:00', updateTime: '2026-11-06 09:00:00',
  },
  {
    storyVideoId: 2, farmerId: 2, shopId: 14, goodsId: 2,
    displayName: '王阿姨散养禽蛋', title: '山里散养的一天',
    description: '演示视频记录，实际视频由运营端批量上传并转码。',
    sourceName: 'demo-2.mp4', sourceUrl: '/uploads/demo-2.mp4',
    videoUrl: '/uploads/demo-2.mp4', posterUrl: '/assets/images/goods-eggs.jpg',
    durationSec: 24, width: 720, height: 1280, bytes: 0,
    status: 'ready', enabled: true, sort: 10, errorMessage: '', attemptCount: 1,
    uploadAdminName: '超级管理员', publishTime: 1,
    createTime: '2026-11-06 09:05:00', updateTime: '2026-11-06 09:05:00',
  },
];

/** 招商线索（供货人表单）：初始为空，由 C 端提交产生 */
const LEADS = [];

/**
 * 荣誉证书 → 捐赠证书（2026-11-02 收口）：只保留捐赠证书。
 * 铺 2 张历史证书（userId=1 名下，其中 1 张已作废演示状态），
 * 对应的捐赠单也铺在 DONATIONS 里 —— 证书的金额 / 第 N 位 / 配图都从捐赠单联查，
 * 没有捐赠单的证书在页面上只剩「感谢你与乡善集携手」兜底文案。
 * 注：这两笔是**展示用历史捐赠**，不参与爱心值账户流水（mock 从 SEED-* 入账起步），
 * 余额与捐赠记录的绝对值不做对账，只保证捐赠后的增量一致。
 */
const DONATIONS = [
  {
    id: 2, donationNo: 'DN20261021112233', userId: 1, loveAmount: 200, amountFen: 2000,
    platformFen: 400, merchantFen: 1600, loveRate: 10, targetFarmerId: 1,
    createTime: '2026-10-21 11:50:00',
  },
  {
    id: 1, donationNo: 'DN20261015093001', userId: 1, loveAmount: 100, amountFen: 1000,
    platformFen: 200, merchantFen: 800, loveRate: 10, targetFarmerId: 0,
    createTime: '2026-10-15 09:30:00',
  },
];

const CERTIFICATES = [
  {
    id: 1, certNo: 'CERT-2026-0001', userId: 1, holderName: '爱心用户 1234',
    type: 1, refNo: 'DN20261021112233', title: '爱心捐赠 20.00 元 · 捐赠证书',
    issueTime: '2026-10-21 12:00:00', status: 1,
    revokeNote: '', revokeAdminName: '', createTime: '2026-10-21 12:00:00',
  },
  {
    id: 2, certNo: 'CERT-2026-0002', userId: 1, holderName: '爱心用户 1234',
    type: 1, refNo: 'DN20261015093001', title: '爱心捐赠 10.00 元 · 捐赠证书',
    issueTime: '2026-10-15 09:31:00', status: 0,
    revokeNote: '信息有误，重新颁发', revokeAdminName: '运营管理员', createTime: '2026-10-15 09:31:00',
  },
];

module.exports = {
  IMG: IMG,
  FARMERS: FARMERS,
  CATEGORIES: CATEGORIES,
  GOODS: GOODS,
  GOODS_SKU: GOODS_SKU,
  ADDRESSES: ADDRESSES,
  MESSAGES: MESSAGES,
  DONATIONS: DONATIONS,
  CERTIFICATES: CERTIFICATES,
  HOT_KEYWORDS: HOT_KEYWORDS,
  USER: USER,
  FARMER_SELF: FARMER_SELF,
  FARMER_INCOME: FARMER_INCOME,
  FARMER_MATERIAL_LOGS: FARMER_MATERIAL_LOGS,
  EXPOSURES: EXPOSURES,
  STORY_VIDEOS: STORY_VIDEOS,
  LEADS: LEADS,
  buildInitialOrders: buildInitialOrders,
};

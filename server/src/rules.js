/**
 * 业务规则与响应组装（服务端唯一口径）
 *
 * 文档要求「两端不得各自实现」的口径全部在这里：
 * 订单状态机 / 运费试算 / 爱心值 / 助残增收累计 / 农户认证状态与材料保留。
 */

const store = require('./store');
const util = require('./util');
const fulfill = require('./fulfill');
// 地区文本去重（直辖市省名市名同名 → 「天津市 天津市 武清区」压成「天津市武清区」）
const regionText = require('./regionText');
// 问题5：农户资金口径统一（累计带动增收 / 待结算走 farmer_income 台账）
const farmerFund = require('./farmerFund');

const CONST = {
  /** 待付款超时（默认 15 分钟；可用 XZ_ORDER_TIMEOUT_MS 覆盖，便于自动化测试） */
  ORDER_TIMEOUT_MS: parseInt(process.env.XZ_ORDER_TIMEOUT_MS, 10) || 15 * 60 * 1000,
  MAX_CART_QTY: 99,
  // 旧口径「每完成 1 单 +1 爱心值」的常量已删：爱心值改由 loveValue 按金额 × 汇率计算，
  // 留着它早晚有人拿去做乘法（2026-10-27 存量不追溯时一并清掉）
  MATERIAL_RETENTION_MS: 24 * 60 * 60 * 1000,
  PAGE_SIZE: 10,
  MAX_PAGE_SIZE: 50,
};

const ORDER_STATUS = {
  0: { text: '待付款', tone: 'amber', mpActions: ['pay', 'cancel'] },
  1: { text: '待接单', tone: 'green', mpActions: ['detail'] },
  2: { text: '待收货', tone: 'green', mpActions: ['logistics', 'confirm'] },
  3: { text: '已完成', tone: 'ink', mpActions: ['detail', 'refund'] },
  4: { text: '已取消', tone: 'ink3', mpActions: ['detail'] },
  5: { text: '售后中', tone: 'amber', mpActions: ['detail'] },
  6: { text: '已退款', tone: 'ink3', mpActions: ['detail'] },
};

const TAB_STATUS_MAP = { all: null, pay: 0, ship: 1, receive: 2, done: 3, refund: 6 };

const CATEGORY_META = {
  veg: { icon: 'cat-veg', iconColor: 'green', bg: '#E4F1E9' },
  fruit: { icon: 'cat-fruit', iconColor: 'amber600', bg: '#FBEEE0' },
  grain: { icon: 'cat-grain', iconColor: 'brown', bg: '#EFEBDD' },
  egg: { icon: 'cat-egg', iconColor: 'amber700', bg: '#FBEEDD' },
  dry: { icon: 'cat-dry', iconColor: 'gray', bg: '#EDE9DE' },
  honey: { icon: 'cat-honey', iconColor: 'honey', bg: '#FDF3DC' },
  hand: { icon: 'cat-hand', iconColor: 'brown2', bg: '#EFE9DC' },
};

const FARMER_CERT_STATUS = {
  0: { text: '待审核', tone: 'amber', desc: '材料已提交，运营会在 1 个工作日内完成审核' },
  1: { text: '已认证', tone: 'green', desc: '认证已通过，商品可正常上架销售' },
  2: { text: '已驳回', tone: 'red', desc: '认证未通过，请根据驳回原因补充材料后重新提交' },
};

const FARMER_CERT_NONE = {
  text: '未入驻',
  tone: 'ink3',
  desc: '完成助残农户认证后即可开店卖货，订单收益直达本人账户',
};

const DISABILITY_TYPES = ['肢体残疾', '听力障碍', '言语残疾', '视力残疾'];
const MANAGE_TYPES = ['种植', '养殖', '加工', '手作'];

const FARMER_MATERIAL_TYPES = [
  { key: 'id_card', name: '身份证正面', required: true, desc: '仅用于身份核验，认证通过后 24 小时内自动删除' },
  { key: 'disability_card', name: '残疾人证', required: true, desc: '仅用于助残身份核验，通过后 24 小时内自动删除' },
  {
    key: 'food_license',
    name: '食品/生鲜类目资质',
    required: false,
    // 种养/加工属于食品类目，按微信审核要求必须提供；纯手作不强制
    requiredForManageTypes: ['种植', '养殖', '加工'],
    desc: '农产品/食品类必传：食品生产/经营许可证或生鲜类目资质；手作类可上传作品或经营资质',
  },
  { key: 'farm_photo', name: '种养 / 工坊实拍', required: false, desc: '选填，用于商品主图与农户故事素材' },
];

/**
 * 平台数据基线（上线前由运营维护的历史累计）
 * 真实运营后基线归零，全部由库内数据累计得出。
 */
const PLATFORM_BASE = {
  incomeFen: 128000000, // ¥128 万（历史累计助残增收）
  farmerCount: 39,
  villageCount: 5,
};

/* ---------------- 通用 ---------------- */

function findGoods(goodsId) {
  return store.load().goods.filter(function (g) { return String(g.goodsId) === String(goodsId); })[0];
}

/**
 * 商品是否售罄（该商品下所有 SKU 都无货）
 * 用途：售罄后自动停止佣金分发（US29「避免卖空后仍产生推广承诺」）
 */
function isSoldOut(d, goodsId) {
  const g = (d && d.goods ? d.goods : []).filter(function (x) {
    return String(x.goodsId) === String(goodsId);
  })[0];
  if (!g) return false;
  const skus = (d.skus || []).filter(function (s) { return String(s.goodsId) === String(g.goodsId); });
  if (!skus.length) return Number(g.stock || 0) <= 0;
  return skus.every(function (s) { return Number(s.stock || 0) <= 0; });
}

function findSku(skuId) {
  return store.load().skus.filter(function (s) { return String(s.skuId) === String(skuId); })[0];
}

function findOrder(orderNo) {
  return store.load().orders.filter(function (o) { return String(o.orderNo) === String(orderNo); })[0];
}

function paginate(list, pageNum, pageSize) {
  const pn = Math.max(1, parseInt(pageNum, 10) || 1);
  const ps = Math.min(CONST.MAX_PAGE_SIZE, Math.max(1, parseInt(pageSize, 10) || CONST.PAGE_SIZE));
  const start = (pn - 1) * ps;
  return {
    list: list.slice(start, start + ps),
    total: list.length,
    pageNum: pn,
    pageSize: ps,
    hasMore: start + ps < list.length,
  };
}

/** 库存扣减 / 释放（direction = 1 扣减，-1 释放） */
function changeStock(items, direction) {
  items.forEach(function (it) {
    const sku = findSku(it.skuId);
    if (sku) sku.stock = Math.max(0, sku.stock - direction * it.qty);
    const g = findGoods(it.goodsId);
    if (g) g.stock = Math.max(0, g.stock - direction * it.qty);
  });
}

/* ---------------- 商品 / 订单视图 ---------------- */

function briefGoods(g, d) {
  const stock = Number(g.stock || 0);
  return {
    goodsId: g.goodsId,
    // 卡片要能跳回「她的店」：用 farmerId，别用 farmerName 反查（同名会串）
    farmerId: Number(g.farmerId || 0),
    name: g.name,
    categoryKey: g.categoryKey,
    price: g.price,
    originPrice: g.originPrice,
    mainImage: g.mainImage,
    soldText: g.soldText,
    soldCount: g.soldCount,
    stock: g.stock,
    /*
     * 售罄即停止推广分发（US29）：前端据此隐藏「分享得爱心值」入口。
     * 传 d 时用 isSoldOut（以 SKU 行为准），不传则退回 goods.stock 聚合值，
     * 保证列表、详情、下单校验三处判定同源，不会出现「详情说售罄、列表还能分享」。
     */
    soldOut: d ? isSoldOut(d, g.goodsId) : stock <= 0,
    tag: g.isHandmade ? '助残手作' : '助残直供',
    isHandmade: !!g.isHandmade,
    farmerName: g.farmerName,
    farmerRegion: g.farmerRegion,
    status: g.status,
    // v0.4 社区电商：列表卡片快捷加购要能带上门店归属，否则结算页会
    // 误报「部分商品未关联门店，暂时无法下单」（与 wx-app/mock 的 briefGoods 同口径）
    shopId: Number(g.shopId || 0),
    isCommunity: Number(g.shopId || 0) > 0,
    fulfillTypes: g.fulfillTypes || [],
    defaultSku: g.skus && g.skus.length
      ? { skuId: g.skus[0].skuId, spec: g.skus[0].specName, price: g.skus[0].price, stock: g.skus[0].stock }
      : null,
  };
}

/**
 * 履约视图（批次 4：全国快递；fulfillType=1 自提已下线，仅为旧数据兼容保留文案）
 */
function fulfillView(o, d) {
  const ft = Number(o.fulfillType || 0);
  // 老路径（fulfillType=0，v0.4 之前的农产物流单）没有门店履约信息：
  // 一律返回 null，让 C 端 / 运营端按「无履约块」渲染（历史单零改动）。
  if (ft !== 1 && ft !== 2) return null;
  const shops = (d && d.shops) || [];
  const shop = shops.filter(function (s) { return s.shopId === Number(o.shopId); })[0] || null;
  return {
    type: ft,
    typeName: ft === 2 ? '全国快递' : '到店自提',
    shopId: Number(o.shopId || 0),
    shopName: shop ? shop.name : '',
    shopAddress: shop ? shop.address || '' : '',
    shopPhone: shop ? shop.phone || '' : '',
    deliveryFee: Number(o.deliveryFee || 0),
    deliverTimeText: o.deliverTime ? util.formatTime(o.deliverTime, 'YYYY-MM-DD HH:mm') : '',
    // 用户侧提示文案（自提分支只为旧数据兜底，新单不会出现）
    tips: ft === 1
      ? '该订单为历史自提订单'
      : (o.status === 2
        ? '包裹已发出，请注意查收'
        : '产地直发，' + (Number(o.deliveryFee || 0) > 0
          ? '运费 ¥' + (Number(o.deliveryFee) / 100).toFixed(2)
          : '免运费')),
  };
}

function orderBrief(o, d) {
  const st = ORDER_STATUS[o.status] || {};
  return {
    orderNo: o.orderNo,
    status: o.status,
    statusText: d ? fulfill.statusText(o) : st.text,
    fulfillType: Number(o.fulfillType || 0),
    fulfill: d ? fulfillView(o, d) : null,
    createTime: o.createTime,
    createTimeText: util.formatTime(o.createTime, 'YYYY-MM-DD HH:mm'),
    payAmount: o.payAmount,
    totalQty: o.items.reduce(function (s, i) { return s + i.qty; }, 0),
    items: o.items.map(function (i) {
      return { goodsId: i.goodsId, goodsName: i.goodsName, spec: i.spec, image: i.image, price: i.price, qty: i.qty };
    }),
    actions: d ? fulfill.mpActions(o) : (st.mpActions || []),
    adminActions: d ? fulfill.adminActions(o) : null,
    expireAt: o.status === 0 ? o.createTime + CONST.ORDER_TIMEOUT_MS : null,
  };
}

function orderDetail(o, d) {
  const st = ORDER_STATUS[o.status] || {};
  return Object.assign(orderBrief(o, d), {
    totalAmount: o.totalAmount,
    freightAmount: o.freightAmount,
    remark: o.remark,
    receiverName: o.receiverName,
    receiverPhone: o.receiverPhone,
    receiverAddress: o.receiverAddress,
    payTimeText: o.payTime ? util.formatTime(o.payTime, 'YYYY-MM-DD HH:mm:ss') : '',
    shipTimeText: o.shipTime ? util.formatTime(o.shipTime, 'YYYY-MM-DD HH:mm:ss') : '',
    receiveTimeText: o.receiveTime ? util.formatTime(o.receiveTime, 'YYYY-MM-DD HH:mm:ss') : '',
    // 只有商家配送单（fulfillType=2）才有「配送轨迹」；
    // 老路径历史单里残留的快递公司 / 运单号一律不下发（老路径已删除）
    express: Number(o.fulfillType || 0) === 2 ? o.express : null,
    refund: o.refund
      ? {
          refundNo: o.refund.refundNo,
          reason: o.refund.reason,
          desc: o.refund.desc,
          amount: o.refund.amount,
          status: o.refund.status,
          statusText: o.refund.status === 3 ? '已退款' : '处理中',
          applyTime: o.refund.applyTime,
          finishTime: o.refund.finishTime || '',
        }
      : null,
    items: o.items,
  });
}

/**
 * 用户资料口径
 *
 * 爱心订单数 = 历史累计（`love_order_count_base`）+ 平台内已完成订单数。
 * 爱心值 = **新账户余额**（`love_accounts.balance`），唯一口径见 `loveValue`。
 *
 * 旧口径（Q9「每完成 1 单 +1」）已废止：爱心值现在是可变现资产（10 爱心值 = 1 元、能换零钱），
 * 沿用它会让同一屏出现两个数 —— 我的页优先读 `/love/summary`，接口失败时回退这里的旧计数，
 * 网络一抖数字就从余额跳成旧值。`love_point_base` 只做历史留档，**不参与任何展示与计算**
 * （存量不追溯，2026-10-27 客户拍板）。
 */
function profilePayload(d, user) {
  // 多用户改造（A3，2026-10-28）：签名加 user（调用方传 ctx.user / 登录用户），
  // 「已完成订单数」按该用户过滤（原来数的是全平台订单，单用户时代凑巧等价）
  const u = user || (d.users || [])[0];
  const completed = d.orders.filter(function (o) {
    return o.status === 3 && Number(o.userId) === Number(u.userId);
  }).length;
  // 延迟 require：loveValue 顶部 require 了本模块，放顶层会成环
  const account = require('./loveValue').findAccount(d, u.userId);
  // 头像勋章角标：最近点亮的一枚 + 总数（我的页直接读 profile.medal）
  const medalSummary = require('./medal').summaryOf(d, 'user', u.userId);
  return {
    userId: u.userId,
    nickname: u.nickname,
    avatar: u.avatar,
    roleTag: u.roleTag,
    couponCount: u.couponCount,
    loveOrderCount: (u.loveOrderCountBase || 0) + completed,
    lovePoint: account ? Number(account.balance) || 0 : 0,
    isLogin: u.isLogin,
    medal: medalSummary,
  };
}

/** 平台数据：助残增收累计 = 历史基线 + 已完成订单农户收益；帮扶户数 / 覆盖乡村由库内计算 */
function platformStat(d) {
  const certified = d.farmers.filter(function (f) { return f.certStatus === 1; });
  const villages = {};
  certified.forEach(function (f) { villages[f.regionFull] = 1; });
  return {
  /*
   * 问题5（2026-11-27 客户拍板「切」）：平台「累计带动增收」与农户卡片同口径，
   * 统一走 farmer_income 台账（farmerFund），不再用 PLATFORM_BASE 历史基数 + 订单实算。
   *
   * 原因：农户卡片已经切成台账口径，平台总数若还带历史基数，
   * 就会出现「所有农户加起来 ≠ 平台总数」，买家一对就穿帮。
   * farmerCount / villageCount 是**人数/村数**，不是钱，保留历史基数口径不变。
   */
    incomeTotal: farmerFund.platformSummary(d).incomeTotalFen,
    farmerCount: PLATFORM_BASE.farmerCount + certified.length,
    villageCount: PLATFORM_BASE.villageCount + Object.keys(villages).length,
  };
}

/* ---------------- 农户侧 ---------------- */

function materialTypeMeta(key) {
  return FARMER_MATERIAL_TYPES.filter(function (t) { return t.key === key; })[0] || { key: key, name: key, desc: '' };
}

function certMeta(status) {
  if (status === -1 || status === undefined || status === null) return FARMER_CERT_NONE;
  return FARMER_CERT_STATUS[status] || FARMER_CERT_NONE;
}

function farmerIncomeRow(r) {
  // Number() 兜底：老数据 settleStatus 可能是字符串 '1'，严格比较会把已结算算成待结算
  const settled = Number(r.settleStatus) === 1;
  return Object.assign({}, r, { settleText: settled ? '已结算' : '待结算', settleTone: settled ? 'green' : 'amber' });
}

/**
 * 多商家账号（二期）：按登录用户解析所属商家档案。
 * 认领过（farmers.userId 命中）→ 返回该记录；否则返回 null（调用方回退 farmerSelf 单例）。
 */
function resolveFarmerOf(d, userId) {
  const id = Number(userId || 0);
  if (!id) return null;
  return (d.farmers || []).filter(function (f) { return Number(f.userId || 0) === id; })[0] || null;
}

function farmerIncomeSummary(d, farmerId) {
  // 认领商家：收益按其 farmerId 从 farmerIncome 台账取；未认领保持原单例口径
  const fid = Number(farmerId || 0);
  const list = fid
    ? (d.farmerIncome || []).filter(function (r) { return Number(r.farmerId) === fid; })
    : (d.farmerSelf.certStatus === 1 ? d.farmerIncome : []);
  const month = util.formatTime(Date.now(), 'YYYY-MM');
  let total = 0;
  let monthTotal = 0;
  let pending = 0;
  let settled = 0;
  list.forEach(function (r) {
    total += r.incomeFen;
    if (String(r.date).slice(0, 7) === month) monthTotal += r.incomeFen;
    // Number() 兜底：老数据 settleStatus 可能是字符串 '0'，严格比较会让待结算漏算（与 farmerFund 拆分）
    if (Number(r.settleStatus) === 0) pending += r.incomeFen;
    else settled += r.incomeFen;
  });
  return {
    incomeTotalFen: total,
    /*
     * 问题5（核心财务 Bug）：这三个数都来自 `farmer_income` 台账**同一份资金事实**，
     * 恒等式 incomeTotalFen ≡ settledFen + pendingSettleFen 必须成立。
     *
     * 以前运营端农户页看的是 `farmers.incomeTotal` 静态字段（种子里写死的数），
     * 后台资金/结算/商家钱款明细都查不到那笔钱，只有小程序农户中心能查到 —— 数据孤岛。
     * 现在 admin/farmer.js 也走 farmerFund（同一份台账），三端不再分叉。
     *
     * 注意这里**不要**改成 farmerFund.overview(d, fid)：fid=0（未认领的单例农户）
     * 口径是「farmerSelf 已认证才统计」，而 overview(0) 会把全平台台账都算进来，
     * 会让未认证用户看到全平台合计、却 orderCount=0 的自相矛盾数据。
     */
    incomeTotalFen: total,
    monthIncomeFen: monthTotal,
    pendingSettleFen: pending,
    settledFen: settled,
    orderCount: list.length,
  };
}

function farmerCenterPayload(d, userId) {
  const f = resolveFarmerOf(d, userId) || d.farmerSelf;
  const meta = certMeta(f.certStatus);
  const summary = farmerIncomeSummary(d, resolveFarmerOf(d, userId) ? f.farmerId : 0);
  const goodsCount = d.goods.filter(function (g) {
    return g.farmerId === f.farmerId && g.status === 1;
  }).length;
  // 收到的关爱人数（去重用户，careLogs 由「关爱他一下」写入；内联统计避免 require 环）
  const _careLogs = d.careLogs || [];
  const _careUsers = {};
  _careLogs.forEach(function (x) { if (Number(x.farmerId) === Number(f.farmerId)) _careUsers[x.userId] = 1; });
  return {
    farmerId: f.farmerId,
    name: f.name || '',
    contactName: f.contactName || '',
    phoneMasked: util.maskPhone(f.phone),
    regionText: f.regionText || '',
    disabilityType: f.disabilityType || '',
    manageType: f.manageType || '',
    certStatus: f.certStatus,
    certText: meta.text,
    certTone: meta.tone,
    certDesc: meta.desc,
    // 认证进度用：提交时间 / 出结果时间（脱敏口径下仍可展示到分钟）
    submitTimeText: f.submitTime ? util.formatTime(f.submitTime, 'YYYY-MM-DD HH:mm') : '',
    certTimeText: f.certTime ? util.formatTime(f.certTime, 'YYYY-MM-DD HH:mm') : '',
    rejectReason: f.rejectReason || '',
    materialDeleted: !!f.materialDeleted,
    // 隐私开关（关爱者头像是否对他人可见，缺省开）：农户中心「关爱隐私」开关的初始值
    careListVisible: !(f.careListVisible === false || f.careListVisible === 0),
    stat: Object.assign({ goodsCount: goodsCount, materialCount: f.materials.length, careReceived: Object.keys(_careUsers).length }, summary),
    // 残友勋章（批次 G）：农户中心展示已点亮的勋章（开门迎客等）
    medals: (function () {
      const medal = require('./medal');
      return medal.grantedListOf(d, medal.GROUP.FARMER, f.farmerId);
    })(),
    // 「谁支持了我」（二期 · 定向捐赠公示，脱敏）：残友端农户中心与店铺主页同源
    supporters: farmerSupportersOf(d, f.farmerId, 10),
  };
}

/** C 端认证档案：**不下发**身份证号 / 残疾证号 */
function farmerCertPayload(d, userId) {
  const f = resolveFarmerOf(d, userId) || d.farmerSelf;
  const meta = certMeta(f.certStatus);
  return {
    farmerId: f.farmerId,
    name: f.name || '',
    contactName: f.contactName || '',
    phone: f.phone || '',
    phoneMasked: util.maskPhone(f.phone),
    region: f.region || [],
    regionText: f.regionText || '',
    disabilityType: f.disabilityType || '',
    manageType: f.manageType || '',
    certStatus: f.certStatus,
    certText: meta.text,
    certTone: meta.tone,
    certDesc: meta.desc,
    submitTimeText: f.submitTime ? util.formatTime(f.submitTime, 'YYYY-MM-DD HH:mm') : '',
    certTimeText: f.certTime ? util.formatTime(f.certTime, 'YYYY-MM-DD HH:mm') : '',
    rejectReason: f.rejectReason || '',
    materialDeleted: !!f.materialDeleted,
    materials: f.materials.map(function (m) {
      const t = materialTypeMeta(m.type);
      return {
        type: m.type,
        name: m.name,
        url: m.url || '',
        typeText: t.name,
        desc: t.desc,
        uploadTimeText: m.uploadTime ? util.formatTime(m.uploadTime, 'YYYY-MM-DD HH:mm') : '',
      };
    }),
    materialTypes: FARMER_MATERIAL_TYPES,
    disabilityTypes: DISABILITY_TYPES,
    manageTypes: MANAGE_TYPES,
    retentionHours: 24,
    idCardNo: undefined,          // 显式声明：不下发
    disabilityCardNo: undefined,  // 显式声明：不下发
  };
}

/** 农户列表（助残专区）：仅脱敏字段（残疾类型 + 省·市·村） */
function farmerBrief(d, f) {
  return {
    farmerId: f.farmerId,
    name: f.name,
    region: regionText.dedupeRegionText(f.regionFull || f.regionText || ''),
    disabilityType: f.disabilityType,
    businessType: f.businessType,
    /*
     * 问题5（2026-11-27 客户拍板「切」）：C 端「累计增收」也统一走 farmer_income 台账，
     * 不再读 farmers.incomeTotal 那个种子里写死的静态字段。
     * 三端（运营端 / 商家 / 小程序）从此看的是同一笔钱，运营能对得上账。
     */
    incomeTotal: farmerFund.overview(d, f.farmerId).incomeTotalFen,
    certStatus: f.certStatus,
    storyBrief: f.story ? f.story.slice(0, 48) + '…' : '',
  };
}

/**
 * 店铺公示「谁支持了我」（二期 · 定向捐赠公示）：
 * 取 targetFarmerId 命中的捐赠（donations 是 unshift 插入，新记录在前），
 * 昵称脱敏后公示 —— 金额与时间可展示，绝不带手机号 / userId 等可回溯字段。
 */
function maskNickname(nick) {
  const n = String(nick || '').trim() || '爱心用户';
  // 按码点切，不按 UTF-16 单元：emoji 开头的昵称用 slice 会切出半个代理对，公示位直接乱码
  const chars = Array.from(n);
  if (chars.length <= 2) return chars[0] + '**';
  return chars[0] + '**' + chars[chars.length - 1];
}

function farmerSupportersOf(d, farmerId, limit) {
  const list = (d.donations || [])
    .filter(function (x) { return Number(x.targetFarmerId) === Number(farmerId); });
  const totalLove = list.reduce(function (m, x) { return m + (Number(x.loveAmount) || 0); }, 0);
  return {
    total: list.length,
    totalLove: totalLove,
    list: list.slice(0, Number(limit || 10)).map(function (x) {
      const u = (d.users || []).filter(function (v) { return Number(v.userId) === Number(x.userId); })[0];
      return {
        nickname: maskNickname(u && u.nickname),
        loveAmount: Number(x.loveAmount) || 0,
        time: x.createTime ? String(x.createTime).slice(0, 10) : '',
      };
    }),
  };
}

/** 农户故事详情（合规：仅脱敏字段 + 授权说明） */
function farmerDetail(d, f) {
  return {
    farmerId: f.farmerId,
    name: f.name,
    region: regionText.dedupeRegionText(f.regionFull || f.regionText || ''),
    disabilityType: f.disabilityType,
    businessType: f.businessType,
    // 问题5：C 端「累计增收」与列表同口径走台账（farmerFund），不再读静态 incomeTotal
    incomeTotal: farmerFund.overview(d, f.farmerId).incomeTotalFen,
    // P1-8（2026-11-04）：详情必须与 list 同口径带 certStatus，否则用户从列表点进
    // 主页反而看不到「已认证」标识 —— 信任感恰好在关键节点断掉
    certStatus: f.certStatus,
    story: f.story,
    authNote: '本故事已取得农户本人书面授权后发布',
  };
}

module.exports = {
  CONST,
  ORDER_STATUS,
  TAB_STATUS_MAP,
  CATEGORY_META,
  FARMER_CERT_STATUS,
  FARMER_CERT_NONE,
  DISABILITY_TYPES,
  MANAGE_TYPES,
  FARMER_MATERIAL_TYPES,
  PLATFORM_BASE,
  findGoods,
  isSoldOut,
  findSku,
  findOrder,
  paginate,
  changeStock,
  briefGoods,
  orderBrief,
  orderDetail,
  fulfillView,
  fulfillStatusText: fulfill.statusText,
  profilePayload,
  platformStat,
  materialTypeMeta,
  certMeta,
  farmerIncomeRow,
  farmerIncomeSummary,
  farmerCenterPayload,
  resolveFarmerOf,
  farmerSupportersOf,
  maskNickname,
  farmerCertPayload,
  farmerBrief,
  farmerDetail,
};

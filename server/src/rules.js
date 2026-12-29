/**
 * 业务规则与响应组装（服务端唯一口径）
 *
 * 文档要求「两端不得各自实现」的口径全部在这里：
 * 订单状态机 / 运费试算 / 爱心值 / 助残增收累计 / 农户认证状态与材料保留。
 */

const store = require('./store');
const util = require('./util');
const fulfill = require('./fulfill');
const config = require('./config');
const goodsReviews = require('./goodsReviews');
const addressText = require('./addressText');
// 地区文本去重（直辖市省名市名同名 → 「天津市 天津市 武清区」压成「天津市武清区」）
const regionTextUtil = require('./regionText');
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
  MAX_PAGE_SIZE: 100,
};

const ORDER_STATUS = {
  0: { text: '待付款', tone: 'amber', mpActions: ['pay', 'cancel'] },
  1: { text: '待发货', tone: 'green', mpActions: ['detail', 'cancel'] },
  2: { text: '待收货', tone: 'green', mpActions: ['logistics', 'confirm', 'refund'] },
  3: { text: '已完成', tone: 'ink', mpActions: ['detail', 'refund'] },
  4: { text: '已取消', tone: 'ink3', mpActions: ['detail'] },
  5: { text: '售后中', tone: 'amber', mpActions: ['detail'] },
  6: { text: '已退款', tone: 'ink3', mpActions: ['detail'] },
};

// 「售后」Tab 看的是正在处理中的状态 5；6 是退款已完成，不能拿它当售后入口。
const TAB_STATUS_MAP = { all: null, pay: 0, ship: 1, receive: 2, done: 3, refund: 5 };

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
  desc: '完成助残农户认证后即可经营店铺、上架商品并处理订单售后',
};

const DISABILITY_TYPES = ['肢体残疾', '听力障碍', '言语残疾', '视力残疾'];
/** 残疾等级 1-4（1 级最重）。0 = 未填 */
const DISABILITY_LEVELS = ['1级', '2级', '3级', '4级'];
/**
 * 经营类型已于 2026-11-06 删除（会议拍板）。
 * 导出空数组只为兼容仍引用 MANAGE_TYPES 的老代码/ mock，不要再往里加值。
 */
const MANAGE_TYPES = [];

/**
 * 残疾展示文案：「肢体残疾 + 2」→「肢体二级」。
 * 听障/言语的“障碍”“残疾”后缀在口语里通常省略，统一去掉后接等级。
 */
function disabilityText(type, level) {
  const base = String(type || '').replace(/残疾|障碍/g, '').trim() || '残疾';
  const n = Number(level || 0);
  if (n >= 1 && n <= 4) return base + DISABILITY_LEVELS[n - 1];
  return String(type || '').trim() || '';
}

const FARMER_MATERIAL_TYPES = [
  { key: 'id_card_front', name: '身份证正面', required: true, desc: '仅用于身份核验，认证通过后 24 小时内自动删除' },
  { key: 'id_card_back', name: '身份证反面', required: true, desc: '仅用于身份核验，认证通过后 24 小时内自动删除' },
  { key: 'disability_card', name: '残疾人证', required: true, desc: '仅用于助残身份核验，通过后 24 小时内自动删除' },
  { key: 'food_license', name: '食品加工资质', required: false, desc: '食品生产许可证、食品小作坊登记证或食品经营许可证；审核通过后可被商品复用' },
  { key: 'village_proof', name: '村委会证明', required: false, desc: '个体农户可补充上传，由运营人工核验' },
  { key: 'gov_recommend', name: '政府推荐文件', required: false, desc: '个体农户可补充上传，由运营人工核验' },
  { key: 'farm_photo', name: '种植养殖 / 制作实拍', required: false, desc: '选填，用于商品主图与农户故事素材' },
];

/**
 * 平台数据基线（上线前由运营维护的历史累计）
 * 真实运营后基线归零，全部由库内数据累计得出。
 */
const PLATFORM_BASE = {
  // 上线即清零：助残增收、帮扶户数、覆盖乡村全部从当前库内真实数据累计，
  // 不再把演示用的历史基线（原 128 万 / 39 户 / 5 村）带进生产口径。
  incomeFen: 0,
  farmerCount: 0,
  villageCount: 0,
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

/**
 * 本月销量（按已付款且未取消/退款的订单明细实时汇总）。
 *
 * 为什么不再直接展示 goods.soldCount：这个字段只在种子里写过，支付/退款流程从未维护，
 * 所以商品买出去以后「月销」永远停在 0（2026-11-13 客户反馈）。
 * 改成从订单实时算：付款即计入、退款/取消自动扣回、跨月自动归零，不需要定时任务。
 *
 * 口径：订单状态 1/2/3/5（已付款、待发货/收货、完成、售后中），
 * 以 payTime 落在当前自然月为准；同一订单多行按 qty 累加。
 *
 * 注意：不要按 d 做跨调用缓存 —— JSON 驱动下请求可能复用同一个快照对象，
 * 缓存会把「支付前算出的 0」带到支付后，月销仍然不涨。
 */
function monthSoldMap(d, now) {
  if (!d || typeof d !== 'object') return {};
  const t = now === undefined ? Date.now() : Number(now);
  const month = util.formatTime(t, 'YYYY-MM');

  const map = {};
  (d.orders || []).forEach(function (o) {
    if ([1, 2, 3, 5].indexOf(Number(o.status)) === -1) return;
    const payAt = Number(o.payTime || 0);
    if (!payAt || util.formatTime(payAt, 'YYYY-MM') !== month) return;
    (o.items || []).forEach(function (it) {
      const gid = Number(it.goodsId || 0);
      if (!gid) return;
      map[gid] = (map[gid] || 0) + Math.max(0, Number(it.qty || 0));
    });
  });
  return map;
}

/** 单个商品的本月销量 */
function monthSoldOf(d, goodsId, now) {
  return Number(monthSoldMap(d, now)[String(Number(goodsId || 0))] || 0);
}

function briefGoods(g, d, soldMap, reviewMap) {
  const stock = Number(g.stock || 0);
  // 传了数据快照就按订单实时算月销；列表路由可传入一次算好的 soldMap 避免逐件重算
  // 单测/无快照场景保留原字段
  // 农户档案（只取展示用的两个字段，见返回值注释）
  const farmerOfGoods = d
    ? (d.farmers || []).filter(function (f) {
      return Number(f.farmerId) === Number(g.farmerId);
    })[0] || null
    : null;
  const map = soldMap || (d ? monthSoldMap(d) : null);
  const soldCount = map ? Number(map[String(g.goodsId)] || 0) : Number(g.soldCount || 0);
  // 评价口径：列表路由传入一次算好的 summaryMap，逐件复用；无快照的单测不展示评价
  const review = reviewMap
    ? (reviewMap[String(g.goodsId)] || null)
    : (d ? goodsReviews.summaryOf(d, g.goodsId) : null);
  return {
    goodsId: g.goodsId,
    // 卡片要能跳回「她的店」：用 farmerId，别用 farmerName 反查（同名会串）
    farmerId: Number(g.farmerId || 0),
    name: g.name,
    categoryKey: g.categoryKey,
    price: g.price,
    originPrice: g.originPrice,
    mainImage: g.mainImage,
    soldText: '月销' + soldCount,
    soldCount: soldCount,
    // 商品卡上的「好评率」：与详情页同一个 reviews 集合、同一套舍入
    reviewCount: review ? Number(review.count || 0) : 0,
    goodRate: review ? Number(review.goodRate || 0) : 0,
    stock: g.stock,
    /*
     * 售罄即停止推广分发（US29）：前端据此隐藏「分享得爱心值」入口。
     * 传 d 时用 isSoldOut（以 SKU 行为准），不传则退回 goods.stock 聚合值，
     * 保证列表、详情、下单校验三处判定同源，不会出现「详情说售罄、列表还能分享」。
     */
    soldOut: d ? isSoldOut(d, g.goodsId) : stock <= 0,
    tag: Number(g.goodsType) === 3 ? '手工制作' : '',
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
    /*
     * 农户名片补充字段（2026-12-07）。
     *
     * 设计稿 M02 的农户条要显示「肢体残疾 · 云南曲靖 · 已认证农户」，
     * 但商品行上只有 farmerName/farmerRegion，没有残疾类型和认证状态 ——
     * 前端因此画出一个空白圆头像 + 空副标 + 永不出现的助残印章。
     * 这里在传了快照 d 时补两个字段（列表路由都传 d）。
     * 合规：只给「残疾类型」和「是否已认证」，不给等级/证件号。
     */
    disabilityType: farmerOfGoods ? String(farmerOfGoods.disabilityType || '') : '',
    certStatus: farmerOfGoods ? Number(farmerOfGoods.certStatus) : 0,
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
    typeName: ft === 2 ? '快递配送' : '到店自提',
    shopId: Number(o.shopId || 0),
    shopName: shop ? shop.name : '',
    shopAddress: shop ? addressText.cleanAddress(shop.address || '', [shop.province, shop.city, shop.district]) : '',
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

/**
 * 评价准入唯一口径（2026-11-17 修复）
 *
 * 业务规则：评价是「反馈商品好坏」，售后是「解决交易纠纷」，两者互相独立。
 * 用户确认收货后必须能评价，**不因为售后进行中或退款完成而失去评价权**。
 *
 * 历史缺陷：原实现用 `status === 3` 判断，而申请售后会把订单状态从 3 抢成 5
 * （见 mp.trade.js 的 claim），于是用户一点「申请售后」就同时失去评价入口与提交权限；
 * 退款成功后状态变 6，更是永久无法评价。这与产品口径冲突。
 *
 * 现在的判定依据是「曾经完成收货」这一**历史事实**（finishTime 一旦写入不再清除），
 * 而不是当前状态。只有从未收到货的订单（待付款 0 / 已取消 4）没有评价权。
 *
 * 口径收在这一处，orderView 与提交接口都调用它，避免两处各写一份再次漂移。
 */
const REVIEW_BLOCKED_STATUS = { 0: true, 4: true };

/** 是否曾经完成过收货（老数据没有 finishTime 时按已完成状态兜底） */
function everReceived(o) {
  if (!o) return false;
  return Number(o.finishTime || 0) > 0 || Number(o.status) === 3;
}

/** 提交评价的基础准入：至少曾经收货，且当前不是从未收款的终态。 */
function reviewSubmissionAllowed(o) {
  if (!o || REVIEW_BLOCKED_STATUS[Number(o.status)]) return false;
  return everReceived(o);
}

/**
 * 订单是否还有可评价的商品
 * @param o     订单
 * @param items 已附加 reviewed 标记的订单行（调用方负责组装）
 */
function reviewableOrder(o, items) {
  if (!reviewSubmissionAllowed(o)) return false;
  if (!items || !items.length) return false;
  return items.some(function (it) { return !it.reviewed; });
}

function orderBrief(o, d, reviewedByOrder) {
  const st = ORDER_STATUS[o.status] || {};
  const mpActions = d ? fulfill.mpActions(o).slice() : (st.mpActions || []).slice();
  /*
   * 订单列表也要能看到「去评价」：此前只有订单详情会附 review 动作，
   * 用户在「我的订单」里确认收货后找不到评价入口。
   * 评价准入与详情页同源（曾经收货 + 还有未评价商品）。
   */
  if (d && reviewSubmissionAllowed(o)) {
    const reviewed = reviewedByOrder || goodsReviews.reviewedMapOfOrder(d, o.orderNo);
    const hasPending = (o.items || []).some(function (it) {
      return !reviewed[String(Number(it.goodsId) || 0) + ':' + String(Number(it.skuId) || 0)];
    });
    if (hasPending) mpActions.push('review');
  }
  return {
    orderNo: o.orderNo,
    status: o.status,
    statusText: d ? fulfill.statusText(o) : st.text,
    paymentStatus: o.paymentStatus || 'unpaid',
    paymentMode: o.paymentMode || '',
    fulfillType: Number(o.fulfillType || 0),
    fulfill: d ? fulfillView(o, d) : null,
    createTime: o.createTime,
    createTimeText: util.formatTime(o.createTime, 'YYYY-MM-DD HH:mm'),
    payAmount: o.payAmount,
    totalQty: o.items.reduce(function (s, i) { return s + i.qty; }, 0),
    items: o.items.map(function (i) {
      return { goodsId: i.goodsId, goodsName: i.goodsName, spec: i.spec, image: i.image, price: i.price, qty: i.qty };
    }),
    actions: mpActions,
    adminActions: d ? fulfill.adminActions(o) : null,
    expireAt: o.status === 0 ? o.createTime + CONST.ORDER_TIMEOUT_MS : null,
    // 售后剩余时间：C 端据此显示「还剩 X 天可申请售后」，过期不渲染入口
    afterSaleDeadline: (function () {
      if (Number(o.status) !== 3) return 0;
      const base = Number(o.receiveTime || o.finishTime || 0);
      if (!base) return 0;
      return base + require('./settlementConfig').daysOf(config.BIZ.order.afterSaleDays, 7) * 24 * 3600 * 1000;
    })(),
    afterSaleDaysLeft: (function () {
      if (Number(o.status) !== 3) return 0;
      const base = Number(o.receiveTime || o.finishTime || 0);
      if (!base) return 0;
      const left = base + require('./settlementConfig').daysOf(config.BIZ.order.afterSaleDays, 7) * 24 * 3600 * 1000 - Date.now();
      return Math.max(0, Math.ceil(left / (24 * 3600 * 1000)));
    })(),
  };
}

function orderDetail(o, d, reviewedByOrder) {
  const st = ORDER_STATUS[o.status] || {};
  // 评价状态：订单完成页/详情页据此显示「去评价 / 已评价」，并决定是否把 review 动作下发
  const reviewed = d
    ? (reviewedByOrder || goodsReviews.reviewedMapOfOrder(d, o.orderNo))
    : {};
  const items = (o.items || []).map(function (it) {
    const rv = reviewed[String(Number(it.goodsId) || 0) + ':' + String(Number(it.skuId) || 0)];
    return Object.assign({}, it, {
      reviewed: !!rv,
      reviewId: rv ? Number(rv.reviewId) : 0,
      reviewRating: rv ? Number(rv.rating) : 0,
      reviewContent: rv ? String(rv.content || '') : '',
      reviewReply: rv ? String(rv.replyContent || '') : '',
    });
  });
  const reviewable = reviewableOrder(o, items);
  const out = Object.assign(orderBrief(o, d, reviewed), {
    totalAmount: o.totalAmount,
    freightAmount: o.freightAmount,
    deductFen: Number(o.deductFen || 0),
    loveDeductFen: Number(o.loveDeductFen ||
      (o.discountDetail && o.discountDetail.loveDeductFen) || 0),
    loveDeductLove: Number(o.loveDeductLove ||
      (o.discountDetail && o.discountDetail.loveDeductLove) || 0),
    freightDetail: o.freightDetail || null,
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
      ? Object.assign({
          refundNo: o.refund.refundNo,
          reason: o.refund.reason,
          desc: o.refund.desc,
          amount: o.refund.amount,
          status: o.refund.status,
          scenario: o.refund.scenario || '',
          scenarioText: o.refund.scenario === 'unreceived'
            ? '未收到货，仅退款'
            : o.refund.scenario === 'received'
              ? '已收到货，仅退款'
              : o.refund.scenario === 'cancelled'
                ? '未发货取消，自动退款'
                : '',
          statusText: ({
            0: '待审核',
            1: '审核通过',
            2: '已驳回',
            3: '已退款',
            4: '退款中',
            5: '退款失败',
          })[Number(o.refund.status)] || '处理中',
          applyTime: o.refund.applyTime,
          finishTime: o.refund.finishTime || '',
          images: Array.isArray(o.refund.images) ? o.refund.images.slice() : [],
        }, (function () {
          /*
           * 标准原因视图（F2）：历史退款单没有 reasonCode，用 reason 文案兜底
           * 推断（resolve 对非标准文案返回 legacy，不报错、不强制举证）。
           */
          const info = require('./afterSale').resolve({ reasonCode: o.refund.reasonCode, reason: o.refund.reason });
          return info ? {
            reasonCode: info.code,
            reasonCategory: info.category,
            reasonCategoryText: info.categoryText,
            reasonHint: info.hint,
          } : {};
        })())
      : null,
    items: items,
    reviewable: reviewable,
  });
  if (reviewable) out.actions = (out.actions || []).concat(['review']);
  return out;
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

/**
 * 平台数据：助残增收累计 = 农户收益账单汇总（与农户管理同一数据源）；
 * 帮扶户数 / 覆盖乡村由库内计算。
 *
 * 之前这里按订单商品的 `farmerIncome` 近似值累加，农户管理按 farmer_income
 * 账单累加，两处会因快照/退款回冲产生差额；统一到账单后，工作台、数据统计
 * 和农户管理三处口径一致。
 */
function platformStat(d) {
  /*
   * 问题5（2026-11-27 客户拍板「切」）：平台「累计带动增收」与农户卡片同口径，
   * 统一走 farmer_income 台账（farmerFund），不再用 PLATFORM_BASE 历史基数 + 订单实算。
   *
   * 原因：农户卡片 / 运营端农户管理 / 结算模块都已切成台账口径，平台总数若还带
   * 历史基数或另算一套，就会出现「所有农户加起来 ≠ 平台总数」，买家一对就穿帮。
   * farmerCount / villageCount 是**人数/村数**，不是钱，仍保留 PLATFORM_BASE 口径。
   *
   * 注意平台汇总必须用 farmerFund.platformSummary（全平台台账求和），
   * 不能像 C 那样只累加「存在于 d.farmers 里的农户」——已删除/未建档农户的历史
   * 收益行会被漏掉，总额同样对不上。
   */
  const incomeTotal = farmerFund.platformSummary(d).incomeTotalFen;
  const certified = d.farmers.filter(function (f) { return f.certStatus === 1; });
  const villages = {};
  certified.forEach(function (f) { villages[f.regionFull] = 1; });
  return {
    incomeTotal: PLATFORM_BASE.incomeFen + incomeTotal,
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
  /*
   * Number() 兜底（并入自 d-wip）：老数据 settleStatus 可能是字符串 '1'，
   * 严格比较会把已结算算成待结算。
   *
   * 文案保留 C 的三态：退款回冲行要显示「退款扣回」，不能和正常到账混在一起 ——
   * 农户看到一笔负数却写「已到账」会直接当成平台算错账。
   */
  const settled = Number(r.settleStatus) === 1;
  const reversed = String(r.entryType || 'income') === 'refund_reverse';
  return Object.assign({}, r, {
    settleText: reversed ? '退款扣回' : settled ? '已到账' : '即将到账',
    settleTone: reversed ? 'red' : settled ? 'green' : 'amber',
  });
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

/**
 * 当前登录用户的农户档案。
 * 多租户后不能再无条件回退 d.farmerSelf —— 那会让任意新用户看到演示农户的资料。
 * 只有 farmerSelf.userId 与当前用户一致时才当历史单例用。
 */
function farmerForUser(d, userId) {
  const uid = Number(userId || 0);
  const own = resolveFarmerOf(d, uid);
  if (own) return own;
  if (d.farmerSelf && uid && Number(d.farmerSelf.userId) === uid) return d.farmerSelf;
  return {
    farmerId: 0,
    userId: uid,
    name: '',
    contactName: '',
    phone: '',
    region: [],
    regionJson: [],
    regionText: '',
    regionFull: '',
    disabilityType: '',
    disabilityLevel: 0,
    certStatus: -1,
    submitTime: 0,
    certTime: 0,
    rejectReason: '',
    materialDeleted: false,
    materials: [],
  };
}

function farmerIncomeSummary(d, farmerId) {
  // 按 farmerId 精确取；0 = 没有农户档案，返回空账单（绝不再回退演示单例）
  const fid = Number(farmerId || 0);
  const list = fid
    ? (d.farmerIncome || []).filter(function (r) { return Number(r.farmerId) === fid; })
    : [];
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
    orderCount: new Set(list.map(function (r) { return String(r.orderNo); })).size,
  };
}

function farmerCenterPayload(d, userId) {
  const f = farmerForUser(d, userId);
  const meta = certMeta(f.certStatus);
  const certRow = (d.farmerMaterials || []).filter(function (m) {
    return Number(m.farmerId) === Number(f.farmerId);
  })[0] || {};
  const materials = (f.materials && f.materials.length ? f.materials : (certRow.materials || []));
  const summary = farmerIncomeSummary(d, f.farmerId || 0);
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
    regionText: f.regionText || f.regionFull || '',
    disabilityType: f.disabilityType || '',
    disabilityLevel: Number(f.disabilityLevel || 0),
    disabilityText: disabilityText(f.disabilityType, f.disabilityLevel),
    // 经营类型已删除；字段保留空串，避免老前端 undefined
    manageType: '',
    certStatus: f.certStatus,
    certText: meta.text,
    certTone: meta.tone,
    certDesc: meta.desc,
    // 认证进度用：提交时间 / 出结果时间（脱敏口径下仍可展示到分钟）
    submitTimeText: ((f !== d.farmerSelf ? certRow.submitTime : 0) || f.submitTime)
      ? util.formatTime((f !== d.farmerSelf ? certRow.submitTime : 0) || f.submitTime, 'YYYY-MM-DD HH:mm') : '',
    certTimeText: ((f !== d.farmerSelf ? certRow.auditTime : 0) || f.certTime)
      ? util.formatTime((f !== d.farmerSelf ? certRow.auditTime : 0) || f.certTime, 'YYYY-MM-DD HH:mm') : '',
    rejectReason: (f !== d.farmerSelf ? certRow.auditReason : '') || f.rejectReason || '',
    materialDeleted: f !== d.farmerSelf ? !!certRow.materialDeleted : !!f.materialDeleted,
    // 隐私开关（关爱者头像是否对他人可见，缺省开）：农户中心「关爱隐私」开关的初始值
    careListVisible: !(f.careListVisible === false || f.careListVisible === 0),
    stat: Object.assign({ goodsCount: goodsCount, materialCount: materials.length, careReceived: Object.keys(_careUsers).length }, summary),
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
  const f = farmerForUser(d, userId);
  const meta = certMeta(f.certStatus);
  const certRow = (d.farmerMaterials || []).filter(function (m) {
    return Number(m.farmerId) === Number(f.farmerId);
  })[0] || {};
  // 新流程材料存 farmer_cert_records；farmerSelf 是历史单例，材料仍在自身对象上
  const materials = (f.materials && f.materials.length ? f.materials : (certRow.materials || []));
  // 新流程材料/审核状态在 farmer_cert_records；farmerSelf 是历史单例，状态在自身对象上
  const useMeta = f !== d.farmerSelf;
  const submitTime = (useMeta ? certRow.submitTime : 0) || f.submitTime || 0;
  const certTime = (useMeta ? certRow.auditTime : 0) || f.certTime || 0;
  const materialDeleted = useMeta ? !!certRow.materialDeleted : !!f.materialDeleted;
  const rejectReason = (useMeta ? certRow.auditReason : '') || f.rejectReason || '';
  return {
    farmerId: f.farmerId,
    name: f.name || '',
    contactName: f.contactName || '',
    phone: f.phone || '',
    phoneMasked: util.maskPhone(f.phone),
    region: (Array.isArray(f.regionJson) && f.regionJson.length)
      ? f.regionJson : (Array.isArray(f.region) ? f.region : []),
    regionText: f.regionText || f.regionFull || '',
    disabilityType: f.disabilityType || '',
    disabilityLevel: Number(f.disabilityLevel || 0),
    disabilityText: disabilityText(f.disabilityType, f.disabilityLevel),
    // 经营类型已删除；字段保留空串，避免老前端 undefined
    manageType: '',
    certStatus: f.certStatus,
    certText: meta.text,
    certTone: meta.tone,
    certDesc: meta.desc,
    submitTimeText: submitTime ? util.formatTime(submitTime, 'YYYY-MM-DD HH:mm') : '',
    certTimeText: certTime ? util.formatTime(certTime, 'YYYY-MM-DD HH:mm') : '',
    rejectReason: rejectReason,
    materialDeleted: materialDeleted,
    materials: materials.map(function (m) {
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
    disabilityLevels: DISABILITY_LEVELS,
    manageTypes: MANAGE_TYPES,
    retentionHours: 24,
    idCardNo: undefined,          // 显式声明：不下发
    disabilityCardNo: undefined,  // 显式声明：不下发
  };
}

/**
 * 农户列表（助残专区）：仅脱敏字段（残疾类型 + 省·市·村）
 *
 * 签名以 D 的 `farmerBrief(d, f)` 为准：它需要 d 才能取 farmer_income 台账
 * （incomeTotal 已切到 farmerFund 口径，不再读 farmers.incomeTotal 静态字段）。
 * C 版本是单参 `farmerBrief(f)`，合并后统一成两参，唯一调用点 mp.farmer.js 已同步。
 */
function farmerBrief(d, f) {
  const story = cleanFarmerStory(f.story);
  return {
    farmerId: f.farmerId,
    name: f.name,
    region: regionTextUtil.dedupeRegionText(f.regionFull || f.regionText || ''),
    disabilityType: f.disabilityType,
    disabilityLevel: Number(f.disabilityLevel || 0),
    disabilityText: disabilityText(f.disabilityType, f.disabilityLevel),
    businessType: f.businessType,
    /*
     * 问题5（2026-11-27 客户拍板「切」）：C 端「累计增收」也统一走 farmer_income 台账，
     * 不再读 farmers.incomeTotal 那个种子里写死的静态字段。
     * 三端（运营端 / 商家 / 小程序）从此看的是同一笔钱，运营能对得上账。
     */
    incomeTotal: farmerFund.overview(d, f.farmerId).incomeTotalFen,
    certStatus: f.certStatus,
    storyBrief: story ? story.slice(0, 48) + '…' : '',
  };
}

/**
 * 故事正文清洗（C 端统一口径）：
 * 运营历史数据里出现过把「1」「测试」当正文提交的占位行。情感区一旦渲染出来，
 * 用户会直接判定平台是假数据。这里在服务端先清掉，列表摘要与详情共用同一口径，
 * 前端再兜一层（老版本客户端也安全）。
 */
function cleanFarmerStory(raw) {
  const text = String(raw == null ? '' : raw)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) return '';
  if (/^[1\s]+$/.test(text)) return '';
  if (/^(测试|test|暂无|待补充|待完善|占位)$/i.test(text)) return '';
  return text;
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
    region: regionTextUtil.dedupeRegionText(f.regionFull || f.regionText || ''),
    disabilityType: f.disabilityType,
    disabilityLevel: Number(f.disabilityLevel || 0),
    disabilityText: disabilityText(f.disabilityType, f.disabilityLevel),
    businessType: f.businessType,
    // 问题5：C 端「累计增收」与列表同口径走台账（farmerFund），不再读静态 incomeTotal
    incomeTotal: farmerFund.overview(d, f.farmerId).incomeTotalFen,
    // P1-8（2026-11-04）：详情必须与 list 同口径带 certStatus，否则用户从列表点进
    // 主页反而看不到「已认证」标识 —— 信任感恰好在关键节点断掉
    certStatus: f.certStatus,
    story: cleanFarmerStory(f.story),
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
  DISABILITY_LEVELS,
  MANAGE_TYPES,
  disabilityText,
  FARMER_MATERIAL_TYPES,
  PLATFORM_BASE,
  findGoods,
  isSoldOut,
  findSku,
  findOrder,
  paginate,
  changeStock,
  monthSoldMap,
  monthSoldOf,
  briefGoods,
  orderBrief,
  orderDetail,
  everReceived,
  reviewableOrder,
  reviewSubmissionAllowed,
  fulfillView,
  fulfillStatusText: fulfill.statusText,
  profilePayload,
  platformStat,
  materialTypeMeta,
  certMeta,
  farmerIncomeRow,
  farmerIncomeSummary,
  farmerCenterPayload,
  farmerForUser,
  resolveFarmerOf,
  farmerSupportersOf,
  maskNickname,
  farmerCertPayload,
  farmerBrief,
  farmerDetail,
  cleanFarmerStory,
};

/**
 * 小程序商家版（2026-11-06 1105 会议）
 *
 * 农户认证通过后可在小程序内切换商家版：上货、上下架、看订单、发货。
 * 鉴权全部来自登录态（ctx.user），**不接受前端传 farmerId/shopId**；
 * 数据域复用 merchantScope，越权按“不存在”返回。
 */

const adminRules = require('../adminRules');
const merchantScope = require('../merchantScope');
const merchantIdentity = require('../merchantIdentity');
const farmerProfile = require('../farmerProfile');
const farmerStore = require('../farmerStore');
const orderState = require('../orderState');
const settlementConfig = require('../settlementConfig');
const goodsSku = require('../goodsSku');
const goodsMedia = require('../goodsMedia');
const productCatalog = require('../productCatalog');
const farmerQualifications = require('../farmerQualifications');
const shipping = require('../shipping');
const freightTemplates = require('../freightTemplates');
const merchantSettlement = require('../merchantSettlement');
const merchantAccount = require('../merchantAccount');
const payment = require('../payment');
const store = require('../store');
const orderStatusQuery = require('../orderStatusQuery');
const storyVideos = require('../storyVideos');
const goodsModeration = require('../goodsModeration');
const goodsValidation = require('../goodsValidation');
const bannedWords = require('../bannedWords');
const goodsVideoProcessor = require('../goodsVideoProcessor');
const upload = require('../upload');
const rules = require('../rules');
const util = require('../util');
const shopLicense = require('../shopLicense');
const goodsReviews = require('../goodsReviews');
const { bizError } = require('../http');
const inputValidation = require('../inputValidation');

function bindQualification(d, goodsId, qualificationId) {
  if (!d.goodsQualificationBindings) d.goodsQualificationBindings = [];
  const existed = d.goodsQualificationBindings.filter(function (row) {
    return Number(row.goodsId) === Number(goodsId) &&
      Number(row.qualificationId) === Number(qualificationId);
  })[0];
  if (existed) return existed;
  const max = d.goodsQualificationBindings.reduce(function (m, row) {
    return Math.max(m, Number(row.id) || 0);
  }, 0);
  if (!d.seq) d.seq = {};
  d.seq.goodsQualificationBinding = Math.max(Number(d.seq.goodsQualificationBinding || 0), max) + 1;
  const row = {
    id: d.seq.goodsQualificationBinding,
    goodsId: Number(goodsId),
    qualificationId: Number(qualificationId),
    sourceType: 'farmer',
    createTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
  };
  d.goodsQualificationBindings.push(row);
  return row;
}

/**
 * 商家上传的商品视频草稿只能自己可见/挂载。
 *
 * 草稿行（goodsId=0）没有商家字段，复用 uploaderAdminId 记录「-userId」：
 * 运营账号 id 为正数，商家用户 id 取负，两者不会串号；
 * goodsMedia.canUseDraft 的运营端逻辑也因此不会把商家草稿当成自己的上传。
 */
function merchantVideoRow(ctx, m, mediaId) {
  const row = goodsMedia.find(ctx.d, Number(mediaId || 0));
  if (!row || row.mediaType !== 'video') return null;
  if (Number(row.goodsId) === 0) {
    return Number(row.uploaderAdminId) === -Number(ctx.user.userId) ? row : null;
  }
  const g = (ctx.d.goods || []).filter(function (x) {
    return Number(x.goodsId) === Number(row.goodsId);
  })[0];
  if (!g || !merchantScope.ownsGoods(m.actor, g)) return null;
  return row;
}

/**
 * 从 wx.uploadFile 的 multipart 请求体里取出文件内容。
 *
 * 小程序视频动辄几十 MB，base64/JSON 会白白膨胀且受 wx.request 体积限制，
 * 所以这里只解析单文件 multipart；字段值（文件名等）走 query string。
 * 本项目零依赖，不引入 busboy，边界解析只需要支持这一个固定形态。
 */
function multipartFile(ctx) {
  const body = ctx.body;
  if (!Buffer.isBuffer(body) || !body.length) throw bizError(40008, '缺少视频内容');
  const contentType = String(ctx.headers['content-type'] || '');
  const matched = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!matched) throw bizError(40008, '视频上传需使用 multipart/form-data');
  const boundary = Buffer.from('--' + String(matched[1] || matched[2]).trim());
  const first = body.indexOf(boundary);
  if (first < 0) throw bizError(40008, '视频上传内容格式不正确');
  const headerEnd = body.indexOf(Buffer.from('\r\n\r\n'), first + boundary.length);
  if (headerEnd < 0) throw bizError(40008, '视频上传内容格式不正确');
  const headers = body.slice(first + boundary.length, headerEnd).toString('utf8');
  const dataStart = headerEnd + 4;
  const delimiter = Buffer.concat([Buffer.from('\r\n'), boundary]);
  let next = body.indexOf(delimiter, dataStart);
  // 视频二进制里偶尔会出现与边界相同的字节串；必须确认后面跟着 \r\n 或 --
  while (next > -1) {
    const markStart = next + delimiter.length;
    const mark = body.slice(markStart, markStart + 2).toString('utf8');
    if (mark === '\r\n' || mark === '--') break;
    next = body.indexOf(delimiter, next + 1);
  }
  if (next < 0) throw bizError(40008, '视频上传内容不完整');
  const filename = (/filename="([^"]*)"/i.exec(headers) || [])[1] || 'goods.mp4';
  return { filename: filename, data: body.slice(dataStart, next) };
}

/**
 * 写操作的身份入口。
 *
 * 判定逻辑全部在 merchantIdentity.resolve() 里（店主 / 代管人只在那里分叉），
 * 这里只负责把「不能进商家版」翻成业务错误 —— 与 merchantContext 共用同一个判定，
 * 否则会出现「能进工作台但一发货就 40030」。
 */
function currentMerchant(d, userId) {
  const who = merchantIdentity.resolve(d, userId);
  if (who.state !== merchantIdentity.STATE.OK) throw merchantIdentity.requireError(who);
  return {
    farmer: who.farmer,
    shop: who.shop,
    actor: merchantIdentity.actorOf(who.farmer),
    // 非空 = 当前是代管人（plans/009），调用方据此限制能力；店主本人恒 null
    delegatedFrom: who.delegatedFrom,
  };
}

function notApplied() {
  return {
    canSwitch: false,
    state: 'not_applied',
    farmerId: 0,
    name: '',
    certStatus: -1,
    reason: '尚未提交助残农户认证',
  };
}

/**
 * 店铺设置「确认过没有」。
 *
 * 农户认证通过时系统自动建店：电话/营业时间从认证资料复制，运费用平台默认值
 * （3 元）。商家不点一次保存，数据上就分不清「默认值」和「我确认过的值」——
 * 表现就是「没设过运费，一上架就默认收 3 块」。
 * setupTime 记录商家第一次保存店铺设置的时间，作为放行首次上架的依据。
 */
function shopSetupState(d, m) {
  const shop = (m && m.shop) || {};
  const eff = freightTemplates.effectiveOfShop(d, shop);
  const feeFen = Number(eff.deliveryFeeFen || 0);
  const minFen = Number(eff.minOrderFen || 0);
  const missing = [];
  if (!String(shop.phone || '').trim()) missing.push('联系电话');
  if (!String(shop.address || '').trim()) missing.push('发货地址');
  if (!String(shop.businessHours || '').trim()) missing.push('营业时间');
  /*
   * soldCount > 0 也算「确认过」：老库没有 setupTime 这列，
   * 已经在卖货的店不能被当成新手拦在门口，否则下架再上架就上不去了。
   */
  const legacy = Number(shop.soldCount || 0) > 0;
  return {
    done: Number(shop.setupTime || 0) > 0 || legacy,
    setupTime: Number(shop.setupTime || 0),
    feeText: eff.freeShipping ? '全场包邮' : (feeFen > 0 ? '快递费 ¥' + (feeFen / 100).toFixed(2) : '免运费'),
    minOrderText: minFen > 0 ? '¥' + (minFen / 100).toFixed(2) : '',
    missing: missing,
  };
}

/**
 * 代管人标记（plans/009）。
 *
 * **店主本人的返回体必须完全不变**，所以这些字段只在 delegatedFrom 非空时出现 ——
 * 否则等于凭空给所有商家加了个「代管中」横幅。
 *
 * role 只用于前端裁剪菜单（隐藏商品/结算入口），**不是安全边界**：
 * 安全边界在 app.js 的 delegateGuard（服务端默认拒绝）。
 *
 * 2026-11-25（P3-4 遗留）：之前只在「认证通过」分支加这些字段，于是代管人撞上
 * 「审核中 / 已驳回 / 店铺未开通」三态时，前端拿到的是**店主的认证状态**、
 * 没有 delegated 标记，页面显示成「你的认证正在审核中」—— 代管人以为自己在办入驻。
 * 现在四条出口统一走这个函数。
 */
function withDelegated(who, payload) {
  if (!who || !who.delegatedFrom) return payload;
  payload.delegated = true;
  payload.role = who.delegatedFrom.role || 'deliver';
  payload.ownerName = (who.farmer && who.farmer.name) || '';
  payload.memberId = Number(who.delegatedFrom.memberId || 0);
  return payload;
}

function merchantContext(d, userId) {
  const who = merchantIdentity.resolve(d, userId);
  const farmer = who.farmer;

  // -1 / undefined / 非法值都算「未入驻」。漏掉这一支会让流程掉到下面的
  // 「没有店铺」判断，从而把未提交说成「入驻资料已提交」。
  if (who.state === merchantIdentity.STATE.NONE ||
      who.state === merchantIdentity.STATE.INVALID_CERT) return notApplied();

  const certStatus = Number(farmer.certStatus);

  if (who.state === merchantIdentity.STATE.CERT_PENDING) {
    return withDelegated(who, {
      canSwitch: false,
      state: 'pending',
      farmerId: Number(farmer.farmerId),
      name: farmer.name || '',
      certStatus: certStatus,
      reason: '认证资料正在审核中，通过后即可切换商家版',
    });
  }
  if (who.state === merchantIdentity.STATE.CERT_REJECTED) {
    return withDelegated(who, {
      canSwitch: false,
      state: 'rejected',
      farmerId: Number(farmer.farmerId),
      name: farmer.name || '',
      certStatus: certStatus,
      reason: farmer.rejectReason || '认证未通过，请补充资料后重新提交',
    });
  }
  if (who.state === merchantIdentity.STATE.SHOP_MISSING) {
    return withDelegated(who, {
      canSwitch: false,
      state: 'shop_missing',
      farmerId: Number(farmer.farmerId),
      name: farmer.name || '',
      certStatus: certStatus,
      reason: '入驻资料已提交，店铺尚未开通，请联系平台',
    });
  }
  const shop = who.shop;
  return withDelegated(who, {
    canSwitch: true,
    state: 'approved',
    farmerId: Number(farmer.farmerId),
    shopId: Number(shop.shopId),
    name: farmer.name || '',
    certStatus: certStatus,
    reason: '',
    shopSetup: shopSetupState(d, { shop: shop }),
  });
}

function nextGoodsId(d) {
  const max = (d.goods || []).reduce(function (m, g) { return Math.max(m, Number(g.goodsId) || 0); }, 0);
  if (!d.seq) d.seq = {};
  d.seq.goods = Math.max(Number(d.seq.goods || 0), max) + 1;
  return d.seq.goods;
}

function goodRow(g, data) {
  const meta = goodsModeration.statusMeta(g);
  return {
    goodsId: Number(g.goodsId),
    name: g.name || '',
    categoryKey: g.categoryKey || '',
    priceFen: Number(g.price || 0),
    stock: Number(g.stock || 0),
    status: meta.status,
    statusText: meta.statusText,
    statusTone: meta.tone,
    offlineReason: g.offlineReason || '',
    offlineSuggestion: g.offlineSuggestion || '',
    offlineByName: g.offlineByName || '',
    offlineTime: g.offlineTime || '',
    reviewStatus: g.reviewStatus || '',
    reviewSubmitTime: g.reviewSubmitTime || '',
    mainImage: g.mainImage || '',
    goodsType: Number(g.goodsType || 1),
    licenseUrl: g.licenseUrl || '',
    // 月销按订单实时算：sold_count 是历史演示字段，支付后不会变
    soldCount: data ? require('../rules').monthSoldOf(data, g.goodsId) : Number(g.soldCount || 0),
    updateTime: g.updateTime || '',
  };
}

function findOrderForMerchant(d, m, orderNo) {
  const order = (d.orders || []).filter(function (row) {
    return String(row.orderNo) === String(orderNo || '');
  })[0] || null;
  if (!order || !merchantScope.ownsOrder(m.actor, order)) {
    throw bizError(40403, '订单不存在');
  }
  return order;
}

async function orderViewForMerchant(ctx, m, order) {
  const items = merchantScope.orderItemsFor(m.actor, order);
  const goodsAmountFen = items.reduce(function (sum, item) {
    return sum + Number(item.price || 0) * Number(item.qty || 0);
  }, 0);
  const whole = items.length === (order.items || []).length;
  return {
    orderNo: order.orderNo,
    status: Number(order.status),
    statusText: rules.fulfillStatusText(order),
    createTime: order.createTime,
    createTimeText: util.formatTime(order.createTime, 'YYYY-MM-DD HH:mm'),
    payTimeText: order.payTime ? util.formatTime(order.payTime, 'YYYY-MM-DD HH:mm') : '',
    shipTimeText: order.shipTime ? util.formatTime(order.shipTime, 'YYYY-MM-DD HH:mm') : '',
    receiverName: order.receiverName || '',
    receiverPhone: order.receiverPhone || '',
    receiverAddress: order.receiverAddress || '',
    remark: order.remark || '',
    goodsAmountFen: goodsAmountFen,
    orderPayAmountFen: whole ? Number(order.payAmount || goodsAmountFen) : goodsAmountFen,
    items: items.map(function (item) {
      return {
        goodsId: Number(item.goodsId || 0),
        goodsName: item.goodsName || '',
        spec: item.spec || '',
        priceFen: Number(item.price || 0),
        qty: Number(item.qty || 0),
        image: item.image || '',
        farmerId: Number(item.farmerId || 0),
      };
    }),
    express: order.express || null,
    refund: whole && order.refund ? {
      refundNo: order.refund.refundNo || '',
      reason: order.refund.reason || '',
      desc: order.refund.desc || '',
      /*
       * 买家举证图片必须下发给商家/农户（P5）。
       * 改造前这里只给 reason/desc/amount，商家看不到买家拍的坏果照，
       * 只能凭文字判断「同意还是拒绝」——争议时双方各执一词，
       * 而运营端 adminRules.refundVoucher 早就拿到了 images。
       * 图片是退款审核的核心证据，商家侧与运营侧必须同源。
       */
      images: Array.isArray(order.refund.images) ? order.refund.images.slice() : [],
      amountFen: Number(order.refund.amount || 0),
      status: Number(order.refund.status || 0),
      applyTime: order.refund.applyTime || '',
      rejectReason: order.refund.rejectReason || '',
    } : null,
    canShip: Number(order.status) === 1 && whole && Number(order.fulfillType) === 2,
    canAuditRefund: Number(order.status) === 5 && whole,
    needsSplit: !whole,
    statusLogs: await orderStatusQuery.statusLogsOf(ctx, order.orderNo),
  };
}

function timestampOf(value) {
  if (!value) return 0;
  if (typeof value === 'number') return value;
  const parsed = Date.parse(String(value).replace(/-/g, '/'));
  return Number.isFinite(parsed) ? parsed : 0;
}

function todayBounds(nowTs) {
  const now = new Date(nowTs || Date.now());
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return { start: start, end: start + 24 * 60 * 60 * 1000 };
}

function merchantSearch(d, m, keyword) {
  const key = String(keyword || '').trim().slice(0, 60);
  const orders = merchantScope.filterOrders(m.actor, (d.orders || []).slice())
    .sort(function (a, b) { return timestampOf(b.createTime) - timestampOf(a.createTime); });
  const goods = merchantScope.filterGoods(m.actor, (d.goods || []).slice());
  const has = function (value) {
    return String(value || '').toLowerCase().indexOf(key.toLowerCase()) > -1;
  };
  const matchedOrders = key ? orders.filter(function (order) {
    return has(order.orderNo) || has(order.receiverName) || has(order.receiverPhone) ||
      (order.items || []).some(function (item) { return has(item.goodsName); });
  }) : [];
  const matchedGoods = key ? goods.filter(function (item) {
    return has(item.name) || has(item.goodsId);
  }) : [];
  const buyersByKey = {};
  const matchedBuyers = key ? orders.filter(function (order) {
    return has(order.receiverName) || has(order.receiverPhone);
  }).map(function (order) {
    const buyerKey = Number(order.userId || 0)
      ? 'u:' + Number(order.userId)
      : 'p:' + String(order.receiverPhone || order.receiverName || '');
    if (!buyersByKey[buyerKey]) {
      buyersByKey[buyerKey] = {
        buyerKey: buyerKey,
        nickname: order.receiverName || '买家',
        phoneMasked: util.maskPhone(order.receiverPhone || ''),
        orderCount: 0,
        latestOrderNo: order.orderNo,
        latestStatusText: rules.fulfillStatusText(order),
      };
    }
    buyersByKey[buyerKey].orderCount += 1;
    return buyersByKey[buyerKey];
  }) : [];
  const buyers = matchedBuyers.filter(function (row, index, list) {
    return list.findIndex(function (x) { return x.buyerKey === row.buyerKey; }) === index;
  }).slice(0, 5);

  return {
    keyword: key,
    orders: matchedOrders.slice(0, 5).map(function (order) {
      const items = merchantScope.orderItemsFor(m.actor, order);
      const amountFen = items.reduce(function (sum, item) {
        return sum + Number(item.price || 0) * Number(item.qty || 0);
      }, 0);
      return {
        orderNo: order.orderNo,
        status: Number(order.status),
        statusText: rules.fulfillStatusText(order),
        goodsSummary: items.map(function (item) { return item.goodsName; }).join('、'),
        amountFen: amountFen,
        receiverName: order.receiverName || '',
        createTimeText: util.formatTime(order.createTime, 'YYYY-MM-DD HH:mm'),
      };
    }),
    goods: matchedGoods.slice(0, 5).map(goodRow),
    buyers: buyers,
    total: matchedOrders.length + matchedGoods.length + buyers.length,
  };
}

module.exports = {
  'GET /api/mp/merchant/context': {
    auth: 'mp',
    handle: async function (ctx) {
      const status = merchantContext(ctx.d, ctx.user.userId);
      if (!status.canSwitch) return status;
      const m = currentMerchant(ctx.d, ctx.user.userId);
      /*
       * 代管人（D1「只能发货」）：只下发货所需字段，**提前返回**。
       *
       * 不能沿用下面的完整返回体 —— 它含 settleableAmountFen / paidAmountFen /
       * reversalAmountFen（结算金额、平台抽成、待结算款）。「代管人不能看结算」
       * 已经在 Stage 3.0 对 settlement/summary 做了拦截，如果 context 还照发一遍，
       * 那条拦截就形同虚设（前端把金额渲染出来，代管人照样看得见）。
       * 顺手也省掉商品/评价/浏览量的几次查询。
       */
      if (m.delegatedFrom) {
        const dlvOrders = merchantScope.filterOrders(m.actor, ctx.d.orders || []);
        return {
          canSwitch: true,
          state: 'approved',
          reason: '',
          delegated: true,
          role: status.role || 'deliver',
          memberId: Number(status.memberId || 0),
          ownerName: status.ownerName || status.name || '',
          farmerId: Number(m.farmer.farmerId),
          shopId: m.shop ? Number(m.shop.shopId) : 0,
          shopName: (m.shop && m.shop.name) || m.farmer.name || '',
          shopStatus: m.shop ? Number(m.shop.status) : 0,
          // 前端据此切「发货专用视图」，不再渲染商品/结算/评价入口
          workbenchMode: 'deliver_only',
          pendingShipCount: dlvOrders.filter(function (o) { return Number(o.status) === 1; }).length,
          orderCount: dlvOrders.length,
        };
      }
      /*
       * 工作台与商品列表必须用同一个数据域判定（merchantScope）。
       * 之前这里按 farmerId 过滤，而商品列表对店铺商家按 shopId 过滤：
       * 两者不一致时，工作台「库存要看看」有数字，点进去却可能一条都没有。
       */
      const ownGoods = merchantScope.filterGoods(m.actor, (ctx.d.goods || []).slice());
      const orders = merchantScope.filterOrders(m.actor, ctx.d.orders || []);
      const settlement = merchantSettlement.list(ctx.d, {
        shopId: m.shop ? m.shop.shopId : 0,
        pageNum: 1,
        pageSize: 1,
      });
      const stockAlerts = ownGoods
        .filter(function (g) {
          return Number(g.status) === 1 && Number(g.stock || 0) <= 5;
        })
        .sort(function (a, b) { return Number(a.stock || 0) - Number(b.stock || 0); })
        .map(goodRow);
      const soldOut = stockAlerts.filter(function (g) { return Number(g.stock || 0) <= 0; });
      const bounds = todayBounds();
      const todayOrderCount = orders.filter(function (order) {
        const paidAt = timestampOf(order.payTime || order.paidAt || 0);
        return paidAt >= bounds.start && paidAt < bounds.end &&
          [1, 2, 3, 5, 6].indexOf(Number(order.status)) > -1;
      }).length;
      const todayViewCount = typeof store.countMerchantViewsToday === 'function'
        ? await store.countMerchantViewsToday(
          m.farmer.farmerId,
          ownGoods.map(function (g) { return g.goodsId; }),
          bounds.start,
          bounds.end
        )
        : 0;
      const notify = require('../notify');
      const unreadMessageCount = (ctx.d.messages || []).filter(function (message) {
        return Number(message.userId) === Number(ctx.user.userId) &&
          notify.scopeOf(message) === 'merchant' && !message.read;
      }).length;
      const ownReviews = goodsReviews.merchantReviewsOf(ctx.d, m.actor);
      const setup = shopSetupState(ctx.d, m);
      return {
        canSwitch: true,
        state: 'approved',
        reason: '',
        farmerId: Number(m.farmer.farmerId),
        shopId: m.shop ? Number(m.shop.shopId) : 0,
        name: m.farmer.name || '',
        shopName: m.shop && m.shop.name || m.farmer.name || '',
        certStatus: 1,
        shopStatus: m.shop ? Number(m.shop.status) : 0,
        shopStatusText: m.shop && Number(m.shop.status) === 1 ? '店铺正常营业' : '店铺暂停营业',
        // 首次上架前的软门槛：设置没确认过，工作台先引导去做店铺设置
        shopSetupDone: setup.done,
        shopSetupFeeText: setup.feeText,
        shopSetupMinOrderText: setup.minOrderText,
        shopSetupMissing: setup.missing,
        goodsCount: ownGoods.length,
        onSaleCount: ownGoods.filter(function (g) { return Number(g.status) === 1; }).length,
        pendingShipCount: orders.filter(function (o) { return Number(o.status) === 1; }).length,
        afterSaleCount: orders.filter(function (o) { return Number(o.status) === 5; }).length,
        settleableAmountFen: Number(settlement.summary && settlement.summary.pendingFen || 0),
        paidAmountFen: Number(settlement.summary && settlement.summary.paidFen || 0),
        reversalAmountFen: Number(settlement.summary && settlement.summary.reversalFen || 0),
        pendingSettlementCount: Number(settlement.summary && settlement.summary.pendingCount || 0),
        lowStockCount: stockAlerts.length,
        stockAlertCount: stockAlerts.length,
        soldOutCount: soldOut.length,
        lowStock: stockAlerts,
        todayOrderCount: todayOrderCount,
        todayViewCount: todayViewCount,
        unreadMessageCount: unreadMessageCount,
        orderCount: orders.length,
        reviewCount: ownReviews.length,
        pendingReplyCount: ownReviews.filter(function (r) {
          return !String(r.replyContent || '').trim();
        }).length,
      };
    },
  },

  'GET /api/mp/merchant/search': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      return merchantSearch(ctx.d, m, ctx.q.keyword);
    },
  },

  'GET /api/mp/merchant/videos': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      const now = Date.now();
      const list = storyVideos.rowsOf(ctx.d)
        .filter(function (row) {
          // 2026-11-26（code-review 修复）：改用 isPublished，兼容 published 新状态
          // 与旧 ready+enabled 数据，避免升级后商家端视频列表变空。
          return Number(row.farmerId) === Number(m.farmer.farmerId) &&
            storyVideos.isPublished(row) &&
            !!row.videoUrl &&
            (!row.publishTime || Number(row.publishTime) <= now);
        })
        .sort(function (a, b) {
          return timestampOf(b.publishTime || b.createTime || 0) -
            timestampOf(a.publishTime || a.createTime || 0);
        })
        .map(function (row) { return storyVideos.view(ctx.d, row); });
      return { list: list, total: list.length, readOnly: true };
    },
  },

  'GET /api/mp/merchant/goods/list': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      let list = merchantScope.filterGoods(m.actor, (ctx.d.goods || []).slice());
      if (ctx.q.status !== undefined && ctx.q.status !== '' && ctx.q.status !== 'all') {
        list = list.filter(function (g) { return Number(g.status) === Number(ctx.q.status); });
      }
      if (ctx.q.stock === 'alert') {
        list = list.filter(function (g) {
          return Number(g.status) === 1 && Number(g.stock || 0) <= 5;
        });
        list.sort(function (a, b) { return Number(a.stock || 0) - Number(b.stock || 0); });
      } else {
        list.sort(function (a, b) { return Number(b.goodsId) - Number(a.goodsId); });
      }
      const page = rules.paginate(list.map(goodRow), ctx.q.pageNum, ctx.q.pageSize);
      return page;
    },
  },

  'GET /api/mp/merchant/goods/detail': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      const g = (ctx.d.goods || []).filter(function (x) {
        return Number(x.goodsId) === Number(ctx.q.goodsId);
      })[0];
      merchantScope.assertOwnsGoods(m.actor, g, bizError);
      // 商品绑定的资质可能是 pending：回显有效期，编辑价格时不必让商家重填。
      const binding = (ctx.d.goodsQualificationBindings || []).filter(function (row) {
        return Number(row.goodsId) === Number(g.goodsId);
      })[0];
      const qualification = binding ? farmerQualifications.find(ctx.d, binding.qualificationId) : null;
      return Object.assign(goodRow(g, ctx.d), {
        images: g.images || [],
        description: g.desc || '',
        specs: g.specs || [],
        skus: (g.skus || []).map(function (s) {
          return { skuId: s.skuId, spec: s.specName, priceFen: s.price, stock: s.stock };
        }),
        licenseType: g.licenseType || '',
        licenseIssuer: g.licenseIssuer || '',
        qualificationValidTo: qualification ? qualification.validTo || '' : '',
        qualificationStatus: qualification ? qualification.status || '' : '',
        videoUrl: g.videoUrl || '',
        videoPoster: g.videoPoster || '',
        // 统一媒体列表：商家端也要能看到视频转码状态（排队中/处理中/可发布）
        media: goodsMedia.adminView(ctx.d, g),
      });
    },
  },

  'GET /api/mp/merchant/goods/options': {
    auth: 'mp',
    handle: function (ctx) {
      // 违禁词库属于商家经营数据，普通买家账号不可读取
      currentMerchant(ctx.d, ctx.user.userId);
      const cfg = settlementConfig.effective(ctx.d, {}).config;
      return {
        categories: productCatalog.CATEGORIES,
        goodsTypes: productCatalog.NATURES,
        licenseTypes: productCatalog.licenseTypes(),
        // 违禁词库：商家端本地预检用，最终仍以保存接口校验为准
        bannedWords: bannedWords.enabledRows(ctx.d).filter(function (row) { return row.level !== 'warn'; }).map(function (row) { return row.word; }),
        warnWords: bannedWords.enabledRows(ctx.d).filter(function (row) { return row.level === 'warn'; }).map(function (row) { return row.word; }),
        categoriesByNature: productCatalog.NATURES.reduce(function (out, nature) {
          out[nature.code] = productCatalog.categoriesFor(nature.code);
          return out;
        }, {}),
        allowProcessedFood: Number(cfg.allowProcessedFood) === 1,
      };
    },
  },

  /**
   * 商家版商品视频上传（mp4/mov，multipart，默认≤96MB）。
   *
   * 与运营端一致：上传即建 goods_id=0 的草稿行并异步转码（720×720 + 自动封面），
   * 保存商品时通过 videoMediaId 挂载。转码完成前买家端不会展示该视频。
   */
  'POST /api/mp/upload/goods-video': {
    auth: 'mp',
    handle: async function (ctx) {
      currentMerchant(ctx.d, ctx.user.userId);
      /*
       * 2026-11-26（待办 ①）：改为流式 multipart。
       *
       * 原来 multipartFile(ctx) 需要在完整 Buffer 上 indexOf 找边界，
       * 所以这条路由一直是「整包进内存」：96MB 视频 → 96MB Buffer +
       * body.slice() 再复制一份，峰值约 2x。这是 P1 唯一漏掉的上传路径。
       *
       * 现在由 app.js 的 STREAM_BODY_ROUTES 用 streamMultipart 边收边落盘，
       * ctx.body 是 { path, bytes, sha256, cleanup }；内存恒定在一个 chunk。
       * 保留旧 Buffer 分支，兼容尚未升级的客户端与内部脚本。
       */
      const staged = ctx.body && ctx.body.path && typeof ctx.body.cleanup === 'function' ? ctx.body : null;
      const legacy = staged ? null : multipartFile(ctx);
      const sourceBytes = staged ? staged.bytes : legacy.data.length;
      if (sourceBytes > upload.MAX_VIDEO_BYTES) {
        const mb = Math.floor(upload.MAX_VIDEO_BYTES / 1024 / 1024);
        throw bizError(40008, '商品视频不能超过 ' + mb + 'MB');
      }
      ctx.body = null;
      const name = String(ctx.q.name || (staged ? staged.name : legacy.filename) || 'goods.mp4').slice(0, 120);
      const draft = goodsMedia.createVideoDraft(ctx.d, {
        goodsId: 0,
        // 负数 = 小程序商家用户；运营端上传记录正数 adminId，互不串号
        uploaderAdminId: -Number(ctx.user.userId || 0),
        // 流式路径顺带算了 sha256，存下来供秒传去重
        checksum: staged && staged.sha256 ? staged.sha256 : '',
      });
      let saved = null;
      try {
        saved = staged
          ? await upload.adoptGoodsVideoSource(draft.id, name, staged.path, staged.bytes)
          : await upload.saveGoodsVideoSource(draft.id, name, legacy.data);
        if (legacy) legacy.data = null;
      } catch (error) {
        goodsMedia.removeRow(ctx.d, draft);
        throw error;
      }
      const sourceExt = String(name || '').toLowerCase().endsWith('.mov') ? 'mov' : 'mp4';
      draft.sourceUrl = await upload.publishFile(
        saved,
        'goods-videos/' + draft.id + '/source.' + sourceExt,
        sourceExt === 'mov' ? 'video/quicktime' : 'video/mp4'
      );
      draft.status = goodsMedia.STATUS.QUEUED;
      draft.mimeType = 'video/mp4';
      draft.updateTime = goodsMedia.nowText();
      try {
        const meta = await goodsVideoProcessor.probe(saved);
        if (meta.duration > goodsMedia.MAX_DURATION_SEC) {
          throw new Error('视频超过 ' + (goodsMedia.MAX_DURATION_SEC / 60) + ' 分钟，请先裁剪后再上传');
        }
        draft.durationMs = meta.duration * 1000;
      } catch (error) {
        // 没有 ffprobe 的环境交给转码队列降级处理，不在这里判死
        if (error && (error.code === 'ENOENT' || /ENOENT/.test(String(error.message || '')))) {
          draft.durationMs = 0;
          draft.errorMessage = '未检测到 ffprobe，交由转码任务降级处理';
        } else {
          goodsMedia.removeRow(ctx.d, draft);
          throw bizError(40008, '商品视频校验失败：' + String(error.message || '').slice(0, 160));
        }
      }
      ctx.save();
      goodsVideoProcessor.kick();
      return {
        id: draft.id,
        mediaId: draft.id,
        url: '',
        posterUrl: '',
        status: draft.status,
        statusText: goodsMedia.STATUS_TEXT[draft.status],
        bytes: sourceBytes,
      };
    },
  },

  /** 视频转码状态轮询：商家只能查自己的草稿或自己商品的视频 */
  'GET /api/mp/merchant/goods/media-status': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      const ids = String(ctx.q.ids || '').split(',').map(Number).filter(Boolean);
      return ids.map(function (id) {
        const row = merchantVideoRow(ctx, m, id);
        return row ? goodsMedia.view(row) : { id: id, missing: true };
      });
    },
  },

  /** 删除还没挂到商品上的视频草稿；已挂商品的视频在保存商品时移除 */
  'POST /api/mp/merchant/goods/media-remove': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      const row = merchantVideoRow(ctx, m, ctx.q.mediaId);
      if (!row) throw bizError(40004, '视频不存在');
      if (Number(row.goodsId) !== 0) {
        throw bizError(40030, '已保存到商品的视频，请在商品编辑页删除后保存');
      }
      goodsMedia.removeRow(ctx.d, row);
      ctx.save();
      return { removed: true };
    },
  },

  'GET /api/mp/merchant/goods/qualification-context': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      const categoryKey = productCatalog.normalizeCategoryKey(ctx.q.categoryKey);
      const check = productCatalog.assertCategoryForNature(categoryKey, 2);
      if (!check.ok) throw bizError(40030, check.message);
      // 只读接口不再顺带转档：转档在认证审核通过、商品保存与启动补全时完成。
      const resolved = farmerQualifications.resolve(ctx.d, m.farmer.farmerId, categoryKey);
      if (resolved.reusable) {
        const first = resolved.qualifications[0];
        return Object.assign({}, resolved, {
          farmerQualificationId: first.qualificationId,
          typeCode: first.typeCode,
          typeLabel: first.typeLabel,
          status: first.status,
          validTo: first.validTo,
          certificateNo: first.certificateNo,
        });
      }
      if (resolved.pending) {
        return Object.assign({}, resolved, {
          pendingQualificationId: resolved.pending.qualificationId,
          pendingTypeCode: resolved.pending.typeCode,
          pendingValidTo: resolved.pending.validTo,
        });
      }
      return resolved;
    },
  },

  'POST /api/mp/merchant/goods/save': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      const p = ctx.q || {};
      const id = Number(p.id || 0);
      const name = goodsValidation.assertName(p.name, ctx.d);
      const priceFen = goodsValidation.assertPriceFen(p.priceFen);
      const stock = goodsValidation.assertStock(p.stock);
      const specs = Array.isArray(p.specs) && p.specs.length ? p.specs : ['默认'];
      goodsValidation.assertGoodsText({
        name: name,
        description: p.description,
        specs: specs,
      }, ctx.d);
      // BUG-006：逐 SKU 独立定价必须逐行合法
      goodsValidation.assertSkuRows(p.skus);

      const cfg = settlementConfig.effective(ctx.d, {}).config;
      const goodsType = Math.max(1, Math.min(3, Number(p.goodsType || 1)));
      const categoryKey = productCatalog.normalizeCategoryKey(p.categoryKey);
      const categoryCheck = productCatalog.assertCategoryForNature(categoryKey, goodsType);
      if (!categoryCheck.ok) throw bizError(40030, categoryCheck.message);
      const licenseType = String(p.licenseType || '').trim();
      const licenseUrl = String(p.licenseUrl || '').slice(0, 512);
      if (goodsType === 2 && Number(cfg.allowProcessedFood) !== 1) {
        throw bizError(40030, '加工食品暂未开放，当前只支持生鲜/初级农产品与工艺品');
      }
      let qualification = null;
      if (goodsType === 2) {
        farmerQualifications.syncFromFarmerMaterials(ctx.d, m.farmer);
        const policy = productCatalog.qualificationPolicy(categoryKey);
        const valid = farmerQualifications.listValid(ctx.d, m.farmer.farmerId, policy.acceptedTypes);
        const requestedId = Number(p.farmerQualificationId || 0);
        qualification = requestedId ? valid.filter(function (row) {
          return Number(row.qualificationId) === requestedId;
        })[0] : valid[0];
        if (!qualification) {
          if (!licenseUrl) throw bizError(40030, '该农户没有可复用资质，请上传食品加工资质');
          /*
           * 同一张图可能已提交过待审核资质。商家只改价格时不应被强制重填有效期：
           * 前端回显、旧客户端、直接调 API 三条路径都允许沿用 pending 记录的有效期。
           */
          const pendingSameFile = farmerQualifications.rowsOf(ctx.d).filter(function (row) {
            return Number(row.farmerId) === Number(m.farmer.farmerId) &&
              row.status === farmerQualifications.STATUS.PENDING &&
              row.fileUrl === licenseUrl &&
              policy.acceptedTypes.indexOf(row.typeCode) > -1;
          }).sort(function (a, b) {
            return String(b.createTime || '').localeCompare(String(a.createTime || ''));
          })[0] || null;
          // 有效期不能留空：空值会被 isEffective 当作「长期有效」，资质永久不过期。
          const qualificationValidTo = (String(p.qualificationValidTo || '').trim() ||
            String(pendingSameFile && pendingSameFile.validTo || '')).slice(0, 10);
          if (!qualificationValidTo) throw bizError(40030, '请填写资质有效期');
          const qualificationType = licenseType || String(pendingSameFile && pendingSameFile.typeCode || '');
          if (!productCatalog.isAcceptedQualificationType(qualificationType)) {
            throw bizError(40030, '资质类型不符合加工食品要求');
          }
          qualification = farmerQualifications.saveUploaded(ctx.d, {
            farmerId: m.farmer.farmerId,
            typeCode: qualificationType,
            certificateNo: String(p.qualificationNo || ''),
            issuer: String(p.licenseIssuer || ''),
            validTo: qualificationValidTo,
            fileName: '商家版商品资质',
            fileUrl: licenseUrl,
            source: 'goods',
          }, { status: farmerQualifications.STATUS.PENDING });
        }
      }

      const images = (Array.isArray(p.images) ? p.images : [])
        .map(function (u) { return String(u || '').trim(); })
        .filter(Boolean).slice(0, 6);
      const image = String(p.image || '').trim() || images[0] || '';
      const charityEligible = Number(m.farmer.certStatus) === 1;
      const goodsTags = (goodsType === 3 ? ['手作工艺', '产地直发'] : ['产地直发'])
        .concat(charityEligible ? ['助残直供'] : []);

      let g;
      let needsResubmit = false;
      if (id) {
        g = (ctx.d.goods || []).filter(function (x) { return Number(x.goodsId) === id; })[0];
        merchantScope.assertOwnsGoods(m.actor, g, bizError);
        needsResubmit = Number(g.status) === goodsModeration.STATUS.PLATFORM_OFF ||
          String(g.reviewStatus || '') === 'pending';
        g.name = name;
        g.categoryKey = categoryKey;
        g.categoryId = g.categoryKey;
        g.price = priceFen;
        g.stock = stock;
        g.weightG = Math.max(0, Number(p.weightG || g.weightG || 0));
        g.isHandmade = goodsType === 3 ? 1 : 0;
        g.isCharity = charityEligible ? 1 : 0;
        g.tags = goodsTags;
        g.goodsType = goodsType;
        g.licenseType = qualification ? qualification.typeCode : '';
        g.licenseUrl = qualification ? qualification.fileUrl : '';
        g.licenseIssuer = qualification ? qualification.issuer : '';
        if (image) { g.mainImage = image; g.images = images.length ? images : [image]; }
        if (p.description !== undefined) g.desc = String(p.description || '').slice(0, 500);
        if (qualification) bindQualification(ctx.d, g.goodsId, qualification.qualificationId);
        goodsSku.rebuild(g, specs, priceFen, stock, p.skus, ctx.d.skus || []);
        goodsSku.sync(ctx.d, g);
      } else {
        const newId = nextGoodsId(ctx.d);
        g = {
          goodsId: newId,
          name: name,
          categoryId: categoryKey,
          categoryKey: categoryKey,
          farmerId: Number(m.farmer.farmerId),
          farmerName: m.farmer.name || '',
          farmerRegion: m.farmer.regionFull || '',
          shopId: m.shop ? Number(m.shop.shopId) : 0,
          price: priceFen,
          originPrice: priceFen,
          stock: stock,
          weightG: Math.max(0, Number(p.weightG || 0)),
          mainImage: image,
          images: images.length ? images : (image ? [image] : []),
          goodsType: goodsType,
          licenseType: qualification ? qualification.typeCode : '',
          licenseUrl: qualification ? qualification.fileUrl : '',
          licenseIssuer: qualification ? qualification.issuer : '',
          videoUrl: '',
          videoPoster: '',
          isHandmade: goodsType === 3 ? 1 : 0,
          isCharity: charityEligible ? 1 : 0,
          tags: goodsTags,
          soldCount: 0,
          soldText: '月销0',
          status: 0,
          sort: 100 - newId,
          services: ['快递配送', '坏果包赔'],
          desc: String(p.description || '').slice(0, 500),
          specs: [],
          skus: [],
          createTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
          updateTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
        };
        if (!g.mainImage) g.mainImage = adminRules.placeholder(g.name.slice(0, 4), '#3E8E5F');
        if (!g.images.length) g.images = [g.mainImage];
        goodsSku.rebuild(g, specs, priceFen, stock, p.skus, ctx.d.skus || []);
        goodsSku.sync(ctx.d, g);
        if (!ctx.d.goods) ctx.d.goods = [];
        ctx.d.goods.push(g);
        if (qualification) bindQualification(ctx.d, g.goodsId, qualification.qualificationId);
      }
      /*
       * 商品视频：
       * - 新上传的草稿（goodsId=0）在这里挂到商品上，转码中的行由 syncFromLegacy 保留；
       * - 已就绪的视频回写旧字段，保证列表/分享/旧客户端可见；
       * - videoUrl 显式传空表示删除视频（不能再用 `p.videoUrl || g.videoUrl` 兜底）。
       */
      const videoMediaId = Number(p.videoMediaId || 0);
      let videoRow = null;
      if (videoMediaId) {
        videoRow = merchantVideoRow(ctx, m, videoMediaId);
        if (!videoRow) throw bizError(40004, '视频不存在');
        if (Number(videoRow.goodsId) !== 0 && Number(videoRow.goodsId) !== Number(g.goodsId)) {
          throw bizError(40030, '该视频已属于其他商品，请重新上传');
        }
        videoRow.goodsId = Number(g.goodsId);
        videoRow.roleType = 'product_video';
        videoRow.updateTime = goodsMedia.nowText();
        if (videoRow.status === goodsMedia.STATUS.READY && videoRow.url) {
          g.videoUrl = String(videoRow.url).slice(0, 512);
          g.videoPoster = String(videoRow.posterUrl || '').slice(0, 512);
        } else {
          // 转码中/失败：旧字段先清空，避免详情页拿到不可播放的地址
          g.videoUrl = '';
          g.videoPoster = '';
        }
      } else if (p.videoUrl !== undefined) {
        g.videoUrl = String(p.videoUrl || '').slice(0, 512);
        g.videoPoster = String(p.videoPoster || '').slice(0, 512);
      }
      /*
       * 显式删除视频：转码中/排队中的媒体行会被 syncFromLegacy 保留，
       * 只传空 videoUrl 清不掉，所以客户端删除已保存商品上的视频时带这个标记。
       * 先删行再同步，避免仅清旧字段后又被重建。
       */
      if (p.videoRemoved) {
        const keepId = Number(videoMediaId || 0);
        goodsMedia.rowsOf(ctx.d).slice().forEach(function (row) {
          if (Number(row.goodsId) === Number(g.goodsId) && row.mediaType === 'video' &&
            Number(row.id) !== keepId) {
            goodsMedia.removeRow(ctx.d, row);
          }
        });
        // 只删旧视频：本次同时挂载了新草稿时，旧字段已由上面的分支写好，不要回清
        if (!keepId) {
          g.videoUrl = '';
          g.videoPoster = '';
        }
      }
      if (needsResubmit) {
        const nowText = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
        g.status = goodsModeration.STATUS.OFF;
        g.reviewStatus = 'pending';
        g.reviewSubmitTime = nowText;
        adminRules.pushAdminMessage(
          ctx.d,
          'goods',
          '商家商品重新提审',
          '商家已修改「' + g.name + '」，请复核后决定是否重新上架。',
          '/goods',
          'goods-resubmit:' + g.goodsId + ':' + nowText
        );
      }
      /*
       * 商家端不传 media：按刚刚写过的 image/images/videoUrl 同步媒体行，
       * 否则运营端统一媒体区看到的是旧图，C 端详情页也可能与商家改后的不一致。
       * 转码中的视频行会被保留（见 goodsMedia.syncFromLegacy）。
       */
      goodsMedia.syncFromLegacy(ctx.d, g);
      if (!g.updateTime) g.updateTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      ctx.save();
      return goodRow(g, ctx.d);
    },
  },

  'POST /api/mp/merchant/goods/status': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      const g = (ctx.d.goods || []).filter(function (x) {
        return Number(x.goodsId) === Number(ctx.q.goodsId);
      })[0];
      merchantScope.assertOwnsGoods(m.actor, g, bizError);
      const status = Number(ctx.q.status) === 1 ? 1 : 0;
      if (status === 1) {
        if (Number(g.status) === goodsModeration.STATUS.PLATFORM_OFF) {
          throw bizError(40030, '商品已被平台下架，请修改并重新提审');
        }
        if (String(g.reviewStatus || '') === 'pending') {
          throw bizError(40030, '商品正在等待平台复核，暂不能直接上架');
        }
        if (Number(g.stock) <= 0) throw bizError(40030, '库存为 0，不能上架');
        if (!farmerQualifications.hasEffectiveForGoods(ctx.d, g)) {
          throw bizError(40030, '加工食品缺少有效资质，审核通过后才能上架');
        }
        /*
         * 硬校验都过了才轮到「店铺设置确认」——库存、资质这类具体原因要先报，
         * 否则商家会以为只是没设运费，改完还是上不了架。
         * 只在「从未确认过设置 + 当前没有别的在售商品」时拦：
         * 认证建店时运费是平台默认值，从没保存过就上架会按默认 3 元卖；
         * 老店（soldCount>0 或 setupTime 有值）与已有在售商品的店不受影响。
         */
        const setup = shopSetupState(ctx.d, m);
        const otherOnSale = (ctx.d.goods || []).some(function (x) {
          return Number(x.shopId) === Number(m.shop.shopId) &&
            Number(x.status) === 1 &&
            Number(x.goodsId) !== Number(g.goodsId);
        });
        if (!setup.done && !otherOnSale) {
          throw bizError(40310,
            '上架前先确认店铺设置里的运费和起送价，现在是' + setup.feeText +
            (setup.minOrderText ? '、起送 ' + setup.minOrderText : ''));
        }
      }
      g.status = status;
      if (status === 0) g.reviewStatus = '';
      g.updateTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      ctx.save();
      return goodRow(g, ctx.d);
    },
  },

  'GET /api/mp/merchant/order/list': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      let list = merchantScope.filterOrders(m.actor, (ctx.d.orders || []).slice());
      if (ctx.q.status !== undefined && ctx.q.status !== '' && ctx.q.status !== 'all') {
        list = list.filter(function (o) { return Number(o.status) === Number(ctx.q.status); });
      }
      list.sort(function (a, b) { return Number(b.createTime) - Number(a.createTime); });
      const page = rules.paginate(list, ctx.q.pageNum, ctx.q.pageSize);
      page.list = page.list.map(function (o) {
        const items = merchantScope.orderItemsFor(m.actor, o);
        return {
          orderNo: o.orderNo,
          status: Number(o.status),
          statusText: rules.fulfillStatusText(o),
          payAmount: Number(items.reduce(function (s, it) { return s + it.price * it.qty; }, 0)),
          canShip: items.length === (o.items || []).length &&
            Number(o.status) === 1 && Number(o.fulfillType) === 2,
          canAuditRefund: items.length === (o.items || []).length && Number(o.status) === 5,
          needsSplit: items.length !== (o.items || []).length,
          // 总件数（设计稿 M21：缩略图右侧「共 N 件」）
          totalCount: items.reduce(function (s, it) { return s + (Number(it.qty) || 0); }, 0),
          createTime: o.createTime,
          createTimeText: util.formatTime(o.createTime, 'YYYY-MM-DD HH:mm'),
          receiverName: o.receiverName || '',
          receiverPhone: o.receiverPhone || '',
          receiverAddress: o.receiverAddress || '',
          express: o.express || null,
          items: items.map(function (it) {
            return {
              goodsId: it.goodsId, goodsName: it.goodsName, spec: it.spec,
              price: it.price, qty: it.qty, image: it.image,
            };
          }),
        };
      });
      return page;
    },
  },

  'GET /api/mp/merchant/order/detail': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      const order = findOrderForMerchant(ctx.d, m, ctx.q.orderNo);
      return orderViewForMerchant(ctx, m, order);
    },
  },

  'POST /api/mp/merchant/order/accept': {
    auth: 'mp',
    handle: async function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      const o = (ctx.d.orders || []).filter(function (x) {
        return String(x.orderNo) === String(ctx.q.orderNo);
      })[0];
      if (!o) throw bizError(40403, '订单不存在');
      if (!merchantScope.ownsOrder(m.actor, o)) throw bizError(40403, '订单不存在');
      if (merchantScope.orderItemsFor(m.actor, o).length !== (o.items || []).length) {
        throw bizError(40006, '该订单包含其他商家的商品，不能整单发货，请联系平台拆分');
      }
      await shipping.ship({ d: ctx.d }, o, {
        expressCompany: ctx.q.expressCompany,
        expressNo: ctx.q.expressNo,
        triggerEnd: 'MERCHANT',
        operatorId: 0,
      });
      ctx.save();
      return { orderNo: o.orderNo, status: o.status, statusText: rules.fulfillStatusText(o), express: o.express };
    },
  },

  'POST /api/mp/merchant/refund/approve': {
    auth: 'mp',
    handle: async function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      const order = findOrderForMerchant(ctx.d, m, ctx.q.orderNo);
      if (Number(order.status) !== orderState.STATUS.AFTER_SALE) {
        throw bizError(40904, '订单当前不在售后处理中，请刷新');
      }
      if (merchantScope.orderItemsFor(m.actor, order).length !== (order.items || []).length) {
        throw bizError(40932, '该订单包含其他商家的商品，不能由单一商家审核退款');
      }
      const actor = {
        adminId: 0,
        id: 0,
        name: m.farmer.name || '',
        adminName: m.farmer.name || '',
        roleCodes: [merchantScope.MERCHANT_ROLE],
      };
      await payment.approveAndProcessRefund(ctx, actor, order, {
        triggerEnd: 'MERCHANT',
        auditNote: '商家审核通过，发起原路退款',
      });
      ctx.save();
      return orderViewForMerchant(ctx, m, order);
    },
  },

  'POST /api/mp/merchant/refund/reject': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      const order = findOrderForMerchant(ctx.d, m, ctx.q.orderNo);
      const reason = String(ctx.q.reason || '').trim();
      if (!reason) throw bizError(40002, '请填写驳回原因');
      if (merchantScope.orderItemsFor(m.actor, order).length !== (order.items || []).length) {
        throw bizError(40932, '该订单包含其他商家的商品，不能由单一商家审核退款');
      }
      const actor = {
        adminId: 0,
        id: 0,
        name: m.farmer.name || '',
        adminName: m.farmer.name || '',
      };
      payment.rejectRefund(ctx, actor, order, reason, {
        triggerEnd: 'MERCHANT',
        remark: '商家驳回售后申请：' + reason.slice(0, 80),
      });
      ctx.save();
      return orderViewForMerchant(ctx, m, order);
    },
  },

  /* ---------------- 买家评价（商家回复） ---------------- */
  'GET /api/mp/merchant/reviews': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      return goodsReviews.merchantPage(ctx.d, m.actor, ctx.q);
    },
  },

  'POST /api/mp/merchant/review/reply': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      const out = goodsReviews.merchantReply(
        ctx.d,
        m.actor,
        ctx.q.reviewId,
        ctx.q.content,
        m.actor.name || m.farmer.name || ''
      );
      ctx.save();
      return out;
    },
  },

  'GET /api/mp/merchant/settlement/summary': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      // QA 严重项：此前写死 pageSize:10，商家只能看到最近 10 条结算记录。
      // 改为接受查询参数，客户端翻页。
      const pageNum = Math.max(1, Number(ctx.q.pageNum) || 1);
      const pageSize = Math.min(50, Math.max(1, Number(ctx.q.pageSize) || 10));
      const page = merchantSettlement.list(ctx.d, {
        shopId: Number(m.shop.shopId),
        pageNum: pageNum,
        pageSize: pageSize,
      });
      return {
        pendingCount: Number(page.summary.pendingCount || 0),
        pendingAmountFen: Number(page.summary.pendingFen || 0),
        paidCount: Number(page.summary.paidCount || 0),
        paidAmountFen: Number(page.summary.paidFen || 0),
        reversalAmountFen: Number(page.summary.reversalFen || 0),
        // 退款扣回笔数（设计稿 M26：三列统计里要显示「1 笔」）
        reversalCount: Number(page.summary.reversalCount || 0),
        // 结算周期（设计稿 M26：T+3）
        cycleText: settlementConfig.effective(ctx.d, {}).config.settleCycle || 'T+3',
        // QA 修复：下发 total/hasMore 供客户端翻页
        total: Number(page.total || 0),
        hasMore: !!page.hasMore,
        list: (page.list || []).map(function (row) {
          return {
            settlementNo: row.settlementNo,
            orderNo: row.orderNo,
            status: Number(row.status),
            statusText: row.statusText,
            actualFen: Number(row.actualFen || 0),
            sourceType: row.sourceType,
            sourceTypeText: row.sourceTypeText,
            createTime: row.createTime || '',
            paidTime: row.paidTime || '',
          };
        }),
      };
    },
  },

  'GET /api/mp/merchant/shop': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      const eff = freightTemplates.effectiveOfShop(ctx.d, m.shop);
      return {
        shopId: Number(m.shop.shopId),
        farmerId: Number(m.farmer && m.farmer.farmerId || 0),
        name: m.shop.name || '',
        logo: m.shop.logo || '',
        intro: m.shop.intro || '',
        phone: m.shop.phone || '',
        address: m.shop.address || '',
        businessHours: m.shop.businessHours || '',
        deliveryEnabled: Number(m.shop.deliveryEnabled || 0) === 1,
        // 模板优先：有模板时回显模板实际生效值，避免商家改一个不会生效的数
        deliveryFeeFen: eff.deliveryFeeFen,
        freeDeliveryFen: eff.freeDeliveryFen,
        minOrderFen: eff.minOrderFen,
        fromTemplate: !!eff.template,
        templateName: eff.template ? eff.template.name : '',
        templateRegional: eff.regional,
        templateDisabled: eff.disabled,
        freeShipping: !!eff.freeShipping,
        setupDone: Number(m.shop.setupTime || 0) > 0,
        setupTime: Number(m.shop.setupTime || 0),
        status: Number(m.shop.status || 0),
        statusText: Number(m.shop.status) === 1 ? '营业中' : '暂停营业',
        /*
         * 主体证照：商家需要知道「我还差什么 / 为什么被退回 / 什么时候恢复公示」。
         * 与运营端 detailOf 分开（那边带核验操作所需的全量信息），
         * 这里只给商家视角必需的部分，且永不含任何「核验状态可写」的入口。
         */
        license: shopLicense.merchantView(m.shop),
      };
    },
  },

  /**
   * 商家自助提交主体证照
   *
   * 为什么由商家传：平台没有专职录入员，几十家小店的执照靠运营挨家催、
   * 手敲证号，既慢又容易错。商家自己拍照上传，平台只做核验——
   * 第二十七条的「核验、登记」义务仍在平台，不能因为商家自己填了
   * 就视为已核验，所以这里写完一律清零 licenseVerifiedAt。
   *
   * 复核期间 C 端不再公示主体信息。这个取舍是刻意的：宁可不公示，
   * 也不公示一份平台还没核过的材料。运营需要在 1 个工作日内处理完
   * （合规文档第七节登记了这个 SLA）。
   */
  'POST /api/mp/merchant/shop/license': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      const shop = m.shop;
      /*
       * 停业的店也允许提交：店铺停业后唯一能自救的动作就是补证照，
       * 这里再拦一道，商家就只能等运营上门（复业门禁本身在
       * routes/admin/shop.js 的 status 动作里，不在这里）。
       */
      const patch = shopLicense.merchantSubmit(shop, {
        entityType: ctx.q.entityType,
        licenseNo: ctx.q.licenseNo,
        licenseName: ctx.q.licenseName,
        licenseImg: ctx.q.licenseImg,
        licenseExpire: ctx.q.licenseExpire,
      });

      if (!patch) {
        // 一字未改：不动核验状态。否则商家误点一下「保存」就把公示冲掉了
        return { changed: false, license: shopLicense.merchantView(shop) };
      }

      Object.assign(shop, patch);
      shop.updateTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');

      // 运营侧提醒：一天内同一家店只提醒一次，商家反复改不会刷屏
      adminRules.pushAdminMessage(
        ctx.d,
        'cert',
        '商家提交了主体证照',
        '「' + (shop.name || '') + '」已提交主体证照，请核验' +
          (shopLicense.typeOf(shop.entityType) ? shopLicense.labelOf(shop.entityType) : '') +
          '信息与照片是否一致。',
        '/shop',
        'shop-license:' + shop.shopId + ':' + util.formatTime(Date.now(), 'YYYY-MM-DD')
      );

      ctx.save();
      return { changed: true, license: shopLicense.merchantView(shop) };
    },
  },

  'POST /api/mp/merchant/shop/save': {
    auth: 'mp',
    handle: function (ctx) {
      const m = currentMerchant(ctx.d, ctx.user.userId);
      const shop = m.shop;
      const name = String(ctx.q.name !== undefined ? ctx.q.name : shop.name || '').trim();
      if (!name) throw bizError(40002, '请填写店铺名称');
      if (name.length > 60) throw bizError(40002, '店铺名称不能超过 60 个字');
      const phone = inputValidation.assertPhone(
        ctx.q.phone !== undefined ? ctx.q.phone : shop.phone || '',
        '店铺联系电话'
      );
      if (!phone) throw bizError(40030, '请填写店铺联系电话');
      const address = String(ctx.q.address !== undefined ? ctx.q.address : shop.address || '').trim();
      const businessHours = inputValidation.assertBusinessHours(
        ctx.q.businessHours !== undefined ? ctx.q.businessHours : shop.businessHours || '',
        '营业时间'
      );
      if (!businessHours) throw bizError(40030, '请填写营业时间，例如 08:00-19:00');
      const prevShopName = String(shop.name || '').trim();
      shop.name = name;
      /*
       * 运营端「店铺管理」读的是 farmer_stores.store_name，不是 shops.name。
       * 商家在这里改名后不同步，运营会一直看到旧店名（买家端看到的却是新名）。
       */
      if (prevShopName !== name) {
        farmerStore.syncStoreNameOfShop(ctx.d, shop, name, prevShopName);
        // 商家账号的显示名是开店那一刻的店名快照，改名后要跟过来，
        // 否则运营端「账号管理」里还挂着旧店名，一屏两个工号容易看串
        merchantAccount.syncSubjectName(ctx.d, {
          shopId: shop.shopId,
          oldName: prevShopName,
          newName: name,
        });
      }
      shop.phone = phone.slice(0, 32);
      shop.address = address.slice(0, 255);
      shop.businessHours = businessHours.slice(0, 64);
      if (ctx.q.intro !== undefined) shop.intro = String(ctx.q.intro || '').slice(0, 200);
      if (ctx.q.logo !== undefined) shop.logo = String(ctx.q.logo || '').slice(0, 512);
      if (ctx.q.deliveryEnabled !== undefined) {
        shop.deliveryEnabled = ctx.q.deliveryEnabled === true ||
          Number(ctx.q.deliveryEnabled) === 1 ? 1 : 0;
      }

      /*
       * 配送三参数：模板接管时只允许回传原值（新页面直接不提交），
       * 未挂模板才写入。金额一律以「分」接收，必须是非负整数。
       */
      const hasFee = ctx.q.deliveryFeeFen !== undefined && ctx.q.deliveryFeeFen !== '';
      const hasFree = ctx.q.freeDeliveryFen !== undefined && ctx.q.freeDeliveryFen !== '';
      const hasMinOrder = ctx.q.minOrderFen !== undefined && ctx.q.minOrderFen !== '';
      if (hasFee || hasFree || hasMinOrder) {
        const fee = hasFee ? Number(ctx.q.deliveryFeeFen) : null;
        const free = hasFree ? Number(ctx.q.freeDeliveryFen) : null;
        const minOrder = hasMinOrder ? Number(ctx.q.minOrderFen) : null;
        if (fee !== null && (!Number.isInteger(fee) || fee < 0 || fee > 50000)) {
          throw bizError(40030, '快递费请控制在 0–500 元之间');
        }
        if (free !== null && (!Number.isInteger(free) || free < 0 || free > 100000)) {
          throw bizError(40030, '包邮门槛请控制在 0–1000 元之间');
        }
        if (minOrder !== null && (!Number.isInteger(minOrder) || minOrder < 0 || minOrder > 100000)) {
          throw bizError(40030, '起送额请控制在 0–1000 元之间');
        }
        const policy = freightTemplates.ofShop(ctx.d, shop);
        if (policy) {
          /*
           * GET 返回的是模板生效值，不是店铺旧字段。只跟旧字段比较会把
           * 「读出 5 元再原样写回」误判成修改并抛 40030；因此只要提交值等于
           * 生效值或等于旧字段（真正的 no-op），都视为未修改。
           */
          const eff = freightTemplates.effectiveOfShop(ctx.d, shop);
          const unchanged = function (value, rawValue, effectiveValue) {
            return value === null ||
              value === Number(rawValue || 0) ||
              value === Number(effectiveValue || 0);
          };
          const changed = !unchanged(fee, shop.deliveryFeeFen, eff.deliveryFeeFen)
            || !unchanged(free, shop.freeDeliveryFen, eff.freeDeliveryFen)
            || !unchanged(minOrder, shop.minOrderFen, eff.minOrderFen);
          if (changed) {
            throw bizError(40030, '本店配送费 / 包邮门槛 / 起送额由平台运费模板「' +
              policy.name + '」统一控制，如需调整请联系运营');
          }
        } else {
          if (fee !== null) shop.deliveryFeeFen = fee;
          if (free !== null) shop.freeDeliveryFen = free;
          if (minOrder !== null) shop.minOrderFen = minOrder;
        }
      }

      shop.updateTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      // 第一次保存即视为「商家自己确认过运费/起送价」，首次上架的门槛随之解除
      if (!Number(shop.setupTime || 0)) shop.setupTime = Date.now();
      ctx.save();
      const eff = freightTemplates.effectiveOfShop(ctx.d, shop);
      return {
        shopId: Number(shop.shopId),
        farmerId: Number(m.farmer && m.farmer.farmerId || 0),
        name: shop.name,
        logo: shop.logo || '',
        intro: shop.intro || '',
        phone: shop.phone,
        address: shop.address,
        businessHours: shop.businessHours,
        deliveryEnabled: Number(shop.deliveryEnabled || 0) === 1,
        deliveryFeeFen: eff.deliveryFeeFen,
        freeDeliveryFen: eff.freeDeliveryFen,
        minOrderFen: eff.minOrderFen,
        fromTemplate: !!eff.template,
        templateName: eff.template ? eff.template.name : '',
        templateRegional: eff.regional,
        templateDisabled: eff.disabled,
        // 平台开了全场免运费时，商家端要能看出「这不是我配的 0，是平台免了」
        freeShipping: !!eff.freeShipping,
        setupDone: true,
        setupTime: Number(shop.setupTime || 0),
      };
    },
  },
};

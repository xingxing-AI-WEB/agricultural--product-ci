/**
 * 购物车（7.4）与订单（7.5）
 * 说明：订单状态流转、库存占用、运费试算、15 分钟超时全部在服务端；
 *      客户端只做展示与触发，不能自行改状态。
 */

const rules = require('../rules');
const util = require('../util');
const fulfill = require('../fulfill');
const config = require('../config');
// 2026-12-04：买家凭证不再下发分账科目，distribute 依赖一并移除（见 receipt 处理函数注释）
const settlementSnapshot = require('../settlementSnapshot');
const settlementConfig = require('../settlementConfig');
const orderState = require('../orderState');
const afterSale = require('../afterSale');
const orderDeduction = require('../orderDeduction');
const payment = require('../payment');
const wechatNotify = require('../wechatNotify');
const wechatPay = require('../wechatPay');
const merchantOwnership = require('../merchantOwnership');
const goodsReviews = require('../goodsReviews');
// 地区文本去重（并入自 d-wip）：下单快照里的农户地区与运营端展示口径一致
const regionUtil = require('../regionText');
const { bizError } = require('../http');
const { claim } = require('../claim');
const notify = require('../notify');
const merchantNotify = require('../merchantNotify');
const adminRules = require('../adminRules');
const logger = require('../logger');

function enabledFlag(value) {
  return value === true || Number(value) === 1 || String(value || '').toLowerCase() === 'true';
}

/**
 * 退款结果通知的事件类型白名单。
 * 三个枚举缺一不可：漏掉 ABNORMAL/CLOSED 就等于「渠道退款失败，本地不知情」。
 */
const REFUND_EVENTS = ['REFUND.SUCCESS', 'REFUND.ABNORMAL', 'REFUND.CLOSED'];

/**
 * 凭证图片归一化 + 临时路径拦截（纵深防御）
 * 背景：小程序 wx.chooseMedia 返回的是临时路径（真机 wxfile://tmp_xxx，
 *       开发者工具 http://tmp/xxx.png），该路径在运营端 Web 上必然打不开。
 *       小程序端已改为「选图即上传换永久 URL」，但老版本客户端 / 其它入口
 *       仍可能把临时路径直接提交进来。这里在服务端兜底拦截，避免脏 URL 落库。
 */
function normalizeImages(input) {
  const arr = Array.isArray(input) ? input : (input ? [input] : []);
  if (arr.length > 6) throw bizError(40002, '凭证图片最多 6 张');
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const raw = String(arr[i] == null ? '' : arr[i]).trim();
    if (!raw) continue;
    // 临时文件系统路径：wxfile://tmp_xxx.png / http://tmp/xxx.png / file:///tmp/...
    if (/^wxfile:\/\//i.test(raw) || /^file:\/\//i.test(raw) ||
        /^https?:\/\/tmp[:/]/i.test(raw) || /\/tmp\//i.test(raw)) {
      throw bizError(40002, '凭证图片未上传成功（临时路径无法在后台查看），请重新选择图片');
    }
    if (!/^https?:\/\//i.test(raw) && raw.charAt(0) !== '/') {
      throw bizError(40002, '凭证图片地址不合法，请重新上传');
    }
    if (out.indexOf(raw) === -1) out.push(raw);
  }
  return out;
}

/**
 * 取「属于该商品」的 SKU —— 唯一的取 SKU 口径。
 *
 * 为什么必须校验 sku.goodsId：
 *   goodsId 与 skuId 是两个独立入参，原来各查各的、不比对归属。于是可以拿
 *   「A 的商品 ID + B 的 SKU ID」下单：商品名、农户、门店来自 A，价格来自 B
 *   （高价商品配低价规格）。更糟的是库存会分两处扣 —— skus.stock 按 skuId 扣 B，
 *   goods.stock 按 goodsId 扣 A，一边超卖、一边虚扣，对账永远对不平。
 *   加购、试算、下单、批量下单全部走这里，避免各写一份再走岔。
 *
 * @param {object} goods 商品实体
 * @param {string|number} skuId 前端传来的 SKU
 * @returns {object|null} 命中则返回 SKU，否则 null
 */
function skuOfGoods(goods, skuId) {
  if (!goods) return null;
  const sku = rules.findSku(skuId);
  if (!sku) return null;
  if (Number(sku.goodsId) !== Number(goods.goodsId)) return null;
  return sku;
}

/** 购物车行：附带实时价格 / 库存 / 失效标记 */
function cartRow(d, item) {
  const g = rules.findGoods(item.goodsId);
  const sku = skuOfGoods(g, item.skuId);
  const offline = !g || g.status !== 1;
  const stock = sku ? sku.stock : 0;
  const invalid = offline || !sku || stock <= 0;
  // v0.4：门店商品带上 shopId，结算页据此分流履约方式
  const shopId = g ? Number(g.shopId || 0) : 0;
  return {
    cartId: item.cartId,
    goodsId: item.goodsId,
    skuId: item.skuId,
    spec: sku ? sku.specName : '',
    price: sku ? sku.price : 0,
    stock: stock,
    name: g ? g.name : '',
    image: g ? g.mainImage : '',
    weightG: g ? Number(g.weightG || 0) : 0,
    farmerName: g ? g.farmerName : '',
    tag: g && g.isHandmade ? '助残手作' : '助残直供',
    qty: item.qty,
    checked: invalid ? false : !!item.checked,
    invalid: invalid,
    shopId: shopId,
    isCommunity: shopId > 0,
    fulfillTypes: (g && g.fulfillTypes) || [],
  };
}

module.exports = {
  /* ---------------- 购物车 ---------------- */
  'GET /api/mp/cart/list': {
    auth: 'mp',
    handle: function (ctx) {
      const list = ctx.d.carts
        .filter(function (c) { return c.userId === ctx.user.userId; })
        .map(function (c) { return cartRow(ctx.d, c); });
      return { list: list };
    },
  },

  'POST /api/mp/cart/add': {
    auth: 'mp',
    handle: function (ctx) {
      const q = ctx.q;
      const g = rules.findGoods(q.goodsId);
      const sku = skuOfGoods(g, q.skuId);
      if (!g || !sku || g.status !== 1) throw bizError(40004, '商品或规格不匹配，请重新选择');
      merchantOwnership.assertCanPurchase(ctx.d, ctx.user.userId, g);
      const qty = Math.max(1, Math.min(rules.CONST.MAX_CART_QTY, parseInt(q.qty, 10) || 1));
      let item = ctx.d.carts.filter(function (c) {
        return c.userId === ctx.user.userId && String(c.goodsId) === String(q.goodsId) && String(c.skuId) === String(q.skuId);
      })[0];
      if (item) {
        item.qty = Math.min(rules.CONST.MAX_CART_QTY, item.qty + qty);
        item.checked = true;
      } else {
        ctx.d.seq.cart += 1;
        item = {
          cartId: 'c' + ctx.d.seq.cart,
          userId: ctx.user.userId,
          goodsId: g.goodsId,
          skuId: sku.skuId,
          qty: qty,
          checked: true,
          addedAt: Date.now(),
        };
        ctx.d.carts.push(item);
      }
      ctx.save();
      return { cartId: item.cartId, qty: item.qty, count: countCart(ctx.d, ctx.user.userId).count };
    },
  },

  'POST /api/mp/cart/update': {
    auth: 'mp',
    handle: function (ctx) {
      const qty = parseInt(ctx.q.qty, 10) || 0;
      const item = ctx.d.carts.filter(function (c) {
        return c.userId === ctx.user.userId && String(c.cartId) === String(ctx.q.cartId);
      })[0];
      if (!item) throw bizError(40404, '购物车条目不存在');
      if (qty <= 0) {
        ctx.d.carts = ctx.d.carts.filter(function (c) { return c !== item; });
      } else {
        item.qty = Math.min(rules.CONST.MAX_CART_QTY, qty);
      }
      ctx.save();
      return { cartId: ctx.q.cartId, qty: qty <= 0 ? 0 : item.qty, count: countCart(ctx.d, ctx.user.userId).count };
    },
  },

  'POST /api/mp/cart/check': {
    auth: 'mp',
    handle: function (ctx) {
      const checked = !!ctx.q.checked;
      const ids = ctx.q.all ? null : String(ctx.q.cartIds || '').split(',').filter(Boolean);
      ctx.d.carts.forEach(function (c) {
        if (c.userId !== ctx.user.userId) return;
        if (ids && ids.indexOf(String(c.cartId)) === -1) return;
        const row = cartRow(ctx.d, c);
        c.checked = row.invalid ? false : checked;
      });
      ctx.save();
      return { ok: true };
    },
  },

  'GET /api/mp/cart/count': {
    auth: 'mp',
    handle: function (ctx) {
      return countCart(ctx.d, ctx.user.userId);
    },
  },

  /* ---------------- 订单 ---------------- */
  'GET /api/mp/order/list': {
    auth: 'mp',
    handle: function (ctx) {
      const status = normalizeStatus(ctx.q.status);
      let list = ctx.d.orders.filter(function (o) { return o.userId === ctx.user.userId; });
      if (status !== null) list = list.filter(function (o) { return o.status === status; });
      list = list.slice().sort(function (a, b) { return b.createTime - a.createTime; });
      const reviewedByOrder = goodsReviews.reviewedMapsOfOrders(ctx.d, list.map(function (o) {
        return o.orderNo;
      }));
      return rules.paginate(list.map(function (o) {
        return rules.orderBrief(o, ctx.d, reviewedByOrder[String(o.orderNo)] || {});
      }), ctx.q.pageNum, ctx.q.pageSize || 5);
    },
  },

  'GET /api/mp/order/detail': {
    auth: 'mp',
    handle: function (ctx) {
      const o = rules.findOrder(ctx.q.orderNo);
      if (!o || o.userId !== ctx.user.userId) throw bizError(40403, '订单不存在');
      const out = rules.orderDetail(o, ctx.d);
      // 微信发货信息同步状态是服务端运维字段，只给运营端看，不对买家下发
      if (out.express) delete out.express.wechatUpload;
      // P1-9（2026-11-04）：帮扶可感知 —— 农户收益去向（人人有）+
      // 推广员本单待解冻回馈（有佣金才给）。买家自己的单不产生爱心值，绝不虚报。
      out.impact = require('../orderImpact').of(ctx.d, o, ctx.user.userId);
      return out;
    },
  },

  /**
   * 买家评价（完成后一次）
   *
   * 允许一单多件分件评价；已评价的商品幂等跳过，前端刷新后可继续补评剩余商品。
   * 归属、状态、商品行、星级全部服务端校验，前端只管收集输入。
   */
  'POST /api/mp/order/review': {
    auth: 'mp',
    handle: function (ctx) {
      const o = rules.findOrder(ctx.q.orderNo);
      if (!o || Number(o.userId) !== Number(ctx.user.userId)) throw bizError(40403, '订单不存在');
      /*
       * 准入：只要**曾经确认收货**就能评价，不看当前状态。
       * 申请售后会把 status 3 → 5，退款完成 → 6；用 status===3 判断会让用户在
       * 售后期间（甚至退款后永久）失去评价权，与「评价""售后」相互独立的产品口径冲突。
       */
      if (!rules.everReceived(o)) throw bizError(40006, '确认收货后即可评价');
      if (!rules.reviewSubmissionAllowed(o)) throw bizError(40006, '确认收货后即可评价');
      const out = goodsReviews.createForOrder(
        ctx.d,
        ctx.user.userId,
        o,
        { items: ctx.q.items },
        ctx.user.nickname || ''
      );
      ctx.save();
      return out;
    },
  },

  /**
   * 我的评价：待评价订单 + 我已提交的评价。
   *
   * 「我的」页用这个接口做入口：不再让用户只能从订单详情里找评价入口。
   * 待评价按订单聚合（一个订单可能只剩部分商品未评），已评价按 userId 过滤。
   */
  'GET /api/mp/reviews/mine': {
    auth: 'mp',
    handle: function (ctx) {
      const userId = Number(ctx.user.userId);
      const orders = (ctx.d.orders || []).filter(function (o) {
        if (Number(o.userId) !== userId) return false;
        return Number(o.finishTime || 0) > 0 ||
          [3, 5, 6].indexOf(Number(o.status)) > -1;
      }).sort(function (a, b) {
        return Number(b.createTime || 0) - Number(a.createTime || 0);
      });

      const reviewedByOrder = goodsReviews.reviewedMapsOfOrders(ctx.d, orders.map(function (o) {
        return o.orderNo;
      }));
      const pending = [];
      let pendingItemCount = 0;
      orders.forEach(function (o) {
        const detail = rules.orderDetail(o, ctx.d, reviewedByOrder[String(o.orderNo)] || {});
        if (!detail.reviewable) return;
        const items = (detail.items || []).filter(function (it) {
          return !it.reviewed;
        }).map(function (it) {
          const priceFen = Number(it.price || 0);
          return {
            goodsId: Number(it.goodsId || 0),
            skuId: Number(it.skuId || 0),
            goodsName: String(it.goodsName || ''),
            spec: String(it.spec || ''),
            image: String(it.image || ''),
            qty: Number(it.qty || 0),
            /*
             * price / priceText（2026-12-07 补）。
             * 设计稿 M04 的待评价商品行右侧要有橙色单价，前端 wxml 读的是
             * `wx:if="{{g.priceText}}"` —— 原来这里只下发 qty/name/spec/image，
             * priceText 恒 falsy，整行价格永远不显示。
             * order_items.price 本身就是「成交单价快照（分）」，直接折算即可。
             */
            price: priceFen,
            // 与 wx-app/utils/money.js 的 fen2yuan 同口径（分 → 两位小数字符串）
            priceText: (priceFen / 100).toFixed(2),
          };
        });
        if (!items.length) return;
        pendingItemCount += items.length;
        pending.push({
          orderNo: String(o.orderNo || ''),
          statusText: detail.statusText || '',
          createTimeText: util.formatTime(o.createTime, 'YYYY-MM-DD HH:mm'),
          receiveTimeText: o.receiveTime
            ? util.formatTime(o.receiveTime, 'YYYY-MM-DD HH:mm')
            : '',
          items: items,
        });
      });

      const reviewed = goodsReviews.minePage(ctx.d, userId, ctx.q);
      const pendingPageNum = Math.max(1, Math.floor(Number(ctx.q.pendingPageNum) || 1));
      const pendingPageSize = Math.min(20, Math.max(1, Math.floor(Number(ctx.q.pendingPageSize) || 10)));
      const pendingStart = (pendingPageNum - 1) * pendingPageSize;
      const pendingRows = pending.slice(pendingStart, pendingStart + pendingPageSize);
      return {
        pendingCount: pending.length,
        pendingItemCount: pendingItemCount,
        pending: pendingRows,
        pendingPageNum: pendingPageNum,
        pendingPageSize: pendingPageSize,
        pendingHasMore: pendingStart + pendingRows.length < pending.length,
        reviewed: reviewed.list,
        reviewedTotal: reviewed.total,
        pageNum: reviewed.pageNum,
        pageSize: reviewed.pageSize,
        hasMore: reviewed.hasMore,
      };
    },
  },

  /**
   * 支付成功 · 助农凭证（原型 v2）
   *
   * 客户卖的不是萝卜干，是「我帮到了一个人」——支付完成这一屏就是这句话的收口。
   * 数字全部来自成交时定格的结算快照，不读当前配置、不接受前端传参：
   *   农户实得 = 快照供货方科目；分享者爱心值 = 佣金池份额 × 快照汇率。
   * 快照挂起（三科目未配置）时金额一律返回 null，前端显示「配置生效后自动计算」，
   * 绝不给一个事后解释不了的预计数。
   *
   * 只读，无副作用；未支付订单不可查看（那时还没有「帮到」这件事）。
   */
  'GET /api/mp/order/receipt': {
    auth: 'mp',
    handle: function (ctx) {
      const o = rules.findOrder(ctx.q.orderNo);
      if (!o || o.userId !== ctx.user.userId) throw bizError(40403, '订单不存在');
      if (o.status === 0) throw bizError(40901, '订单还未支付');

      const snap = settlementSnapshot.find(ctx.d, o.orderNo);
      const configured = !!snap && snap.status !== settlementSnapshot.STATUS.PENDING_CONFIG;

      // 农户：取首个能定位到农户的明细行（一张单可能含多户商品，凭证主推第一位）
      let farmer = null;
      (o.items || []).forEach(function (it) {
        if (farmer) return;
        const g = rules.findGoods(it.goodsId);
        if (!g) return;
        const f = (ctx.d.farmers || []).filter(function (x) {
          return Number(x.farmerId) === Number(g.farmerId);
        })[0];
        if (f) farmer = { farmerId: f.farmerId, name: f.name, region: regionUtil.dedupeRegionText(f.regionFull || f.region || '') };
      });

      const loveRate = snap && snap.loveRate !== null && snap.loveRate !== undefined
        ? Number(snap.loveRate) : null;
      /*
       * 2026-12-04：不再在这里算 splitOf —— promoterLove/uplineLove 已从买家凭证移除。
       * 订单创建/结算仍需要 splitOf 做真实记账，但那是记账链路，与本只读凭证接口无关。
       */

      /*
       * 买家侧凭证字段（2026-12-04 收敛）。
       *
       * 原先还下发 promoterLove / uplineLove / hasPromoter —— 那是「本单推广员得多少、
       * 其上级再得多少」，属于分账体系的内部口径：
       *   ① C 端文案红线（loveValue.js 同款）明确禁止出现佣金/返利/上级/团队一类词，
       *      买家看到「推广人爱心值 +X」等于把分销结构公示给消费者；
       *   ② upline 连商家端都不展示，更不该出现在买家凭证里；
       *   ③ 买家真正关心的只有「这笔钱有多少到了农户手里」，保留 farmerIncomeFen 即可。
       * 需要看推广收益的人在自己的「我的爱心」页看，不在别人的订单凭证里看。
       */
      return {
        orderNo: o.orderNo,
        status: o.status,
        payAmountFen: o.payAmount,
        freightFen: o.freightAmount || 0,
        deductFen: o.deductFen || 0,
        loveDeductFen: o.loveDeductFen ||
          (o.discountDetail && o.discountDetail.loveDeductFen) || 0,
        payTimeText: o.payTime ? util.formatTime(o.payTime, 'YYYY-MM-DD HH:mm') : '',
        farmer: farmer,
        // 结算口径是否已就绪：false 时下列金额全为 null，前端不得自行估算
        configured: configured,
        farmerIncomeFen: configured ? snap.supplierFen : null,
        loveRate: loveRate,
        settleDays: snap ? snap.settleDays : null,
      };
    },
  },

  'GET /api/mp/order/count': {
    auth: 'mp',
    handle: function (ctx) {
      const list = ctx.d.orders.filter(function (o) { return o.userId === ctx.user.userId; });
      const c = function (s) { return list.filter(function (o) { return o.status === s; }).length; };
      const keys = { pay: 0, ship: 1, receive: 2, done: 3, refund: 5 };
      const latest = {};
      Object.keys(keys).forEach(function (key) {
        const rows = list.filter(function (o) { return Number(o.status) === keys[key]; });
        rows.sort(function (a, b) {
          const timeDiff = Number(b.createTime || 0) - Number(a.createTime || 0);
          return timeDiff || String(b.orderNo || '').localeCompare(String(a.orderNo || ''));
        });
        latest[key] = rows.length ? String(rows[0].orderNo || '') : '';
      });
      // 已完成角标只统计「已完成但还有商品没评价」的订单：
      // 评价完成后应自动消失，而不是继续显示历史已完成单数。
      const doneOrders = list.filter(function (o) { return Number(o.status) === 3; });
      const reviewedMaps = goodsReviews.reviewedMapsOfOrders(ctx.d, doneOrders.map(function (o) {
        return o.orderNo;
      }));
      const reviewPending = doneOrders.filter(function (o) {
        const reviewed = reviewedMaps[String(o.orderNo)] || {};
        const items = (o.items || []).map(function (it) {
          return Object.assign({}, it, {
            reviewed: !!reviewed[String(Number(it.goodsId) || 0) + ':' + String(Number(it.skuId) || 0)],
          });
        });
        return rules.reviewableOrder(o, items);
      }).length;
      return {
        pay: c(0), ship: c(1), receive: c(2), done: c(3),
        reviewPending: reviewPending,
        refund: c(5), total: list.length, latest: latest,
      };
    },
  },

  /**
   * 下单前金额试算（货款侧）
   *
   * 这里只算货款、爱心值抵扣和运费可用口径。自购折扣已停用；
   * 爱心推广员或商家购买他人商品时，才按可兑爱心值计算抵扣。
   *
   * 只读：不写任何实体，可随履约方式切换反复调用。
   */
  'POST /api/mp/order/quote': {
    auth: 'mp',
    handle: function (ctx) {
      const raw = ctx.q.items || [];
      if (!raw.length) throw bizError(40002, '请先选择商品');

      const items = [];
      for (let i = 0; i < raw.length; i++) {
        const it = raw[i];
        const g = rules.findGoods(it.goodsId);
        const sku = skuOfGoods(g, it.skuId);
        if (!g || !sku || g.status !== 1) throw bizError(40004, '商品或规格不匹配，请重新选择');
        merchantOwnership.assertCanPurchase(ctx.d, ctx.user.userId, g);
        const qty = Math.max(1, Math.min(rules.CONST.MAX_CART_QTY, parseInt(it.qty, 10) || 1));
        if (sku.stock < qty) {
          throw bizError(40005, rules.isSoldOut(ctx.d, g.goodsId)
            ? '「' + g.name + '」已售罄'
            : '「' + g.name + '」库存不足');
        }
        // 价格只认库里的，不信前端传的 price
        items.push({ goodsId: g.goodsId, skuId: sku.skuId, price: sku.price, qty: qty });
      }

      const totalAmount = items.reduce(function (s, i) { return s + i.price * i.qty; }, 0);
      const plan = settlementSnapshot.quote(ctx.d, {
        items: items,
        userId: ctx.user.userId,
        inviterUserId: ctx.user.inviterUserId || 0,
      });
      const useLoveDeduct = enabledFlag(ctx.q.useLoveDeduct);
      const lovePlan = orderDeduction.quote(
        ctx.d, ctx.user.userId, items, useLoveDeduct, ctx.q.loveDeductLove
      );
      if (useLoveDeduct && !lovePlan.eligible) {
        throw bizError(40072, lovePlan.reason || '当前没有可用于抵扣的可兑爱心值');
      }
      const afterDeduct = Math.max(0, totalAmount - lovePlan.appliedFen);

      return {
        // 货款合计（不含运费）
        totalAmount: totalAmount,
        // 兼容旧客户端：自购折扣已停用，新订单恒为 false / 0
        selfBuy: false,
        deductFen: 0,
        deductLines: plan.deductLines,
        loveDeductFen: lovePlan.appliedFen,
        loveDeductLove: lovePlan.appliedLove,
        totalDeductFen: lovePlan.appliedFen,
        loveDeduct: lovePlan,
        // 抵扣后货款，前端 + 运费 = 实付
        payAmountAfterDeduct: afterDeduct,
        items: items,
      };
    },
  },

  'POST /api/mp/order/create': {
    auth: 'mp',
    handle: function (ctx) {
      const q = ctx.q;
      if (!q.items || !q.items.length) throw bizError(40002, '请先勾选商品');

      /*
       * 幂等键必须按用户隔离。
       *
       * d.idempotents 是全局映射表（键 → orderNo），原来直接用前端传的
       * idempotentKey 当键：两个用户撞上同一个 key（前端只用 Date.now()+随机数，
       * 批量下单更是所有人共用 'batch-N'），后提交的人会拿到前一个人的订单号，
       * 返回「下单成功」而自己的订单列表是空的。
       * 归属信息进键之后，不同用户永远落在不同槽位；同一个用户重放才命中。
       */
      const idemKey = q.idempotentKey
        ? 'u' + ctx.user.userId + ':' + String(q.idempotentKey)
        : '';
      if (idemKey && ctx.d.idempotents[idemKey]) {
        const existNo = ctx.d.idempotents[idemKey];
        const exist = rules.findOrder(existNo);
        if (exist) {
          return { orderNo: exist.orderNo, payAmount: exist.payAmount, freightAmount: exist.freightAmount, idempotent: true };
        }
      }

      // 批次 4（2026-10-27）：履约只剩全国发快递；自提已下线（枚举 1 仅为防旧数据报错保留）
      const fulfillType = parseInt(q.fulfillType, 10);
      if (fulfillType !== config.BIZ.enums.fulfillType.DELIVERY) {
        throw bizError(40008, fulfillType === config.BIZ.enums.fulfillType.PICKUP
          ? '自提已停用，请选择快递配送'
          : '请选择快递配送');
      }

      // 所有权必须在地址、库存等其他校验前判断：商家无论提交什么参数都不能购买自己的商品。
      q.items.forEach(function (item) {
        const ownedGoods = rules.findGoods(item.goodsId);
        if (ownedGoods) merchantOwnership.assertCanPurchase(ctx.d, ctx.user.userId, ownedGoods);
      });

      /*
       * 快递必须要收货地址。
       *
       * 这里原来是「按 addressId 找」找不到就 `||` 回落到「该用户任意第一个地址」——
       * 静默兜底比报错危险得多：用户明明选了公司地址，只要 addressId 传错、
       * 地址被删、或跨端会话串了，单就下在了家里那个早已作废的旧地址上，
       * 页面还照样显示「下单成功」。货发出去才发现，属于典型客诉 + 资损。
       *
       * 改法：显式传了 addressId 就必须命中，命中不了直接报错让前端重新选；
       *      只有「压根没传」时才回落到默认地址。
       */
      const ownAddresses = ctx.d.addresses.filter(function (a) {
        return Number(a.userId) === Number(ctx.user.userId);
      });
      const askedAddressId = String(q.addressId === undefined || q.addressId === null ? '' : q.addressId).trim();
      let addr;
      if (askedAddressId) {
        addr = ownAddresses.filter(function (a) {
          return String(a.addressId) === askedAddressId;
        })[0];
        if (!addr) throw bizError(40003, '收货地址不存在或已删除，请重新选择');
      } else {
        addr = ownAddresses.filter(function (a) { return Number(a.isDefault) === 1; })[0] || ownAddresses[0];
        if (!addr) throw bizError(40003, '快递配送需要收货地址，请先添加');
      }

      const items = [];
      for (let i = 0; i < q.items.length; i++) {
        const it = q.items[i];
        const g = rules.findGoods(it.goodsId);
        const sku = skuOfGoods(g, it.skuId);
        if (!g || !sku || g.status !== 1) throw bizError(40004, '商品或规格不匹配，请重新选择');
        merchantOwnership.assertCanPurchase(ctx.d, ctx.user.userId, g);
        const qty = Math.max(1, Math.min(rules.CONST.MAX_CART_QTY, parseInt(it.qty, 10) || 1));
        if (sku.stock < qty) {
          // 售罄与「库存不足」分开报：售罄是商品级状态，前端要据此隐藏推广/分享入口
          throw bizError(40005, rules.isSoldOut(ctx.d, g.goodsId)
            ? '「' + g.name + '」已售罄'
            : '「' + g.name + '」库存不足');
        }
        /*
         * 农户到手 = 该行命中的「供货方科目」比例 × 行金额（T7 起不再有农户到手率硬编码）。
         * 逐行取配置：单品/品类单独配了比例时，农户收益也跟着变，与分账口径同源。
         * 三科目未配置期间落 0（不兜默认值），运营端配好比例后新订单自动生效。
         */
        const effCfg = settlementConfig.effective(ctx.d, {
          categoryKey: String(g.categoryKey || ''),
          skuId: sku.skuId,
        }).config;
        const supplierBp = effCfg.supplierRateBp;
        items.push({
          goodsId: g.goodsId,
          skuId: sku.skuId,
          goodsName: g.name,
          spec: sku.specName,
          image: g.mainImage,
          price: sku.price,
          qty: qty,
          farmerId: g.farmerId,
          farmerName: g.farmerName,
          farmerIncome: supplierBp === null || supplierBp === undefined
            ? 0
            : Math.round(sku.price * qty * Number(supplierBp) / 10000),
        });
      }

      const totalAmount = items.reduce(function (s, i) { return s + i.price * i.qty; }, 0);

      /*
       * 跨端一致性（2026-11-03）：订单归属门店必须与其商品归属门店一致。
       * 改造前直接用前端传的 q.shopId，与商品实际归属脱节，会出现
       * 「订单挂 A 店、商品挂 B 店」——商家端因此能看到非本店订单（串单/越权），
       * 门店维度的 GMV、结算、库存也全部算错。这里以商品为准，前端传值只做交叉校验。
       */
      const askedShopId = Number(q.shopId || 0);
      const goodsShopIds = [];
      items.forEach(function (it) {
        const g = rules.findGoods(it.goodsId);
        const sid = Number((g && g.shopId) || 0);
        if (goodsShopIds.indexOf(sid) === -1) goodsShopIds.push(sid);
      });
      if (goodsShopIds.length > 1) throw bizError(40008, '暂不支持跨门店合并下单，请按门店分开结算');
      // 同一门店下也不允许跨农户合并：农户商家按 farmerId 收窄数据域，
      // 合并后会出现「A 农户能看/能发 B 农户商品」的越权和结算归属问题。
      const goodsFarmerIds = [];
      items.forEach(function (it) {
        const g = rules.findGoods(it.goodsId);
        const fid = Number((g && g.farmerId) || 0);
        if (fid && goodsFarmerIds.indexOf(fid) === -1) goodsFarmerIds.push(fid);
      });
      if (goodsFarmerIds.length > 1) {
        throw bizError(40008, '暂不支持同一门店多农户合并下单，请按农户分开结算');
      }
      if (askedShopId && goodsShopIds.length && goodsShopIds[0] !== askedShopId) {
        throw bizError(40008, '订单门店与商品门店不一致，请刷新后重试');
      }
      const finalShopId = goodsShopIds.length ? goodsShopIds[0] : askedShopId;

      // 批次 4 履约校验：店铺、快递能力、商品限制、起送价（服务端唯一口径）。
      // 全国快递不看坐标不算距离 —— q.lng/lat 不再参与任何判断，坐标造假失去意义。
      const fulfillCtx = fulfill.checkFulfill(ctx, {
        shopId: finalShopId,
        fulfillType: fulfillType,
        goodsAmountFen: totalAmount,
        items: items,
        province: String(addr.region || '').trim().split(/\s+/)[0],
      });

      // 快递费（店铺级：固定运费 + 满额包邮）
      const freightAmount = fulfillCtx.deliveryFee;

      /*
       * 自购折扣已停用。爱心推广员或商家购买他人商品时，可使用可兑爱心值抵扣；
       * 商家购买自己的商品会先被 merchantOwnership 拦截。
       */
      const settlePlan = settlementSnapshot.quote(ctx.d, {
        items: items,
        userId: ctx.user.userId,
        inviterUserId: ctx.user.inviterUserId || 0,
      });
      const useLoveDeduct = enabledFlag(q.useLoveDeduct);
      const lovePlan = orderDeduction.quote(
        ctx.d, ctx.user.userId, items, useLoveDeduct, q.loveDeductLove
      );
      if (useLoveDeduct && !lovePlan.eligible) {
        throw bizError(40072, lovePlan.reason || '当前没有可用于抵扣的可兑爱心值');
      }
      const payAmount = Math.max(
        0,
        totalAmount - lovePlan.appliedFen
      ) + freightAmount;
      const orderNo = util.genOrderNo();
      const discountDetail = {
        loveDeductFen: lovePlan.appliedFen,
        loveDeductLove: lovePlan.appliedLove,
        loveDeductRate: lovePlan.loveRate,
        loveDeductLines: lovePlan.lines,
      };

      const order = {
        orderNo: orderNo,
        userId: ctx.user.userId,
        status: 0,
        createTime: Date.now(),
        payTime: null,
        paymentMode: '',
        paymentStatus: 'unpaid',
        outTradeNo: '',
        transactionId: '',
        prepayId: '',
        shipTime: null,
        receiveTime: null,
        finishTime: null,
        cancelTime: null,
        /*
         * 内容归因（S3）：下单时定格的来源视频 id。
         * 只有经「故事流 → 进店 → 下单」链路才有值；直接进店/搜索来的下单为 0。
         * 必须在**下单时**定格，否则前端改参数或视频下架都追溯不回去。
         * 后端校验该视频确实存在且已发布，避免前端乱传制造假归因。
         */
        sourceStoryVideoId: (function () {
          const sid = Number(q.sourceStoryVideoId || 0);
          if (!sid) return 0;
          const storyVideos = require('../storyVideos');
          const row = storyVideos.find(ctx.d, sid);
          return row && storyVideos.isPublished(row) ? sid : 0;
        })(),
        totalAmount: totalAmount,
        freightAmount: freightAmount,
        freightDetail: fulfillCtx.detail || null,
        payAmount: payAmount,
        /*
         * 金额构成固化（跨端一致性 2026-11-03）：
         * 恒等式 payAmount = totalAmount + freightAmount - discountFen - loveDeductFen
         * 各项全部落库，运营端/商家端/小程序三端读数才对得上，对账 SQL（R6）才闭环。
         *   discountFen 平台优惠（券/活动，本期恒 0，字段预留）
         *   deductFen   历史兼容字段，新订单恒为 0
         */
        discountFen: 0,
        deductFen: 0,
        loveDeductFen: lovePlan.appliedFen,
        loveDeductLove: lovePlan.appliedLove,
        loveDeductRate: lovePlan.loveRate,
        discountDetail: discountDetail,
        selfBuy: false,
        remark: q.remark || '',
        receiverName: addr ? addr.name : '',
        receiverPhone: addr ? addr.phone : '',
        receiverAddress: addr ? addr.region + ' ' + addr.detail : '',
        express: null,
        refund: null,
        items: items,
        // 批次 4 快递履约字段
        shopId: Number(finalShopId),
        fulfillType: fulfillType,
        deliverTime: null,
        deliveryFee: freightAmount,
        parentOrderNo: '',
        // v0.4 一级分销：邀请人快照（下单时定格，避免后续关系变更影响已成立订单）
        inviterUserId: ctx.user.inviterUserId || 0,
        // 跨端一致性（2026-11-03）：乐观锁版本号 + 退款前状态快照（-1 表示未进入过售后）
        version: 1,
        statusBeforeRefund: -1,
      };
      ctx.d.orders.unshift(order);
      // 状态流水：订单创建（from = -1），后续每次迁移由 orderState.transition 补写
      orderState.logCreated(ctx, order, ctx.user.userId);
      // 结算快照：把成交那一刻的分账口径（命中链 + 三科目金额 + T+N + 爱心值抵扣）整体定格
      settlePlan.loveDeductFen = lovePlan.appliedFen;
      settlePlan.loveDeductLines = lovePlan.lines;
      settlementSnapshot.record(ctx.d, order, settlePlan);
      orderDeduction.spend(ctx.d, ctx.user.userId, order.orderNo, lovePlan);
      if (idemKey) ctx.d.idempotents[idemKey] = order.orderNo;

      // 下单成功后移除购物车中对应的勾选条目
      const keys = items.map(function (i) { return i.goodsId + '-' + i.skuId; });
      ctx.d.carts = ctx.d.carts.filter(function (c) {
        if (c.userId !== ctx.user.userId || !c.checked) return true;
        return keys.indexOf(c.goodsId + '-' + c.skuId) === -1;
      });
      // 库存占用走数据库原子更新（多实例下不会超卖），不走快照写回
      const stockStore = require('../store');
      /*
       * 提交失败补偿（2026-11-20）：幂等键主键冲突会让订单事务整体回滚
       * （mysqlStore 的幂等键是纯 INSERT，故意不做 upsert），但下面的 claimStock
       * 已经独立提交过库存。这里登记钩子：提交失败按同一 orderNo 归还，
       * stock_rollback_log 的唯一键保证只还一次，不会重复加库存。
       * JSON 驱动有全局请求串行锁、releaseStock 写当前作用域，不会触发该缺陷。
       */
      ctx.__onCommitError = function () {
        return stockStore.releaseStock(items, {
          orderNo: order.orderNo,
          reason: 'order-commit-failed',
        });
      };
      return stockStore.claimStock(items).then(function () {
        ctx.save();
        return {
          orderNo: order.orderNo,
          payAmount: order.payAmount,
          freightAmount: freightAmount,
          deductFen: order.deductFen,
          loveDeductFen: order.loveDeductFen,
          loveDeductLove: order.loveDeductLove,
          selfBuy: order.selfBuy,
          fulfillType: order.fulfillType,
          shopId: order.shopId,
        };
      });
    },
  },

  /**
   * 真实支付准备：服务端下单并签名，客户端只拿一次性 requestPayment 参数。
   */
  'POST /api/mp/order/payment/prepare': {
    auth: 'mp',
    handle: async function (ctx) {
      const o = rules.findOrder(ctx.q.orderNo);
      if (!o || o.userId !== ctx.user.userId) throw bizError(40403, '订单不存在');
      if (o.status !== 0) throw bizError(40006, '订单状态已变更，请刷新后重试');
      if (payment.paymentMode() === 'mock') {
        const tx = payment.createPaymentAttempt(ctx.d, o, 'mock');
        ctx.save();
        return { mode: 'mock', orderNo: o.orderNo, outTradeNo: tx.outTradeNo };
      }
      const c = config.payment.wechat;
      if (!wechatPay.credentialsReady(c)) throw bizError(50301, '微信支付商户参数未配置完整');
      const mode = String(c.mode || 'direct').toLowerCase();
      const tx = payment.createPaymentAttempt(ctx.d, o, mode);
      const shop = (ctx.d.shops || []).filter(function (s) {
        return Number(s.shopId) === Number(o.shopId);
      })[0] || {};
      const prepared = await wechatPay.createMiniProgramPayment(o, {
        shop: shop,
        openid: ctx.user.openid || ctx.user.openId || '',
        outTradeNo: tx.outTradeNo,
      });
      tx.prepayId = prepared.prepayId;
      tx.subMchid = String(shop.wechatSubMchid || '');
      tx.updateTime = Date.now();
      o.prepayId = prepared.prepayId;
      ctx.save();
      return Object.assign({ mode: 'wechat', orderNo: o.orderNo, outTradeNo: tx.outTradeNo }, prepared.params);
    },
  },

  'POST /api/mp/order/pay': {
    auth: 'mp',
    handle: async function (ctx) {
      const o = rules.findOrder(ctx.q.orderNo);
      if (!o || o.userId !== ctx.user.userId) throw bizError(40403, '订单不存在');
      if (o.status !== 0) {
        const paidTx = payment.findOrderPayment(ctx.d, o.orderNo);
        if (paidTx && paidTx.status === payment.PAYMENT_STATUS.PAID) {
          return {
            orderNo: o.orderNo,
            status: o.status,
            payAmount: o.payAmount,
            payMode: 'mock',
            transactionId: paidTx.transactionId,
            idempotent: true,
          };
        }
        throw bizError(40006, '订单状态已变更，请刷新后重试');
      }
      const paid = await payment.mockPay(ctx, o);
      ctx.save();
      return {
        orderNo: o.orderNo,
        status: o.status,
        payAmount: o.payAmount,
        payMode: 'mock',
        outTradeNo: paid.payment.outTradeNo,
        transactionId: paid.payment.transactionId,
      };
    },
  },

  /** 仅 mock 支付联调：模拟服务端收到并验签后的支付通知。 */
  'POST /api/mp/payment/mock/notify': {
    auth: 'mp',
    handle: async function (ctx) {
      if (payment.paymentMode() !== 'mock') throw bizError(40400, '接口不存在');
      const o = rules.findOrder(ctx.q.orderNo);
      if (!o || o.userId !== ctx.user.userId) throw bizError(40403, '订单不存在');
      // 校验流水归属：outTradeNo 由前端传入，若不校验可能拿他人流水触发本单支付，
      // 造成订单与流水错配、对账混乱（仅 mock 模式可达）。
      const mtx = payment.findPayment(ctx.d, ctx.q.outTradeNo);
      if (!mtx || String(mtx.orderNo) !== String(o.orderNo)) {
        throw bizError(40403, '支付流水与订单不匹配');
      }
      const out = await payment.completePayment(ctx, {
        orderNo: o.orderNo,
        outTradeNo: ctx.q.outTradeNo,
        transactionId: ctx.q.transactionId || ('MOCKTX' + o.orderNo),
        amountFen: Number(ctx.q.amountFen || 0),
        eventId: ctx.q.eventId || ('MOCK-NOTIFY-' + ctx.q.outTradeNo),
        provider: 'mock',
      });
      ctx.save();
      return out;
    },
  },

  /**
   * 微信支付 APIv3 支付通知。
   * 验签与解密失败返回非 2xx，让微信重试；业务处理成功后返回空 200。
   */
  'POST /api/mp/payment/wechat/notify': {
    rawOk: true,
    handle: async function (ctx) {
      if (payment.paymentMode() !== 'wechat') throw bizError(40400, '接口不存在');
      const note = wechatNotify.verifyFromConfig(ctx.headers, ctx.body);
      if (note.eventType !== 'TRANSACTION.SUCCESS') return {};
      const r = note.resource || {};
      if (r.trade_state !== 'SUCCESS') return {};
      const tx = payment.findPayment(ctx.d, r.out_trade_no);
      if (!tx) throw bizError(40401, '支付流水不存在');
      const c = config.payment.wechat;
      if (tx.providerMode === 'partner') {
        if (c.spMchid && String(r.sp_mchid) !== String(c.spMchid)) throw bizError(40921, '服务商商户号不匹配');
        if (tx.subMchid && r.sub_mchid && String(r.sub_mchid) !== String(tx.subMchid)) {
          throw bizError(40921, '二级商户号不匹配');
        }
        if (c.spAppid && r.sp_appid && String(r.sp_appid) !== String(c.spAppid)) {
          throw bizError(40921, '服务商 AppID 不匹配');
        }
      } else if (c.mchid && String(r.mchid) !== String(c.mchid)) {
        throw bizError(40921, '商户号不匹配');
      } else if (c.appid && r.appid && String(r.appid) !== String(c.appid)) {
        throw bizError(40921, '支付 AppID 不匹配');
      }
      await payment.completePayment(ctx, {
        orderNo: tx.orderNo,
        outTradeNo: r.out_trade_no,
        transactionId: r.transaction_id,
        amountFen: Number(r.amount && r.amount.total),
        successTime: r.success_time ? Date.parse(r.success_time) : Date.now(),
        eventId: note.eventId,
        provider: 'wechat',
        payload: note.payload,
      });
      ctx.save();
      return {};
    },
  },

  /**
   * 微信支付 APIv3 退款通知。
   *
   * event_type 有三个枚举值（官方文档 4012647469 / 4012085802），**不能只放行 SUCCESS**：
   *   REFUND.SUCCESS / REFUND.ABNORMAL / REFUND.CLOSED
   * ABNORMAL / CLOSED 两类通知的 resource.refund_status 必然不是 SUCCESS，早期写成
   * `if (note.eventType !== 'REFUND.SUCCESS') return {}` 会把它们全部丢弃 ——
   * 渠道退款失败（用户银行卡作废，最常见的真实失败）本地毫不知情，退款单永远停在
   * refunding/approved，用户拿不到钱、运营看不到待处理，接口还回 200。
   * 所以按「事件类型白名单 + refund_status 分派」两级判断，状态不认识时留 WARN。
   */
  'POST /api/mp/payment/wechat/refund-notify': {
    rawOk: true,
    handle: async function (ctx) {
      if (payment.paymentMode() !== 'wechat') throw bizError(40400, '接口不存在');
      const note = wechatNotify.verifyFromConfig(ctx.headers, ctx.body);
      if (REFUND_EVENTS.indexOf(String(note.eventType || '')) === -1) return {};
      const r = note.resource || {};
      const refundStatus = String(r.refund_status || '');
      if (refundStatus !== 'SUCCESS') {
        if (refundStatus === 'ABNORMAL' || refundStatus === 'CLOSED') {
          const refund = payment.findRefundByOutRefundNo(ctx.d, r.out_refund_no);
          const order = refund ? rules.findOrder(refund.orderNo) : null;
          if (order) {
            payment.failRefund(ctx, order, {
              reason: refundStatus,
              eventId: note.eventId,
              provider: 'wechat',
              payload: note.payload,
            });
            ctx.save();
          } else {
            // 找不到退款单/订单 = 钱在渠道侧失败而本地无对应单据，必须留痕（不能静默 200）
            logger.warn('退款异常通知未匹配到本地退款单', {
              eventId: String(note.eventId || ''),
              eventType: String(note.eventType || ''),
              refundStatus: refundStatus,
              outRefundNo: String(r.out_refund_no || ''),
            });
          }
        } else {
          // PROCESSING 等中间态属正常噪声，但状态值一旦变化（渠道新增枚举）要能看见
          logger.warn('退款通知状态未识别', {
            eventId: String(note.eventId || ''),
            eventType: String(note.eventType || ''),
            refundStatus: refundStatus || '(empty)',
            outRefundNo: String(r.out_refund_no || ''),
          });
        }
        return {};
      }
      const refund = payment.findRefundByOutRefundNo(ctx.d, r.out_refund_no);
      if (!refund) throw bizError(40401, '退款流水不存在');
      const order = rules.findOrder(refund.orderNo);
      if (!order) throw bizError(40403, '订单不存在');
      if (Number(r.amount && r.amount.refund) !== Number(refund.amountFen)) {
        // 同 payment.completePayment：biz 错误不进日志，这条又不写事件表，必须显式留痕
        logger.warn('退款通知金额不符，已拒绝完成退款', {
          orderNo: refund.orderNo,
          refundNo: refund.refundNo,
          outRefundNo: String(r.out_refund_no || ''),
          eventId: String(note.eventId || ''),
          channelRefundFen: Number(r.amount && r.amount.refund),
          expectRefundFen: Number(refund.amountFen),
        });
        throw bizError(40921, '退款通知金额与退款流水不一致');
      }
      if (r.transaction_id && refund.transactionId &&
          String(r.transaction_id) !== String(refund.transactionId)) {
        throw bizError(40921, '退款通知支付交易号不一致');
      }
      const payTx = payment.findPayment(ctx.d, refund.outTradeNo);
      if (payTx && payTx.providerMode === 'partner' && payTx.subMchid &&
          r.sub_mchid && String(r.sub_mchid) !== String(payTx.subMchid)) {
        throw bizError(40921, '退款通知二级商户号不一致');
      }
      await payment.completeRefund(ctx, order, {
        channelRefundNo: r.refund_id,
        eventId: note.eventId,
        provider: 'wechat',
        payload: note.payload,
      });
      ctx.save();
      return {};
    },
  },

  'POST /api/mp/order/cancel': {
    auth: 'mp',
    handle: async function (ctx) {
      const o = rules.findOrder(ctx.q.orderNo);
      if (!o || o.userId !== ctx.user.userId) throw bizError(40403, '订单不存在');
      if (o.status === orderState.STATUS.CLOSED && o.refund && o.refund.auto) {
        return {
          orderNo: o.orderNo,
          status: o.status,
          paymentStatus: o.paymentStatus || payment.PAYMENT_STATUS.REFUNDING,
          refundNo: o.refund.refundNo,
          refundStatus: o.refund.status,
          idempotent: true,
        };
      }
      if (o.status !== orderState.STATUS.WAIT_PAY && o.status !== orderState.STATUS.WAIT_SHIP) {
        throw bizError(40006, '仅待付款或待发货订单可取消');
      }
      if (o.status === orderState.STATUS.WAIT_PAY) {
        payment.markPaymentClosed(ctx.d, o);
        orderDeduction.refund(ctx.d, o);
      } else {
        await payment.cancelPaidOrder(ctx, o, {
          operatorId: ctx.user.userId,
          reason: String(ctx.q.reason || '').trim() || '用户取消未发货订单',
        });
      }
      // 先落回滚流水再真正加库存：重复点击/重试只回滚一次（唯一键幂等）
      const todo = require('../stockRollback').plan(ctx.d, o.orderNo, o.items, 'cancel');
      if (o.status === orderState.STATUS.WAIT_PAY) {
        orderState.transition(ctx, o, orderState.STATUS.CLOSED, {
          triggerEnd: 'MP', operatorId: ctx.user.userId, remark: '用户取消订单',
        });
      }
      o.cancelTime = Date.now();
      // 释放库存：数据库原子加回，并带 orderNo/reason 走流水唯一键幂等仲裁
      if (todo.length) {
        await require('../store').releaseStock(todo, { orderNo: o.orderNo, reason: 'cancel' });
      }
      ctx.save();
      return {
        orderNo: o.orderNo,
        status: o.status,
        paymentStatus: o.paymentStatus || 'unpaid',
        refundNo: (o.refund && o.refund.refundNo) || '',
        refundStatus: o.refund ? o.refund.status : null,
      };
    },
  },

  'GET /api/mp/order/refund/reasons': {
    auth: 'mp-optional',
    handle: function (ctx) {
      /*
       * 售后原因目录 + 当前窗口（F2）。
       * 原因目录放在服务端下发，避免小程序端 config.REFUND_REASONS 与后端
       * 校验口径各写一份再次漂移；窗口跟着平台设置实时变化，前端不用硬编码。
       */
      return {
        reasons: afterSale.list(),
        policy: afterSale.policyOf(ctx.d),
      };
    },
  },

  'POST /api/mp/order/refund': {
    auth: 'mp',
    handle: async function (ctx) {
      const q = ctx.q;
      const o = rules.findOrder(q.orderNo);
      if (!o || o.userId !== ctx.user.userId) throw bizError(40403, '订单不存在');
      if (o.status !== orderState.STATUS.WAIT_RECEIVE && o.status !== orderState.STATUS.DONE) {
        throw bizError(40006, '仅待收货或已完成订单可申请仅退款');
      }
      /*
       * 售后规则（F2）：原因必须是标准原因（或兼容老文案），
       * 坏果类走「坏果包赔窗口」、其它走「售后窗口」；需举证的原因必须传图。
       * 口径集中在 afterSale.js（服务端唯一），老客户端只传 reason 仍可用。
       */
      const reasonInfo = afterSale.resolve(q);
      if (!reasonInfo) throw bizError(40007, '请选择退款原因');
      afterSale.assertWithinWindow(o, reasonInfo, ctx.d);
      const images = normalizeImages(q.images);
      afterSale.assertEvidence(reasonInfo, images);
      const refundNo = 'RF' + util.genOrderNo();
      const beforeStatus = Number(o.status);
      /*
       * 并发抢占：连点两次「申请退款」时，两个请求都可能先读到 status=2/3。
       * 用条件 UPDATE 把订单从 2/3 抢到 5，只有抢到的那个请求能继续创建退款单；
       * 另一个拿 40904，不会生成两张退款单。
       */
      await claim({
        table: 'orders',
        pk: 'order_no',
        id: o.orderNo,
        expect: 'status IN (2,3)',
        set: { status: orderState.STATUS.AFTER_SALE },
        conflictCode: 40904,
        conflictMessage: '订单状态已变更，请刷新后重试',
      });
      try {
        o.refund = {
          refundNo: refundNo,
          // 原因落「标准文案 + code + 大类」：运营端据此分流（质量/物流/主观），
          // 历史单没有 reasonCode 时按 resolve() 兜底推断（见 adminRules.adminOrderDetail）。
          reason: reasonInfo.label || q.reason,
          reasonCode: reasonInfo.code || '',
          category: reasonInfo.category || 'other',
          desc: q.desc || '',
          images: images,
          amount: o.payAmount, // 仅退款，本期全额（Q15）
          status: payment.REFUND_STATUS.PENDING, // 0 待审核 / 3 已退款 / 4 渠道退款中
          scenario: beforeStatus === orderState.STATUS.WAIT_RECEIVE ? 'unreceived' : 'received',
          applyTime: util.formatTime(Date.now()),
          applyAt: Date.now(),
          /*
           * 审核留痕字段（跨端一致性 2026-11-03）：
           * 改造前只有 status，运营端审完不知道是谁、什么时候、为什么驳回，
           * 出争议时没有任何证据；同时缺渠道退款单号，无法证明钱真退了。
           */
          auditorId: 0,
          auditAt: null,
          rejectReason: '',
          channelRefundNo: '',
          refundedAt: null,
        };
        orderState.transition(ctx, o, orderState.STATUS.AFTER_SALE, {
          triggerEnd: 'MP', operatorId: ctx.user.userId, bizSeq: refundNo,
          remark: (beforeStatus === orderState.STATUS.WAIT_RECEIVE
            ? '待收货申请仅退款：'
            : '已收货申请仅退款：') + (reasonInfo.label || q.reason),
        });
        payment.requestRefund(ctx.d, o, {
          refundNo: refundNo,
          reason: reasonInfo.label || q.reason,
        });
        // 买家确认 + 商家/运营待处理：售后单不能只靠工作台轮询
        notify.push(
          ctx.d, o.userId, notify.TYPE.ORDER, '售后申请已提交',
          '订单 ' + o.orderNo + ' 的仅退款申请已提交，退款单号 ' + refundNo + '，请等待商家/平台审核。',
          { noticeKey: 'refund-request:' + refundNo }
        );
        merchantNotify.pushToOrder(
          ctx.d, o, 'order', '新售后申请',
          '订单 ' + o.orderNo + ' 买家申请仅退款：' + (reasonInfo.label || q.reason) + '，请及时处理。',
          'refund-request-merchant:' + refundNo
        );
        adminRules.pushAdminMessage(
          ctx.d, 'order', '新售后申请',
          '订单 ' + o.orderNo + ' 买家申请仅退款：' + (reasonInfo.label || q.reason) + '，退款单号 ' + refundNo,
          '/order?status=refund',
          'refund-request-admin:' + refundNo
        );
        ctx.save();
        return { orderNo: o.orderNo, status: o.status, refundNo: refundNo };
      } catch (e) {
        /*
         * claim 已在数据库把订单改成 5，但退款单还没提交成功。
         * 不补偿的话订单会永远卡在「售后中」且没有退款记录，用户重试还会被 40006 拦住。
         * 这里按原状态回滚；只在 MySQL 下执行（JSON 的 claim 本身是 no-op）。
         */
        const store = require('../store');
        if (store.driverName === 'mysql' && typeof store.query === 'function') {
          try {
            await store.query(
              'UPDATE `orders` SET `status` = ? WHERE `order_no` = ? AND `status` = ?',
              [beforeStatus, o.orderNo, orderState.STATUS.AFTER_SALE]
            );
          } catch (e2) {}
        }
        throw e;
      }
    },
  },
};

function countCart(d, userId) {
  const count = d.carts
    .filter(function (c) { return c.userId === userId; })
    .reduce(function (s, c) { return s + c.qty; }, 0);
  return { count: count };
}

/** 订单列表 status：支持 tab key（pay/ship/receive/done/refund）与数字 */
function normalizeStatus(raw) {
  if (raw === '' || raw === undefined || raw === null) return null;
  if (rules.TAB_STATUS_MAP[raw] !== undefined) return rules.TAB_STATUS_MAP[raw];
  const n = parseInt(raw, 10);
  return isNaN(n) ? null : n;
}

/* 批量下单：购物车按店铺拆单后逐组复用 create 的校验/运费/库存逻辑 */
const ROUTES = module.exports;
function batchCtx(ctx, q) {
  return Object.assign({}, ctx, { q: Object.assign({}, ctx.q || {}, q) });
}
ROUTES['POST /api/mp/order/batch-create'] = {
  auth: 'mp',
  handle: async function (ctx) {
    const groups = Array.isArray(ctx.q.groups) ? ctx.q.groups : [];
    if (!groups.length) throw require('../http').bizError(40002, '请选择要结算的商品');
    // 上限保护：每个分组都走完整下单链路（库存/试算/写库），无上限会被超大数组打爆。
    if (groups.length > 20) throw require('../http').bizError(40002, '一次最多结算 20 组商品');
    /*
     * 缺省键不能写死成 'batch'。
     *
     * 原来 `String(ctx.q.idempotentKey || 'batch') + '-' + i` 让所有不带 key 的
     * 请求共用 'batch-0'、'batch-1'…… 第一个人下单成功后，后续任何人都命中同一条
     * 映射、拿到别人的订单号。这里按「本次请求」生成一个唯一前缀：仍然保留
     * 「同一批只落一次」的幂等语义，但不同请求、不同用户永不重叠
     * （create 内部还会再拼 userId，双保险）。
     *
     * 合并结论：两侧互补，同时保留——20 组上限（防打爆）+ batchKey 唯一性（防串单）。
     */
    const batchKey = ctx.q.idempotentKey
      ? String(ctx.q.idempotentKey)
      : ('req' + Date.now() + Math.random().toString(36).slice(2, 8));
    const orders = [];
    for (let i = 0; i < groups.length; i++) {
      const g = Object.assign({}, groups[i], {
        idempotentKey: batchKey + '-' + i,
      });
      orders.push(await ROUTES['POST /api/mp/order/create'].handle(batchCtx(ctx, g)));
    }
    return {
      orders: orders,
      totalPayAmount: orders.reduce(function (s, o) { return s + Number(o.payAmount || 0); }, 0),
    };
  },
};

/* 批量支付：拆单后按订单号逐笔复用现有支付逻辑 */
ROUTES['POST /api/mp/order/batch-pay'] = {
  auth: 'mp',
  handle: async function (ctx) {
    const nos = Array.isArray(ctx.q.orderNos) ? ctx.q.orderNos : [];
    if (!nos.length) throw require('../http').bizError(40002, '请选择要支付的订单');
    // 每笔都走完整支付链路（含微信下单），限制批量规模避免放大成本。
    if (nos.length > 20) throw require('../http').bizError(40002, '一次最多支付 20 笔订单');
    const orders = [];
    for (let i = 0; i < nos.length; i++) {
      orders.push(await ROUTES['POST /api/mp/order/pay'].handle(batchCtx(ctx, { orderNo: nos[i] })));
    }
    return { orders: orders, paid: orders.length };
  },
};

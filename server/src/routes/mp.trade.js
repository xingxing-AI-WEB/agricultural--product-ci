/**
 * 购物车（7.4）与订单（7.5）
 * 说明：订单状态流转、库存占用、运费试算、15 分钟超时全部在服务端；
 *      客户端只做展示与触发，不能自行改状态。
 */

const rules = require('../rules');
const util = require('../util');
const fulfill = require('../fulfill');
const config = require('../config');
const distribute = require('../distribute');
const settlementSnapshot = require('../settlementSnapshot');
const settlementConfig = require('../settlementConfig');
const orderState = require('../orderState');
const regionUtil = require('../regionText');
const { bizError } = require('../http');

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

/** 购物车行：附带实时价格 / 库存 / 失效标记 */
function cartRow(d, item) {
  const g = rules.findGoods(item.goodsId);
  const sku = rules.findSku(item.skuId);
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
      const sku = rules.findSku(q.skuId);
      if (!g || !sku || g.status !== 1) throw bizError(40004, '商品已下架，请重新选择');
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
      return rules.paginate(list.map(function (o) { return rules.orderBrief(o, ctx.d); }), ctx.q.pageNum, ctx.q.pageSize || 5);
    },
  },

  'GET /api/mp/order/detail': {
    auth: 'mp',
    handle: function (ctx) {
      const o = rules.findOrder(ctx.q.orderNo);
      if (!o || o.userId !== ctx.user.userId) throw bizError(40403, '订单不存在');
      const out = rules.orderDetail(o, ctx.d);
      // P1-9（2026-11-04）：帮扶可感知 —— 农户收益去向（人人有）+
      // 推广员本单待解冻回馈（有佣金才给）。买家自己的单不产生爱心值，绝不虚报。
      out.impact = require('../orderImpact').of(ctx.d, o, ctx.user.userId);
      return out;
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
      // 与真实记账同一套拆分口径（distribute.splitOf），避免「凭证说 32、到账 30」
      const sp = snap ? distribute.splitOf(ctx.d, o, snap) : { selfFen: 0, upFen: 0, hasUpline: false };
      const loveOf = function (fen) {
        if (!loveRate || !(fen > 0)) return null;
        return Math.round(fen * loveRate / 100);
      };

      return {
        orderNo: o.orderNo,
        status: o.status,
        payAmountFen: o.payAmount,
        freightFen: o.freightAmount || 0,
        deductFen: o.deductFen || 0,
        payTimeText: o.payTime ? util.formatTime(o.payTime, 'YYYY-MM-DD HH:mm') : '',
        farmer: farmer,
        // 结算口径是否已就绪：false 时下列金额全为 null，前端不得自行估算
        configured: configured,
        farmerIncomeFen: configured ? snap.supplierFen : null,
        // 本单分享者（订单上级）可得爱心值：单轨下佣金解冻即折算爱心值
        promoterLove: configured ? loveOf(sp.selfFen) : null,
        uplineLove: configured ? loveOf(sp.upFen) : null,
        hasPromoter: !!sp.selfFen,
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
      return { pay: c(0), ship: c(1), receive: c(2), done: c(3), refund: c(6), total: list.length };
    },
  },

  /**
   * 下单前金额试算（货款侧）
   *
   * 为什么要有这个接口：自购抵扣（T4）是「逐行 × 该行命中的佣金池比例」，
   * L2/L3 单品覆盖会让每行比例不同 —— 前端无法用单一比例复现，
   * 旧实现里确认页直接 `pay = 货款 + 运费`，推广员复购时会比实际付款多报一笔钱。
   * 这里只算货款与抵扣，运费仍由 /api/mp/fulfill/options 给（同源 fulfill 模块），
   * 两者相加即确认页显示的实付。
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
        const sku = rules.findSku(it.skuId);
        if (!g || !sku || g.status !== 1) throw bizError(40004, '商品已下架，请重新选择');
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
      const afterDeduct = Math.max(0, totalAmount - plan.deductFen);

      return {
        // 货款合计（不含运费）
        totalAmount: totalAmount,
        // 自购抵扣：只抵货款不抵运费；非自购或佣金池未配置时为 0
        selfBuy: plan.selfBuy,
        deductFen: plan.deductFen,
        deductLines: plan.deductLines,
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

      // 幂等：同一 idempotentKey 重复提交直接返回同一笔订单
      if (q.idempotentKey && ctx.d.idempotents[q.idempotentKey]) {
        const existNo = ctx.d.idempotents[q.idempotentKey];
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
        const sku = rules.findSku(it.skuId);
        if (!g || !sku || g.status !== 1) throw bizError(40004, '商品已下架，请重新选择');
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
       * 自购抵扣（T4）：买家已是爱心推广员且本单无上级 → 实付 = 原价 − 佣金池全额。
       * 抵扣只抵货款不抵运费；佣金池未配置期间不打折。
       * 逐行算完再定点数，与快照落库口径完全一致（快照里也是逐行扣）。
       */
      const settlePlan = settlementSnapshot.quote(ctx.d, {
        items: items,
        userId: ctx.user.userId,
        inviterUserId: ctx.user.inviterUserId || 0,
      });
      const payAmount = Math.max(0, totalAmount - settlePlan.deductFen) + freightAmount;

      const order = {
        orderNo: util.genOrderNo(),
        userId: ctx.user.userId,
        status: 0,
        createTime: Date.now(),
        payTime: null,
        shipTime: null,
        receiveTime: null,
        finishTime: null,
        cancelTime: null,
        totalAmount: totalAmount,
        freightAmount: freightAmount,
        payAmount: payAmount,
        /*
         * 金额构成固化（跨端一致性 2026-11-03）：
         * 恒等式 payAmount = totalAmount + freightAmount - discountFen - deductFen
         * 三项全部落库，运营端/商家端/小程序三端读数才对得上，对账 SQL（R6）才闭环。
         *   discountFen 平台优惠（券/活动，本期恒 0，字段预留）
         *   deductFen   自购抵扣（佣金池抵扣，只抵货款不抵运费）
         */
        discountFen: 0,
        deductFen: settlePlan.deductFen,
        selfBuy: settlePlan.selfBuy,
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
      // 结算快照：把成交那一刻的分账口径（命中链 + 三科目金额 + T+N + 自购抵扣）整体定格
      settlementSnapshot.record(ctx.d, order, settlePlan);
      if (q.idempotentKey) ctx.d.idempotents[q.idempotentKey] = order.orderNo;

      // 下单成功后移除购物车中对应的勾选条目
      const keys = items.map(function (i) { return i.goodsId + '-' + i.skuId; });
      ctx.d.carts = ctx.d.carts.filter(function (c) {
        if (c.userId !== ctx.user.userId || !c.checked) return true;
        return keys.indexOf(c.goodsId + '-' + c.skuId) === -1;
      });
      // 库存占用走数据库原子更新（多实例下不会超卖），不走快照写回
      return require('../store').claimStock(items).then(function () {
        ctx.save();
        return {
          orderNo: order.orderNo,
          payAmount: order.payAmount,
          freightAmount: freightAmount,
          deductFen: order.deductFen,
          selfBuy: order.selfBuy,
          fulfillType: order.fulfillType,
          shopId: order.shopId,
        };
      });
    },
  },

  'POST /api/mp/order/pay': {
    auth: 'mp',
    handle: function (ctx) {
      const o = rules.findOrder(ctx.q.orderNo);
      if (!o || o.userId !== ctx.user.userId) throw bizError(40403, '订单不存在');
      if (o.status !== 0) throw bizError(40006, '订单状态已变更，请刷新后重试');
      /*
       * 状态迁移走状态机：写流水 + version 自增（乐观锁）。
       * 改造前这里直接 o.status = 1，运营端/商家端刷新时序不同就会看到不一致，
       * 且并发支付回调会互覆写。
       */
      orderState.transition(ctx, o, orderState.STATUS.WAIT_SHIP, {
        triggerEnd: 'MP', operatorId: ctx.user.userId, remark: '支付成功',
      });
      o.payTime = Date.now();
      /*
       * 资金台账：支付成功即入账（+1，含运费）。
       * 分账点（确认收货 + T+N）只拆科目（shop_settle / platform_fee），
       * 不再重复写 order_in —— settlementEngine.settle 已加幂等兜底。
       * 这样「已支付订单必有入账流水」（R22）在待发货阶段就成立，
       * 不用等 T+N 才能对账。
       */
      const settlementEngine = require('../settlementEngine');
      settlementEngine.appendLedger(ctx.d, {
        bizType: 'order_in', orderNo: o.orderNo, shopId: Number(o.shopId || 0),
        userId: Number(o.userId || 0), direction: 1, amountFen: Number(o.payAmount || 0),
        remark: '支付入账：实付 ¥' + (Number(o.payAmount || 0) / 100).toFixed(2) +
          '（含运费 ¥' + (Number(o.freightAmount || 0) / 100).toFixed(2) + '）',
      });
      /*
       * 支付成功即自动成为爱心推广员（幂等：已有身份不重建）。
       * 退款不回收身份 —— 退款链路不碰 distributors，身份一次获得长期有效。
       * 这也是「复购自购抵扣」的前提：首单还没身份所以全价，付完款才享折扣。
       */
      distribute.ensureDistributor(ctx);
      ctx.save();
      /*
       * 真实微信支付接入点：
       * 1) 服务端调统一下单（JSAPI）换取 prepay_id 并签名；
       * 2) 返回 { timeStamp, nonceStr, package, signType, paySign } 给小程序调 wx.requestPayment；
       * 3) 支付结果以微信支付回调为准（需 HTTPS 公网回调地址 + 商户证书）。
       * 本项目无商户号，故此处按「演示支付」直接置为已支付，联调时替换本段即可。
       */
      return { orderNo: o.orderNo, status: o.status, payAmount: o.payAmount, payMode: 'demo' };
    },
  },

  'POST /api/mp/order/cancel': {
    auth: 'mp',
    handle: function (ctx) {
      const o = rules.findOrder(ctx.q.orderNo);
      if (!o || o.userId !== ctx.user.userId) throw bizError(40403, '订单不存在');
      if (o.status !== 0) throw bizError(40006, '仅待付款订单可取消');
      // 先落回滚流水再真正加库存：重复点击/重试只回滚一次（唯一键幂等）
      const todo = require('../stockRollback').plan(ctx.d, o.orderNo, o.items, 'cancel');
      orderState.transition(ctx, o, orderState.STATUS.CLOSED, {
        triggerEnd: 'MP', operatorId: ctx.user.userId, remark: '用户取消订单',
      });
      o.cancelTime = Date.now();
      // 释放库存：数据库原子加回，并带 orderNo/reason 走流水唯一键幂等仲裁
      return (todo.length
        ? require('../store').releaseStock(todo, { orderNo: o.orderNo, reason: 'cancel' })
        : Promise.resolve()).then(function () {
        ctx.save();
        return { orderNo: o.orderNo, status: o.status };
      });
    },
  },

  'POST /api/mp/order/refund': {
    auth: 'mp',
    handle: function (ctx) {
      const q = ctx.q;
      const o = rules.findOrder(q.orderNo);
      if (!o || o.userId !== ctx.user.userId) throw bizError(40403, '订单不存在');
      if (o.status !== 3) throw bizError(40006, '仅已完成订单可申请售后');
      if (!q.reason) throw bizError(40007, '请选择退款原因');
      const images = normalizeImages(q.images);
      const refundNo = 'RF' + util.genOrderNo();
      o.refund = {
        refundNo: refundNo,
        reason: q.reason,
        desc: q.desc || '',
        images: images,
        amount: o.payAmount, // 仅退款，本期全额（Q15）
        status: 1, // 1 待审核 / 3 已退款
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
        remark: '申请仅退款：' + q.reason,
      });
      ctx.save();
      return { orderNo: o.orderNo, status: o.status, refundNo: refundNo };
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
    const orders = [];
    for (let i = 0; i < groups.length; i++) {
      const g = Object.assign({}, groups[i], {
        idempotentKey: String(ctx.q.idempotentKey || 'batch') + '-' + i,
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
    const orders = [];
    for (let i = 0; i < nos.length; i++) {
      orders.push(await ROUTES['POST /api/mp/order/pay'].handle(batchCtx(ctx, { orderNo: nos[i] })));
    }
    return { orders: orders, paid: orders.length };
  },
};

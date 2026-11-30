/**
 * 商家端接口（Merchant Console v1）
 *
 * 与运营端的分工：
 *   - 运营端看全平台，负责审核、代改、结算、内容
 *   - 商家端只看自己这家店，负责上货、改价、发货、店铺设置
 *
 * 数据边界不在这里做，统一走 merchantScope —— 否则「商品能隔离、订单不能」
 * 这种半拉子隔离最容易出事故：商家在订单里看到别人家的货。
 *
 * 商家只有一家店，所以所有接口都不收 shopId 参数，从账号上取。
 * 收参数就等于给了越权的入口，靠校验拦是次优解。
 */

const adminRules = require('../../adminRules');
const merchantScope = require('../../merchantScope');
const merchantOrders = require('../../merchantOrders');
const freightTemplates = require('../../freightTemplates');
const rules = require('../../rules');
const medal = require('../../medal');
const util = require('../../util');
const inputValidation = require('../../inputValidation');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

/** 库存告警阈值：低于等于这个数就在工作台标红 */
const LOW_STOCK = 5;

/** 计入成交的订单状态（待付款、已取消、已退款都不算 GMV） */
const PAID_STATUS = [1, 2, 3, 5];

/** 履约方式：2 = 全国快递（自提 fulfillType=1 已下线，不参与待办统计） */
const DELIVERY_TYPE = 2;

const SHOP_TYPE_TEXT = { 1: '社区水果店', 2: '便利店', 3: '农场直供点', 4: '社区自提点' };
const SHOP_STATUS_TEXT = { 0: '待审核', 1: '营业中', 2: '已驳回', 3: '已停业' };

function requireMerchant(ctx) {
  const m = merchantScope.merchantOf(ctx.d, ctx.admin);
  if (m.kind === 'platform') {
    throw bizError(40305, '这是商家专用接口，平台账号请用运营端功能');
  }
  if (m.kind === 'unbound') {
    throw bizError(40304, '账号还没绑定店铺，请联系平台开通后再操作');
  }
  return m;
}

/** 成交口径：只统计已付款及之后的状态，待付款和已取消不进销售额 */
function paidOrders(list) {
  return list.filter(function (o) { return PAID_STATUS.indexOf(Number(o.status)) > -1; });
}

/** 商家 GMV 只看本商家商品行；同店其他农户的金额不计入。 */
function merchantAmountOf(m, o) {
  return merchantOrders.amountOf(m, o);
}

function sumMerchantAmount(m, list) {
  return list.reduce(function (sum, o) { return sum + merchantAmountOf(m, o); }, 0);
}

function dayStart(offsetDays) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - (offsetDays || 0));
  return d.getTime();
}

module.exports = {
  /** 工作台：一屏看完今天该干什么 */
  'GET /api/admin/merchant/overview': {
    auth: 'admin',
    perm: 'merchant:merchant:view',
    handle: function (ctx) {
      const m = requireMerchant(ctx);
      const allOrders = merchantScope.filterOrders(m, ctx.d.orders.slice());
      const goods = merchantScope.filterGoods(m, ctx.d.goods.slice());

      const t0 = dayStart(0);
      const t7 = dayStart(6);
      const t30 = dayStart(29);

      const today = allOrders.filter(function (o) { return Number(o.createTime) >= t0; });
      const todayPaid = paidOrders(today);

      const onSale = goods.filter(function (g) { return Number(g.status) === 1; });
      const lowStockAll = goods
        .filter(function (g) { return Number(g.status) === 1 && Number(g.stock) <= LOW_STOCK; })
        .sort(function (a, b) { return Number(a.stock) - Number(b.stock); });
      const lowStock = lowStockAll
        .map(function (g) {
          return {
            goodsId: g.goodsId,
            name: g.name,
            stock: Number(g.stock || 0),
            image: g.mainImage || '',
          };
        });

      // 近 7 日趋势：按自然日切，没有单的日子要补 0，
      // 否则折线图会把「前天没卖」画成一条斜线，商家会误判成连续下滑
      const dates = [];
      const orderSeries = [];
      const amountSeries = [];
      for (let i = 6; i >= 0; i--) {
        const from = dayStart(i);
        const to = from + 86400000;
        const dayOrders = allOrders.filter(function (o) {
          return Number(o.createTime) >= from && Number(o.createTime) < to;
        });
        dates.push(util.formatTime(from, 'MM-DD'));
        orderSeries.push(dayOrders.length);
        amountSeries.push(sumMerchantAmount(m, paidOrders(dayOrders)));
      }

      const last30 = allOrders.filter(function (o) { return Number(o.createTime) >= t30; });

      return {
        shop: {
          shopId: m.shopId || 0,
          name: m.name,
          kind: m.kind,
          kindText: m.kind === 'farmer' ? '助残农户' : '店铺商家',
          shopType: (m.shop && m.shop.shopType) || 0,
          shopTypeText: (m.shop && SHOP_TYPE_TEXT[m.shop.shopType]) || '—',
          address: (m.shop && m.shop.address) || '',
          businessHours: (m.shop && m.shop.businessHours) || '',
          status: (m.shop && m.shop.status) || 1,
          statusText: (m.shop && SHOP_STATUS_TEXT[m.shop.status]) || '营业中',
          score: (m.shop && m.shop.score) || 0,
          platformRate: (m.shop && m.shop.platformRate) || 0,
          notice: (m.shop && m.shop.notice) || '',
        },
        kpi: {
          todayOrderCount: today.length,
          todayPaidCount: todayPaid.length,
          todayAmountFen: sumMerchantAmount(m, todayPaid),
          /**
           * 待发货 / 待收货 只算「全国快递」单。
           * 自提链路 2026-10-27 已下线，库里遗留的到店自提单仍是 status=1，
           * 但商家没有任何动作能推动它 —— 计入会让待办数字永远清不掉。
           */
          pendingShip: allOrders.filter(function (o) {
            return Number(o.fulfillType) === DELIVERY_TYPE && Number(o.status) === 1;
          }).length,
          pendingReceive: allOrders.filter(function (o) {
            return Number(o.fulfillType) === DELIVERY_TYPE && Number(o.status) === 2;
          }).length,
          // 与履约列表同口径：只看有履约方式的订单，历史 fulfillType=0 不制造空待办。
          afterSale: allOrders.filter(function (o) {
            return Number(o.status) === 5 && Number(o.fulfillType) === DELIVERY_TYPE;
          }).length,
          onSaleCount: onSale.length,
          offSaleCount: goods.filter(function (g) { return Number(g.status) !== 1; }).length,
          lowStockCount: lowStockAll.length,
          last30OrderCount: last30.length,
          last30AmountFen: sumMerchantAmount(m, paidOrders(last30)),
          goodsTotal: goods.length,
        },
        trend: { dates: dates, orders: orderSeries, amounts: amountSeries },
        lowStock: lowStock,
        recentOrders: allOrders
          .slice()
          .sort(function (a, b) { return Number(b.createTime) - Number(a.createTime); })
          .slice(0, 6)
          .map(function (o) { return adminRules.adminOrderRow(merchantOrders.scopedOrder(m, o), ctx.d); }),
      };
    },
  },

  /** 店铺资料（商家自己看，不脱敏 —— 电话地址本来就是自己填的） */
  'GET /api/admin/merchant/shop': {
    auth: 'admin',
    perm: 'merchant:merchant:view',
    handle: function (ctx) {
      const m = requireMerchant(ctx);
      if (m.kind === 'farmer') {
        const f = m.farmer || {};
        return {
          kind: 'farmer',
          farmerId: m.farmerId,
          name: m.name,
          contactName: f.contactName || '',
          phone: f.phone || '',
          regionText: f.regionText || '',
          disabilityType: f.disabilityType || '',
          businessType: f.businessType || '',
          certStatus: f.certStatus,
          // 农户在商家版只能改公告/备货时长；补齐字段避免前端回显时被重置
          notice: f.notice || '',
          avgPrepareMin: Number(f.avgPrepareMin || 0),
          businessHours: '',
          status: Number(f.certStatus) === 1 ? 1 : 0,
          statusText: Number(f.certStatus) === 1 ? '营业中' : '认证审核中',
          editable: false,
          tip: '助残农户的认证资料由平台审核，如需修改请联系运营；这里可以改店铺公告与备货时长。',
        };
      }
      const s = m.shop || {};
      /**
       * 运费模板优先于店铺字段（见 freightTemplates.ofShop）：
       * 店铺一旦绑了模板，商家在这里改配送费/起送价根本不生效。
       * 与其让店家改完发现没反应，不如把「谁说了算」直接告诉前端。
       */
      const policy = freightTemplates.ofShop(ctx.d, s);
      // 平台开了全场免运费时，生效口径必须显示 0，否则运营在店铺列表看到 ¥3、
      // 实际下单却是 0，会以为运费模板的开关坏了。
      const freeAll = !!(policy && policy.freeShipping);
      return {
        kind: 'shop',
        shopId: m.shopId,
        name: s.name || '',
        shopType: s.shopType || 0,
        shopTypeText: SHOP_TYPE_TEXT[s.shopType] || '',
        address: s.address || '',
        city: s.city || '',
        district: s.district || '',
        businessHours: s.businessHours || '',
        avgPrepareMin: Number(s.avgPrepareMin || 0),
        deliveryEnabled: Number(s.deliveryEnabled || 0),
        deliveryFeeFen: Number(s.deliveryFeeFen || 0),
        freeDeliveryFen: Number(s.freeDeliveryFen || 0),
        minOrderFen: Number(s.minOrderFen || 0),
        // 生效口径：有模板时以模板为准，前端据此禁用并提示
        deliveryFromTemplate: !!policy,
        effectiveDeliveryFeeFen: freeAll ? 0
          : (policy ? policy.baseFeeFen : Number(s.deliveryFeeFen || 0)),
        effectiveFreeDeliveryFen: freeAll ? 0
          : (policy ? policy.freeThresholdFen : Number(s.freeDeliveryFen || 0)),
        effectiveMinOrderFen: policy ? policy.minOrderFen : Number(s.minOrderFen || 0),
        freeShipping: freeAll,
        notice: s.notice || '',
        status: Number(s.status || 1),
        statusText: SHOP_STATUS_TEXT[s.status] || '',
        platformRate: Number(s.platformRate || 0),
        editable: true,
      };
    },
  },

  /**
   * 店铺设置：只放「经营参数」，不放主体资质。
   * 店名/地址/费率属于平台审核过的信息，商家自己改会让 C 端 LBS 与结算口径同时失真。
   */
  'POST /api/admin/merchant/shop/save': {
    auth: 'admin',
    perm: 'merchant:shop:save',
    handle: function (ctx) {
      const m = requireMerchant(ctx);
      const p = ctx.q;

      const hours = inputValidation.assertBusinessHours(p.businessHours, '营业时间');
      const hasPrepare = p.avgPrepareMin !== undefined && p.avgPrepareMin !== '';
      const prepare = hasPrepare ? num(p.avgPrepareMin, 0) : null;
      if (prepare !== null && (prepare < 1 || prepare > 180)) throw bizError(40030, '备货时长请在 1–180 分钟之间');
      /*
       * 三个运费字段必须区分「未提交」和「提交 0」：
       * 店铺挂了运费模板时前端会故意省略它们；如果这里默认成 0 再去和旧值比较，
       * 任何一次保存（哪怕只改公告）都会被误判成「改了配送费」而拒绝。
       */
      const hasFee = p.deliveryFeeFen !== undefined && p.deliveryFeeFen !== '';
      const hasFree = p.freeDeliveryFen !== undefined && p.freeDeliveryFen !== '';
      const hasMinOrder = p.minOrderFen !== undefined && p.minOrderFen !== '';
      const fee = hasFee ? num(p.deliveryFeeFen, 0) : null;
      if (fee !== null && (fee < 0 || fee > 50000)) throw bizError(40030, '配送费请控制在 0–500 元之间');
      const free = hasFree ? num(p.freeDeliveryFen, 0) : null;
      if (free !== null && (free < 0 || free > 100000)) throw bizError(40030, '免配送门槛请控制在 0–1000 元之间');
      const minOrder = hasMinOrder ? num(p.minOrderFen, 0) : null;
      if (minOrder !== null && (minOrder < 0 || minOrder > 100000)) throw bizError(40030, '起送价请控制在 0–1000 元之间');
      const hasNotice = p.notice !== undefined;
      const notice = hasNotice ? str(p.notice).trim() : '';
      if (hasNotice && notice.length > 60) throw bizError(40030, '店铺公告最多 60 个字');

      if (m.kind === 'farmer') {
        // 农户没有店铺行，公告与备货时长挂在 farmerSelf 上，避免为一个字段新建表
        const f = m.farmer;
        if (!f) throw bizError(40004, '农户资料不存在');
        const before = { notice: f.notice || '', avgPrepareMin: f.avgPrepareMin || 0 };
        if (hasNotice) f.notice = notice;
        if (prepare !== null) f.avgPrepareMin = prepare;
        adminRules.writeOperationLog(ctx.d, ctx.admin, '商家工作台', '修改店铺设置', String(m.farmerId), m.name,
          before, { notice: f.notice || '', avgPrepareMin: f.avgPrepareMin || 0 });
        ctx.save();
        return { ok: true, notice: f.notice || '', avgPrepareMin: f.avgPrepareMin || 0 };
      }

      const s = m.shop;
      if (!s) throw bizError(40004, '店铺不存在');
      if (Number(s.status) === 3) throw bizError(40306, '店铺已停业，无法修改设置，请联系平台');

      const before = {
        businessHours: s.businessHours,
        deliveryFeeFen: s.deliveryFeeFen,
        minOrderFen: s.minOrderFen,
        notice: s.notice || '',
      };
      /**
       * 配送参数被平台运费模板接管时不许改 —— 改了也不会生效（calcDeliveryFee 模板优先），
       * 静默接受等于骗店家。只拦「真的改了值」的情况，其余字段照常保存。
       */
      const policy = freightTemplates.ofShop(ctx.d, s);
      if (policy) {
        const changed =
          (fee !== null && fee !== Number(s.deliveryFeeFen || 0))
          || (free !== null && free !== Number(s.freeDeliveryFen || 0))
          || (minOrder !== null && minOrder !== Number(s.minOrderFen || 0));
        if (changed) {
          throw bizError(40030, '本店配送费 / 起送价 / 包邮门槛由平台运费模板「' + policy.name + '」统一控制，如需调整请联系运营');
        }
      }
      if (hours) s.businessHours = hours;
      if (p.deliveryEnabled !== undefined) s.deliveryEnabled = num(p.deliveryEnabled) ? 1 : 0;
      if (!policy) {
        if (fee !== null) s.deliveryFeeFen = fee;
        if (free !== null) s.freeDeliveryFen = free;
        if (minOrder !== null) s.minOrderFen = minOrder;
      }
      if (prepare !== null) s.avgPrepareMin = prepare;
      if (hasNotice) s.notice = notice;

      adminRules.writeOperationLog(ctx.d, ctx.admin, '商家工作台', '修改店铺设置', String(s.shopId), s.name, before, {
        businessHours: s.businessHours,
        deliveryFeeFen: s.deliveryFeeFen,
        minOrderFen: s.minOrderFen,
        notice: s.notice,
      });
      ctx.save();
      return {
        ok: true,
        businessHours: s.businessHours,
        deliveryEnabled: s.deliveryEnabled,
        deliveryFeeFen: s.deliveryFeeFen,
        freeDeliveryFen: s.freeDeliveryFen,
        minOrderFen: s.minOrderFen,
        avgPrepareMin: s.avgPrepareMin,
        notice: s.notice,
      };
    },
  },

  /**
   * 货款结算台账（商家视角，只读）
   * 打款动作在运营端（/merchant-settlement 打款、/settlement 标记已结算），
   * 商家只关心：这期多少钱、扣了什么费、什么时候到账。
   * 店铺与农户走两套台账，这里归一成同一种行结构。
   */
  'GET /api/admin/merchant/settlements': {
    auth: 'admin',
    perm: 'merchant:merchant:view',
    handle: function (ctx) {
      const m = requireMerchant(ctx);
      const shopIds = [];
      if (m.kind === 'shop') {
        shopIds.push(Number(m.shopId));
      } else {
        (ctx.d.shops || []).forEach(function (shop) {
          if (Number(shop.farmerId) === Number(m.farmerId) &&
              shopIds.indexOf(Number(shop.shopId)) === -1) {
            shopIds.push(Number(shop.shopId));
          }
        });
      }
      // 新主账只读视图；确认/打款/结清统一在运营端完成。
      const rows = (ctx.d.merchantSettlements || [])
        .filter(function (s) { return shopIds.indexOf(Number(s.shopId)) > -1; })
        .map(function (s) {
          const status = Number(s.status || 0);
          const reversal = String(s.sourceType || '') === 'refund_reverse';
          return {
            settlementNo: s.settlementNo,
            orderNo: s.orderNo || '',
            periodText: String(s.createTime || '').slice(0, 10),
            orderCount: Number(s.orderCount || 0),
            gmvFen: Number(s.gmvFen || 0),
            feeFen: Number(s.platformFeeFen || 0) + Number(s.distFeeFen || 0),
            amountFen: Number(s.actualFen || 0),
            paid: status >= 2,
            statusText: reversal && status === 3
              ? '已回冲'
              : (['即将到账', '平台已确认', '已到账', '账目已结清'][status] || '处理中'),
            voucherUrl: s.voucherUrl || '',
            remark: s.remark || '',
            createTime: String(s.createTime || ''),
          };
        })
        .sort(function (a, b) { return String(b.createTime).localeCompare(String(a.createTime)); });
      const pageNum = Math.max(1, Number(ctx.q.pageNum || 1));
      const pageSize = Math.max(1, Math.min(100, Number(ctx.q.pageSize || 20)));
      const visible = rows.slice((pageNum - 1) * pageSize, pageNum * pageSize);
      return {
        summary: {
          pendingCount: rows.filter(function (r) { return !r.paid; }).length,
          pendingFen: rows.filter(function (r) { return !r.paid; }).reduce(function (s, r) { return s + r.amountFen; }, 0),
          paidCount: rows.filter(function (r) { return r.paid; }).length,
          paidFen: rows.filter(function (r) { return r.paid; }).reduce(function (s, r) { return s + r.amountFen; }, 0),
          /*
           * 问题5（核心财务 Bug）：「待结算」三端同源。
           * 以前商家版只看 merchant_settlements，运营端农户页看 farmers.incomeTotal 静态字段，
           * 小程序农户中心看 farmer_income 台账 —— 三本账对不上，商家查不到农户页那笔钱。
           * 这里补上 farmerFund（farmer_income 台账）口径，让商家看到的待结算
           * 与平台、农户本人是同一笔钱。
           */
          farmerFund: require('../../farmerFund').overview(ctx.d, Number(m.farmerId) || 0),
        },
        total: rows.length,
        pageNum: pageNum,
        pageSize: pageSize,
        hasMore: pageNum * pageSize < rows.length,
        list: visible,
      };
    },
  },

  /**
   * 数据统计（商家域）
   *
   * 为什么不复用 /dashboard/trend 与 /dashboard/category-pie：
   *   那两个接口没有走 merchantScope，商家一调就会拿到全平台数据。
   *   这不只是「看到别人的数」，而是把平台 GMV 直接透给单个商家，所以统计必须在本文件里按域重算。
   */
  'GET /api/admin/merchant/stats': {
    auth: 'admin',
    perm: 'merchant:merchant:view',
    handle: function (ctx) {
      const m = requireMerchant(ctx);
      const reqRange = num(ctx.q.range, 30);
      const days = [7, 30, 90].indexOf(reqRange) > -1 ? reqRange : 30;

      const goods = merchantScope.filterGoods(m, ctx.d.goods.slice());
      const own = {};
      goods.forEach(function (g) { own[g.goodsId] = g; });

      const allOrders = merchantScope.filterOrders(m, ctx.d.orders.slice());
      const from = dayStart(days - 1);
      const prevFrom = dayStart(days * 2 - 1);

      function inWindow(list, a, b) {
        return list.filter(function (o) {
          const t = Number(o.createTime);
          return t >= a && (b === undefined || t < b);
        });
      }

      const cur = inWindow(allOrders, from);
      const prev = inWindow(allOrders, prevFrom, from);
      const curPaid = paidOrders(cur);
      const prevPaid = paidOrders(prev);

      // 趋势：自然日切、无单补 0，与工作台同一口径（空档不能画成斜线）
      const dates = [];
      const orderSeries = [];
      const amountSeries = [];
      for (let i = days - 1; i >= 0; i--) {
        const a = dayStart(i);
        const dayOrders = inWindow(allOrders, a, a + 86400000);
        dates.push(util.formatTime(a, 'MM-DD'));
        orderSeries.push(dayOrders.length);
        amountSeries.push(sumMerchantAmount(m, paidOrders(dayOrders)));
      }

      /**
       * 商品维度：只统计「自己的商品」。
       * 订单行里没有 shopId（历史数据结构），所以用 goodsId 白名单兜底 ——
       * 店铺帮农户代销的单，商品不归店铺，靠这一步挡在统计之外。
       */
      const catMap = {};
      const goodsMap = {};
      const hourBuckets = [];
      for (let h = 0; h < 24; h++) hourBuckets.push(0);

      curPaid.forEach(function (o) {
        hourBuckets[new Date(Number(o.createTime)).getHours()] += 1;
        merchantScope.orderItemsFor(m, o).forEach(function (it) {
          const g = own[it.goodsId];
          if (!g) return;
          const amount = Number(it.price || 0) * Number(it.qty || 0);
          const key = g.categoryKey || 'other';
          if (!catMap[key]) catMap[key] = { amountFen: 0, qty: 0 };
          catMap[key].amountFen += amount;
          catMap[key].qty += Number(it.qty || 0);

          if (!goodsMap[it.goodsId]) {
            goodsMap[it.goodsId] = {
              goodsId: it.goodsId,
              name: g.name,
              image: g.mainImage || it.image || '',
              qty: 0,
              amountFen: 0,
            };
          }
          goodsMap[it.goodsId].qty += Number(it.qty || 0);
          goodsMap[it.goodsId].amountFen += amount;
        });
      });

      const categoryPie = Object.keys(catMap).map(function (k) {
        return {
          key: k,
          name: adminRules.CATEGORY_NAMES[k] || '其他',
          amountFen: catMap[k].amountFen,
          qty: catMap[k].qty,
        };
      }).sort(function (a, b) { return b.amountFen - a.amountFen; });

      const topGoods = Object.keys(goodsMap)
        .map(function (k) { return goodsMap[k]; })
        .sort(function (a, b) { return b.amountFen - a.amountFen; })
        .slice(0, 10);

      const gmv = sumMerchantAmount(m, curPaid);
      const gmvPrev = sumMerchantAmount(m, prevPaid);

      return {
        range: days,
        summary: {
          gmvFen: gmv,
          gmvPrevFen: gmvPrev,
          /** 环比：上一周期为 0 时返回 null，前端显示「—」而不是 +∞% */
          gmvDelta: gmvPrev > 0 ? Math.round(((gmv - gmvPrev) / gmvPrev) * 1000) / 10 : null,
          paidCount: curPaid.length,
          paidCountPrev: prevPaid.length,
          orderCount: cur.length,
          avgAmountFen: curPaid.length ? Math.round(gmv / curPaid.length) : 0,
          refundCount: cur.filter(function (o) { return Number(o.status) === 6; }).length,
          cancelCount: cur.filter(function (o) { return Number(o.status) === 4; }).length,
          /** 支付转化 = 已付款 / 全部下单（含待付款、已取消） */
          paidRate: cur.length ? Math.round((curPaid.length / cur.length) * 1000) / 10 : 0,
        },
        trend: { dates: dates, orders: orderSeries, amounts: amountSeries },
        categoryPie: categoryPie,
        topGoods: topGoods,
        hourDist: hourBuckets,
      };
    },
  },

  /**
   * 爱心与荣誉（所有商家）
   *
   * 平台口径是「商家 = 助残农户」，所以两类商家都要能看，不再按 kind 卡人。
   * 农户身份由 merchantScope.farmerOf 解析（农户账号直接用，店铺按供货农户推断）。
   * 解析不到时返回 linked=false 的空态 —— 让页面说「本店还没关联农户档案」，
   * 而不是甩一个 403 让人以为功能坏了。
   *
   * 数据只用平台已有台账，不新增表：
   *   donations（定向捐赠给该农户）→ 收到多少爱心值 / 折多少钱
   *   medal（farmer 组勋章）      → 荣誉
   * 支持者昵称必须脱敏：平台既定口径是「只公示善意，不公示身份」。
   */
  'GET /api/admin/merchant/care': {
    auth: 'admin',
    perm: 'merchant:merchant:view',
    handle: function (ctx) {
      const m = requireMerchant(ctx);
      const farmer = merchantScope.farmerOf(ctx.d, m);

      if (!farmer) {
        return {
          linked: false,
          farmer: null,
          kpi: { supporterCount: 0, totalLove: 0, totalAmountFen: 0, farmerAmountFen: 0, medalCount: 0 },
          supporters: [],
          donations: [],
          medals: [],
          tip: '本店还没关联助残农户档案，关联后这里会显示收到的爱心与荣誉。如需关联请联系平台运营。',
        };
      }

      const f = farmer;
      const farmerId = Number(f.farmerId);
      const donations = (ctx.d.donations || [])
        .filter(function (x) { return Number(x.targetFarmerId) === farmerId; })
        .sort(function (a, b) { return String(b.createTime).localeCompare(String(a.createTime)); });

      const totalLove = donations.reduce(function (s, x) { return s + Number(x.loveAmount || 0); }, 0);
      const totalAmountFen = donations.reduce(function (s, x) { return s + Number(x.amountFen || 0); }, 0);
      const farmerAmountFen = donations.reduce(function (s, x) { return s + Number(x.merchantFen || 0); }, 0);

      const medals = medal.grantedListOf(ctx.d, 'farmer', farmerId);
      const certMeta = rules.FARMER_CERT_STATUS[f.certStatus] || rules.FARMER_CERT_NONE;

      return {
        linked: true,
        farmer: {
          farmerId: farmerId,
          name: f.name || m.name,
          regionText: f.regionText || '',
          disabilityType: f.disabilityType || '',
          businessType: f.businessType || '',
          certStatus: Number(f.certStatus),
          certStatusText: certMeta.text,
          story: f.story || '',
        },
        kpi: {
          supporterCount: donations.length,
          totalLove: totalLove,
          totalAmountFen: totalAmountFen,
          farmerAmountFen: farmerAmountFen,
          medalCount: medals.length,
        },
        supporters: rules.farmerSupportersOf(ctx.d, farmerId, 50).list,
        donations: donations.slice(0, 50).map(function (x) {
          const u = (ctx.d.users || []).filter(function (v) { return Number(v.userId) === Number(x.userId); })[0];
          return {
            donationNo: x.donationNo,
            nickname: rules.maskNickname(u && u.nickname),
            loveAmount: Number(x.loveAmount || 0),
            amountFen: Number(x.amountFen || 0),
            farmerFen: Number(x.merchantFen || 0),
            createTime: String(x.createTime || '').slice(0, 10),
          };
        }),
        medals: medals,
        tip: '',
      };
    },
  },
};

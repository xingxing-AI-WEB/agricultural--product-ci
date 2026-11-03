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
const freightTemplates = require('../../freightTemplates');
const util = require('../../util');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

/** 库存告警阈值：低于等于这个数就在工作台标红 */
const LOW_STOCK = 5;

/** 计入成交的订单状态（0 待付款不算钱，4 已取消不算） */
const PAID_STATUS = [1, 2, 3, 5, 6];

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
    throw bizError(40304, '账号还没绑定门店，请联系平台开通后再操作');
  }
  return m;
}

/** 成交口径：只统计已付款及之后的状态，待付款和已取消不进销售额 */
function paidOrders(list) {
  return list.filter(function (o) { return PAID_STATUS.indexOf(Number(o.status)) > -1; });
}

function sumAmount(list) {
  return list.reduce(function (s, o) { return s + Number(o.payAmount || 0); }, 0);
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
      const lowStock = goods
        .filter(function (g) { return Number(g.status) === 1 && Number(g.stock) <= LOW_STOCK; })
        .sort(function (a, b) { return Number(a.stock) - Number(b.stock); })
        .slice(0, 10)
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
        amountSeries.push(sumAmount(paidOrders(dayOrders)));
      }

      const last30 = allOrders.filter(function (o) { return Number(o.createTime) >= t30; });

      return {
        shop: {
          shopId: m.shopId || 0,
          name: m.name,
          kind: m.kind,
          kindText: m.kind === 'farmer' ? '助残农户' : '门店商家',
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
          todayAmountFen: sumAmount(todayPaid),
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
          afterSale: allOrders.filter(function (o) { return Number(o.status) === 5; }).length,
          onSaleCount: onSale.length,
          offSaleCount: goods.filter(function (g) { return Number(g.status) !== 1; }).length,
          lowStockCount: lowStock.length,
          last30OrderCount: last30.length,
          last30AmountFen: sumAmount(paidOrders(last30)),
          goodsTotal: goods.length,
        },
        trend: { dates: dates, orders: orderSeries, amounts: amountSeries },
        lowStock: lowStock,
        recentOrders: allOrders
          .slice()
          .sort(function (a, b) { return Number(b.createTime) - Number(a.createTime); })
          .slice(0, 6)
          .map(function (o) { return adminRules.adminOrderRow(o, ctx.d); }),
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
          editable: false,
          tip: '助残农户的认证资料由平台审核，如需修改请联系运营；这里可以改店铺公告与备货时长。',
        };
      }
      const s = m.shop || {};
      /**
       * 运费模板优先于门店字段（见 freightTemplates.ofShop）：
       * 门店一旦绑了模板，商家在这里改配送费/起送价根本不生效。
       * 与其让店家改完发现没反应，不如把「谁说了算」直接告诉前端。
       */
      const policy = freightTemplates.ofShop(ctx.d, s);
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
        effectiveDeliveryFeeFen: policy ? policy.baseFeeFen : Number(s.deliveryFeeFen || 0),
        effectiveFreeDeliveryFen: policy ? policy.freeThresholdFen : Number(s.freeDeliveryFen || 0),
        effectiveMinOrderFen: policy ? policy.minOrderFen : Number(s.minOrderFen || 0),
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

      const hours = str(p.businessHours).trim();
      if (hours && !/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/.test(hours)) {
        throw bizError(40030, '营业时间格式应为 07:00-22:00');
      }
      const prepare = num(p.avgPrepareMin, 0);
      if (prepare && (prepare < 1 || prepare > 180)) throw bizError(40030, '备货时长请在 1–180 分钟之间');
      const fee = num(p.deliveryFeeFen, 0);
      if (fee < 0 || fee > 50000) throw bizError(40030, '配送费请控制在 0–500 元之间');
      const free = num(p.freeDeliveryFen, 0);
      if (free < 0 || free > 100000) throw bizError(40030, '免配送门槛请控制在 0–1000 元之间');
      const minOrder = num(p.minOrderFen, 0);
      if (minOrder < 0 || minOrder > 100000) throw bizError(40030, '起送价请控制在 0–1000 元之间');
      const notice = str(p.notice).trim();
      if (notice.length > 60) throw bizError(40030, '店铺公告最多 60 个字');

      if (m.kind === 'farmer') {
        // 农户没有门店行，公告与备货时长挂在 farmerSelf 上，避免为一个字段新建表
        const f = m.farmer;
        if (!f) throw bizError(40004, '农户资料不存在');
        const before = { notice: f.notice || '', avgPrepareMin: f.avgPrepareMin || 0 };
        f.notice = notice;
        if (prepare) f.avgPrepareMin = prepare;
        adminRules.writeOperationLog(ctx.d, ctx.admin, '商家工作台', '修改店铺设置', String(m.farmerId), m.name,
          before, { notice: notice, avgPrepareMin: f.avgPrepareMin });
        ctx.save();
        return { ok: true, notice: f.notice, avgPrepareMin: f.avgPrepareMin };
      }

      const s = m.shop;
      if (!s) throw bizError(40004, '门店不存在');
      if (Number(s.status) === 3) throw bizError(40306, '门店已停业，无法修改设置，请联系平台');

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
        const changed = fee !== Number(s.deliveryFeeFen || 0)
          || free !== Number(s.freeDeliveryFen || 0)
          || minOrder !== Number(s.minOrderFen || 0);
        if (changed) {
          throw bizError(40030, '本店配送费 / 起送价 / 包邮门槛由平台运费模板「' + policy.name + '」统一控制，如需调整请联系运营');
        }
      }
      if (hours) s.businessHours = hours;
      if (p.deliveryEnabled !== undefined) s.deliveryEnabled = num(p.deliveryEnabled) ? 1 : 0;
      if (!policy) {
        s.deliveryFeeFen = fee;
        s.freeDeliveryFen = free;
        s.minOrderFen = minOrder;
      }
      if (prepare) s.avgPrepareMin = prepare;
      s.notice = notice;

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
   * 门店与农户走两套台账，这里归一成同一种行结构。
   */
  'GET /api/admin/merchant/settlements': {
    auth: 'admin',
    perm: 'merchant:merchant:view',
    handle: function (ctx) {
      const m = requireMerchant(ctx);
      let rows;
      if (m.kind === 'shop') {
        // settlementEngine 分账：一单一行，status 0 = 待打款（只记账不打款）
        rows = (ctx.d.merchantSettlements || [])
          .filter(function (s) { return Number(s.shopId) === Number(m.shopId); })
          .map(function (s) {
            const paid = Number(s.status || 0) !== 0;
            return {
              settlementNo: s.settlementNo,
              periodText: String(s.createTime || '').slice(0, 10),
              orderCount: Number(s.orderCount || 0),
              gmvFen: Number(s.gmvFen || 0),
              feeFen: Number(s.platformFeeFen || 0) + Number(s.distFeeFen || 0) + Number(s.agentFeeFen || 0),
              amountFen: Number(s.actualFen || 0),
              paid: paid,
              statusText: paid ? '已打款' : '待打款',
              voucherUrl: s.voucherUrl || '',
              remark: s.remark || '',
              createTime: String(s.createTime || ''),
            };
          });
      } else {
        // 农户结算：运营端按期打款，0 = 待结算 / 3 = 已打款
        rows = (ctx.d.settlements || [])
          .filter(function (s) { return Number(s.farmerId) === Number(m.farmerId); })
          .map(function (s) {
            const st = Number(s.status || 0);
            return {
              settlementNo: s.settlementNo,
              periodText: (s.periodStart || '') + ' ~ ' + (s.periodEnd || ''),
              orderCount: Number(s.orderCount || 0),
              gmvFen: Number(s.incomeFen || 0),
              feeFen: Number(s.deductDebtFen || 0),
              amountFen: Number(s.actualFen || 0),
              paid: st === 3,
              statusText: st === 0 ? '待打款' : st === 3 ? '已打款' : '处理中',
              voucherUrl: s.voucherUrl || '',
              remark: s.remark || '',
              createTime: String(s.settleTime || s.createTime || ''),
            };
          });
      }
      rows.sort(function (a, b) { return String(b.createTime).localeCompare(String(a.createTime)); });
      return {
        summary: {
          pendingCount: rows.filter(function (r) { return !r.paid; }).length,
          pendingFen: rows.filter(function (r) { return !r.paid; }).reduce(function (s, r) { return s + r.amountFen; }, 0),
          paidCount: rows.filter(function (r) { return r.paid; }).length,
          paidFen: rows.filter(function (r) { return r.paid; }).reduce(function (s, r) { return s + r.amountFen; }, 0),
        },
        // 结算台账增长很慢（一单一行），商家只看自己一家，不翻页足够；封顶防呆
        list: rows.slice(0, 200),
      };
    },
  },
};

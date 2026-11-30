/**
 * M3 · 运营端履约（快递发货）
 *
 * 2026-10-27 拍板：删除自提，履约只剩「全国发快递」。
 * 复用既有 0–6 订单状态，不新建第二套状态机：
 *   快递：1 待接单 →（接单即发货，必填快递公司 + 运单号）→ 2 待收货 → 3 已完成（用户确认收货）
 *
 * 自提核销（/fulfill/verify）与核销记录（/fulfill/pickup-records）已随自提一起删除。
 */

const adminRules = require('../../adminRules');
const merchantScope = require('../../merchantScope');
const merchantOrders = require('../../merchantOrders');
const rules = require('../../rules');
const util = require('../../util');
const fulfill = require('../../fulfill');
const freightTemplates = require('../../freightTemplates');
const shipping = require('../../shipping');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

const TYPE = fulfill.TYPE;

/** 校验订单存在、属于本商家且在指定状态。平台运营只协调，不代商家发货。 */
function communityOrder(ctx, expectStatus, actionText) {
  const o = rules.findOrder(str(ctx.q.orderNo));
  if (!o) throw bizError(40005, '订单不存在');
  // 发货是写操作，越权校验必须在状态校验之前：先告诉越权者「状态不对」等于泄露订单状态
  const m = merchantScope.merchantOf(ctx.d, ctx.admin);
  if (m.kind === 'platform') {
    throw bizError(40307, '平台运营只负责协调，订单必须由所属商家发货');
  }
  if (m.kind !== 'platform' && !merchantScope.ownsOrder(m, o)) throw bizError(40005, '订单不存在');
  merchantOrders.assertWholeOrder(m, o);
  if (o.status !== expectStatus) throw bizError(40901, '订单状态已变更，请刷新');
  return o;
}

module.exports = {
  /**
   * 履约订单列表（按店铺 + 状态筛选）
   * 店铺维度运营：一次只看某家店的单，避免全平台混看
   */
  'GET /api/admin/fulfill/orders': {
    auth: 'admin',
    perm: 'order:order:view',
    handle: function (ctx) {
      const q = ctx.q;
      // 老路径订单（fulfillType=0，v0.4 之前的农产物流单）没有店铺履约，
      // 不进履约看板，否则运营会对着「待接单」的旧单点发货。
      const m = merchantScope.merchantOf(ctx.d, ctx.admin);
      let list = merchantScope.filterOrders(m, ctx.d.orders.filter(function (o) { return Number(o.fulfillType || 0) > 0; }));
      // 商家只有一家店，前端不用再选；但保留 shopId 参数给运营端用
      const shopId = num(q.shopId);
      if (shopId) list = list.filter(function (o) { return Number(o.shopId) === shopId; });
      const ft = num(q.fulfillType);
      if (ft) list = list.filter(function (o) { return Number(o.fulfillType) === ft; });
      if (q.status !== undefined && q.status !== '' && q.status !== 'all') {
        list = list.filter(function (o) { return o.status === num(q.status); });
      }
      const orderNo = str(q.orderNo).trim();
      if (orderNo) list = list.filter(function (o) { return String(o.orderNo).indexOf(orderNo) > -1; });

      list.sort(function (a, b) { return b.createTime - a.createTime; });
      const page = rules.paginate(list, q.pageNum, num(q.pageSize, adminRules.BIZ.PAGE_SIZE));
      /**
       * 收件信息：发货方（商家 / 运营）必须看到真实收件人才能打面单，
       * 列表页默认脱敏的「张*」打不出单。所以只在下发时判断「有发货权限」，
       * 没这个权限的角色（如只读看板）仍然只看脱敏 buyerName。
       */
      const canShip = m.kind !== 'platform' &&
        adminRules.hasPermission(ctx.d, ctx.admin, 'order:fulfill:accept');
      page.list = page.list.map(function (o) {
        const scoped = merchantOrders.scopedOrder(m, o);
        const row = adminRules.adminOrderRow(scoped, ctx.d);
        row.shopId = Number(o.shopId || 0);
        if (canShip) {
          row.receiverName = o.receiverName || '';
          row.receiverPhone = o.receiverPhone || '';
          row.receiverAddress = o.receiverAddress || '';
          row.remark = o.remark || '';
        }
        return row;
      });
      return page;
    },
  },

  /**
   * 接单即发货（2026-10-27 拍板：必填快递公司 + 运单号）
   * status 1 → 2；不打真单号，用户端查不到物流，对账也没法跟快递公司对。
   * 一次动作完成符合「人工打单发货」的真实流程 —— 拆「接单/发货」两步
   * 需要在 0–6 之外引入「备货中」状态码，不值得。
   */
  'POST /api/admin/fulfill/accept': {
    auth: 'admin',
    perm: 'order:fulfill:accept',
    handle: async function (ctx) {
      const o = communityOrder(ctx, 1, '发货');
      if (Number(o.fulfillType) !== TYPE.DELIVERY) {
        // 老路径（0）与已下线的自提（1）都不允许发货
        throw bizError(40006, '该订单不是快递发货订单（自提已停用；老路径数据请联系技术清理历史数据）');
      }
      const before = { status: o.status };
      await shipping.ship(ctx, o, {
        expressCompany: ctx.q.expressCompany,
        expressNo: ctx.q.expressNo,
        triggerEnd: 'MERCHANT',
        operatorId: Number(ctx.admin.adminId || 0),
      });
      const company = o.express.company;
      const no = o.express.no;

      adminRules.pushAdminMessage(ctx.d, 'order', '快递已发货',
        '订单 ' + o.orderNo + ' 已发货（' + company.slice(0, 32) + ' ' + no + '）', '/fulfill');
      adminRules.writeOperationLog(ctx.d, ctx.admin, '发货与收货', '快递发货', o.orderNo, no,
        before, {
          status: o.status, expressCompany: company, expressNo: no,
          sellerShop: o.shopName || '',
        });
      ctx.save();
      return adminRules.adminOrderDetail(o, ctx.d);
    },
  },

  /**
   * 重试微信「发货信息管理」同步。
   *
   * 发货时不阻断微信接口失败，但运营修好凭证/网络后需要能把漏掉的单补上；
   * 已同步成功的订单直接幂等返回，不重复调微信。
   */
  'POST /api/admin/fulfill/wechat-shipping/retry': {
    auth: 'admin',
    perm: 'order:fulfill:accept',
    handle: async function (ctx) {
      const o = rules.findOrder(str(ctx.q.orderNo));
      if (!o) throw bizError(40005, '订单不存在');
      const m = merchantScope.merchantOf(ctx.d, ctx.admin);
      if (m.kind !== 'platform' && !merchantScope.ownsOrder(m, o)) throw bizError(40005, '订单不存在');
      if (!o.express || !o.express.no) throw bizError(40002, '订单还没有物流信息，请先发货');
      if (o.express.wechatUpload && o.express.wechatUpload.status === 'uploaded') {
        return { orderNo: o.orderNo, upload: o.express.wechatUpload, idempotent: true };
      }
      const wxLogistics = require('../../wechatLogistics');
      const out = await wxLogistics.runOnce(String(o.orderNo), function () {
        return wxLogistics.uploadShippingInfo(ctx, o);
      });
      o.express.wechatUpload = Object.assign({
        provider: 'wechat',
        time: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
      }, out);
      adminRules.writeOperationLog(ctx.d, ctx.admin, '履约管理', '重试微信发货同步',
        o.orderNo, o.express.company + ' ' + o.express.no, {}, { upload: out });
      ctx.save();
      return { orderNo: o.orderNo, upload: o.express.wechatUpload };
    },
  },

  /**
   * 履约看板：待接单 / 待收货 / 今日完成
   * 只做轻量聚合，不新建统计表；数据量上来后再落汇总表。
   */
  'GET /api/admin/fulfill/summary': {
    auth: 'admin',
    perm: 'order:order:view',
    handle: function (ctx) {
      // 商家进这个页面看到的是「本店待发货」，不是全平台；看板与列表必须同一份数据域
      const m = merchantScope.merchantOf(ctx.d, ctx.admin);
      // 与列表同口径：只统计有履约方式的订单，避免历史 fulfillType=0 计入 KPI 但列表看不到
      const list = merchantScope.filterOrders(m, ctx.d.orders.slice()).filter(function (o) {
        return Number(o.fulfillType || 0) > 0;
      });
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      const t0 = todayStart.getTime();

      const c = function (arr) { return arr.length; };
      const today = list.filter(function (o) { return o.createTime >= t0; });
      const shopMap = {};
      list.forEach(function (o) {
        const k = Number(o.shopId || 0);
        if (!shopMap[k]) shopMap[k] = { total: 0, accept: 0, done: 0, amountFen: 0 };
        shopMap[k].total += 1;
        // 同 pendingAccept 口径：自提单已上线不了架，不计入「待接单」
        if (o.status === 1 && Number(o.fulfillType) === TYPE.DELIVERY) shopMap[k].accept += 1;
        if (o.status === 3) {
          shopMap[k].done += 1;
          // 金额必须与列表一样按当前商家可见商品行计算，历史多农户单不能把
          // 同店其他农户的货款算进这家商家的履约看板。
          shopMap[k].amountFen += merchantOrders.amountOf(m, o);
        }
      });
      const visibleShops = (ctx.d.shops || []).filter(function (s) {
        if (m.kind === 'platform') return true;
        if (m.kind === 'shop') return Number(s.shopId) === Number(m.shopId);
        if (m.kind === 'farmer') return Number(s.farmerId) === Number(m.farmerId);
        return false;
      });
      const shops = visibleShops.map(function (s) {
        const row = shopMap[s.shopId] || { total: 0, accept: 0, done: 0, amountFen: 0 };
        // 今日完成：按完成时间落在今日口径统计（与顶部概览一致）
        const doneToday = list.filter(function (o) {
          return Number(o.shopId) === Number(s.shopId) && o.status === 3 && o.finishTime >= t0;
        }).length;
        /*
         * 配送参数必须展示「实际生效值」：店铺绑定运费模板后，下单走模板的
         * 首重/包邮/起送配置，店铺原始字段不参与计算。直接读 s.deliveryFeeFen
         * 会让运营看到一套数、买家结算页看到另一套数。
         */
        const eff = freightTemplates.effectiveOfShop(ctx.d, s);
        return {
          shopId: s.shopId,
          shopName: s.name,
          status: s.status,
          deliveryEnabled: Number(s.deliveryEnabled) === 1,
          fromTemplate: !!eff.template,
          templateName: eff.template ? eff.template.name : '',
          // 默认区域首重价；模板按地区/重量计费时加「起」字
          deliveryFeeFen: eff.deliveryFeeFen,
          deliveryFeeText: eff.disabled
            ? '暂停配送'
            : '¥' + (eff.deliveryFeeFen / 100).toFixed(2) + (eff.regional ? ' 起' : ''),
          freeDeliveryFen: eff.freeDeliveryFen,
          minOrderFen: eff.minOrderFen,
          total: row.total,
          pendingAccept: row.accept,
          done: row.done,
          doneToday: doneToday,
          amountFen: row.amountFen,
        };
      });

      return {
        deliveryPending: c(list.filter(function (o) {
          return Number(o.fulfillType) === TYPE.DELIVERY && o.status === 2;
        })),
        /**
         * 待接单必须按「快递」过滤。
         * 自提链路 2026-10-27 已整条删除，库里遗留的到店自提单（fulfillType=1）虽然还是 status=1，
         * 但没有任何接口能把它们往下推 —— 若计入，商家会看到一个永远清不掉的「待接单 2」。
         */
        pendingAccept: c(list.filter(function (o) {
          return Number(o.fulfillType) === TYPE.DELIVERY && o.status === 1;
        })),
        todayCount: c(today),
        todayAmountFen: today.reduce(function (s, o) {
          return s + (o.status === 3 ? merchantOrders.amountOf(m, o) : 0);
        }, 0),
        deliveryDoneToday: c(list.filter(function (o) {
          return Number(o.fulfillType) === TYPE.DELIVERY && o.status === 3 && o.finishTime >= t0;
        })),
        /** 售后中：商家要第一时间看到退款申请（处理入口在操作列） */
        afterSale: c(list.filter(function (o) {
          return Number(o.fulfillType) === TYPE.DELIVERY && o.status === 5;
        })),
        shops: shops,
      };
    },
  },
};

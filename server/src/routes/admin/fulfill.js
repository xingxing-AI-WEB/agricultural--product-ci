/**
 * M3 · 运营端 / 门店端履约（自提接单 / 自提核销 / 配送发货）
 *
 * 复用既有 0–6 订单状态，不新建第二套状态机：
 *   自提：1 待接单 → 2 待取货（生成 6 位自提码）→ 3 已完成（核销）
 *   配送：1 待接单 → 2 待收货（接单即发货）→ 3 已完成（用户确认收货）
 */

const adminRules = require('../../adminRules');
const rules = require('../../rules');
const util = require('../../util');
const fulfill = require('../../fulfill');
const distribute = require('../../distribute');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

const TYPE = fulfill.TYPE;
const E = require('../../config').BIZ.enums;

/** 校验订单存在且在指定状态 */
function communityOrder(ctx, expectStatus, actionText) {
  const o = rules.findOrder(str(ctx.q.orderNo));
  if (!o) throw bizError(40005, '订单不存在');
  if (o.status !== expectStatus) throw bizError(40901, '订单状态已变更，请刷新');
  return o;
}

module.exports = {
  /**
   * 履约订单列表（按门店 + 履约方式 + 状态筛选）
   * 门店维度运营：一次只看某家门店的单，避免全平台混看
   */
  'GET /api/admin/fulfill/orders': {
    auth: 'admin',
    perm: 'order:order:view',
    handle: function (ctx) {
      const q = ctx.q;
      // 老路径订单（fulfillType=0，v0.4 之前的农产物流单）没有门店履约，
      // 不进履约看板，否则运营会对着「待接单」的快递单点接单。
      let list = ctx.d.orders.filter(function (o) { return Number(o.fulfillType || 0) > 0; });
      const shopId = num(q.shopId);
      if (shopId) list = list.filter(function (o) { return Number(o.shopId) === shopId; });
      const ft = num(q.fulfillType);
      if (ft) list = list.filter(function (o) { return Number(o.fulfillType) === ft; });
      if (q.status !== undefined && q.status !== '' && q.status !== 'all') {
        list = list.filter(function (o) { return o.status === num(q.status); });
      }
      const code = str(q.pickupCode).trim();
      if (code) list = list.filter(function (o) { return o.pickupCode === code; });
      const orderNo = str(q.orderNo).trim();
      if (orderNo) list = list.filter(function (o) { return String(o.orderNo).indexOf(orderNo) > -1; });

      list.sort(function (a, b) { return b.createTime - a.createTime; });
      const page = rules.paginate(list, q.pageNum, num(q.pageSize, adminRules.BIZ.PAGE_SIZE));
      page.list = page.list.map(function (o) {
        const row = adminRules.adminOrderRow(o, ctx.d);
        row.shopId = Number(o.shopId || 0);
        row.distanceM = Number(o.distanceM || 0);
        row.pickupCode = o.pickupCode || '';
        return row;
      });
      return page;
    },
  },

  /**
   * 接单
   * 自提：生成 6 位一次性自提码，status 1 → 2
   * 配送：标记发货并写 deliverTime，status 1 → 2
   */
  'POST /api/admin/fulfill/accept': {
    auth: 'admin',
    perm: 'order:fulfill:accept',
    handle: function (ctx) {
      const o = communityOrder(ctx, 1, '接单');
      const ft = Number(o.fulfillType);
      // 老路径（快递）已删除：非门店履约订单不允许走接单，
      // 否则会被伪造成「商家配送」轨迹，履约看板与配送口径都会对不上账
      if (ft !== TYPE.PICKUP && ft !== TYPE.DELIVERY) {
        throw bizError(40006, '该订单不是门店履约订单（老路径快递已下线，请联系技术清理历史数据）');
      }
      const before = { status: o.status };
      const now = Date.now();
      const shopName = (ctx.d.shops || []).filter(function (s) {
        return s.shopId === Number(o.shopId);
      })[0];

      if (ft === TYPE.PICKUP) {
        // 自提码一次性、不可预测，接单时才生成
        o.pickupCode = fulfill.genPickupCode(ctx.d);
        o.pickupTime = now;
        o.status = 2;
        require('../../sweep').pushMessage(ctx.d, 'order', '商家已接单，请到店自提',
          '订单 ' + o.orderNo + ' 已备货，自提码 ' + o.pickupCode + '，请前往' + (shopName ? shopName.name : '门店') + '取货。');
      } else {
        o.deliverTime = now;
        o.shipTime = now;
        o.status = 2;
        // 配送没有快递单号，用 express 承载「骑手/门店」轨迹节点，前端按配送模板渲染
        o.express = {
          company: (shopName ? shopName.name : '门店') + '配送',
          no: 'PS' + String(o.orderNo).slice(-8),
          traces: [{
            time: util.formatTime(now, 'YYYY-MM-DD HH:mm'),
            text: '【门店已接单】正在备货，预计 ' + (shopName && shopName.avgPrepareMin ? shopName.avgPrepareMin : 15) + ' 分钟后送达',
          }],
        };
        require('../../sweep').pushMessage(ctx.d, 'order', '骑手配送中',
          '订单 ' + o.orderNo + ' 商家已接单，骑手正在赶往您的位置，请保持联系畅通。');
      }

      adminRules.pushAdminMessage(ctx.d, 'order',
        ft === TYPE.PICKUP ? '自提已接单' : '配送已接单',
        '订单 ' + o.orderNo + ' 已接单', '/fulfill');
      adminRules.writeOperationLog(ctx.d, ctx.admin, '履约管理', '接单', o.orderNo, o.orderNo,
        before, { status: o.status, fulfillType: ft, pickupCode: o.pickupCode || '' });
      ctx.save();
      return adminRules.adminOrderDetail(o, ctx.d);
    },
  },

  /**
   * 自提核销（扫自提码完成订单）
   * - 码必须与该订单一致
   * - 一次性：已核销的码不能复用
   * - 只有待取货（status=2）可核销
   */
  'POST /api/admin/fulfill/verify': {
    auth: 'admin',
    perm: 'order:fulfill:verify',
    handle: function (ctx) {
      const code = str(ctx.q.pickupCode).trim();
      const orderNo = str(ctx.q.orderNo).trim();
      if (!code && !orderNo) throw bizError(40002, '请输入自提码或订单号');

      // 自提码全局唯一：优先按码定位，避免同门店并发核销撞单
      let o;
      if (code) {
        o = ctx.d.orders.filter(function (x) {
          return x.pickupCode === code && Number(x.fulfillType) === TYPE.PICKUP;
        })[0];
      } else {
        o = ctx.d.orders.filter(function (x) {
          return String(x.orderNo) === orderNo && Number(x.fulfillType) === TYPE.PICKUP;
        })[0];
      }
      if (!o) throw bizError(40404, '自提码无效，请核对后重试');

      // 一次性核销：已核销过的码直接拒绝，不看订单当前状态
      const dup = (ctx.d.pickupRecords || []).filter(function (r) {
        return r.pickupCode === o.pickupCode && r.status === E.pickupStatus.VERIFIED;
      })[0];
      if (dup) throw bizError(40902, '该自提码已核销（' + dup.verifyTimeText + '），不能重复使用');

      if (o.status !== 2) throw bizError(40901, '订单状态已变更，请刷新（当前：' + fulfill.statusText(o) + '）');

      const before = { status: o.status };
      const now = Date.now();
      o.status = 3;
      o.receiveTime = now;
      o.finishTime = now;
      // v0.4 一级分销：核销即订单完成 → 计提佣金（冻结 7 天）
      distribute.createCommissionOnDone(ctx, o);

      ctx.d.seq.pickup += 1;
      const shop = (ctx.d.shops || []).filter(function (s) { return s.shopId === Number(o.shopId); })[0];
      ctx.d.pickupRecords.unshift({
        id: ctx.d.seq.pickup,
        pickupCode: o.pickupCode,
        orderNo: o.orderNo,
        shopId: Number(o.shopId),
        shopName: shop ? shop.name : '',
        userId: o.userId,
        goodsAmountFen: o.totalAmount,
        status: E.pickupStatus.VERIFIED,
        acceptTime: o.pickupTime || 0,
        verifyTime: now,
        verifyTimeText: util.formatTime(now, 'YYYY-MM-DD HH:mm:ss'),
        verifyAdminId: ctx.admin.adminId,
        verifyAdminName: ctx.admin.name || '',
      });

      adminRules.pushAdminMessage(ctx.d, 'order', '自提已核销',
        '订单 ' + o.orderNo + '（' + o.pickupCode + '）已完成自提核销', '/fulfill');
      adminRules.writeOperationLog(ctx.d, ctx.admin, '履约管理', '自提核销', o.orderNo, o.pickupCode,
        before, { status: o.status });
      ctx.save();
      return adminRules.adminOrderDetail(o, ctx.d);
    },
  },

  /**
   * 核销记录查询（运营端台账口径）
   */
  'GET /api/admin/fulfill/pickup-records': {
    auth: 'admin',
    perm: 'order:order:view',
    handle: function (ctx) {
      const q = ctx.q;
      let list = (ctx.d.pickupRecords || []).slice();
      const shopId = num(q.shopId);
      if (shopId) list = list.filter(function (r) { return Number(r.shopId) === shopId; });
      const code = str(q.pickupCode).trim();
      if (code) list = list.filter(function (r) { return r.pickupCode === code; });
      const orderNo = str(q.orderNo).trim();
      if (orderNo) list = list.filter(function (r) { return String(r.orderNo).indexOf(orderNo) > -1; });

      list.sort(function (a, b) { return b.verifyTime - a.verifyTime; });
      const page = rules.paginate(list, q.pageNum, num(q.pageSize, adminRules.BIZ.PAGE_SIZE));
      page.list = page.list.map(function (r) {
        return Object.assign({}, r, { statusText: fulfill.pickupStatusText(r.status) });
      });
      return page;
    },
  },

  /**
   * 履约看板：待接单 / 待取货 / 今日配送 完成数
   * 只做轻量聚合，不新建统计表；数据量上来后再落汇总表。
   */
  'GET /api/admin/fulfill/summary': {
    auth: 'admin',
    perm: 'order:order:view',
    handle: function (ctx) {
      const list = ctx.d.orders.slice();
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      const t0 = todayStart.getTime();

      const c = function (arr) { return arr.length; };
      const today = list.filter(function (o) { return o.createTime >= t0; });
      const shopMap = {};
      list.forEach(function (o) {
        const k = Number(o.shopId || 0);
        if (!shopMap[k]) shopMap[k] = { shopId: k, total: 0, accept: 0, done: 0, amountFen: 0 };
        shopMap[k].total += 1;
        if (o.status === 1) shopMap[k].accept += 1;
        if (o.status === 3) {
          shopMap[k].done += 1;
          shopMap[k].amountFen += o.payAmount;
        }
      });
      const shops = (ctx.d.shops || []).map(function (s) {
        const row = shopMap[s.shopId] || { total: 0, accept: 0, done: 0, amountFen: 0 };
        // 今日完成：按完成时间落在今日口径统计（与顶部概览一致）
        const doneToday = list.filter(function (o) {
          return Number(o.shopId) === Number(s.shopId) && o.status === 3 && o.finishTime >= t0;
        }).length;
        return {
          shopId: s.shopId,
          shopName: s.name,
          status: s.status,
          pickupEnabled: Number(s.pickupEnabled) === 1,
          deliveryEnabled: Number(s.deliveryEnabled) === 1,
          // 配送口径直接下发，前端不再硬编码
          deliveryRangeM: Number(s.deliveryRangeM || 0),
          deliveryRangeText: Number(s.deliveryRangeM || 0) > 0
            ? (Number(s.deliveryRangeM) / 1000) + 'km 内'
            : '不限',
          deliveryFeeFen: Number(s.deliveryFeeFen || 0),
          deliveryFeeText: '¥' + (Number(s.deliveryFeeFen || 0) / 100).toFixed(2),
          minOrderFen: Number(s.minOrderFen || 0),
          total: row.total,
          pendingAccept: row.accept,
          done: row.done,
          doneToday: doneToday,
          amountFen: row.amountFen,
        };
      });

      return {
        pickupPending: c(list.filter(function (o) {
          return Number(o.fulfillType) === TYPE.PICKUP && o.status === 2;
        })),
        deliveryPending: c(list.filter(function (o) {
          return Number(o.fulfillType) === TYPE.DELIVERY && o.status === 2;
        })),
        pendingAccept: c(list.filter(function (o) { return o.status === 1; })),
        todayCount: c(today),
        todayAmountFen: today.reduce(function (s, o) { return s + (o.status === 3 ? o.payAmount : 0); }, 0),
        pickupDoneToday: c(list.filter(function (o) {
          return Number(o.fulfillType) === TYPE.PICKUP && o.status === 3 && o.finishTime >= t0;
        })),
        deliveryDoneToday: c(list.filter(function (o) {
          return Number(o.fulfillType) === TYPE.DELIVERY && o.status === 3 && o.finishTime >= t0;
        })),
        shops: shops,
      };
    },
  },
};

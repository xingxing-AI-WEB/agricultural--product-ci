/** 全局搜索：MySQL 统一编排，后续可替换为 ES 适配器而不改前端。 */

const adminRules = require('../../adminRules');
const merchantScope = require('../../merchantScope');
const { bizError } = require('../../http');
const { str } = require('./_shared');

function contains(text, q) {
  return String(text || '').toLowerCase().indexOf(q) > -1;
}

function orderItem(row) {
  return {
    entityType: 'order',
    entityId: row.orderNo,
    title: row.orderNo,
    subtitle: row.receiverName || '',
    statusText: ({
      0: '待付款', 1: '待发货', 2: '待收货', 3: '已完成', 4: '已取消', 5: '售后中', 6: '已退款',
    })[Number(row.status)] || '',
    amountFen: Number(row.payAmount || 0),
    route: '/order/detail/' + encodeURIComponent(row.orderNo),
  };
}

function goodsItem(row) {
  return {
    entityType: 'goods',
    entityId: String(row.goodsId),
    title: row.name,
    subtitle: row.farmerName || '',
    statusText: Number(row.status) === 1 ? '在售' : '下架',
    amountFen: Number(row.price || 0),
    image: row.mainImage || '',
    route: '/goods/edit/' + row.goodsId,
  };
}

function farmerItem(row, d) {
  const cert = require('./_shared').effectiveCert(d, row.farmerId);
  return {
    entityType: 'farmer',
    entityId: String(row.farmerId),
    title: row.name,
    subtitle: [row.contactName, row.regionFull].filter(Boolean).join(' · '),
    statusText: cert.certStatus === 1 ? '已认证' : cert.certStatus === 0 ? '待审核' : '已驳回',
    route: '/farmer/detail/' + row.farmerId,
  };
}

module.exports = {
  'GET /api/admin/search': {
    auth: 'admin',
    handle: function (ctx) {
      const q = str(ctx.q.q).trim().toLowerCase();
      if (q.length < 1) throw bizError(40002, '请输入搜索内容');
      if (q.length > 60) throw bizError(40002, '搜索内容过长');
      const merchant = merchantScope.merchantOf(ctx.d, ctx.admin);
      const requested = String(ctx.q.types || 'order,goods,farmer').split(',');
      const limit = Math.max(1, Math.min(20, Number(ctx.q.limit || 5)));
      const out = { q: q, groups: {} };

      if (requested.indexOf('order') > -1 &&
          adminRules.hasPermission(ctx.d, ctx.admin, 'order:order:view')) {
        let rows = merchantScope.filterOrders(merchant, (ctx.d.orders || []).slice());
        rows = rows.filter(function (row) {
          return contains(row.orderNo, q) || contains(row.receiverName, q) ||
            (row.items || []).some(function (item) { return contains(item.goodsName, q); });
        });
        rows.sort(function (a, b) {
          const ae = String(a.orderNo).toLowerCase() === q ? 0 : 1;
          const be = String(b.orderNo).toLowerCase() === q ? 0 : 1;
          return ae - be || Number(b.createTime || 0) - Number(a.createTime || 0);
        });
        out.groups.orders = { total: rows.length, items: rows.slice(0, limit).map(orderItem) };
      }

      if (requested.indexOf('goods') > -1 &&
          adminRules.hasPermission(ctx.d, ctx.admin, 'goods:goods:view')) {
        let rows = merchantScope.filterGoods(merchant, (ctx.d.goods || []).slice());
        rows = rows.filter(function (row) {
          return contains(row.name, q) || contains(row.farmerName, q) || contains(row.categoryKey, q);
        });
        rows.sort(function (a, b) { return Number(b.goodsId) - Number(a.goodsId); });
        out.groups.goods = { total: rows.length, items: rows.slice(0, limit).map(goodsItem) };
      }

      if (requested.indexOf('farmer') > -1 &&
          adminRules.hasPermission(ctx.d, ctx.admin, 'farmer:farmer:view')) {
        let rows = (ctx.d.farmers || []).slice();
        if (merchant.kind !== 'platform') {
          rows = rows.filter(function (row) {
            return Number(row.farmerId) === Number(merchant.farmerId || 0);
          });
        }
        rows = rows.filter(function (row) {
          return contains(row.name, q) || contains(row.contactName, q) || contains(row.regionFull, q);
        });
        out.groups.farmers = {
          total: rows.length,
          items: rows.slice(0, limit).map(function (row) { return farmerItem(row, ctx.d); }),
        };
      }
      return out;
    },
  },
};

/** 运营端消息中心（/admin/message/*） */

const adminRules = require('../../adminRules');
const rules = require('../../rules');
const { num, str } = require('./_shared');

module.exports = {
  'GET /api/admin/message/list': {
    auth: 'admin',
    perm: 'message:message:view',
    handle: function (ctx) {
      let list = (ctx.d.adminMessages || []).slice();
      const type = str(ctx.q.type);
      if (type && type !== 'all') list = list.filter(function (m) { return m.type === type; });
      list.sort(function (a, b) { return String(b.createTime).localeCompare(String(a.createTime)); });
      return rules.paginate(list, ctx.q.pageNum, num(ctx.q.pageSize, adminRules.BIZ.PAGE_SIZE));
    },
  },

  'GET /api/admin/message/unread-count': {
    auth: 'admin',
    perm: 'message:message:view',
    handle: function (ctx) {
      return { count: (ctx.d.adminMessages || []).filter(function (m) { return !m.readFlag; }).length };
    },
  },

  'POST /api/admin/message/read': {
    auth: 'admin',
    perm: 'message:message:view',
    handle: function (ctx) {
      const ids = Array.isArray(ctx.q.ids) ? ctx.q.ids.map(Number) : [];
      (ctx.d.adminMessages || []).forEach(function (m) {
        if (!ids.length || ids.indexOf(m.id) > -1) m.readFlag = true;
      });
      ctx.save();
      return true;
    },
  },
};

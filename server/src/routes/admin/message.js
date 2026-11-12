/** 运营端消息中心（/admin/message/*） */

const adminRules = require('../../adminRules');
const rules = require('../../rules');
const { num, str } = require('./_shared');

/**
 * 定向消息可见性：targetRole 为空 = 全部运营可见；否则仅该角色（超管始终可见）。
 * 资金对账告警写 targetRole=SUPER_ADMIN，普通运营既看不到列表，也不能按 id 标记已读。
 */
function visibleTo(admin, m) {
  if (!m.targetRole) return true;
  const roles = (admin && admin.roleCodes) || [];
  if (roles.indexOf('SUPER_ADMIN') > -1) return true;
  return roles.indexOf(String(m.targetRole)) > -1;
}

module.exports = {
  'GET /api/admin/message/list': {
    auth: 'admin',
    perm: 'message:message:view',
    handle: function (ctx) {
      let list = (ctx.d.adminMessages || []).filter(function (m) {
        return visibleTo(ctx.admin, m);
      });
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
      return {
        count: (ctx.d.adminMessages || []).filter(function (m) {
          return !m.readFlag && visibleTo(ctx.admin, m);
        }).length,
      };
    },
  },

  'POST /api/admin/message/read': {
    auth: 'admin',
    perm: 'message:message:view',
    handle: function (ctx) {
      const ids = Array.isArray(ctx.q.ids) ? ctx.q.ids.map(Number) : [];
      (ctx.d.adminMessages || []).forEach(function (m) {
        if (!visibleTo(ctx.admin, m)) return;
        if (!ids.length || ids.indexOf(m.id) > -1) m.readFlag = true;
      });
      ctx.save();
      return true;
    },
  },
};

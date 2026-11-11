/** 运费模板（运营端可配） */

const ft = require('../../freightTemplates');

module.exports = {
  'GET /api/admin/freight-template/options': {
    auth: 'admin',
    perm: 'shop:shop:view',
    handle: function () {
      return { defaults: ft.defaults() };
    },
  },

  'GET /api/admin/freight-template/list': {
    auth: 'admin',
    perm: 'shop:shop:view',
    handle: function (ctx) {
      return ft.list(ctx.d);
    },
  },

  'POST /api/admin/freight-template/save': {
    auth: 'admin',
    perm: 'shop:shop:save',
    handle: function (ctx) {
      const r = ft.save(ctx.d, ctx.admin, ctx.q);
      ctx.save();
      return r;
    },
  },

  'POST /api/admin/freight-template/toggle': {
    auth: 'admin',
    perm: 'shop:shop:save',
    handle: function (ctx) {
      const r = ft.toggle(ctx.d, ctx.admin, ctx.q.id);
      ctx.save();
      return r;
    },
  },
};

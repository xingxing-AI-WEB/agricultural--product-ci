/** 运费模板（运营端可配） */

const ft = require('../../freightTemplates');

module.exports = {
  'GET /api/admin/freight-template/options': {
    auth: 'admin',
    perm: 'shop:shop:view',
    handle: function (ctx) {
      // 传 ctx.d 才会读平台设置的偏远省份；缺省时回落代码常量
      return { defaults: ft.defaults(ctx.d) };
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

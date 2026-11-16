/** 违禁词库管理（运营端）：商品保存校验的同一份数据源。 */

const bannedWords = require('../../bannedWords');
const adminRules = require('../../adminRules');
const { bizError } = require('../../http');

module.exports = {
  'GET /api/admin/goods/banned-words': {
    auth: 'admin',
    perm: 'goods:goods:view',
    handle: function (ctx) {
      return bannedWords.list(ctx.d, ctx.q);
    },
  },

  'POST /api/admin/goods/banned-word/save': {
    auth: 'admin',
    perm: 'goods:goods:save',
    handle: function (ctx) {
      const isUpdate = Number(ctx.q.id || 0) > 0;
      const out = bannedWords.save(ctx.d, ctx.q, ctx.admin);
      adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理',
        isUpdate ? '保存违禁词' : '新增违禁词', String(out.id), out.word, {},
        { word: out.word, category: out.category, level: out.level, enabled: out.enabled });
      ctx.save();
      return out;
    },
  },

  'POST /api/admin/goods/banned-word/delete': {
    auth: 'admin',
    perm: 'goods:goods:save',
    handle: function (ctx) {
      const id = Number(ctx.q.id || 0);
      if (!id) throw bizError(40001, '缺少违禁词 id');
      const row = bannedWords.rowsOf(ctx.d).filter(function (r) { return Number(r.id) === id; })[0];
      if (!row) throw bizError(40400, '违禁词不存在');
      const word = row.word;
      bannedWords.remove(ctx.d, id);
      adminRules.writeOperationLog(ctx.d, ctx.admin, '商品管理', '删除违禁词',
        String(id), word, { word: word }, { deleted: true });
      ctx.save();
      return { ok: true, id: id };
    },
  },
};

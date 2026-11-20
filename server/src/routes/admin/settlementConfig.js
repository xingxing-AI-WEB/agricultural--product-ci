/**
 * 分账参数配置（/admin/settlement-config/*）
 *
 * 对应运营端 O-06：三科目比例、佣金池、技术服务费口径、税金、T+N、爱心值汇率…
 * 记录只增不删；回滚=写入历史值的新记录；写操作仅超管（fund:settlement:edit）。
 */

const settlementConfig = require('../../settlementConfig');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

module.exports = {
  /** 三层清单（全局最新 + 品类/单品最新覆盖） */
  'GET /api/admin/settlement-config/list': {
    auth: 'admin',
    perm: 'fund:settlement:view',
    handle: function (ctx) {
      return settlementConfig.listLayers(ctx.d);
    },
  },

  /** 单品比例覆盖入口：某商品每个 SKU 的生效值与自身覆盖（不预置默认值） */
  'GET /api/admin/settlement-config/goods': {
    auth: 'admin',
    perm: 'fund:settlement:view',
    handle: function (ctx) {
      const goodsId = str(ctx.q.goodsId);
      if (!goodsId) throw bizError(40065, '请指定商品 goodsId');
      return settlementConfig.goodsDetail(ctx.d, goodsId);
    },
  },

  /** 保存一层配置（追加新版本） */
  'POST /api/admin/settlement-config/save': {
    auth: 'admin',
    perm: 'fund:settlement:edit',
    handle: function (ctx) {
      const rec = settlementConfig.save(ctx.d, ctx.admin, ctx.q);
      ctx.save();
      /*
       * 保存后立刻同步到 config.BIZ.order（审计 003）：否则运营把售后窗口改大，
       * C 端入口仍按旧值隐藏「申请售后」——改后台不生效，用户被自己界面挡住。
       */
      settlementConfig.syncBizDays(ctx.d);
      return settlementConfig.viewOf(rec);
    },
  },

  /** 变更记录（只增不删，含改前/改后） */
  'GET /api/admin/settlement-config/history': {
    auth: 'admin',
    perm: 'fund:settlement:view',
    handle: function (ctx) {
      const level = num(ctx.q.level, 1);
      if ([1, 2, 3].indexOf(level) === -1) throw bizError(40065, '层级非法');
      const scopeId = level === 1 ? '0' : str(ctx.q.scopeId);
      if (level !== 1 && !scopeId) throw bizError(40065, '品类/单品层必须指定 scopeId');
      return { items: settlementConfig.history(ctx.d, level, scopeId) };
    },
  },

  /** 回滚：把目标版本写成新记录 */
  'POST /api/admin/settlement-config/rollback': {
    auth: 'admin',
    perm: 'fund:settlement:edit',
    handle: function (ctx) {
      const rec = settlementConfig.rollback(ctx.d, ctx.admin, ctx.q.id);
      ctx.save();
      return settlementConfig.viewOf(rec);
    },
  },

  /** 试算：改前 vs 改后 */
  'POST /api/admin/settlement-config/trial': {
    auth: 'admin',
    perm: 'fund:settlement:view',
    handle: function (ctx) {
      return settlementConfig.trial(ctx.d, ctx.q);
    },
  },
};

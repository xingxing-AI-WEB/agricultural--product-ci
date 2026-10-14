/**
 * 埋点上报（utils/track.js 在真实环境下会批量 POST 到这里）
 * 只落库 + 计数，失败不影响主流程；生产可替换为写入日志服务 / 数据仓库。
 */

module.exports = {
  'POST /api/mp/track/batch': {
    handle: function (ctx) {
      const list = (ctx.q && ctx.q.list) || [];
      if (!ctx.d.trackEvents) ctx.d.trackEvents = [];
      list.forEach(function (e) {
        ctx.d.trackEvents.push({
          event: e && e.event,
          params: (e && e.params) || {},
          page: (e && e.page) || '',
          ts: (e && e.ts) || Date.now(),
          userId: ctx.d.user.userId,
        });
      });
      // 只保留最近 1000 条，避免演示环境数据无限增长
      if (ctx.d.trackEvents.length > 1000) {
        ctx.d.trackEvents = ctx.d.trackEvents.slice(-1000);
      }
      ctx.save();
      return { received: list.length };
    },
  },
};

/**
 * 埋点上报（utils/track.js 在真实环境下会批量 POST 到这里）
 * 只落库 + 计数，失败不影响主流程；生产可替换为写入日志服务 / 数据仓库。
 */

module.exports = {
  'POST /api/mp/track/batch': {
    // 可选登录：匿名埋点照常落库；登录用户的分享类埋点点亮勋章（批次 G）
    auth: 'mp-optional',
    handle: async function (ctx) {
      const list = (ctx.q && ctx.q.list) || [];
      if (!ctx.d.trackEvents) ctx.d.trackEvents = [];
      list.forEach(function (e) {
        ctx.d.trackEvents.push({
          event: e && e.event,
          params: (e && e.params) || {},
          page: (e && e.page) || '',
          ts: (e && e.ts) || Date.now(),
          // 匿名（未登录 / 上报先行于登录）ctx.user 为 undefined —— A3 多用户改造后
          // 不再有「恒存在的 userId=1」兜底，匿名埋点归 0
          userId: ctx.user ? ctx.user.userId : 0,
        });
      });
      // 只保留最近 1000 条，避免演示环境数据无限增长
      if (ctx.d.trackEvents.length > 1000) {
        ctx.d.trackEvents = ctx.d.trackEvents.slice(-1000);
      }
      // 分享类埋点点亮「举手之劳」勋章（批次 G）：只认登录用户，匿名不发。
      // 计数型「分享得值」第二期再开（需先落与佣金的互斥规则，评审决策项 3）。
      const orderGift = require('../orderGift');
      if (ctx.user) {
        const shareInBatch = list.filter(function (e) {
          return orderGift.isShareEvent(e && e.event);
        }).length;
        if (shareInBatch) {
          /*
           * 快照里的 d.trackEvents 只有本次 batch（MySQL 每次请求重建），
           * 不能拿它判断累计 20 次；历史分享次数直接查 track_events。
           * 本次 batch 尚未提交，所以用历史数 + 本批分享数。
           */
          const store = require('../store');
          let history = [];
          try {
            if (typeof store.listUserTrackEvents === 'function') {
              history = await store.listUserTrackEvents(
                ctx.user.userId, orderGift.SHARE_EVENTS, 0, 1000
              );
            }
          } catch (e) {
            history = [];
          }
          const firstShare = list.filter(function (e) {
            return orderGift.isShareEvent(e && e.event);
          })[0];
          orderGift.shareMedal(
            ctx.d, ctx.user.userId, firstShare && firstShare.event,
            history.length + shareInBatch
          );
        }
      }
      ctx.save();
      return { received: list.length };
    },
  },
};

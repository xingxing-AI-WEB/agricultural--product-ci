/** 内容数据看板（运营端 S3 / C3） */

const adminRules = require('../../adminRules');
const contentStats = require('../../contentStats');
const { str } = require('./_shared');

module.exports = {
  /**
   * 内容效果总览：完播 / 停留 / 进店 / 下单归因（按视频、农户、商品三个维度）。
   * 口径见 src/contentStats.js 顶部注释。
   */
  'GET /api/admin/content-stats/overview': {
    auth: 'admin',
    perm: 'stats:stats:view',
    handle: async function (ctx) {
      const data = await contentStats.build(ctx.d, {
        range: str(ctx.q.range, '30d'),
        store: require('../../store'),
      });
      return data;
    },
  },

  /** 视频加热档位 ROI：按「农户 × 生效时间」归因，不假装归到单条视频 */
  'GET /api/admin/content-stats/boost-roi': {
    auth: 'admin',
    perm: 'content:exposure:view',
    handle: function (ctx) {
      return {
        rows: contentStats.boostRoi(ctx.d, { range: str(ctx.q.range, '30d') }),
      };
    },
  },
};

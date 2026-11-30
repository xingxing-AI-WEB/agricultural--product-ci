/**
 * 短视频内容管理（问题10、11）
 *
 *   GET  /api/admin/video/list     列表（状态筛选 + 各状态计数）
 *   POST /api/admin/video/bind     绑定商品/农户（失败态阻断）
 *   POST /api/admin/video/publish  发布（只有 ready 能发）
 *   POST /api/admin/video/retry    重新转码（只有 failed 能重转）
 *   POST /api/admin/video/status   停用 / 恢复
 *
 * 状态机的合法迁移见 src/videoAssets.js 的 TRANSITIONS；
 * 这里只做权限、入参校验与错误码映射，业务判定一律下沉到 videoAssets。
 */

const adminRules = require('../../adminRules');
const videoAssets = require('../../videoAssets');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

/** videoAssets 抛的是带 code 的普通 Error，统一转成 bizError 让 http 层按业务码返回 */
function toBizError(e) {
  if (e && e.code && Number(e.code) >= 40000) {
    return bizError(Number(e.code), e.message);
  }
  return e;
}

/** 权限码：沿用「内容与荣誉」组的短视频专用码 */
const PERM_VIEW = 'content:video:view';
const PERM_EDIT = 'content:video:edit';

module.exports = {
  'GET /api/admin/video/list': {
    auth: 'admin',
    perm: PERM_VIEW,
    handle: function (ctx) {
      return videoAssets.list(ctx.d, {
        status: str(ctx.q.status, 'all'),
        bizType: str(ctx.q.bizType, 'all'),
        keyword: str(ctx.q.keyword),
        pageNum: ctx.q.pageNum,
        pageSize: num(ctx.q.pageSize, 20),
      });
    },
  },

  /**
   * 绑定商品 / 农户。
   * 需求11：失败态必须**阻断**在这里 —— 前端禁用按钮只是体验，
   * 绕过 UI 直接调接口也拿不到脏数据。
   */
  'POST /api/admin/video/bind': {
    auth: 'admin',
    perm: PERM_EDIT,
    handle: function (ctx) {
      const videoId = num(ctx.q.videoId);
      if (!videoId) throw bizError(40002, '请指定视频');
      const bizType = str(ctx.q.bizType, 'goods');
      if (bizType !== 'goods' && bizType !== 'farmer') {
        throw bizError(40002, '绑定对象类型只能是 goods（商品）或 farmer（农户）');
      }
      const bizId = num(ctx.q.bizId);
      if (!bizId) throw bizError(40002, '请选择要绑定的商品 / 农户');

      let out;
      try {
        out = videoAssets.bind(ctx.d, {
          videoId: videoId,
          bizType: bizType,
          bizId: bizId,
          bizName: str(ctx.q.bizName),
        });
      } catch (e) {
        throw toBizError(e);
      }
      adminRules.writeOperationLog(ctx.d, ctx.admin, '短视频管理', '绑定' + (bizType === 'goods' ? '商品' : '农户'),
        String(videoId), out.title || '', {}, { bizType: bizType, bizId: bizId });
      ctx.save();
      return out;
    },
  },

  'POST /api/admin/video/publish': {
    auth: 'admin',
    perm: PERM_EDIT,
    handle: function (ctx) {
      const videoId = num(ctx.q.videoId);
      if (!videoId) throw bizError(40002, '请指定视频');
      let out;
      try {
        out = videoAssets.publish(ctx.d, videoId);
      } catch (e) {
        throw toBizError(e);
      }
      adminRules.writeOperationLog(ctx.d, ctx.admin, '短视频管理', '发布',
        String(videoId), out.title || '', {}, { status: out.status });
      ctx.save();
      return out;
    },
  },

  /**
   * 重新转码：只对 failed 有意义。
   * 需求11 的闭环 —— 上传/转码失败 → 明确显示「上传失败/转码失败」→ 阻断绑定 →
   * 运营点「重新转码」回到队列，而不是让那条永远停在「待绑定」。
   */
  'POST /api/admin/video/retry': {
    auth: 'admin',
    perm: PERM_EDIT,
    handle: function (ctx) {
      const videoId = num(ctx.q.videoId);
      if (!videoId) throw bizError(40002, '请指定视频');
      let out;
      try {
        out = videoAssets.retry(ctx.d, videoId);
      } catch (e) {
        throw toBizError(e);
      }
      adminRules.writeOperationLog(ctx.d, ctx.admin, '短视频管理', '重新转码',
        String(videoId), out.title || '', {}, { status: out.status });
      ctx.save();
      return out;
    },
  },

  'POST /api/admin/video/status': {
    auth: 'admin',
    perm: PERM_EDIT,
    handle: function (ctx) {
      const videoId = num(ctx.q.videoId);
      if (!videoId) throw bizError(40002, '请指定视频');
      const to = str(ctx.q.status, 'ready');
      if (to !== 'disabled' && to !== 'ready') {
        throw bizError(40002, '状态只能是 disabled（停用）或 ready（恢复）');
      }
      let out;
      try {
        out = videoAssets.setStatus(ctx.d, videoId, to);
      } catch (e) {
        throw toBizError(e);
      }
      adminRules.writeOperationLog(ctx.d, ctx.admin, '短视频管理', to === 'disabled' ? '停用' : '恢复',
        String(videoId), out.title || '', {}, { status: out.status });
      ctx.save();
      return out;
    },
  },
};

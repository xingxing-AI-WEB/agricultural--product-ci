/**
 * 视频分片上传（断点续传）· 运营端
 *
 *   POST /api/admin/upload/video/init      开启/恢复会话 → { uploadId, chunkSize, chunkCount, received, resumed }
 *   POST /api/admin/upload/video/part      收一片（raw 二进制，query 带 uploadId + index）
 *   POST /api/admin/upload/video/complete  全部到齐后落成品 → { url, bytes }
 *   POST /api/admin/upload/video/abort     主动作废会话（取消上传时清垃圾）
 *
 * 为什么与 `/api/admin/upload/video`（整块直传）并存：
 * 老客户端 / 脚本（`server/tools/upload_story_videos.js`）仍在用整块直传，
 * 两条路径最终都落到 `server/src/upload.js` 的 `/uploads/`，对外 URL 口径一致。
 * 整块直传保留为小文件快路径，分片走大文件路径。
 */

const uploadChunked = require('../../uploadChunked');
const adminRules = require('../../adminRules');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

module.exports = {
  'POST /api/admin/upload/video/init': {
    auth: 'admin',
    // 与整块直传 /api/admin/upload/video 同权限（farmer:story:edit）：
    // 没有 perm 时任何 admin 身份（含 AUDITOR）都能开会话，凭空占磁盘
    perm: 'farmer:story:edit',
    handle: function (ctx) {
      const out = uploadChunked.init({
        name: str(ctx.q.name, 'video.mp4'),
        totalBytes: num(ctx.q.totalBytes, 0),
        uploadId: str(ctx.q.uploadId),
      });
      // 顺手清掉过期会话与超额占用，.chunks 不会无限膨胀
      uploadChunked.sweep();
      return out;
    },
  },

  /**
   * 收一片。body 是 raw 二进制（app.js 的 RAW_BODY_ROUTES 已按 8MB 放行），
   * 分片序号走 query —— 二进制体里塞不下业务参数。
   */
  'POST /api/admin/upload/video/part': {
    auth: 'admin',
    perm: 'farmer:story:edit',
    handle: function (ctx) {
      if (!Buffer.isBuffer(ctx.body)) throw bizError(40008, '分片内容需 raw 二进制请求体');
      const uploadId = str(ctx.q.uploadId);
      const index = num(ctx.q.index, -1);
      const out = uploadChunked.putPart({ uploadId: uploadId, index: index }, ctx.body);
      // 刷新会话活跃时间，供 sweepExpired 按 mtime 判过期
      try {
        require('fs').utimesSync(uploadChunked.sessionDir(uploadId), new Date(), new Date());
      } catch (e) {}
      return out;
    },
  },

  'POST /api/admin/upload/video/complete': {
    auth: 'admin',
    perm: 'farmer:story:edit',
    handle: function (ctx) {
      const out = uploadChunked.complete({ uploadId: str(ctx.q.uploadId) });
      adminRules.writeOperationLog(ctx.d, ctx.admin, '农户管理', '上传故事视频（分片）',
        str(ctx.q.name, 'video.mp4'), '', {}, { url: out.url, bytes: out.bytes });
      ctx.save();
      return out;
    },
  },

  'POST /api/admin/upload/video/abort': {
    auth: 'admin',
    perm: 'farmer:story:edit',
    handle: function (ctx) {
      // 取消不算失败：不写操作日志、不落 failed 资产，只清掉 .chunks 垃圾
      return uploadChunked.abort({ uploadId: str(ctx.q.uploadId) });
    },
  },

  /**
   * 分片目录占用（可观测性）：续传窗口拉到 24h 后，.chunks 会累积半截文件，
   * 运维需要一眼看到「现在占了多少、有几个会话、有几个已过期/正在传」。
   * **只读**（走 uploadChunked.measure），不删任何东西 ——
   * 看一眼就把正在传的文件删了是绝对不行的。
   */
  'GET /api/admin/upload/video/usage': {
    auth: 'admin',
    handle: function () {
      const s = uploadChunked.usage();
      return {
        sessions: s.sessions,
        totalBytes: s.totalBytes,
        maxBytes: uploadChunked.MAX_CHUNKS_BYTES,
        sessionTtlMs: uploadChunked.SESSION_TTL_MS,
        /** 已过期待清理的会话数（下次 init/启动清扫会处理） */
        expiredSessions: s.expiredSessions,
        /** 最近 10 分钟内有写入的活跃会话数 */
        activeSessions: s.activeSessions,
      };
    },
  },
};

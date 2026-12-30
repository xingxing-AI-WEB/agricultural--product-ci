/** 运营端短视频内容库（商家 + 商品 + 异步转码）。 */

const adminRules = require('../../adminRules');
const rules = require('../../rules');
const util = require('../../util');
const upload = require('../../upload');
const storyVideos = require('../../storyVideos');
const notify = require('../../notify');
const videoProcessor = require('../../videoProcessor');
const uploadLimits = require('../../uploadLimits');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

function nowText() {
  return util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
}

function validateTarget(d, farmerId, goodsIds, primaryGoodsId) {
  const farmer = storyVideos.farmerOf(d, farmerId);
  if (!farmer) throw bizError(40004, '商家不存在');
  if (Number(farmer.certStatus) !== 1) throw bizError(40030, '商家尚未通过认证');
  const ids = Array.from(new Set((goodsIds || []).map(Number).filter(Boolean)));
  const goodsRows = ids.map(function (goodsId) {
    const goods = storyVideos.goodsOf(d, goodsId);
    if (!goods || Number(goods.farmerId) !== Number(farmerId)) {
      throw bizError(40004, '关联商品不属于该商家');
    }
    return goods;
  });
  const shop = storyVideos.shopOf(d, ((d.shops || []).filter(function (s) {
    return Number(s.farmerId) === Number(farmerId);
  })[0] || {}).shopId);
  if (!shop) throw bizError(40004, '商家店铺不存在');
  const primary = Number(primaryGoodsId || ids[0] || 0);
  if (primary && ids.indexOf(primary) < 0) {
    throw bizError(40002, '主商品必须在关联商品中');
  }
  return {
    farmer: farmer,
    goods: goodsRows[0] || null,
    goodsRows: goodsRows,
    goodsIds: ids,
    primaryGoodsId: primary,
    shop: shop,
  };
}

function exportRow(d, row) {
  return Object.assign(storyVideos.view(d, row), {
    /*
     * 2026-11-26（P3）：按钮可见性全部按单一 status 判定，不再看 enabled。
     *
     * - canPublish：ready（可发布，未上线）或 disabled（曾上线/被停用）都能发布；
     * - canUnpublish：仅 published 可撤回为「可发布」；
     * - canDisable：published 才能停用（ready 本来就没上线，没有"停用"语义）；
     * - canRetry：failed 才可重试。
     */
    canPublish: (row.status === storyVideos.STATUS.READY ||
      row.status === storyVideos.STATUS.DISABLED) && !!row.videoUrl,
    canUnpublish: row.status === storyVideos.STATUS.PUBLISHED,
    canRetry: row.status === storyVideos.STATUS.FAILED,
    canDisable: row.status === storyVideos.STATUS.PUBLISHED,
  });
}

module.exports = {
  /** 素材绑定选项：已认证商家及其全部商品（草稿商品也可先绑视频）。 */
  'GET /api/admin/story-videos/options': {
    auth: 'admin',
    perm: 'farmer:story:edit',
    handle: function (ctx) {
      const farmers = (ctx.d.farmers || [])
        .filter(function (f) { return Number(f.certStatus) === 1; })
        .map(function (f) {
          return {
            farmerId: Number(f.farmerId),
            name: f.name || '',
            contactName: f.contactName || '',
            regionText: f.regionFull || f.regionText || '',
            goods: (ctx.d.goods || []).filter(function (g) {
              return Number(g.farmerId) === Number(f.farmerId);
            }).map(function (g) {
              return {
                goodsId: Number(g.goodsId),
                name: g.name || '',
                status: Number(g.status || 0),
                defaultDisplayName: storyVideos.displayNameFor(f, g),
              };
            }),
          };
        });
      return {
        farmers: farmers,
        maxDurationSec: videoProcessor.MAX_SECONDS,
        maxVideoMB: uploadLimits.MAX_VIDEO_MB,
        maxVideoBytes: uploadLimits.MAX_VIDEO_BYTES,
      };
    },
  },

  'GET /api/admin/story-videos/list': {
    auth: 'admin',
    perm: 'farmer:story:edit',
    handle: function (ctx) {
      let list = storyVideos.rowsOf(ctx.d).slice();
      const status = str(ctx.q.status);
      if (status && status !== 'all') {
        list = list.filter(function (r) { return r.status === status; });
      }
      if (ctx.q.farmerId) {
        list = list.filter(function (r) { return Number(r.farmerId) === num(ctx.q.farmerId); });
      }
      const keyword = str(ctx.q.keyword).trim();
      if (keyword) {
        list = list.filter(function (r) {
          const view = storyVideos.view(ctx.d, r);
          return String(view.displayName || '').indexOf(keyword) > -1 ||
            String(view.title || '').indexOf(keyword) > -1 ||
            String(view.farmerName || '').indexOf(keyword) > -1 ||
            String(view.productName || '').indexOf(keyword) > -1;
        });
      }
      list.sort(function (a, b) {
        return Number(b.storyVideoId) - Number(a.storyVideoId);
      });
      const page = rules.paginate(list.map(function (row) {
        return exportRow(ctx.d, row);
      }), ctx.q.pageNum, num(ctx.q.pageSize, 20));
      return page;
    },
  },

  'GET /api/admin/story-videos/detail': {
    auth: 'admin',
    perm: 'farmer:story:edit',
    handle: function (ctx) {
      const row = storyVideos.find(ctx.d, ctx.q.storyVideoId);
      if (!row) throw bizError(40401, '视频不存在');
      return exportRow(ctx.d, row);
    },
  },

  /**
   * 原始文件先落盘，再单独绑定商家/商品并进入转码队列。
   * raw body 路由此处特判，体积上限见 app.js。
   */
  'POST /api/admin/story-videos/upload': {
    auth: 'admin',
    perm: 'farmer:story:edit',
    handle: async function (ctx) {
      /*
       * 2026-11-26：接受流式产物 { path, bytes, sha256, cleanup }（首选）
       * 或旧 raw Buffer（兼容脚本）。流式分支用 rename 接管，不进内存。
       */
      const staged = ctx.body && ctx.body.path && typeof ctx.body.cleanup === 'function' ? ctx.body : null;
      if (!staged && !Buffer.isBuffer(ctx.body)) {
        throw bizError(40008, '视频上传需 raw 二进制请求体');
      }
      const sourceBytes = staged ? staged.bytes : ctx.body.length;
      const rawBody = staged ? null : ctx.body;
      ctx.body = null;
      const id = storyVideos.nextId(ctx.d);
      const sourceName = str(ctx.q.name, 'video.mp4').slice(0, 255);
      const sourcePath = staged
        ? await upload.adoptStorySource(id, sourceName, staged.path, staged.bytes)
        : await upload.saveStorySource(id, sourceName, rawBody);
      body = null;
      try {
        await videoProcessor.probeWithLimit(sourcePath);
      } catch (error) {
        await upload.removeStoryDir(id);
        throw bizError(40008, '视频校验失败：' + String(error.message || '').slice(0, 160));
      }
      const sourceExt = String(sourceName || '').toLowerCase().endsWith('.mov') ? 'mov' : 'mp4';
      const sourceUrl = await upload.publishFile(
        sourcePath,
        'story-videos/' + id + '/source.' + sourceExt,
        sourceExt === 'mov' ? 'video/quicktime' : 'video/mp4'
      );
      const row = {
        storyVideoId: id,
        farmerId: 0,
        shopId: 0,
        goodsId: 0,
        primaryGoodsId: 0,
        scopeType: str(ctx.q.scopeType, 'farmer_story'),
        displayName: '',
        title: '',
        description: '',
        sourceName: sourceName,
        sourceUrl: sourceUrl,
        videoUrl: '',
        posterUrl: '',
        durationSec: 0,
        width: 0,
        height: 0,
        bytes: sourceBytes,
        status: storyVideos.STATUS.UPLOADED,
        enabled: false,
        sort: 0,
        errorMessage: '',
        attemptCount: 0,
        leaseUntil: 0,
        uploadAdminId: Number(ctx.admin.adminId || ctx.admin.id || 0),
        uploadAdminName: ctx.admin.name || '',
        publishTime: 0,
        createTime: nowText(),
        updateTime: nowText(),
      };
      storyVideos.rowsOf(ctx.d).unshift(row);
      adminRules.writeOperationLog(
        ctx.d, ctx.admin, '短视频内容', '上传视频', String(id),
        sourceName, {}, { sourceUrl: sourceUrl, bytes: sourceBytes }
      );
      ctx.save();
      return { storyVideoId: id, status: row.status, sourceUrl: sourceUrl };
    },
  },

  'POST /api/admin/story-videos/save': {
    auth: 'admin',
    perm: 'farmer:story:edit',
    handle: function (ctx) {
      const row = storyVideos.find(ctx.d, ctx.q.storyVideoId);
      if (!row) throw bizError(40401, '视频不存在');
      if ([storyVideos.STATUS.PROCESSING, storyVideos.STATUS.QUEUED].indexOf(row.status) > -1) {
        throw bizError(40931, '视频正在处理，不能修改绑定');
      }
      const needsProcess = [storyVideos.STATUS.UPLOADED, storyVideos.STATUS.FAILED]
        .indexOf(row.status) > -1;
      const farmerId = num(ctx.q.farmerId);
      const goodsIds = Array.isArray(ctx.q.goodsIds)
        ? ctx.q.goodsIds.map(Number)
        : (ctx.q.goodsId ? [num(ctx.q.goodsId)] : []);
      const target = validateTarget(ctx.d, farmerId, goodsIds, num(ctx.q.primaryGoodsId));
      const displayName = str(ctx.q.displayName).trim().slice(0, 128) ||
        storyVideos.displayNameFor(target.farmer, target.goods);
      const title = str(ctx.q.title).trim().slice(0, 128) ||
        (target.goods
          ? (target.goods.name + ' · ' + (target.farmer.contactName || target.farmer.name))
          : ((target.farmer.contactName || target.farmer.name) + '的小店'));
      const before = {
        farmerId: row.farmerId,
        goodsIds: storyVideos.linksOf(ctx.d, row.storyVideoId).map(function (x) { return x.goodsId; }),
        displayName: row.displayName,
        status: row.status,
      };
      row.farmerId = farmerId;
      row.shopId = Number(target.shop.shopId);
      row.scopeType = str(ctx.q.scopeType, row.scopeType || 'farmer_story');
      row.displayName = displayName;
      row.title = title;
      row.description = str(ctx.q.description).slice(0, 500);
      row.sort = num(ctx.q.sort, row.sort || 0);
      storyVideos.setRelatedGoods(ctx.d, row, target.goodsIds, target.primaryGoodsId);
      if (needsProcess) {
        row.status = storyVideos.STATUS.QUEUED;
        row.enabled = false;
        row.errorMessage = '';
        row.videoUrl = '';
        row.posterUrl = '';
        row.durationSec = 0;
        row.width = 0;
        row.height = 0;
      }
      row.updateTime = nowText();
      adminRules.writeOperationLog(
        ctx.d, ctx.admin, '短视频内容', '保存并转码', String(row.storyVideoId),
        displayName, before, {
          farmerId: farmerId,
          shopId: row.shopId,
          goodsIds: target.goodsIds,
          primaryGoodsId: target.primaryGoodsId,
          displayName: displayName,
          title: title,
        }
      );
      ctx.save();
      if (needsProcess) videoProcessor.kick();
      return exportRow(ctx.d, row);
    },
  },

  'POST /api/admin/story-videos/action': {
    auth: 'admin',
    perm: 'farmer:story:edit',
    handle: function (ctx) {
      const row = storyVideos.find(ctx.d, ctx.q.storyVideoId);
      if (!row) throw bizError(40401, '视频不存在');
      const action = str(ctx.q.action);
      if (action === 'retry') {
        if (row.status !== storyVideos.STATUS.FAILED) throw bizError(40931, '只有失败视频可以重试');
        row.status = storyVideos.STATUS.QUEUED;
        row.errorMessage = '';
        row.enabled = false;
        row.updateTime = nowText();
        ctx.save();
        videoProcessor.kick();
      } else if (action === 'publish') {
        /*
         * 2026-11-26（P3）：发布是「ready/disabled → published」的显式状态迁移。
         * 原来只把 status 设回 READY 并置 enabled=true，导致 status 无法区分
         * 「待发布」与「已发布」——这正是运营反馈「可发布里都是已发布视频」的根因。
         * 现在 status 直接变成 PUBLISHED，enabled 只作为 C 端可见性的同步投影。
         */
        if ([storyVideos.STATUS.READY, storyVideos.STATUS.DISABLED].indexOf(row.status) === -1 ||
            !row.videoUrl) {
          throw bizError(40931, '视频尚未处理完成，不能发布');
        }
        const target = validateTarget(
          ctx.d,
          row.farmerId,
          storyVideos.linksOf(ctx.d, row.storyVideoId).map(function (x) { return x.goodsId; }),
          row.primaryGoodsId || row.goodsId
        );
        row.status = storyVideos.STATUS.PUBLISHED;
        row.enabled = true; // 与 status 在同一处写入，永不分叉
        row.publishTime = Date.now();
        row.updateTime = nowText();
        target.goodsRows.forEach(function (goods) {
          if (!goods.mainImage && row.posterUrl) {
            goods.mainImage = row.posterUrl;
            if (!Array.isArray(goods.images) || !goods.images.length) goods.images = [row.posterUrl];
          }
        });
      } else if (action === 'unpublish') {
        /* 从已发布退回「可发布」（保留成品，仅下线），与 disable 的区别是不算停用 */
        if (row.status !== storyVideos.STATUS.PUBLISHED) {
          throw bizError(40931, '只有已发布的视频可以撤回');
        }
        row.status = storyVideos.STATUS.READY;
        row.enabled = false;
        row.updateTime = nowText();
      } else if (action === 'disable') {
        row.enabled = false;
        row.status = storyVideos.STATUS.DISABLED;
        row.updateTime = nowText();
      } else if (action === 'remove') {
        row.enabled = false;
        row.status = storyVideos.STATUS.DISABLED;
        row.errorMessage = '已由运营移除';
        row.updateTime = nowText();
      } else {
        throw bizError(40002, '不支持的操作');
      }
      if (action === 'publish' || action === 'disable' || action === 'remove' || action === 'unpublish') {
        const farmer = storyVideos.farmerOf(ctx.d, row.farmerId);
        const uid = Number(farmer && farmer.userId || 0);
        if (uid) {
          const isPublish = action === 'publish';
          const isOffline = action === 'disable' || action === 'remove' || action === 'unpublish';
          notify.push(
            ctx.d, uid, notify.TYPE.GOODS,
            isPublish ? '故事视频已发布' : (action === 'unpublish' ? '故事视频已撤回' : '故事视频已停用'),
            '视频「' + (row.displayName || row.storyVideoId) + '」' +
              (isPublish
                ? '已发布，会出现在首页故事流。'
                : (action === 'remove'
                    ? '已被运营移除。'
                    : (action === 'unpublish' ? '已撤回为「可发布」，首页不再展示，可再次发布。' : '已被停用，首页不再展示。'))),
            {
              noticeKey: 'video-action:' + row.storyVideoId + ':' + action + ':' + row.updateTime,
              scope: 'merchant',
            }
          );
          void isOffline;
        }
      }
      adminRules.writeOperationLog(
        ctx.d, ctx.admin, '短视频内容', action, String(row.storyVideoId),
        row.displayName, {}, { status: row.status, enabled: row.enabled }
      );
      ctx.save();
      return exportRow(ctx.d, row);
    },
  },
};

/**
 * 商品多媒体领域逻辑（《商品详情处理方案》第二阶段）
 *
 * 设计要点：
 * 1) 单一事实来源是 `goods_media`，但 **旧字段永远保持同步**：
 *    goods.main_image / images / video_url / video_poster 由本模块回写，
 *    商品列表、分享卡片、购物车批量接口、旧版小程序全部继续走老字段，改不动他们。
 * 2) `goods_id = 0` 表示运营端刚上传、商品还没保存的草稿行；保存商品时才挂上去。
 *    这样新商品也能先转码、先看封面，再一次性保存。
 * 3) 视频「可发布」的唯一口径是 status='ready'：转码中/失败的行留在库里给运营看状态，
 *    但不会出现在买家端 media 列表里。
 * 4) 图片最多 6 张（含封面）、视频最多 1 个；封面（role=cover）与轮播顺序是两个独立概念，
 *    封面用于列表/分享，排序决定详情页首屏。
 */

const util = require('./util');
const { bizError } = require('./http');

const STATUS = {
  UPLOADED: 'uploaded',
  QUEUED: 'queued',
  PROCESSING: 'processing',
  READY: 'ready',
  FAILED: 'failed',
};

const STATUS_TEXT = {
  uploaded: '待转码',
  queued: '排队中',
  processing: '转码中',
  ready: '可发布',
  failed: '处理失败',
};

const MAX_IMAGES = 6;
const MAX_VIDEOS = 1;
/** 商品视频最长 180 秒（方案 §一.3） */
const MAX_DURATION_SEC = 180;

function nowText() {
  return util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
}

function rowsOf(d) {
  if (!d.goodsMedia) d.goodsMedia = [];
  return d.goodsMedia;
}

function nextId(d) {
  const max = rowsOf(d).reduce(function (m, x) {
    return Math.max(m, Number(x.id) || 0);
  }, 0);
  if (!d.seq) d.seq = {};
  d.seq.goodsMedia = Math.max(Number(d.seq.goodsMedia || 0), max) + 1;
  return d.seq.goodsMedia;
}

function find(d, id) {
  const n = Number(id || 0);
  return rowsOf(d).filter(function (r) { return Number(r.id) === n; })[0] || null;
}

function listOf(d, goodsId) {
  const gid = Number(goodsId || 0);
  return rowsOf(d)
    .filter(function (r) { return Number(r.goodsId) === gid; })
    .sort(function (a, b) {
      return (Number(a.sort || 0) - Number(b.sort || 0)) || (Number(a.id) - Number(b.id));
    });
}

function goodsOf(d, goodsId) {
  return (d.goods || []).filter(function (g) {
    return Number(g.goodsId) === Number(goodsId);
  })[0] || null;
}

function view(row) {
  return {
    id: Number(row.id),
    type: row.mediaType,
    role: row.roleType,
    url: row.url || '',
    posterUrl: row.posterUrl || '',
    thumbnailUrl: row.thumbnailUrl || row.url || '',
    durationMs: Number(row.durationMs || 0),
    width: Number(row.width || 0),
    height: Number(row.height || 0),
    sizeBytes: Number(row.sizeBytes || 0),
    sort: Number(row.sort || 0),
    status: row.status || STATUS.READY,
    statusText: STATUS_TEXT[row.status || STATUS.READY] || row.status || '',
    errorMessage: row.errorMessage || '',
  };
}

/**
 * 旧字段推导媒体列表（没有任何 goods_media 行时的兜底）：
 * 视频排第一、主图 + 副图按原顺序，与第一阶段客户端口径一致。
 */
function derived(goods) {
  const list = [];
  if (goods.videoUrl) {
    list.push({
      id: 0,
      type: 'video',
      role: 'product_video',
      url: goods.videoUrl,
      posterUrl: goods.videoPoster || goods.mainImage || '',
      thumbnailUrl: goods.videoPoster || goods.mainImage || '',
      durationMs: 0, width: 0, height: 0, sizeBytes: 0,
      sort: 0, status: STATUS.READY, statusText: STATUS_TEXT.ready, errorMessage: '',
    });
  }
  const images = [];
  const push = function (u) {
    if (u && images.indexOf(u) < 0) images.push(u);
  };
  push(goods.mainImage);
  (goods.images || []).forEach(push);
  images.forEach(function (u, i) {
    list.push({
      id: 0,
      type: 'image',
      role: i === 0 ? 'cover' : 'gallery',
      url: u, posterUrl: '', thumbnailUrl: u,
      durationMs: 0, width: 0, height: 0, sizeBytes: 0,
      sort: (goods.videoUrl ? 10 : 0) + i * 10,
      status: STATUS.READY, statusText: STATUS_TEXT.ready, errorMessage: '',
    });
  });
  return list;
}

/** 买家端媒体列表：只下发 ready 的视频；没有媒体行时退回旧字段推导 */
function published(d, goods) {
  const rows = listOf(d, goods.goodsId).filter(function (r) {
    if (r.mediaType === 'image') return !!r.url;
    return r.status === STATUS.READY && !!r.url;
  });
  if (!rows.length) return derived(goods);
  return rows.map(view);
}

/** 运营端媒体列表：草稿也返回，带转码状态；没有媒体行时退回旧字段推导（id=0，保存时落库） */
function adminView(d, goods) {
  const rows = listOf(d, goods.goodsId);
  if (!rows.length) return derived(goods);
  return rows.map(view);
}

/** 封面：优先 role=cover 的图片；没有则取第一张图片 */
function coverRow(d, goodsId) {
  const images = listOf(d, goodsId).filter(function (r) { return r.mediaType === 'image' && r.url; });
  return images.filter(function (r) { return r.roleType === 'cover'; })[0] || images[0] || null;
}

/**
 * 把媒体列表回写旧字段（列表/分享/旧客户端唯一依赖）。
 * 视频只同步 ready 的成品，转码中的不写，避免把源文件地址暴露出去。
 */
function syncLegacyFields(d, goodsOrId) {
  const goods = typeof goodsOrId === 'object' ? goodsOrId : goodsOf(d, goodsOrId);
  if (!goods) return;
  const rows = listOf(d, goods.goodsId);
  if (!rows.length) return;
  const images = rows.filter(function (r) { return r.mediaType === 'image' && r.url; });
  const cover = coverRow(d, goods.goodsId);
  const video = rows.filter(function (r) {
    return r.mediaType === 'video' && r.status === STATUS.READY && r.url;
  })[0] || null;
  if (cover) goods.mainImage = cover.url;
  if (images.length) goods.images = images.map(function (r) { return r.url; });
  goods.videoUrl = video ? video.url : '';
  goods.videoPoster = video ? (video.posterUrl || '') : '';
}

function createRow(d, patch) {
  const now = patch.createTime || nowText();
  const row = {
    id: nextId(d),
    goodsId: Number(patch.goodsId || 0),
    mediaType: patch.mediaType === 'video' ? 'video' : 'image',
    roleType: patch.roleType || (patch.mediaType === 'video' ? 'product_video' : 'gallery'),
    url: String(patch.url || '').slice(0, 512),
    posterUrl: String(patch.posterUrl || '').slice(0, 512),
    thumbnailUrl: String(patch.thumbnailUrl || '').slice(0, 512),
    durationMs: Number(patch.durationMs || 0),
    width: Number(patch.width || 0),
    height: Number(patch.height || 0),
    sizeBytes: Number(patch.sizeBytes || 0),
    mimeType: patch.mimeType || '',
    sort: Number(patch.sort || 0),
    status: patch.status || STATUS.READY,
    errorMessage: patch.errorMessage || '',
    /** 上传者（运营/商家账号 id）：草稿行只能由上传者本人挂载、删除或重转码 */
    uploaderAdminId: Number(patch.uploaderAdminId || 0),
    sourceUrl: patch.sourceUrl || '',
    // 2026-11-26（P2）：内容指纹。createRow 是字段白名单，不在这里点名就会被丢掉，
    // 而 createVideoDraft 只是转调本函数——漏了它秒传永远命中不了。
    checksum: String(patch.checksum || '').toLowerCase().slice(0, 64),
    attemptCount: Number(patch.attemptCount || 0),
    leaseUntil: Number(patch.leaseUntil || 0),
    createTime: now,
    updateTime: now,
  };
  rowsOf(d).push(row);
  return row;
}

function removeRow(d, row) {
  const arr = rowsOf(d);
  const idx = arr.indexOf(row);
  if (idx > -1) arr.splice(idx, 1);
  // 视频文件无论是否已挂商品都要清：商品删除 / 从商品移除都会走这里
  // （2026-11-26：removeGoodsVideoDir 已改异步；这里是同步上下文，
  //   fire-and-forget 并接住 rejection，避免 unhandledRejection 打日志）
  if (row.mediaType === 'video') {
    try {
      const p = require('./upload').removeGoodsVideoDir(row.id);
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {}
  }
}

/**
 * 草稿媒体（goods_id=0）只能由上传者本人操作。
 *
 * 老数据没有 uploaderAdminId：只有超级管理员可以接管，避免普通运营
 * 通过顺序 id 探测并挂载/删除别人刚上传的草稿。
 */
function canUseDraft(row, actor) {
  if (!row || Number(row.goodsId) !== 0) return true;
  const uploader = Number(row.uploaderAdminId || 0);
  if (!actor) return false;
  if (uploader && Number(actor.adminId || actor.id || 0) === uploader) return true;
  const roles = actor.roleCodes || [];
  return roles.indexOf('SUPER_ADMIN') > -1;
}

function normalizeItems(input) {
  const items = (input || []).filter(Boolean).map(function (x) {
    const type = x.type === 'video' ? 'video' : 'image';
    return {
      id: Number(x.id || 0),
      type: type,
      role: x.role === 'cover' && type === 'image' ? 'cover' : (type === 'video' ? 'product_video' : 'gallery'),
      url: String(x.url || '').trim().slice(0, 512),
      posterUrl: String(x.posterUrl || '').trim().slice(0, 512),
    };
  });
  const imageCount = items.filter(function (x) { return x.type === 'image'; }).length;
  const videoCount = items.filter(function (x) { return x.type === 'video'; }).length;
  if (imageCount > MAX_IMAGES) throw bizError(40030, '图片最多 6 张（含封面），请先删除多余图片');
  if (videoCount > MAX_VIDEOS) throw bizError(40030, '一个商品最多 1 个视频');
  if (!imageCount) throw bizError(40030, '请至少保留一张商品封面图');
  return items;
}

/** 恰好一张封面：输入里标了 cover 就用它，否则退第一张图片 */
function normalizeCoverRows(d, goodsId) {
  const images = listOf(d, goodsId).filter(function (r) { return r.mediaType === 'image'; });
  if (!images.length) return;
  const flagged = images.filter(function (r) { return r.roleType === 'cover'; })[0] || images[0];
  images.forEach(function (r) {
    r.roleType = r === flagged ? 'cover' : 'gallery';
  });
}

/**
 * 按运营端提交的媒体列表重建（新增/排序/换图/删图/挂草稿视频）。
 * 视频的 url / posterUrl / duration 以服务端转码产物为准，不接受客户端改写；
 * 客户端只能改「是否保留 / 排序」和自定义封面（仅在 ready 状态允许覆盖）。
 */
function replaceForGoods(d, goods, input, actor) {
  const goodsId = Number(goods.goodsId);
  const items = normalizeItems(input);
  const rows = rowsOf(d);
  const existing = listOf(d, goodsId);
  const keepIds = {};
  items.forEach(function (it, idx) {
    let row = null;
    if (it.id) {
      row = find(d, it.id);
      if (!row) throw bizError(40030, '媒体不存在或已删除，请刷新后重试');
      if (Number(row.goodsId) !== 0 && Number(row.goodsId) !== goodsId) {
        // 越权挂载他人媒体按「不存在」处理，避免探测 id
        throw bizError(40004, '媒体不存在');
      }
      // 草稿行只能由上传者本人挂载；否则任何账号都能枚举 id 抢走别人的上传
      if (Number(row.goodsId) === 0 && !canUseDraft(row, actor)) {
        throw bizError(40004, '媒体不存在');
      }
      if (row.mediaType !== it.type) throw bizError(40030, '媒体类型与记录不一致，请刷新后重试');
      if (keepIds[row.id]) throw bizError(40030, '同一媒体不能重复提交');
      keepIds[row.id] = true;
    } else {
      // 兼容旧客户端/旧数据：没带 id 时按「同类型 + 同 URL」复用已有行，避免重复插入
      row = existing.filter(function (r) {
        return !keepIds[r.id] && r.mediaType === it.type && r.url === it.url;
      })[0] || null;
      if (row) keepIds[row.id] = true;
    }
    if (!row) {
      if (!it.url) throw bizError(40030, it.type === 'video' ? '视频地址不能为空' : '图片地址不能为空');
      row = createRow(d, {
        goodsId: goodsId,
        mediaType: it.type,
        roleType: it.role,
        url: it.url,
        posterUrl: it.posterUrl,
        // 未经转码流程的老地址：按「已就绪」处理，保持既有商品视频可用
        status: STATUS.READY,
      });
    }
    if (it.type === 'image') {
      if (it.url && it.url !== row.url) row.url = it.url;
    } else if (it.posterUrl && row.status === STATUS.READY) {
      // 运营上传自定义封面覆盖自动抽帧（转码中不允许改，避免被转码结果覆盖）
      row.posterUrl = it.posterUrl;
    }
    row.goodsId = goodsId;
    row.roleType = it.role;
    row.sort = idx * 10;
    row.updateTime = nowText();
  });
  existing.forEach(function (r) {
    if (!keepIds[r.id]) removeRow(d, r);
  });
  normalizeCoverRows(d, goodsId);
  syncLegacyFields(d, goods);
  return listOf(d, goodsId);
}

/**
 * 按旧字段重建媒体行。
 * 商家端小程序保存商品只改 legacy 字段，必须同步过来，否则详情页会展示旧图。
 * 转码中/排队中的视频行会被保留（否则运营刚上传的视频会在商家改价时被清掉）。
 */
function syncFromLegacy(d, goods) {
  if (!goods) return;
  const goodsId = Number(goods.goodsId);
  const inFlight = listOf(d, goodsId).filter(function (r) {
    return r.mediaType === 'video' && (r.status === STATUS.QUEUED || r.status === STATUS.PROCESSING);
  });
  const items = [];
  if (goods.videoUrl && !inFlight.length) {
    items.push({ type: 'video', role: 'product_video', url: goods.videoUrl, posterUrl: goods.videoPoster || '' });
  }
  inFlight.forEach(function (r) {
    items.push({ id: r.id, type: 'video', role: 'product_video', url: r.url, posterUrl: r.posterUrl });
  });
  const seen = {};
  const images = [];
  const push = function (u) {
    const s = String(u || '').trim();
    if (!s || seen[s]) return;
    seen[s] = true;
    images.push(s);
  };
  push(goods.mainImage);
  (goods.images || []).forEach(push);
  // 没有图片时不重建（缺封面是上层保存校验的事，这里不能反过来把商品保存打断）
  if (!images.length) return;
  images.slice(0, MAX_IMAGES).forEach(function (u, i) {
    items.push({ type: 'image', role: i === 0 ? 'cover' : 'gallery', url: u });
  });
  if (!items.length) return;
  replaceForGoods(d, goods, items);
}

/** 上传视频后建草稿行（goodsId=0），由转码队列消费 */
function createVideoDraft(d, patch) {
  return createRow(d, {
    goodsId: Number(patch.goodsId || 0),
    mediaType: 'video',
    roleType: 'product_video',
    url: '',
    posterUrl: '',
    sourceUrl: String(patch.sourceUrl || '').slice(0, 512),
    status: STATUS.UPLOADED,
    mimeType: patch.mimeType || 'video/mp4',
    // 2026-11-26（P2）：内容指纹，用于秒传去重。小写十六进制，空串表示未计算。
    checksum: String(patch.checksum || '').toLowerCase().slice(0, 64),
    sizeBytes: Number(patch.sizeBytes || 0),
    uploaderAdminId: Number(patch.uploaderAdminId || 0),
  });
}

/** 转码成功：写成品地址、封面、时长 */
function markReady(d, row, patch) {
  row.url = String(patch.url || '').slice(0, 512);
  row.posterUrl = String(patch.posterUrl || '').slice(0, 512);
  row.durationMs = Number(patch.durationMs || 0);
  row.width = Number(patch.width || 0);
  row.height = Number(patch.height || 0);
  row.sizeBytes = Number(patch.sizeBytes || 0);
  row.status = STATUS.READY;
  row.errorMessage = '';
  row.leaseUntil = 0;
  row.updateTime = nowText();
}

function markFailed(d, row, message) {
  row.status = STATUS.FAILED;
  row.errorMessage = String(message || '视频处理失败').slice(0, 255);
  row.leaseUntil = 0;
  row.updateTime = nowText();
}

/** 商品被删除时清掉它的媒体（含文件目录） */
function removeForGoods(d, goodsId) {
  listOf(d, goodsId).forEach(function (row) { removeRow(d, row); });
}

module.exports = {
  STATUS,
  STATUS_TEXT,
  MAX_IMAGES,
  MAX_VIDEOS,
  MAX_DURATION_SEC,
  rowsOf,
  nextId,
  find,
  listOf,
  goodsOf,
  view,
  derived,
  published,
  adminView,
  coverRow,
  syncLegacyFields,
  syncFromLegacy,
  replaceForGoods,
  normalizeCoverRows,
  createRow,
  createVideoDraft,
  canUseDraft,
  removeRow,
  removeForGoods,
  markReady,
  markFailed,
  nowText,
};

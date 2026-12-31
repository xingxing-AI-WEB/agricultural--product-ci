/**
 * 商品视频异步转码队列（《商品详情处理方案》第二阶段）
 *
 * 与故事视频（videoProcessor.js）**完全独立**：故事视频固定 720×1280 竖版，
 * 商品视频按方案要求输出 720×720 方形（H.264 Main + yuv420p + AAC + faststart），
 * 并在时长 10%（最少 0.2s）处抽帧生成封面，避免首帧黑屏。
 *
 * 状态机：uploaded → queued → processing → ready / failed
 * 并发：claim() 条件 UPDATE 抢占 + lease_until 租约，多实例不会重复转码。
 * 失败保留原始素材，运营端可点「重新转码」。
 * ffmpeg 未安装时降级为「直接使用原视频」，保证没有 ffmpeg 的环境功能不中断。
 */

const fs = require('fs');
const path = require('path');
const store = require('./store');
const upload = require('./upload');
const uploadGate = require('./uploadGate');
const goodsMedia = require('./goodsMedia');
const { claim } = require('./claim');
const writeLock = require('./writeLock');

async function withWriteScope(fn) {
  const release = await writeLock.acquire(writeLock.LOCK_NAME, 30);
  try {
    return await store.runInScope(fn);
  } finally {
    await release();
  }
}

const TICK_MS = 2000;
// 2026-11-26：租约改由 uploadLimits 统一管理（原 15min 小于最坏链路耗时，
// 会在任务未完成时过期被 recover() 重复排队）。
const LEASE_MS = require('./uploadLimits').LEASE_MS;

/*
 * 2026-11-26（待办 ③）：转码与探测统一走 videoTranscoder，
 * 与故事视频共用同一份实现。原来两个 processor 各有一份逐行相同的
 * run/probe/transcode，P0 那轮修复必须在两处各改一遍——
 * 重复代码的代价是「漏改一个就出现一类视频正常、另一类仍卡死」。
 */
const transcoder = require('./videoTranscoder');
const PROFILE = transcoder.PROFILES.goods;
const FFMPEG = transcoder.FFMPEG;
const FFPROBE = transcoder.FFPROBE;
const MAX_SECONDS = goodsMedia.MAX_DURATION_SEC;

let timer = null;

/** 执行 ffmpeg/ffprobe（保留本地别名，调用点不必改） */
function run(file, args, timeoutMs) {
  return transcoder.run(file, args, timeoutMs);
}

/** 读取视频元信息（统一实现见 videoTranscoder） */
function probe(file) {
  return transcoder.probe(file);
}

/** /uploads/... → 磁盘绝对路径（只处理本地上传目录，外部地址返回空） */
function absoluteOf(url) {
  const s = String(url || '');
  if (s.indexOf('/uploads/') !== 0) return '';
  const rel = s.slice('/uploads/'.length);
  if (!rel || rel.indexOf('..') > -1) return '';
  return path.join(upload.ROOT, rel.split('/').join(path.sep));
}

function pathsOf(row) {
  const dir = upload.goodsVideoDir(row.id);
  const localSource = absoluteOf(row.sourceUrl);
  return {
    dir: dir,
    source: localSource || path.join(dir, 'source.mp4'),
    video: path.join(dir, 'video.mp4'),
    poster: path.join(dir, 'poster.jpg'),
  };
}

/** 转码 + 抽封面（统一实现见 videoTranscoder，本函数只锁定 goods 画幅预设） */
function transcode(source, output, poster, offsetSec, hasAudio) {
  return transcoder.transcode({
    kind: 'goods',
    source: source,
    output: output,
    poster: poster,
    offsetSec: offsetSec,
    hasAudio: hasAudio,
  });
}

async function updateRow(id, patch) {
  return withWriteScope(function (d) {
    const row = goodsMedia.find(d, id);
    if (!row) return null;
    Object.assign(row, patch, { updateTime: goodsMedia.nowText() });
    return JSON.parse(JSON.stringify(row));
  });
}

async function claimNext() {
  return withWriteScope(async function (d) {
    const rows = goodsMedia.rowsOf(d)
      .filter(function (r) { return r.mediaType === 'video' && r.status === goodsMedia.STATUS.QUEUED; })
      .sort(function (a, b) { return Number(a.id) - Number(b.id); });
    const row = rows[0];
    if (!row) return null;
    await claim({
      table: 'goods_media',
      pk: 'id',
      id: row.id,
      expect: "status = 'queued'",
      set: {
        status: goodsMedia.STATUS.PROCESSING,
        lease_until: Date.now() + LEASE_MS,
      },
      conflictCode: 40931,
      conflictMessage: '视频已被其他处理任务领取',
    });
    row.status = goodsMedia.STATUS.PROCESSING;
    row.leaseUntil = Date.now() + LEASE_MS;
    row.attemptCount = Number(row.attemptCount || 0) + 1;
    row.updateTime = goodsMedia.nowText();
    return JSON.parse(JSON.stringify(row));
  });
}

async function processRowUnlocked(row) {
  const paths = pathsOf(row);
  try {
    await upload.ensureSource(row.sourceUrl, paths.source);
    const meta = await probe(paths.source);
    if (meta.duration > MAX_SECONDS) {
      throw new Error('视频超过 ' + (MAX_SECONDS / 60) + ' 分钟，请先裁剪后再上传');
    }
    await transcode(paths.source, paths.video, paths.poster, Math.max(0.2, meta.duration * 0.1), meta.hasAudio);
    const outputMeta = await probe(paths.video);
    const stat = fs.statSync(paths.video);
    const videoUrl = await upload.publishFile(
      paths.video,
      'goods-videos/' + row.id + '/video.mp4',
      'video/mp4'
    );
    const posterUrl = await upload.publishFile(
      paths.poster,
      'goods-videos/' + row.id + '/poster.jpg',
      'image/jpeg'
    );
    await updateRow(row.id, {
      status: goodsMedia.STATUS.READY,
      url: videoUrl,
      posterUrl: posterUrl,
      durationMs: Math.round(outputMeta.duration * 1000),
      width: outputMeta.width,
      height: outputMeta.height,
      sizeBytes: stat.size,
      errorMessage: '',
      leaseUntil: 0,
    });
    // 成品就绪后删除原始素材，避免 data 目录无限增长（失败时保留，便于重新转码）
    if (upload.ossEnabled()) {
      [paths.source, paths.video, paths.poster].forEach(function (file) {
        try { fs.unlinkSync(file); } catch (e) {}
      });
      // 成品已上传并落库，原始素材不再需要长期占用 OSS。
      upload.removeByUrl(row.sourceUrl);
    }
  } catch (e) {
    const message = String((e && e.message) || '视频处理失败');
    // 没有 ffmpeg 的环境：降级为直接使用原视频，不能让运营端彻底发不了视频
    if ((e && e.code === 'ENOENT') && paths.source) {
      await updateRow(row.id, {
        status: goodsMedia.STATUS.READY,
        url: row.sourceUrl,
        posterUrl: '',
        durationMs: 0,
        errorMessage: '未检测到 ffmpeg，已直接使用原视频（未转码、无自动封面）',
        leaseUntil: 0,
      });
      return;
    }
    await updateRow(row.id, {
      status: goodsMedia.STATUS.FAILED,
      errorMessage: message.slice(0, 255),
      leaseUntil: 0,
    });
  }
}

/**
 * 单条任务：领取 → 处理。
 *
 * 2026-11-26：去掉进程内 `busy` 布尔闸门。它原来保证「一次只跑一条」，
 * 但并发已经由 transcodePool 的槽位精确控制；留着这个布尔会让 drain()
 * 并发出去的 N 个 runOnce 只有 1 个真正干活，其余立即返回 false，
 * 等于拆池白做。多实例互斥仍由 claim() 的条件 UPDATE + 租约保证。
 */
async function runOnceUnlocked() {
  const row = await claimNext();
  if (!row) return false;
  await processRowUnlocked(row);
  return true;
}

/**
 * 处理一轮：占一个「转码池」槽位，处理一条 queued 任务。
 *
 * 2026-11-26 拆池：原来和上传共用 uploadGate 单槽（默认 1），
 * 一个慢上传或慢转码会让另一类任务全部排队 → 宏观“卡死”。现在互不阻塞。
 */
async function runOnce() {
  return uploadGate.runTranscode(runOnceUnlocked);
}

/**
 * 尽量填满转码池：一次调度最多并发跑 TRANSCODE_MAX_ACTIVE 条。
 * 原来每 2s tick 只推动一条，批量上传 10 个视频要串行 10 轮。
 */
async function drain() {
  /*
   * 2026-11-26（code-review 修复）：只补空闲槽，避免无界排队。
   * 与 videoProcessor.drain 对齐（原实现每 tick + kick 无条件投满池容量，
   * 上一轮没跑完时新任务排队超时报 50302）。
   */
  const pool = uploadGate.transcodePool.stats();
  const free = Math.max(0, (uploadGate.TRANSCODE_MAX_ACTIVE || 1) - pool.active - pool.queued);
  if (!free) return false;
  const results = await Promise.all(
    Array.from({ length: free }, function () {
      return runOnce().catch(function (e) {
        console.error('[goods-video] 处理任务失败', e && e.message);
        return false;
      });
    })
  );
  return results.some(Boolean);
}

/** 重启恢复：processing 且租约已过期/不存在的行重新排队 */
async function recover() {
  return withWriteScope(function (d) {
    const now = Date.now();
    let n = 0;
    goodsMedia.rowsOf(d).forEach(function (row) {
      if (row.mediaType !== 'video') return;
      if (row.status !== goodsMedia.STATUS.PROCESSING) return;
      if (Number(row.leaseUntil || 0) > now) return;
      row.status = goodsMedia.STATUS.QUEUED;
      row.leaseUntil = 0;
      row.errorMessage = '';
      row.updateTime = goodsMedia.nowText();
      n += 1;
    });
    return n;
  });
}

function kick() {
  setImmediate(function () {
    drain().catch(function (e) {
      console.error('[goods-video] 处理任务失败', e.message);
    });
  });
}

function start() {
  if (timer) return timer;
  recover().catch(function (e) {
    console.error('[goods-video] 恢复队列失败', e.message);
  });
  timer = setInterval(function () {
    drain().catch(function (e) {
      console.error('[goods-video] 队列轮询失败', e.message);
    });
  }, TICK_MS);
  timer.unref && timer.unref();
  return timer;
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = {
  PROFILE,
  MAX_SECONDS,
  probe,
  runOnce,
  runOnceUnlocked,
  drain,
  recover,
  kick,
  start,
  stop,
};

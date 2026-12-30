/**
 * 故事视频异步转码队列。
 *
 * 处理状态持久化在 story_videos，进程重启后会把中断的 processing 重新排队。
 * 输出统一为竖版 MP4（H.264/AAC + faststart），并生成视频首帧封面。
 */

const fs = require('fs');
const path = require('path');
const store = require('./store');
const util = require('./util');
const upload = require('./upload');
const uploadGate = require('./uploadGate');
const storyVideos = require('./storyVideos');
const notify = require('./notify');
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
// 2026-11-26：租约由 uploadLimits 统一管理（原 15min 会在任务未完成时过期，
// recover() 于是把同一行重新排队 → 重复转码）。
const LEASE_MS = require('./uploadLimits').LEASE_MS;
const MAX_SECONDS = 300;

/*
 * 2026-11-26（待办 ③）：转码与探测统一走 videoTranscoder，
 * 与商品视频共用同一份实现（原来两份逐行相同，改一处漏一处就会分叉）。
 */
const transcoder = require('./videoTranscoder');
const FFMPEG = transcoder.FFMPEG;
const FFPROBE = transcoder.FFPROBE;

let timer = null;

function nowText() {
  return util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
}

/** 执行 ffmpeg/ffprobe（保留本地别名，调用点不必改） */
function run(file, args, timeoutMs) {
  return transcoder.run(file, args, timeoutMs);
}

/** 读取视频元信息（统一实现见 videoTranscoder） */
function probe(file) {
  return transcoder.probe(file);
}

/** 故事视频额外的业务校验：时长上限（与商品视频规则不同，保留在本层） */
async function probeWithLimit(file) {
  const meta = await probe(file);
  if (meta.duration > MAX_SECONDS) {
    throw new Error('视频超过 5 分钟，请先裁剪后再上传');
  }
  return meta;
}

function pathsOf(row) {
  const dir = upload.storyDir(row.storyVideoId);
  const source = upload.storySourcePath(row.storyVideoId, row.sourceName || 'source.mp4');
  return {
    dir: dir,
    source: source,
    video: path.join(dir, 'video.mp4'),
    poster: path.join(dir, 'poster.jpg'),
  };
}

/** 转码 + 抽封面（统一实现见 videoTranscoder，本函数只锁定 story 画幅预设） */
function transcode(source, output, poster, offsetSec, hasAudio) {
  return transcoder.transcode({
    kind: 'story',
    source: source,
    output: output,
    poster: poster,
    offsetSec: offsetSec,
    hasAudio: hasAudio,
  });
}

async function updateRow(id, patch) {
  return withWriteScope(function (d) {
    const row = storyVideos.find(d, id);
    if (!row) return null;
    Object.assign(row, patch, { updateTime: nowText() });
    /*
     * 转码结果通知绑定农户：失败时更要通知，否则农户不知道视频为什么没上首页。
     * 只在 final 状态发，processing 等中间态不打扰。
     */
    if (patch.status === storyVideos.STATUS.READY || patch.status === storyVideos.STATUS.FAILED) {
      const farmer = storyVideos.farmerOf(d, row.farmerId);
      const uid = Number(farmer && farmer.userId || 0);
      if (uid) {
        notify.push(
          d, uid, notify.TYPE.GOODS,
          patch.status === storyVideos.STATUS.READY ? '故事视频转码完成' : '故事视频转码失败',
          patch.status === storyVideos.STATUS.READY
            ? '视频「' + (row.displayName || row.storyVideoId) + '」已转码完成，可在短视频内容中发布。'
            : '视频「' + (row.displayName || row.storyVideoId) + '」转码失败：' +
              String(patch.errorMessage || '请重新上传').slice(0, 120),
          {
            noticeKey: 'video:' + row.storyVideoId + ':' + patch.status + ':' + Number(row.attemptCount || 0),
            scope: 'merchant',
          }
        );
      }
    }
    return JSON.parse(JSON.stringify(row));
  });
}

async function claimNext() {
  return withWriteScope(async function (d) {
    const rows = storyVideos.rowsOf(d)
      .filter(function (r) { return r.status === storyVideos.STATUS.QUEUED; })
      .sort(function (a, b) { return Number(a.storyVideoId) - Number(b.storyVideoId); });
    const row = rows[0];
    if (!row) return null;
    await claim({
      table: 'story_videos',
      pk: 'story_video_id',
      id: row.storyVideoId,
      expect: "status = 'queued'",
      set: {
        status: storyVideos.STATUS.PROCESSING,
        lease_until: Date.now() + LEASE_MS,
      },
      conflictCode: 40931,
      conflictMessage: '视频已被其他处理任务领取',
    });
    row.status = storyVideos.STATUS.PROCESSING;
    row.leaseUntil = Date.now() + LEASE_MS;
    row.attemptCount = Number(row.attemptCount || 0) + 1;
    row.updateTime = nowText();
    return JSON.parse(JSON.stringify(row));
  });
}

async function processRowUnlocked(row) {
  const paths = pathsOf(row);
  try {
    await upload.ensureSource(row.sourceUrl, paths.source);
    // 源片走 probeWithLimit（故事视频 5 分钟上限）；成品只取元信息，无需再判上限
    const meta = await probeWithLimit(paths.source);
    await transcode(
      paths.source,
      paths.video,
      paths.poster,
      Math.max(0.2, meta.duration * 0.1),
      meta.hasAudio
    );
    const outputMeta = await probe(paths.video);
    const stat = fs.statSync(paths.video);
    const videoUrl = await upload.publishFile(
      paths.video,
      'story-videos/' + row.storyVideoId + '/video.mp4',
      'video/mp4'
    );
    const posterUrl = await upload.publishFile(
      paths.poster,
      'story-videos/' + row.storyVideoId + '/poster.jpg',
      'image/jpeg'
    );
    await updateRow(row.storyVideoId, {
      status: storyVideos.STATUS.READY,
      videoUrl: videoUrl,
      posterUrl: posterUrl,
      durationSec: outputMeta.duration,
      width: outputMeta.width,
      height: outputMeta.height,
      bytes: stat.size,
      errorMessage: '',
      leaseUntil: 0,
      enabled: false,
    });
    if (upload.ossEnabled()) {
      [paths.source, paths.video, paths.poster].forEach(function (file) {
        try { fs.unlinkSync(file); } catch (e) {}
      });
      // 成品已上传并落库，原始素材不再需要长期占用 OSS。
      upload.removeByUrl(row.sourceUrl);
    }
  } catch (e) {
    await updateRow(row.storyVideoId, {
      status: storyVideos.STATUS.FAILED,
      errorMessage: String(e.message || '视频处理失败').slice(0, 255),
      leaseUntil: 0,
      enabled: false,
    });
  }
}

/**
 * 单条任务：领取 → 处理。
 *
 * 2026-11-26：去掉进程内 `busy` 布尔闸门（并发改由 transcodePool 槽位控制）。
 * 保留它会让 drain() 并发出去的 N 个任务只有 1 个真正跑，其余立即返回。
 * 多实例互斥仍由 claim() 的条件 UPDATE + 租约保证。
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
 * 2026-11-26 拆池：原来和上传共用 uploadGate 单槽，导致转码慢就挡住上传。
 * 现在只用转码池，上传/转码互不阻塞。
 */
async function runOnce() {
  return uploadGate.runTranscode(runOnceUnlocked);
}

/**
 * 尽量填满转码池：一次调度最多并发跑 TRANSCODE_MAX_ACTIVE 条。
 * 轮询 tick 与 kick() 都走这里，避免「一次 tick 只推动一条」的串行瓶颈。
 */
async function drain() {
  /*
   * 2026-11-26（code-review 修复）：只在转码池有空闲时补任务。
   * 原来每 2s tick + 每次 kick() 都无条件投 TRANSCODE_MAX_ACTIVE 个 runOnce，
   * 上一轮没跑完时新任务继续入池排队（池满等待 5min 后报 50302），
   * 造成"空跑 claim 占住槽位、真正任务排更久"。
   * 现在按当前 active+queued 计算缺口，只补满空闲槽。
   */
  const pool = uploadGate.transcodePool.stats();
  const free = Math.max(0, (uploadGate.TRANSCODE_MAX_ACTIVE || 1) - pool.active - pool.queued);
  if (!free) return false;
  const results = await Promise.all(
    Array.from({ length: free }, function () {
      return runOnce().catch(function (e) {
        console.error('[story-video] 处理任务失败', e && e.message);
        return false;
      });
    })
  );
  return results.some(Boolean);
}

async function recover() {
  return withWriteScope(function (d) {
    let n = 0;
    const now = Date.now();
    storyVideos.rowsOf(d).forEach(function (row) {
      if (row.status !== storyVideos.STATUS.PROCESSING) return;
      /*
       * 2026-11-26（code-review 修复）：租约未过期的不抢回。
       * 原来把所有 processing 无条件 requeue；改成并发 drain 后，
       * 多实例/滚动发布时新实例启动会把别人正在转码的任务抢回来，
       * 同一视频被处理两次、成品互相覆盖。与商品视频 recover 对齐。
       */
      if (Number(row.leaseUntil || 0) > now) return;
      row.status = storyVideos.STATUS.QUEUED;
      row.leaseUntil = 0;
      row.errorMessage = '';
      row.updateTime = nowText();
      n += 1;
    });
    return n;
  });
}

function kick() {
  setImmediate(function () {
    drain().catch(function (e) {
      console.error('[video] 处理任务失败', e.message);
    });
  });
}

function start() {
  if (timer) return timer;
  recover().catch(function (e) {
    console.error('[video] 恢复队列失败', e.message);
  });
  timer = setInterval(function () {
    drain().catch(function (e) {
      console.error('[video] 队列轮询失败', e.message);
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
  MAX_SECONDS,
  probe,
  probeWithLimit,
  runOnce,
  runOnceUnlocked,
  drain,
  recover,
  kick,
  start,
  stop,
};

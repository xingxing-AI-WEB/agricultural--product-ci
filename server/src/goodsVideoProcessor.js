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
const { execFile } = require('child_process');
const store = require('./store');
const upload = require('./upload');
const uploadGate = require('./uploadGate');
const goodsMedia = require('./goodsMedia');
const { claim } = require('./claim');

const TICK_MS = 2000;
const LEASE_MS = 15 * 60 * 1000;
const PROFILE = { width: 720, height: 720, maxRate: '1400k', bufSize: '2800k' };
const MAX_SECONDS = goodsMedia.MAX_DURATION_SEC;
const FFMPEG = process.env.XZ_FFMPEG || 'ffmpeg';
const FFPROBE = process.env.XZ_FFPROBE || 'ffprobe';

let timer = null;
let busy = false;

function run(file, args, timeoutMs) {
  return new Promise(function (resolve, reject) {
    execFile(file, args, {
      encoding: 'utf8',
      timeout: timeoutMs || 10 * 60 * 1000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    }, function (err, stdout, stderr) {
      if (err) {
        err.message = String(stderr || err.message || '').slice(-800);
        return reject(err);
      }
      resolve({ stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

async function probe(file) {
  const result = await run(FFPROBE, [
    '-v', 'error',
    '-show_entries', 'format=duration,size',
    '-show_entries', 'stream=index,codec_name,codec_type,width,height',
    '-of', 'json',
    file,
  ], 30000);
  const info = JSON.parse(result.stdout || '{}');
  const streams = info.streams || [];
  const video = streams.filter(function (s) { return s.codec_type === 'video'; })[0];
  if (!video) throw new Error('文件中没有视频画面');
  const duration = Math.round(Number((info.format && info.format.duration) || 0));
  if (!(duration > 0)) throw new Error('无法读取视频时长');
  return {
    duration: duration,
    width: Number(video.width || 0),
    height: Number(video.height || 0),
    hasAudio: streams.some(function (s) { return s.codec_type === 'audio'; }),
  };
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

async function transcode(source, output, poster, offsetSec, hasAudio) {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  // 1:1 方形：等比缩放后补齐黑边，保证详情页混播尺寸一致（方案 §一.3）
  const filter = 'scale=' + PROFILE.width + ':' + PROFILE.height + ':force_original_aspect_ratio=decrease,' +
    'pad=' + PROFILE.width + ':' + PROFILE.height + ':(ow-iw)/2:(oh-ih)/2:black,setsar=1';
  const args = ['-y', '-i', source];
  if (!hasAudio) {
    args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
  }
  args.push(
    '-vf', filter,
    '-map', '0:v:0',
    '-map', hasAudio ? '0:a:0?' : '1:a:0',
    '-c:v', 'libx264',
    '-profile:v', 'main',
    '-pix_fmt', 'yuv420p',
    '-preset', 'veryfast',
    '-crf', '23',
    '-maxrate', PROFILE.maxRate,
    '-bufsize', PROFILE.bufSize,
    '-r', '30',
    '-c:a', 'aac',
    '-b:a', '128k',
    '-ac', '2',
    '-movflags', '+faststart',
  );
  if (!hasAudio) args.push('-shortest');
  args.push(output);
  await run(FFMPEG, args);
  // 封面：时长 10% 处（最少 0.2s），避免黑帧首屏
  await run(FFMPEG, [
    '-y', '-ss', String(Math.max(0.2, offsetSec || 0)),
    '-i', output,
    '-frames:v', '1',
    '-vf', 'scale=' + PROFILE.width + ':' + PROFILE.height,
    '-q:v', '2',
    poster,
  ], 60000);
}

async function updateRow(id, patch) {
  return store.runInScope(function (d) {
    const row = goodsMedia.find(d, id);
    if (!row) return null;
    Object.assign(row, patch, { updateTime: goodsMedia.nowText() });
    return JSON.parse(JSON.stringify(row));
  });
}

async function claimNext() {
  return store.runInScope(async function (d) {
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

async function runOnceUnlocked() {
  if (busy) return false;
  busy = true;
  try {
    const row = await claimNext();
    if (!row) return false;
    await processRowUnlocked(row);
    return true;
  } finally {
    busy = false;
  }
}

async function runOnce() {
  // Share one global video-work slot with uploads and the story transcoder.
  return uploadGate.run(runOnceUnlocked);
}

/** 重启恢复：processing 且租约已过期/不存在的行重新排队 */
async function recover() {
  return store.runInScope(function (d) {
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
    runOnce().catch(function (e) {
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
    runOnce().catch(function (e) {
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
  recover,
  kick,
  start,
  stop,
};

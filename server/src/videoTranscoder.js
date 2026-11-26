/**
 * 视频转码器（2026-11-26，待办 ③ 的第一步）
 *
 * 背景：
 *   `goodsVideoProcessor.js`（商品视频，720×720 方形）与
 *   `videoProcessor.js`（故事视频，720×1280 竖版）此前是两个几乎逐行相同的文件：
 *   run/probe/transcode/updateRow/claimNext/recover/kick/start/stop 共 8 个函数同构，
 *   约 200 行重复。二者真正的差异只有两点：
 *     ① 输出画幅与码率（方形 vs 竖版，1400k vs 1600k）
 *     ② 数据实体（goodsMedia vs storyVideos）
 *
 *   重复代码已经造成过实际代价：P0 那次「进程树 kill / 租约时长 / 去掉 busy 布尔」
 *   的修复必须在两个文件里各改一遍，漏一个就会出现「商品视频正常、故事视频仍卡死」
 *   这种极难排查的不一致。
 *
 * 本模块只负责「与实体无关」的部分：调 ffmpeg / ffprobe、按 profile 转码、
 * 抽封面。队列调度与实体读写仍留在各自 processor 里（那部分与表结构强耦合，
 * 合并需要动数据迁移，不在这一步做）。
 */

const fs = require('fs');
const path = require('path');

const ffmpeg = require('./processRunner');

/** 转码画幅预设：两种业务各自的输出规格 */
const PROFILES = {
  /** 商品视频：方形，详情页与图片混播时尺寸一致（方案 §一.3） */
  goods: { width: 720, height: 720, maxRate: '1400k', bufSize: '2800k' },
  /** 故事视频：竖版 9:16，小程序全屏沉浸播放 */
  story: { width: 720, height: 1280, maxRate: '1600k', bufSize: '3200k' },
};

/** 执行 ffmpeg/ffprobe（统一走 processRunner：超时杀进程树、保留 err.code） */
function run(file, args, timeoutMs) {
  return ffmpeg.run(file, args, timeoutMs);
}

/**
 * 读取视频元信息。
 * @returns {Promise<{duration:number,width:number,height:number,hasAudio:boolean}>}
 */
async function probe(file) {
  const result = await run(ffmpeg.FFPROBE, [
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

/**
 * 转码 + 抽封面。
 *
 * @param {object} opts
 * @param {'goods'|'story'} opts.kind 选择 PROFILES 里的画幅预设
 * @param {string} opts.source 输入文件
 * @param {string} opts.output 输出文件
 * @param {string} opts.poster 封面输出
 * @param {number} [opts.offsetSec] 抽帧时间点（故事视频用时长 10%，最少 0.2s）
 * @param {boolean} [opts.hasAudio] 源有无音轨（无则补静音轨，避免部分播放器异常）
 * @param {number} [opts.transcodeTimeoutMs]
 * @param {number} [opts.posterTimeoutMs]
 */
async function transcode(opts) {
  const profile = PROFILES[opts.kind];
  if (!profile) throw new Error('未知的转码预设：' + opts.kind);

  fs.mkdirSync(path.dirname(opts.output), { recursive: true });

  // 等比缩放后补黑边，保证同一业务下所有视频尺寸一致
  const filter = 'scale=' + profile.width + ':' + profile.height +
    ':force_original_aspect_ratio=decrease,' +
    'pad=' + profile.width + ':' + profile.height + ':(ow-iw)/2:(oh-ih)/2:black,setsar=1';

  const args = ['-y', '-i', opts.source];
  if (!opts.hasAudio) {
    args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
  }
  args.push(
    '-vf', filter,
    '-map', '0:v:0',
    '-map', opts.hasAudio ? '0:a:0?' : '1:a:0',
    '-c:v', 'libx264',
    '-profile:v', 'main',
    '-pix_fmt', 'yuv420p',
    '-preset', 'veryfast',
    '-crf', '23',
    '-maxrate', profile.maxRate,
    '-bufsize', profile.bufSize,
    '-r', '30',
    '-c:a', 'aac',
    '-b:a', '128k',
    '-ac', '2',
    '-movflags', '+faststart',
  );
  if (!opts.hasAudio) args.push('-shortest');
  args.push(opts.output);
  await run(ffmpeg.FFMPEG, args, opts.transcodeTimeoutMs);

  // 封面：默认取时长 10%（最少 0.2s），避免首帧黑屏
  await run(ffmpeg.FFMPEG, [
    '-y', '-ss', String(Math.max(0.2, opts.offsetSec || 0)),
    '-i', opts.output,
    '-frames:v', '1',
    '-vf', 'scale=' + profile.width + ':' + profile.height,
    '-q:v', '2',
    opts.poster,
  ], opts.posterTimeoutMs || 60000);
}

module.exports = {
  PROFILES: PROFILES,
  run: run,
  probe: probe,
  transcode: transcode,
  FFMPEG: ffmpeg.FFMPEG,
  FFPROBE: ffmpeg.FFPROBE,
};

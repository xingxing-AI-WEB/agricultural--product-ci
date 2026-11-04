/**
 * 故事视频素材落库（一条命令：收件目录 → 上传目录 → 挂到农户）
 *
 * 为什么单独有这个脚本：
 *   2026-11-04 复查发现，唯一有真实故事视频的 4 位农户（15–18）连同 v1–v4 的 mp4
 *   一起从工作区消失了，故事流只剩 1 个演示片被 7 条故事共用。
 *   restore_video_farmers.js 只负责把农户补回库、videoUrl 指向它记忆里的旧文件名，
 *   素材换成新拷来的文件后，那个 URL 是 404 的 —— 视频照样播不出来。
 *   所以「拷文件 + 挂库」必须是一件事，否则很容易只做了一半还以为好了。
 *
 * 收件目录约定（文件名固定，顺序对应 4 位农户）：
 *   server/data/inbox/story-videos/v1.mp4 → 15 土家秀妈小灶
 *   server/data/inbox/story-videos/v2.mp4 → 16 单手强哥农家院
 *   server/data/inbox/story-videos/v3.mp4 → 17 阿远花生铺
 *   server/data/inbox/story-videos/v4.mp4 → 18 无腿小军家庭农场
 *
 * 做什么：
 *   1. 校验 4 个 mp4 是否齐备（缺哪个直接点名，不半途而废）
 *   2. 复制到 data/uploads/stories/，并读取 mvhd 里的真实时长
 *   3. 补齐 4 位农户 / 门店 / 商品 / SKU，videoUrl 指向新文件
 *
 * 用法：
 *   node tools/restore_story_videos.js              # 预演：只报告会做什么
 *   node tools/restore_story_videos.js --apply      # 真复制 + 写库
 *
 * JSON 驱动是进程内镜像：写库前先停后端，写完再起，否则会被快照覆盖。
 */

const fs = require('fs');
const path = require('path');
const store = require('../src/store');
const seed = require('../src/seed');
const { VIDEOS, restoreFarmersInScope } = require('./restore_video_farmers');

const APPLY = process.argv.indexOf('--apply') > -1;

const INBOX = path.join(__dirname, '..', 'data', 'inbox', 'story-videos');
const DEST = path.join(__dirname, '..', 'data', 'uploads', 'stories');
const URL_PREFIX = '/uploads/stories/';

/** 收件文件名 → farmerId */
const MAP = [
  { file: 'v1.mp4', farmerId: 15 },
  { file: 'v2.mp4', farmerId: 16 },
  { file: 'v3.mp4', farmerId: 17 },
  { file: 'v4.mp4', farmerId: 18 },
];

/**
 * 从 mp4 的 mvhd box 里读时长（秒）。
 * 不用 ffprobe：机器上没装，为了取个时长去装一套 ffmpeg 不划算；
 * mvhd 是 ISO BMFF 里固定位置的元数据，读 4 个字段就够。
 */
function probeMp4Duration(file) {
  try {
    const buf = fs.readFileSync(file);
    const idx = buf.indexOf(Buffer.from('mvhd'));
    if (idx < 0) return 0;
    const version = buf[idx + 4];
    let timescale;
    let duration;
    if (version === 1) {
      timescale = buf.readUInt32BE(idx + 4 + 4 + 16);
      duration = Number(buf.readBigUInt64BE(idx + 4 + 4 + 20));
    } else {
      timescale = buf.readUInt32BE(idx + 4 + 4 + 8);
      duration = buf.readUInt32BE(idx + 4 + 4 + 12);
    }
    if (!timescale) return 0;
    return Math.round(duration / timescale);
  } catch (e) {
    return 0;
  }
}

async function main() {
  console.log('');
  console.log('故事视频素材落库' + (APPLY ? '（写入模式）' : '（预演）'));
  console.log('  收件目录：' + INBOX);

  if (!fs.existsSync(INBOX)) {
    fs.mkdirSync(INBOX, { recursive: true });
    console.log('  ⚠️ 收件目录原本不存在，已创建。请把 4 个 mp4 按 v1–v4 命名放进去后重跑。');
    return;
  }

  const missing = [];
  const files = MAP.map(function (m) {
    const src = path.join(INBOX, m.file);
    const v = VIDEOS[m.farmerId];
    const ok = fs.existsSync(src);
    const sec = ok ? probeMp4Duration(src) || v.sec : v.sec;
    if (!ok) missing.push(m.file);
    return {
      file: m.file,
      farmerId: m.farmerId,
      name: v.title,
      src: src,
      url: URL_PREFIX + m.file,
      sec: sec,
      sizeMB: ok ? (fs.statSync(src).size / 1024 / 1024).toFixed(1) : '0',
      ok: ok,
    };
  });

  files.forEach(function (f) {
    console.log('  ' + (f.ok ? '✅' : '❌') + ' ' + f.file.padEnd(8) +
      ' → #' + f.farmerId + ' ' + f.name.padEnd(18) +
      (f.ok ? ' ' + f.sizeMB + 'MB / ' + f.sec + 's' : '  （缺文件）'));
  });

  if (missing.length) {
    console.log('');
    console.log('  ❌ 还缺 ' + missing.length + ' 个文件：' + missing.join('、'));
    console.log('     命名对应关系：v1=土家秀妈小灶 / v2=单手强哥农家院 / v3=阿远花生铺 / v4=无腿小军家庭农场');
    console.log('     放好后再跑一次本脚本即可（幂等，已存在的不重复处理）。');
    process.exit(1);
  }

  if (!APPLY) {
    console.log('');
    console.log('  预演：将复制到 ' + DEST + '，并把 4 条故事挂上视频。加 --apply 执行。');
    return;
  }

  fs.mkdirSync(DEST, { recursive: true });
  const urlMap = {};
  files.forEach(function (f) {
    const dest = path.join(DEST, f.file);
    const same = fs.existsSync(dest) && fs.statSync(dest).size === fs.statSync(f.src).size;
    if (!same) fs.copyFileSync(f.src, dest);
    urlMap[f.farmerId] = { url: f.url, sec: f.sec };
    console.log('  ' + (same ? '↺ 已存在，跳过' : '→ 已复制') + ' ' + dest);
  });

  await store.init();
  const built = seed.buildSeed();
  const summary = await store.runInScope(function (d) {
    return restoreFarmersInScope(d, built, urlMap);
  });

  console.log('');
  console.log('  新增：农户 ' + summary.added.farmers + ' / 门店 ' + summary.added.shops +
    ' / 商品 ' + summary.added.goods + ' / SKU ' + summary.added.skus);
  summary.videos.forEach(function (v) {
    console.log('  #' + v.farmerId + ' ' + v.name + ' → ' + v.videoUrl + '（' + v.sec + 's）');
  });
  console.log('  ✅ 完成。重启后端后访问 GET /api/mp/story/feed，应有 4 条带 videoUrl 的故事。');
  await store.close();
}

main().catch(function (e) {
  console.error('[FAIL] ' + e.message);
  if (process.env.VERBOSE) console.error(e.stack);
  process.exitCode = 1;
});

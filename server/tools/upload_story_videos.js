/**
 * 批次 G：故事视频运营端上传链路自测
 *
 * 模拟运营在「农户详情 → 故事视频」里的真实操作：
 *   1. 登录运营端（superadmin / 123456，取 Bearer token）
 *   2. POST /api/admin/upload/video   raw 二进制直传 mp4 → /uploads/xxx.mp4
 *   3. POST /api/admin/farmer/video   把视频挂到对应农户（含时长）
 * 之后 GET /api/mp/story/feed 的对应故事就会带 videoUrl，
 * 小程序端 config.STORY_VIDEO.enabled=true 时直接播放。
 *
 * 用法：
 *   node tools/upload_story_videos.js <视频目录>
 * 目录下按 v1–v4.mp4 对应 farmerId 15–18：
 *   v1 = 土家秀妈小灶(15) / v2 = 单手强哥农家院(16)
 *   v3 = 阿远花生铺(17)   / v4 = 无腿小军家庭农场(18)
 *
 * 前置：先跑 node tools/seed_story_farmers.js --apply，再启动后端
 *   （DB_DRIVER=json node src/app.js，默认 8080）。
 */

const fs = require('fs');
const path = require('path');
const http = require('http');

const BASE = 'http://127.0.0.1:' + (parseInt(process.env.PORT, 10) || 8080);

/** 视频文件 → 农户；durationSec 有 ffprobe 时动态取，取不到用这份实测值兜底 */
const VIDEOS = [
  { file: 'v1.mp4', farmerId: 15, durationSec: 249 },
  { file: 'v2.mp4', farmerId: 16, durationSec: 62 },
  { file: 'v3.mp4', farmerId: 17, durationSec: 15 },
  { file: 'v4.mp4', farmerId: 18, durationSec: 59 },
];

function request(method, urlPath, headers, body) {
  return new Promise(function (resolve, reject) {
    const u = new URL(BASE + urlPath);
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: method,
      headers: headers,
    }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (e) {
          reject(new Error('响应不是合法 JSON：HTTP ' + res.statusCode));
        }
      });
    });
    req.on('error', reject);
    if (body) req.end(body); else req.end();
  });
}

function durationOf(file, fallback) {
  try {
    const { execFileSync } = require('child_process');
    const out = execFileSync('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1', file,
    ], { timeout: 10000 }).toString('utf8').trim();
    const n = Math.round(parseFloat(out));
    if (n > 0) return n;
  } catch (e) { /* 没有 ffprobe 就用实测兜底值 */ }
  return fallback;
}

async function main() {
  const dir = process.argv[2];
  if (!dir || !fs.existsSync(dir)) {
    console.error('用法：node tools/upload_story_videos.js <视频目录（含 v1–v4.mp4）>');
    process.exit(1);
  }

  // 1. 登录运营端（operator 无 MFA，superadmin 需要 TOTP 动态码）
  const login = await request('POST', '/api/admin/auth/login', {
    'Content-Type': 'application/json',
  }, Buffer.from(JSON.stringify({ account: 'operator', password: '123456' })));
  if (login.code !== 0 || !login.data || !login.data.token) {
    console.error('[FAIL] 运营端登录失败：' + login.message);
    process.exit(1);
  }
  const token = login.data.token;
  console.log('✅ 运营端登录成功（operator）');

  let uploaded = 0;
  for (const v of VIDEOS) {
    const file = path.join(dir, v.file);
    if (!fs.existsSync(file)) {
      console.warn('⚠ 跳过 ' + v.file + '（文件不存在）');
      continue;
    }
    const buf = fs.readFileSync(file);
    const dur = durationOf(file, v.durationSec);

    // 2. raw 直传
    const up = await request('POST',
      '/api/admin/upload/video?name=' + encodeURIComponent(v.file),
      {
        'Content-Type': 'application/octet-stream',
        'Content-Length': buf.length,
        'Authorization': 'Bearer ' + token,
      }, buf);
    if (up.code !== 0 || !up.data || !up.data.url) {
      console.error('[FAIL] ' + v.file + ' 上传失败：' + up.message);
      process.exit(1);
    }

    // 3. 挂到农户
    const save = await request('POST', '/api/admin/farmer/video', {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + token,
    }, Buffer.from(JSON.stringify({
      farmerId: v.farmerId,
      videoUrl: up.data.url,
      videoPoster: '',
      videoDurationSec: dur,
    })));
    if (save.code !== 0) {
      console.error('[FAIL] farmerId=' + v.farmerId + ' 挂载失败：' + save.message);
      process.exit(1);
    }
    uploaded++;
    console.log('✅ v' + (VIDEOS.indexOf(v) + 1) + ' → farmerId ' + v.farmerId + ' · ' + up.data.url
      + '（' + (buf.length / 1024 / 1024).toFixed(1) + 'MB / ' + dur + 's）');
  }

  // 4. 验证 feed
  const feed = await request('GET', '/api/mp/story/feed', {});
  if (feed.code !== 0) {
    console.error('[FAIL] 故事流拉取失败：' + feed.message);
    process.exit(1);
  }
  const withVideo = (feed.data.list || []).filter(function (c) {
    return c.cardType === 'story' && c.videoUrl;
  });
  console.log('');
  console.log('✅ 已上传挂载 ' + uploaded + ' 条；故事流当前带视频的故事 ' + withVideo.length + ' 条：');
  withVideo.forEach(function (c) {
    console.log('   · #' + c.farmerId + ' ' + c.name + ' → ' + c.videoUrl + '（' + c.videoDurationSec + 's）');
  });
  if (uploaded === 4 && withVideo.length < 4) {
    console.error('[FAIL] 预期 4 条带视频，实际 ' + withVideo.length + ' 条，请检查 feed 过滤（goodsCount>0 / certStatus）');
    process.exit(1);
  }
}

main().catch(function (e) {
  console.error('[FAIL] ' + (e && e.message));
  process.exit(1);
});

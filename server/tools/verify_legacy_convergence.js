/**
 * 待办 ② 验证：旧链路（/admin/upload/video + /admin/farmer/video）收敛到 story_videos
 *
 * 要证明：
 *   ① 旧接口调用后，story_videos 里出现对应记录（不再是「只有 farmers 有」）；
 *   ② 重复调用同一 videoUrl 幂等（复用同一条，不重复建）；
 *   ③ 新记录状态是 published、enabled=true（老链路语义「配好即上线」）；
 *   ④ sys 里不再存在「farmers.video_url 非空但 story_videos 无对应记录」的孤儿。
 *
 * 用法：node tools/verify_legacy_convergence.js
 * 前置：NODE_ENV=test 启动，PATH 有 ffmpeg
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');

const BASE = 'http://127.0.0.1:' + (Number(process.env.PORT) || 8080);

let pass = 0, fail = 0;
function check(ok, label, detail) {
  if (ok) { pass++; console.log('  [PASS] ' + label); }
  else { fail++; console.log('  [FAIL] ' + label + (detail ? ' → ' + detail : '')); }
}

function req(method, urlPath, headers, body) {
  return new Promise(function (resolve, reject) {
    const u = new URL(BASE + urlPath);
    const r = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: method, headers: headers,
    }, function (rs) {
      const c = [];
      rs.on('data', function (d) { c.push(d); });
      rs.on('end', function () {
        try { resolve(JSON.parse(Buffer.concat(c))); }
        catch (e) { resolve({ raw: Buffer.concat(c).toString().slice(0, 400) }); }
      });
    });
    r.on('error', reject);
    if (body) r.end(body); else r.end();
  });
}

async function main() {
  const login = await req('POST', '/api/admin/auth/login',
    { 'Content-Type': 'application/json' },
    Buffer.from(JSON.stringify({ account: 'operator', password: '123456' })));
  if (!login.data || !login.data.token) { console.error('登录失败'); process.exit(1); }
  const token = login.data.token;
  const auth = { 'Authorization': 'Bearer ' + token };

  // 造一个小视频
  const tiny = path.join(os.tmpdir(), 'xz-legacy.mp4');
  if (!fs.existsSync(tiny)) {
    cp.execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=1:size=320x240:rate=10',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', tiny], { timeout: 120000 });
  }
  const buf = fs.readFileSync(tiny);

  console.log('① 旧链路上传 + 挂载');
  const up = await req('POST', '/api/admin/upload/video?name=legacy.mp4',
    Object.assign({ 'Content-Type': 'application/octet-stream', 'Content-Length': String(buf.length) }, auth), buf);
  check(up.code === 0, '旧上传接口可用', JSON.stringify(up).slice(0, 160));
  const url = up.data && up.data.url;

  const farmerId = 1;
  const save1 = await req('POST', '/api/admin/farmer/video',
    Object.assign({ 'Content-Type': 'application/json' }, auth),
    Buffer.from(JSON.stringify({ farmerId: farmerId, videoUrl: url, videoPoster: '', videoDurationSec: 1 })));
  check(save1.code === 0, '旧挂载接口可用', JSON.stringify(save1).slice(0, 200));
  const storyVideoId = save1.data && save1.data.storyVideoId;
  check(!!storyVideoId, '旧挂载会同步创建 story_videos 记录（返回 storyVideoId）', String(storyVideoId));

  console.log('② 幂等：重复挂载同一 URL 不应重复建档');
  const save2 = await req('POST', '/api/admin/farmer/video',
    Object.assign({ 'Content-Type': 'application/json' }, auth),
    Buffer.from(JSON.stringify({ farmerId: farmerId, videoUrl: url, videoPoster: '', videoDurationSec: 1 })));
  check(save2.code === 0, '重复挂载成功');
  check(save2.data && save2.data.storyVideoId === storyVideoId,
    '复用了同一条 story_videos（幂等）', 'id=' + (save2.data && save2.data.storyVideoId));

  console.log('③ 状态与可见性');
  const detail = await req('GET', '/api/admin/story-videos/detail?storyVideoId=' + storyVideoId, auth);
  check(detail.code === 0, '短视频详情可查');
  const row = detail.data || {};
  check(row.status === 'published', '状态为 published', row.status);
  check(row.enabled === true, 'enabled=true', String(row.enabled));
  check(row.statusText === '已发布', '文案为「已发布」', row.statusText);
  check(String(row.errorMessage || '').indexOf('未转码') > -1, '标注了「未转码」来源', row.errorMessage);

  console.log('④ 孤儿检查：farmers.video_url 非空必须有对应 story_videos');
  const all = await req('GET', '/api/admin/story-videos/list?status=all&pageNum=1&pageSize=200', auth);
  const stories = (all.data && all.data.list) || [];
  const storyUrls = new Set(stories.map(function (s) { return s.videoUrl; }).filter(Boolean));
  const farmers = await req('GET', '/api/admin/farmer/list?pageNum=1&pageSize=200', auth);
  const farmersWithVideo = ((farmers.data && farmers.data.list) || [])
    .filter(function (f) { return f.videoUrl; });
  // 只有 farmerId 匹配且 url 在 story_videos 里才算收敛
  const orphans = farmersWithVideo.filter(function (f) {
    return !stories.some(function (s) {
      return Number(s.farmerId) === Number(f.id) && s.videoUrl === f.videoUrl;
    });
  });
  check(orphans.length === 0, '无「只有 farmers 有视频」的孤儿记录',
    orphans.length ? orphans.map(function (f) { return f.id + ':' + f.videoUrl; }).join(', ') : '');
  void storyUrls;

  console.log('');
  console.log('========================================================');
  if (fail === 0) console.log('全部通过 ✅  共 ' + pass + ' 项');
  else console.log('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项');
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(function (e) { console.error('ERR', e && e.stack); process.exit(1); });

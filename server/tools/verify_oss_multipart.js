/**
 * P2 验证：OSS 分片签名正确性 + 秒传去重链路（本地模式可完整验证）
 *
 * 为什么这么验：
 *   本地没有 OSS 凭证（ALIYUN_OSS_* 未配置），无法对真实 OSS 做端到端。
 *   但 P2 的两块关键逻辑可以离线验证：
 *     ① 分片上传的 CanonicalizedResource 构造是否把子资源拼对了
 *        （拼错 → OSS 必然 403 SignatureDoesNotMatch，这是最容易写错的地方）
 *     ② 秒传：相同 checksum 第二次上传应直接复用，不再转码
 *
 * 用法：node tools/verify_oss_multipart.js
 * 前置：后端已启动（NODE_ENV=test）
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const crypto = require('crypto');

const BASE = 'http://127.0.0.1:' + (Number(process.env.PORT) || 8080);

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

let pass = 0;
let fail = 0;
function check(ok, label, detail) {
  if (ok) { pass++; console.log('  [PASS] ' + label); }
  else { fail++; console.log('  [FAIL] ' + label + (detail ? ' → ' + detail : '')); }
}

/* ---------- ① 签名资源串单元验证（纯函数，不依赖 OSS） ---------- */
function verifySignatureResource() {
  console.log('① 分片签名的 CanonicalizedResource 构造');
  const m = require('../src/ossMultipart');

  // 子资源必须按字典序、并且空值写成裸 key
  const r1 = m.canonicalResourceWithSub('goods-videos/1/source.mp4', { uploads: '' });
  check(/\/goods-videos\/1\/source\.mp4\?uploads$/.test(r1), 'uploads 子资源拼成 ?uploads', r1);

  const r2 = m.canonicalResourceWithSub('a/b.mp4', { partNumber: '2', uploadId: 'XYZ' });
  check(/partNumber=2&uploadId=XYZ$/.test(r2), 'partNumber + uploadId 按字典序拼接', r2);

  const r3 = m.canonicalResourceWithSub('a/b.mp4', null);
  check(r3.indexOf('?') === -1, '无子资源时不带问号', r3);

  // 字典序：partNumber < uploadId（p < u）
  const r4 = m.canonicalResourceWithSub('k', { uploadId: 'U', partNumber: '1' });
  check(r4.indexOf('partNumber=1&uploadId=U') > -1, '逆序输入也按字典序输出', r4);
}

/* ---------- ② 分片大小常量合理性 ---------- */
function verifyPartSize() {
  console.log('② 分片参数');
  const m = require('../src/ossMultipart');
  check(m.PART_SIZE >= 100 * 1024, '分片大小 ≥ OSS 最小 100KB', String(m.PART_SIZE));
  check(m.PART_SIZE <= 5 * 1024 * 1024 * 1024, '分片大小 ≤ OSS 最大 5GB', String(m.PART_SIZE));

  // 96MB 文件应切成 ≤ 20 片（5MB/片），证明片数可控
  const parts = Math.ceil((96 * 1024 * 1024) / m.PART_SIZE);
  check(parts <= 20, '96MB 文件片数 ≤ 20', parts + ' 片');
}

/* ---------- ③ 秒传：相同 checksum 第二次应复用 ---------- */
async function verifyDedup() {
  console.log('③ 秒传去重（同 checksum 第二次上传复用）');

  const login = await req('POST', '/api/admin/auth/login',
    { 'Content-Type': 'application/json' },
    Buffer.from(JSON.stringify({ account: 'operator', password: '123456' })));
  if (!login.data || !login.data.token) { check(false, '登录运营端', JSON.stringify(login).slice(0, 120)); return; }
  const token = login.data.token;

  // 造一个稳定内容的小视频（内容固定 → sha256 固定）
  const tiny = path.join(os.tmpdir(), 'xz-dedup.mp4');
  if (!fs.existsSync(tiny)) {
    cp.execFileSync('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=1:size=320x240:rate=10',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', tiny,
    ], { timeout: 120000 });
  }
  const buf = fs.readFileSync(tiny);
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  console.log('  测试文件 sha256 =', sha.slice(0, 16) + '…', ' bytes =', buf.length);

  // 第一次上传（流式路径，服务端会算 sha256 并落库）
  const up1 = await req('POST', '/api/admin/upload/goods-video?name=dedup1.mp4',
    {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(buf.length),
      'Authorization': 'Bearer ' + token,
    }, buf);
  check(up1.code === 0, '第一次上传成功', JSON.stringify(up1).slice(0, 160));
  const id1 = up1.data && up1.data.id;

  // 等它转码完（ready 才允许秒传命中）
  let row1 = null;
  for (let i = 0; i < 40; i++) {
    const s = await req('GET', '/api/admin/goods/media-status?ids=' + id1, { 'Authorization': 'Bearer ' + token });
    row1 = (s.data || [])[0];
    if (row1 && (row1.status === 'ready' || row1.status === 'failed')) break;
    await new Promise(function (r) { setTimeout(r, 500); });
  }
  check(!!row1 && row1.status === 'ready', '第一次上传转码完成', row1 && row1.status);

  // 申请直传凭证时带相同 checksum → 应命中秒传
  const ticket = await req('POST', '/api/admin/goods-video/upload-ticket',
    { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
    Buffer.from(JSON.stringify({ checksum: sha, name: 'dedup2.mp4', size: buf.length })));
  check(ticket.code === 0, '申请凭证接口可用', JSON.stringify(ticket).slice(0, 160));
  check(!!ticket.data && ticket.data.reused === true, '相同 checksum 命中秒传（reused=true）',
    JSON.stringify(ticket.data || {}).slice(0, 200));
  if (ticket.data && ticket.data.reused) {
    check(ticket.data.mediaId !== id1, '秒传创建了新草稿行（不复用旧行）', String(ticket.data.mediaId));
    check(ticket.data.status === 'ready', '秒传行直接是 ready（无需再转码）', ticket.data.status);
  }

  // 不同 checksum → 不应命中秒传
  const ticket2 = await req('POST', '/api/admin/goods-video/upload-ticket',
    { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
    Buffer.from(JSON.stringify({ checksum: 'deadbeef' + sha.slice(8), name: 'other.mp4', size: 1234 })));
  check(ticket2.code === 0 && ticket2.data && ticket2.data.reused === false,
    '不同 checksum 不命中秒传', JSON.stringify(ticket2.data || {}).slice(0, 160));

  // 直传完成回执：key 必须锁定在本行目录（越权 key 要被拒）
  const badKey = await req('POST', '/api/admin/goods-video/upload-complete',
    { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
    Buffer.from(JSON.stringify({ mediaId: ticket2.data.mediaId, key: 'goods-videos/999/source.mp4' })));
  check(badKey.code !== 0, '越权对象 key 被拒绝', 'code=' + badKey.code + ' ' + badKey.message);
}

async function main() {
  verifySignatureResource();
  verifyPartSize();
  await verifyDedup();

  console.log('');
  console.log('========================================================');
  if (fail === 0) console.log('全部通过 ✅  共 ' + pass + ' 项');
  else console.log('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项');
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(function (e) { console.error('ERR', e && e.stack); process.exit(1); });

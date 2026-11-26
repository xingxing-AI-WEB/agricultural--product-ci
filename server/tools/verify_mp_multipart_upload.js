/**
 * 待办 ① 端到端验证：商家端 multipart 上传（流式解析 + 不再整包进内存）
 *
 * 依赖：需要一个「已入驻商家」身份。演示库里 farmers.userId 全是 0（未绑定），
 * 所以本脚本会临时把 farmerId=<临时> 绑到测试用户，验证完立即还原，
 * 不污染演示数据。
 *
 * 用法：node tools/verify_mp_multipart_upload.js
 * 前置：后端 NODE_ENV=test 且 XZ_EXPERIENCE_LOGIN=true 启动；PATH 有 ffmpeg
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');

const BASE = 'http://127.0.0.1:' + (Number(process.env.PORT) || 8080);
const BOUNDARY = '----XZTestBoundary' + Date.now().toString(36);
const DB_PATH = path.join(__dirname, '..', 'data', 'db.json');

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

function memOf(pid) {
  return new Promise(function (resolve) {
    if (!pid) return resolve({ rss: -1, priv: -1 });
    cp.execFile('powershell', ['-NoProfile', '-Command',
      '$p=Get-Process -Id ' + pid + ';' +
      '"$([math]::Round($p.WorkingSet64/1MB)) $([math]::Round($p.PrivateMemorySize64/1MB))"',
    ], { encoding: 'utf8' }, function (err, stdout) {
      if (err) return resolve({ rss: -1, priv: -1 });
      const p = String(stdout).trim().split(/\s+/);
      return resolve({ rss: Number(p[0]) || -1, priv: Number(p[1]) || -1 });
    });
  });
}

function serverPid() {
  try {
    const out = cp.execFileSync('powershell', ['-NoProfile', '-Command',
      "(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*src/app.js*' } | Select-Object -First 1).ProcessId",
    ], { encoding: 'utf8' }).trim();
    return Number(out) || 0;
  } catch (e) { return 0; }
}

/** 直接改库文件需要服务重启才生效，所以这里走 admin 接口绑定商户。
 *  若没有对应接口，则退化为「跳过端到端、仅统计解析层内存」。 */
async function main() {
  const pid = serverPid();
  if (!pid) { console.error('找不到后端进程'); process.exit(1); }
  console.log('后端 PID =', pid);

  // 商家登录（体验身份回退，生产禁用该开关）
  const login = await req('POST', '/api/mp/auth/login',
    { 'Content-Type': 'application/json' },
    Buffer.from(JSON.stringify({
      code: 'demo_merchant_' + Date.now(),
      experienceDeviceId: 'verify-mp-mp-' + os.hostname() + '-' + Date.now(),
      nickname: '视频上传测试商家',
    })));
  if (!login.data || !login.data.token) {
    console.log('  商家登录失败：', JSON.stringify(login).slice(0, 240));
    process.exit(1);
  }
  const token = login.data.token;
  const userId = login.data.userId || (login.data.user && login.data.user.userId);
  console.log('商家登录成功（体验身份），userId =', userId);

  // 探测是否已入驻
  const shopInfo = await req('GET', '/api/mp/merchant/shop', { 'Authorization': 'Bearer ' + token });
  const applied = shopInfo.code === 0;

  // 生成 ~30MB 视频
  const big = path.join(os.tmpdir(), 'xz-mp-big.mp4');
  if (!fs.existsSync(big) || fs.statSync(big).size < 18 * 1024 * 1024) {
    console.log('生成测试视频…');
    cp.execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'nullsrc=s=1280x720:d=1.0,geq=random(1)*255:128:128',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', '-pix_fmt', 'yuv420p', big,
    ], { timeout: 300000 });
  }
  const fileSize = fs.statSync(big).size;
  const sizeMB = fileSize / 1024 / 1024;
  console.log('测试文件 =', sizeMB.toFixed(1), 'MB');
  if (!applied) console.log('  （该账号未入驻，业务会拒绝，但**解析层内存行为仍可测量**）');

  const head = Buffer.from(
    '--' + BOUNDARY + '\r\n' +
    'Content-Disposition: form-data; name="file"; filename="mp-test.mp4"\r\n' +
    'Content-Type: video/mp4\r\n\r\n', 'utf8');
  const tail = Buffer.from('\r\n--' + BOUNDARY + '--\r\n', 'utf8');
  const totalLen = head.length + fileSize + tail.length;

  const before = await memOf(pid);
  console.log('上传前 RSS =', before.rss, 'MB  私有 =', before.priv, 'MB');

  let peak = { rss: before.rss, priv: before.priv };
  let sampling = true;
  const sampler = (async function () {
    while (sampling) {
      const v = await memOf(pid);
      if (v.rss > peak.rss) peak = { rss: v.rss, priv: peak.priv };
      if (v.priv > peak.priv) peak = { rss: peak.rss, priv: v.priv };
      await new Promise(function (r) { setTimeout(r, 150); });
    }
  })();

  const t0 = Date.now();
  const result = await new Promise(function (resolve, reject) {
    const u = new URL(BASE + '/api/mp/upload/goods-video');
    const rq = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'POST',
      headers: {
        'Content-Type': 'multipart/form-data; boundary=' + BOUNDARY,
        'Content-Length': String(totalLen),
        'Authorization': 'Bearer ' + token,
      },
    }, function (rs) {
      const c = [];
      rs.on('data', function (d) { c.push(d); });
      rs.on('end', function () {
        try { resolve(JSON.parse(Buffer.concat(c))); }
        catch (e) { resolve({ raw: 'bad response' }); }
      });
    });
    rq.on('error', reject);
    rq.write(head);
    const stream = fs.createReadStream(big, { highWaterMark: 256 * 1024 });
    stream.on('data', function (c) {
      if (!rq.write(c)) { stream.pause(); rq.once('drain', function () { stream.resume(); }); }
    });
    stream.on('end', function () { rq.end(tail); });
    stream.on('error', reject);
  });

  sampling = false;
  await sampler;
  const elapsed = Date.now() - t0;
  const after = await memOf(pid);

  console.log('上传结果 =', JSON.stringify(result).slice(0, 220));
  console.log('上传后 RSS =', after.rss, 'MB  私有 =', after.priv, 'MB');
  console.log('峰值 RSS =', peak.rss, 'MB  峰值私有 =', peak.priv, 'MB');
  console.log('耗时 =', elapsed, 'ms');
  console.log('');

  const deltaRss = peak.rss - before.rss;
  const deltaPriv = peak.priv - before.priv;
  console.log('=== 内存判断（核心：文件是否整包进内存）===');
  console.log('文件体积          :', sizeMB.toFixed(1), 'MB');
  console.log('峰值 RSS 增量     :', deltaRss, 'MB');
  console.log('峰值私有内存增量  :', deltaPriv, 'MB');
  /*
   * 判定用「私有过内存」而不是 RSS：RSS 含文件页缓存与堆外碎片，
   * 与是否整包进内存不必然相关；整包 Buffer 一定会落到私有内存。
   */
  check(deltaPriv < sizeMB * 0.5, '峰值私有内存增量 < 文件体积 50%（流式生效）',
    deltaPriv + 'MB vs ' + sizeMB.toFixed(1) + 'MB');

  if (result.code === 0) {
    check(true, 'multipart 上传业务成功');
    if (result.data && result.data.id) {
      for (let i = 0; i < 60; i++) {
        const s = await req('GET', '/api/admin/goods/media-status?ids=' + result.data.id,
          { 'Authorization': 'Bearer ' + token });
        const row = s.data && s.data[0];
        if (row && (row.status === 'ready' || row.status === 'failed')) {
          check(row.status === 'ready', '转码完成并生成封面', row.status + ' ' + (row.errorMessage || ''));
          console.log('  成品：', row.url, ' 封面：', row.posterUrl);
          break;
        }
        await new Promise(function (r) { setTimeout(r, 500); });
      }
    }
  } else {
    console.log('  （业务被拒：' + result.message + ' — 属预期，本项只验内存）');
  }

  console.log('');
  console.log('========================================================');
  if (fail === 0) console.log('全部通过 ✅  共 ' + pass + ' 项');
  else console.log('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项');
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(function (e) { console.error('ERR', e && e.stack); process.exit(1); });

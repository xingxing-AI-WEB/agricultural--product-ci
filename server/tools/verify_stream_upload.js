/**
 * P1 验证脚本：确认流式上传时服务端内存不随文件体积线性增长。
 *
 * 用法：node tools/verify_stream_upload.js
 * 前置：后端已启动（NODE_ENV=test），且 PATH 里有 ffmpeg。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');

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
        catch (e) { resolve({ raw: Buffer.concat(c).toString().slice(0, 300) }); }
      });
    });
    r.on('error', reject);
    if (body) r.end(body); else r.end();
  });
}

/** 找到后端 node 进程并读取其 WorkingSet（MB） */
function serverPid() {
  const out = cp.execFileSync('powershell', [
    '-NoProfile', '-Command',
    "(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*src/app.js*' } | Select-Object -First 1).ProcessId",
  ], { encoding: 'utf8' }).trim();
  return Number(out) || 0;
}

/**
 * 读取进程 WorkingSet（MB）。
 *
 * 注意：execFileSync 会阻塞**本进程**事件循环，不能在上传过程中高频调用——
 * 之前每 120ms 同步采样一次，把客户端自己的 socket 卡到超时，误报成服务端断开。
 * 这里改用异步 exec，采样与上传互不阻塞。
 */
function rssMBAsync(pid) {
  return new Promise(function (resolve) {
    if (!pid) return resolve(-1);
    cp.execFile('powershell', [
      '-NoProfile', '-Command',
      '(Get-Process -Id ' + pid + ').WorkingSet64',
    ], { encoding: 'utf8' }, function (err, stdout) {
      if (err) return resolve(-1);
      resolve(Math.round(Number(String(stdout).trim()) / 1024 / 1024));
    });
  });
}

async function main() {
  const pid = serverPid();
  if (!pid) { console.error('找不到后端进程（src/app.js）'); process.exit(1); }
  console.log('后端 PID =', pid);

  const login = await req('POST', '/api/admin/auth/login',
    { 'Content-Type': 'application/json' },
    Buffer.from(JSON.stringify({ account: 'operator', password: '123456' })));
  if (!login.data || !login.data.token) { console.error('登录失败', login); process.exit(1); }
  const token = login.data.token;

  const big = path.join(os.tmpdir(), 'xz-big-p1.mp4');
  const targetMB = Number(process.env.XZ_TEST_FILE_MB) || 45;
  if (!fs.existsSync(big) || fs.statSync(big).size < (targetMB - 5) * 1024 * 1024) {
    console.log('生成约 ' + targetMB + 'MB 测试视频（纯色 + 高码率，保证体积足够）…');
    cp.execFileSync('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=gray:s=1920x1080:d=40:r=30',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', '-pix_fmt', 'yuv420p', big,
    ], { timeout: 300000 });
  }
  const size = fs.statSync(big).size;
  const sizeMB = size / 1024 / 1024;
  console.log('测试文件 =', sizeMB.toFixed(1), 'MB');

  const before = await rssMBAsync(pid);
  console.log('上传前 RSS =', before, 'MB');

  // 上传期间连续采样：只看首尾会漏掉真实峰值。
  // 用异步采样（见 rssMBAsync 注释），避免采样本身阻塞客户端 socket。
  let peak = before;
  let sampling = true;
  const sampler = (async function () {
    while (sampling) {
      const v = await rssMBAsync(pid);
      if (v > peak) peak = v;
      await new Promise(function (r) { setTimeout(r, 150); });
    }
  })();

  const t0 = Date.now();
  const result = await new Promise(function (resolve, reject) {
    const u = new URL(BASE + '/api/admin/upload/goods-video?name=big.mp4');
    const rq = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(size),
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
    fs.createReadStream(big, { highWaterMark: 256 * 1024 }).pipe(rq);
  });
  sampling = false;
  await sampler;

  const after = await rssMBAsync(pid);
  const elapsed = Date.now() - t0;
  console.log('上传结果 =', JSON.stringify(result).slice(0, 200));
  console.log('上传后 RSS =', after, 'MB');
  console.log('上传期间峰值 RSS =', peak, 'MB');
  console.log('耗时 =', elapsed, 'ms');

  const delta = peak - before;
  console.log('');
  console.log('=== 判断 ===');
  console.log('文件体积        :', sizeMB.toFixed(1), 'MB');
  console.log('峰值 RSS 增量   :', delta, 'MB');
  // 流式落盘：内存增量应远小于文件体积（允许 GC 噪音与解析缓冲）
  const ok = result.code === 0 && delta < sizeMB * 0.5;
  console.log(ok
    ? '✅ PASS：峰值内存增量远小于文件体积，流式落盘生效'
    : '❌ FAIL：峰值内存增量接近文件体积，仍可能整包进内存');
  process.exit(ok ? 0 : 1);
}

main().catch(function (e) { console.error('ERR', e && e.message); process.exit(1); });

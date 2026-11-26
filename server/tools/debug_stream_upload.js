/**
 * 流式上传故障定位：直接用最小 HTTP 客户端 + 可调分块，
 * 打印服务端返回与断开时机，判断是「体积上限」「超时」还是「流式实现」。
 *
 * 用法：node tools/debug_stream_upload.js [文件路径]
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
        catch (e) { resolve({ raw: Buffer.concat(c).toString().slice(0, 400) }); }
      });
    });
    r.on('error', reject);
    if (body) r.end(body); else r.end();
  });
}

async function main() {
  const file = process.argv[2] || path.join(os.tmpdir(), 'xz-big-p1.mp4');
  if (!fs.existsSync(file)) { console.error('文件不存在:', file); process.exit(1); }
  const size = fs.statSync(file).size;
  const sizeMB = size / 1024 / 1024;

  const login = await req('POST', '/api/admin/auth/login',
    { 'Content-Type': 'application/json' },
    Buffer.from(JSON.stringify({ account: 'operator', password: '123456' })));
  const token = login.data.token;

  console.log('文件 =', sizeMB.toFixed(1), 'MB   size =', size);

  // 方式 A：Buffer 一次性发送（旧路径形态，仅用于对照）
  const buf = fs.readFileSync(file);
  console.log('已读入 Buffer', (buf.length / 1024 / 1024).toFixed(1), 'MB');

  const t0 = Date.now();
  try {
    const r = await new Promise(function (resolve, reject) {
      const u = new URL(BASE + '/api/admin/upload/goods-video?name=dbg.mp4');
      const rq = http.request({
        hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(buf.length),
          'Authorization': 'Bearer ' + token,
        },
      }, function (rs) {
        const c = [];
        rs.on('data', function (d) { c.push(d); });
        rs.on('end', function () {
          try { resolve(JSON.parse(Buffer.concat(c))); }
          catch (e) { resolve({ raw: Buffer.concat(c).toString().slice(0, 400) }); }
        });
      });
      rq.on('error', reject);
      rq.end(buf);
    });
    console.log('Buffer 方式结果 =', JSON.stringify(r).slice(0, 300), ' 耗时 =', Date.now() - t0, 'ms');
  } catch (e) {
    console.log('Buffer 方式失败 =', e.code || e.message, ' 耗时 =', Date.now() - t0, 'ms');
  }

  // 方式 B：流式 pipe
  const t1 = Date.now();
  try {
    const r = await new Promise(function (resolve, reject) {
      const u = new URL(BASE + '/api/admin/upload/goods-video?name=dbg2.mp4');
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
          catch (e) { resolve({ raw: Buffer.concat(c).toString().slice(0, 400) }); }
        });
      });
      rq.on('error', reject);
      fs.createReadStream(file).pipe(rq);
    });
    console.log('流式方式结果 =', JSON.stringify(r).slice(0, 300), ' 耗时 =', Date.now() - t1, 'ms');
  } catch (e) {
    console.log('流式方式失败 =', e.code || e.message, ' 耗时 =', Date.now() - t1, 'ms');
  }
  process.exit(0);
}

main().catch(function (e) { console.error('ERR', e && e.message); process.exit(1); });

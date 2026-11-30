/**
 * verify_ops_alert.js —— 运维告警链路（.chunks 容量告警 + 钉钉载荷协议）
 *
 * 覆盖（需求12）：
 *   ① /api/health 的 uploadChunks 是否带 ops_monitor 告警所需的 maxBytes（否则告警永不触发）
 *   ② XZ_ALERT_FORMAT=dingtalk 的载荷是否符合钉钉自定义机器人协议（msgtype:markdown + title/text）
 *   ③ 80%/95% 两级阈值是否真的会产生 warning / critical
 *
 * 独立运行：node tools/verify_ops_alert.js
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const APP_PORT = 8794;
const FAKE_HEALTH_PORT = 8795;
const WEBHOOK_PORT = 8796;
const DATA_DIR = path.join(os.tmpdir(), 'xz-verify-ops-' + Date.now());

process.env.PORT = String(APP_PORT);
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = 'json';
process.env.XZ_JWT_SECRET = 'verify-ops-secret';
process.env.XZ_MONITOR_LOG = path.join(DATA_DIR, 'monitor.jsonl');
process.env.XZ_MONITOR_URL = 'http://127.0.0.1:' + FAKE_HEALTH_PORT + '/api/health';
process.env.XZ_ALERT_WEBHOOK = 'http://127.0.0.1:' + WEBHOOK_PORT + '/hook';
process.env.XZ_ALERT_FORMAT = 'dingtalk';

require(path.join(__dirname, '..', 'src', 'app.js'));
const monitor = require(path.join(__dirname, 'ops_monitor.js'));

let passed = 0;
let failed = 0;
function ok(msg) { passed += 1; console.log('  [PASS] ' + msg); }
function bad(msg) { failed += 1; console.log('  [FAIL] ' + msg); }
function step(msg) { console.log('--- ' + msg); }

const captured = [];
let fakeHealth = null;
let hook = null;
let healthBody = {};

function listen(server, port) {
  return new Promise(function (resolve) { server.listen(port, '127.0.0.1', resolve); });
}

(async function run() {
  // 等真实 app 起来
  await new Promise(function (resolve, reject) {
    const deadline = Date.now() + 15000;
    (function poll() {
      fetch('http://127.0.0.1:' + APP_PORT + '/api/health').then(function (r) { return r.json(); }).then(function (j) {
        if (j.code === 0) return resolve(j.data);
        throw new Error('health 异常');
      }).catch(function (e) {
        if (Date.now() > deadline) return reject(new Error('启动超时 ' + e.message));
        setTimeout(poll, 200);
      });
    })();
  }).then(async function (realHealth) {
    step('① 真实 /api/health 的 uploadChunks 字段（ops_monitor 告警依赖 maxBytes）');
    const ch = realHealth.uploadChunks;
    if (ch && typeof ch.totalBytes === 'number') ok('/api/health 已挂 uploadChunks：' + JSON.stringify(ch));
    else bad('/api/health 缺 uploadChunks：' + JSON.stringify(ch));
    if (ch && Number(ch.maxBytes) > 0) {
      ok('uploadChunks 含 maxBytes（ops_monitor 可算百分比）');
    } else {
      bad('uploadChunks 无 maxBytes → ops_monitor.js:183 的 `maxBytes > 0` 恒为假，' +
        '.chunks 容量告警（80%/95%）永远不会触发（health 组装处 app.js 用 uploadChunked.usage()，' +
        '而 usage()/measure() 只返回 sessions/totalBytes/expiredSessions/activeSessions）');
    }
    return realHealth;
  });

  // 桩：假 health（补齐 maxBytes）+ 钉钉 webhook 接收器
  fakeHealth = http.createServer(function (req, res) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 0, data: Object.assign({ status: 'ok', memoryMB: 100, heapUsedMB: 50, wxLogin: 'demo-openid', uptimeSec: 10, capacity: {}, goods: 1, orders: 1 }, healthBody) }));
  });
  hook = http.createServer(function (req, res) {
    let b = '';
    req.on('data', function (c) { b += c; });
    req.on('end', function () {
      try { captured.push(JSON.parse(b)); } catch (e) { captured.push({ __raw: b }); }
      res.writeHead(200); res.end('{"errcode":0}');
    });
  });
  await listen(fakeHealth, FAKE_HEALTH_PORT);
  await listen(hook, WEBHOOK_PORT);

  step('② 钉钉载荷协议（msgtype:markdown + markdown.title/text）');
  captured.length = 0;
  await monitor.sendAlert('测试标题', '测试内容第一行\n第二行', 'critical');
  const p = captured[0];
  if (p && p.msgtype === 'markdown' && p.markdown && typeof p.markdown.title === 'string' && typeof p.markdown.text === 'string' &&
    p.markdown.text.indexOf('### ') === 0 && p.markdown.text.indexOf('测试内容第一行') > -1) {
    ok('钉钉自定义机器人载荷合规：' + JSON.stringify(p).slice(0, 120) + '…');
  } else {
    bad('钉钉载荷不合协议：' + JSON.stringify(p));
  }

  step('③ .chunks 两级阈值（补上 maxBytes 后是否真告警）');
  // 95%：critical
  healthBody = { uploadChunks: { sessions: 3, totalBytes: 950, maxBytes: 1000, expiredSessions: 1, activeSessions: 2 } };
  captured.length = 0;
  const r1 = await monitor.checkOnce();
  const titles1 = (r1.issues || []).map(function (i) { return typeof i === 'string' ? i : i.title; });
  if (titles1.indexOf('分片上传目录快满') > -1 && captured.some(function (c) { return c.msgtype === 'markdown'; })) {
    ok('95% 触发 critical「分片上传目录快满」并推钉钉：' + titles1.join(' / '));
  } else {
    bad('95% 未触发：issues=' + JSON.stringify(titles1) + ' captured=' + captured.length);
  }
  // 80%：warning
  healthBody = { uploadChunks: { sessions: 3, totalBytes: 850, maxBytes: 1000, expiredSessions: 0, activeSessions: 3 } };
  captured.length = 0;
  const r2 = await monitor.checkOnce();
  const titles2 = (r2.issues || []).map(function (i) { return typeof i === 'string' ? i : i.title; });
  if (titles2.indexOf('分片上传目录偏满') > -1) ok('80% 触发 warning「分片上传目录偏满」：' + titles2.join(' / '));
  else bad('80% 未触发：issues=' + JSON.stringify(titles2));

  console.log('========================================================');
  console.log('verify_ops_alert: ' + passed + ' PASS / ' + failed + ' FAIL');
  if (fakeHealth) fakeHealth.close();
  if (hook) hook.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch(function (e) {
  console.error('[FATAL] ' + (e && e.stack || e));
  process.exit(1);
});

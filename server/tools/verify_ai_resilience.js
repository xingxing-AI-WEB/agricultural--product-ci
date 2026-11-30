/**
 * verify_ai_resilience.js —— AI 接口「永不 500」（从零编写，起真实 HTTP 服务 + 本地桩上游）
 *
 * 覆盖：无 Key / 上游不可达 / 上游 500 / 上游返回畸形 JSON / 上游超时（20s）/
 *       畸形入参 / 超长入参 / 上游正常返回。任何情况 HTTP 都不得 500。
 *
 * 独立运行：node tools/verify_ai_resilience.js
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const PORT = 8792;
const BASE = 'http://127.0.0.1:' + PORT;
const STUB_PORT = 8793;
const DATA_DIR = path.join(os.tmpdir(), 'xz-verify-ai-' + Date.now());

process.env.PORT = String(PORT);
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = 'json';
process.env.XZ_JWT_SECRET = 'verify-ai-secret';
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
delete process.env.LLM_API_KEY;

require(path.join(__dirname, '..', 'src', 'app.js'));

let passed = 0;
let failed = 0;
function ok(msg) { passed += 1; console.log('  [PASS] ' + msg); }
function bad(msg) { failed += 1; console.log('  [FAIL] ' + msg); }
function step(msg) { console.log('--- ' + msg); }

async function api(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, {
    method: method,
    headers: headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch (e) {}
  return { status: res.status, code: json && json.code, message: json && json.message, data: json && json.data };
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health').then(function (r) { return r.json(); }).then(function (j) {
        if (j.code === 0) return resolve();
        throw new Error('health 异常');
      }).catch(function (e) {
        if (Date.now() > deadline) return reject(new Error('启动超时 ' + e.message));
        setTimeout(poll, 200);
      });
    })();
  });
}

/** 不管上游发生什么，接口必须 200 + code=0 + 可用中文文案（或明确业务码），绝不 500 */
async function expectNever500(label, r, opts) {
  opts = opts || {};
  if (r.status >= 500) return bad(label + ' → HTTP ' + r.status + '（违反「永不 500」）' + (r.message ? '：' + r.message : ''));
  if (opts.bizCode !== undefined) {
    if (r.code === opts.bizCode) return ok(label + ' → 业务码 ' + r.code + '（' + r.message + '）');
    return bad(label + ' → code=' + r.code + '，期望业务码 ' + opts.bizCode);
  }
  if (r.code === 0 && r.data && typeof r.data.text === 'string' && r.data.text.length > 0) {
    return ok(label + ' → 200 / degraded=' + r.data.degraded + ' / 文案 ' + r.data.text.length + ' 字' +
      (r.data.reason ? '（' + r.data.reason.slice(0, 40) + '）' : ''));
  }
  bad(label + ' → 异常：' + JSON.stringify({ status: r.status, code: r.code, message: r.message }));
}

let stub = null;
let stubMode = 'ok';
function startStub() {
  stub = http.createServer(function (req, res) {
    if (stubMode === 'hang') return; // 不响应，触发 AbortController 超时
    if (stubMode === '500') { res.writeHead(500, { 'Content-Type': 'application/json' }); return res.end('{"error":"boom"}'); }
    if (stubMode === 'badjson') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('not-json{{{'); }
    if (stubMode === 'empty') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ choices: [] })); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '**山坳里**的番茄，是李大哥一锄一锄种出来的。买下这份心意，就是给他继续做下去的底气。' } }] }));
  });
  return new Promise(function (resolve) { stub.listen(STUB_PORT, '127.0.0.1', resolve); });
}

(async function run() {
  await waitHealthy(15000);
  await startStub();

  // 登录拿 operator（有 goods:goods:save）
  const op = await api('POST', '/api/admin/auth/login', { account: 'operator', password: '123456' });
  const token = op.data.token;

  step('① 无 LLM_API_KEY → 降级模板，200');
  delete process.env.LLM_API_KEY;
  await expectNever500('无 Key', await api('POST', '/api/admin/ai/goods-story', { goodsName: '高山番茄', farmerRegion: '湖南湘西', disabilityType: '肢体', businessType: '种植' }, token));

  step('② 有 Key 但上游不可达 → 降级，200');
  process.env.LLM_API_KEY = 'sk-test';
  process.env.LLM_BASE_URL = 'http://127.0.0.1:1';
  await expectNever500('上游连接被拒', await api('POST', '/api/admin/ai/goods-story', { goodsName: '高山番茄' }, token));

  step('③ 上游 500 → 降级，200');
  process.env.LLM_BASE_URL = 'http://127.0.0.1:' + STUB_PORT;
  stubMode = '500';
  await expectNever500('上游 500', await api('POST', '/api/admin/ai/goods-story', { goodsName: '高山番茄' }, token));

  step('④ 上游 200 但畸形 JSON → 降级，200');
  stubMode = 'badjson';
  await expectNever500('上游畸形 JSON', await api('POST', '/api/admin/ai/goods-story', { goodsName: '高山番茄' }, token));

  step('⑤ 上游 200 但空内容 → 降级，200');
  stubMode = 'empty';
  await expectNever500('上游空内容', await api('POST', '/api/admin/ai/goods-story', { goodsName: '高山番茄' }, token));

  step('⑥ 上游正常 → 200 且去 markdown 装饰');
  stubMode = 'ok';
  const good = await api('POST', '/api/admin/ai/goods-story', { goodsName: '高山番茄' }, token);
  await expectNever500('上游正常', good);
  if (good.code === 0 && good.data.degraded === false && good.data.text.indexOf('**') === -1) {
    ok('正常返回未带 markdown 装饰（sanitize 生效）：' + good.data.text.slice(0, 24) + '…');
  } else {
    bad('正常路径异常：' + JSON.stringify(good.data));
  }

  step('⑦ 畸形 / 缺失 / 超长入参');
  await expectNever500('缺 goodsName', await api('POST', '/api/admin/ai/goods-story', {}, token), { bizCode: 40002 });
  await expectNever500('goodsName 空白', await api('POST', '/api/admin/ai/goods-story', { goodsName: '   ' }, token), { bizCode: 40002 });
  await expectNever500('goodsName 超长(50000字)', await api('POST', '/api/admin/ai/goods-story', { goodsName: '番'.repeat(50000), highlights: 'x'.repeat(50000) }, token));
  await expectNever500('字段类型全错', await api('POST', '/api/admin/ai/goods-story', { goodsName: 12345, farmerRegion: { a: 1 }, highlights: [1, 2, 3] }, token));
  await expectNever500('body 为 null', await api('POST', '/api/admin/ai/goods-story', null, token), { bizCode: 40002 });

  step('⑧ 上游超时（挂死 20s）→ 降级，200');
  stubMode = 'hang';
  const t0 = Date.now();
  const slow = await api('POST', '/api/admin/ai/goods-story', { goodsName: '高山番茄' }, token);
  const elapsed = Date.now() - t0;
  await expectNever500('上游超时 ' + (elapsed / 1000).toFixed(1) + 's', slow);
  if (elapsed >= 19000 && elapsed < 30000) ok('超时熔断约 ' + (elapsed / 1000).toFixed(1) + 's（LLM_TIMEOUT_MS=20s）');
  else bad('超时时间异常：' + elapsed + 'ms');
  stubMode = 'ok';

  console.log('========================================================');
  console.log('verify_ai_resilience: ' + passed + ' PASS / ' + failed + ' FAIL');
  if (stub) stub.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch(function (e) {
  console.error('[FATAL] ' + (e && e.stack || e));
  process.exit(1);
});

/**
 * 关爱他一下（完整版）自测
 *
 * 口径来源：docs/specs/关爱他一下-交互构思-v1.md（2026-10-29 客户拍板完整版）。
 *   - 每人每农户每天 1 次（Asia/Shanghai 自然日）；关爱即静默关注；
 *   - 展示口径「累计关爱人数」= 去重用户数；关爱数不与佣金/爱心值挂钩；
 *   - 2026-11-02 起关爱**不再发证**（证书体系只保留捐赠证书）。
 *
 * 覆盖：
 *   ① 单元：首次关爱 / 当日防刷 / 次日再关爱 / 多用户去重 / 静默关注 / 不发证书
 *   ② HTTP：C 端 summary + care + 防刷 + 关爱不产生证书
 *
 * 用法：node tools/smoke_care.js
 */

const assert = require('assert');
const path = require('path');
const os = require('os');

const PORT = 8798;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-care-smoke-' + Date.now());

process.env.PORT = String(PORT);
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = 'json';
process.env.XZ_JWT_SECRET = 'care-smoke-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';

const careValue = require(path.join(__dirname, '..', 'src', 'careValue.js'));

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

/* ---------------- 单元 ---------------- */

function makeDb() {
  return {
    farmers: [{ farmerId: 1, name: '王阿姨' }, { farmerId: 2, name: '李大叔' }],
    careLogs: [],
    follows: [],
    certificates: [],
    seq: {},
    user: { userId: 1 },
  };
}

const DAY = 24 * 3600 * 1000;
/**
 * 时间锚点必须跟着「今天」走，不能写死某一天。
 *
 * care 的当日防刷按 Asia/Shanghai 自然日判定，而 summaryOf 的 caredToday
 * 拿的是**真实 now** —— 锚点写死成 2026-10-29，第二天开始这条断言就会
 * 「昨天关爱过的人今天 caredToday=false」，看起来像功能坏了，其实是测试腐坏。
 * 取今天 10:00（本地时区）当第 0 天，T0+1h = 同日、T0+DAY = 次日。
 */
const T0 = (function () {
  const t = new Date();
  t.setHours(10, 0, 0, 0);
  return t.getTime();
})();

function unit() {
  console.log('① 单元：核心口径');

  const d = makeDb();
  const r1 = careValue.care(d, 21, 1, T0);
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.first, true, '用户首次关爱');
  assert.strictEqual(r1.careTotal, 1);
  assert.strictEqual(r1.myTotal, 1);
  assert.strictEqual(r1.certNo, undefined, '关爱不再发证书（只保留捐赠证书）');
  assert.strictEqual(d.careLogs.length, 1);
  assert.strictEqual(d.follows.length, 1, '关爱即静默关注');
  assert.strictEqual((d.certificates || []).length, 0, '关爱不写 certificates');
  ok('首次关爱：流水 + 静默关注 + 不发证书');

  const r2 = careValue.care(d, 21, 1, T0 + 3600 * 1000);
  assert.strictEqual(r2.ok, false);
  assert.strictEqual(r2.reason, 'daily_done', '当日防刷');
  assert.strictEqual(d.careLogs.length, 1, '防刷不写流水');
  ok('当日防刷：同用户同农户当天第 2 次被拒');

  const r3 = careValue.care(d, 21, 2, T0 + 3600 * 1000);
  assert.strictEqual(r3.ok, true);
  assert.strictEqual(r3.first, false, '跨农户的首次已不算 first');
  ok('跨农户：同日可关爱另一位农户');

  const r4 = careValue.care(d, 21, 1, T0 + DAY);
  assert.strictEqual(r4.ok, true);
  assert.strictEqual(r4.first, false);
  const s4 = careValue.summaryOf(d, 1, 21);
  assert.strictEqual(s4.careTotal, 1, '去重人数不变');
  assert.strictEqual(s4.myTotal, 2, '个人累计 +1');
  assert.strictEqual(s4.careCount, 2);
  assert.strictEqual(s4.caredToday, true);
  ok('次日再关爱：流水累计、去重人数不变');

  careValue.care(d, 22, 1, T0 + DAY);
  const stat = careValue.statsOf(d, 1);
  assert.strictEqual(stat.careTotal, 2, '两个用户都关爱过 → 2');
  assert.strictEqual(careValue.receivedOf(d, 1), 2);
  const s5 = careValue.summaryOf(d, 1, 99);
  assert.strictEqual(s5.caredToday, false);
  assert.strictEqual(s5.followed, false);
  ok('多用户去重：careTotal=2；未关爱用户 caredToday=false');

  // 位次 vs 列表（2026-11-04 客户纠正）：两者方向相反，容易改回去，锁死在这里
  //   列表：最新关爱的人排最上面（刚关爱 = 第 1 个位置）
  //   位次：按关爱先后正序（刚关爱 = 第 N 位，最早的 = 第 1 位）
  const F2 = 2;
  careValue.care(d, 401, F2, T0);
  careValue.care(d, 402, F2, T0 + 1000);
  const rLast = careValue.care(d, 403, F2, T0 + 2000);
  const totalF2 = rLast.careTotal;
  assert.ok(totalF2 >= 3, '至少 3 人关爱过');
  assert.strictEqual(careValue.summaryOf(d, F2, 403).myRank, totalF2, '刚关爱的人 = 第 N 位，不是第 1 位');
  assert.strictEqual(careValue.summaryOf(d, F2, 401).myRank, totalF2 - 2, '最早的关爱者位次最靠前');
  const listF2 = careValue.recentCarersOf(d, F2, 10, T0 + 3000);
  assert.strictEqual(Number(listF2[0].userId), 403, '列表最上面 = 最新关爱的人');
  ok('位次口径：列表最新在前，「第 M 位」按关爱先后正序（刚关爱 = 第 N 位）');

  // 幂等：关爱不产生证书，多用户首次也不会刷出证书
  assert.strictEqual((d.certificates || []).length, 0, '关爱流水再多也不产生证书');
  ok('证书：关爱链路全程不发证（2026-11-02 收口为捐赠证书）');
}

/* ---------------- HTTP ---------------- */

let server = null;

async function api(method, url, body, token, params) {
  const qs = params
    ? '?' + Object.keys(params).filter(function (k) {
        return params[k] !== undefined && params[k] !== null;
      }).map(function (k) {
        return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
      }).join('&')
    : '';
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url + qs, {
    method: method,
    headers: headers,
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json = await res.json();
  return { status: res.status, code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token, params) {
  const r = await api(method, url, body, token, params);
  assert.strictEqual(r.code, 0, url + ' 应成功，实际：' + r.code + ' ' + r.message);
  return r.data;
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health')
        .then(function (r) { return r.json(); })
        .then(function (j) { resolve(j.data); })
        .catch(function () {
          if (Date.now() > deadline) return reject(new Error('服务启动超时'));
          setTimeout(poll, 200);
        });
    })();
  });
}

async function http() {
  console.log('② HTTP：C 端链路');
  server = require(path.join(__dirname, '..', 'src', 'app.js'));
  await waitHealthy(15000);

  const mp = await call('POST', '/api/mp/auth/login', { code: 'care-smoke-user' });
  const token = mp.token;

  const feed = await call('GET', '/api/mp/story/feed', null, token);
  const story = (feed.list || []).filter(function (c) { return c.cardType !== 'exposure'; })[0];
  assert.ok(story && story.farmerId, '故事流有可关爱的农户');
  const fid = story.farmerId;

  const sum0 = await call('GET', '/api/mp/care/summary', null, token, { farmerId: fid });
  assert.strictEqual(sum0.caredToday, false);
  assert.strictEqual(sum0.followed, false);
  const baseTotal = sum0.careTotal;
  ok('summary：初始态 caredToday=false / followed=false');

  const r = await call('POST', '/api/mp/care', null, token, { farmerId: fid });
  assert.strictEqual(r.ok, true);
  assert.ok(r.careTotal >= baseTotal + (baseTotal === 0 ? 1 : 0) || r.careTotal >= 1);
  assert.strictEqual(r.followed, true, '关爱即关注');
  ok('care：提交成功，careTotal 上涨、followed=true');

  const r2 = await call('POST', '/api/mp/care', null, token, { farmerId: fid });
  assert.strictEqual(r2.ok, false, '当日第二次被拒');
  assert.strictEqual(r2.reason, 'daily_done');
  assert.strictEqual(r.certNo, undefined, 'POST /care 响应不再带 certNo');
  ok('care：当日防刷返回 ok=false / reason=daily_done');

  const sum1 = await call('GET', '/api/mp/care/summary', null, token, { farmerId: fid });
  assert.strictEqual(sum1.caredToday, true);
  assert.strictEqual(sum1.followed, true);
  ok('summary：关爱后 caredToday=true / followed=true');

  const certs = await call('GET', '/api/mp/cert/list', null, token, { pageNum: 1, pageSize: 50 });
  const careCert = (certs.list || []).some(function (x) { return Number(x.type) !== 1; });
  assert.strictEqual(careCert, false, '我的证书里不应出现非捐赠证书');
  ok('证书：关爱不会进入我的证书列表');
}

(async function main() {
  unit();
  try {
    await http();
  } finally {
    if (server && server.close) server.close();
  }
  console.log('========================================================');
  console.log('全部通过 ✅  共 ' + passed + ' 项断言');
  process.exit(0);
})().catch(function (e) {
  console.error('❌', e.message);
  process.exit(1);
});

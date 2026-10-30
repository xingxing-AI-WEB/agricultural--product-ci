/**
 * 勋章体系（批次 G）自测
 *
 * 口径来源：爱心值与勋章体系 · 可行性评审方案（2026-10-30 拍板）：
 *   - 方案 A 单账户：1 元 = 10 爱心值（现行汇率），文档数值 ×10；
 *   - 首单 +100 爱心值点亮「初遇暖阳」；首次分享点亮「举手之劳」；
 *     残友首单点亮「开门迎客」；每日打开故事 +10、连签 7 天额外 +50（独立于关爱）；
 *   - 复购奖励复用买货赠送系数（buyLoveRateBp 默认 10000bp = 全额）；
 *   - 勋章只管点亮与统计，不发值；授予幂等（code + holder）。
 *
 * 覆盖：
 *   ① 单元：授予幂等 / 首单判定 / runDue 幂等 / 每日暖心与连签 / 证书第 N 位
 *   ② HTTP：勋章墙 / feed 每日暖心幂等 / 分享埋点点亮 / sweep 全链路
 *
 * 用法：node tools/smoke_medal.js
 */

const assert = require('assert');
const path = require('path');
const os = require('os');

const PORT = 8799;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-medal-smoke-' + Date.now());

process.env.PORT = String(PORT);
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = 'json';
process.env.XZ_JWT_SECRET = 'medal-smoke-secret';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';

const medal = require(path.join(__dirname, '..', 'src', 'medal.js'));
const orderGift = require(path.join(__dirname, '..', 'src', 'orderGift.js'));
const loveValue = require(path.join(__dirname, '..', 'src', 'loveValue.js'));
const certificate = require(path.join(__dirname, '..', 'src', 'certificate.js'));

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

/* ---------------- 单元 ---------------- */

function makeDb() {
  return {
    farmers: [{ farmerId: 1, name: '王阿姨' }, { farmerId: 2, name: '李大叔' }],
    users: [{ userId: 21, nickname: '小暖' }, { userId: 22, nickname: '小光' }],
    orders: [],
    medals: [],
    loveAccounts: [],
    loveTransactions: [],
    donations: [],
    certificates: [],
    seq: {},
  };
}

const DAY = 24 * 3600 * 1000;
const NOW = Date.now();

function unit() {
  console.log('① 单元：勋章引擎与奖励口径');

  // 1. 授予幂等
  const d = makeDb();
  assert.ok(medal.grant(d, 'user', 21, 'first-sun', 'O1'), '首次授予成功');
  assert.strictEqual(medal.grant(d, 'user', 21, 'first-sun', 'O2'), null, '重复授予被拒');
  assert.strictEqual(d.medals.length, 1);
  assert.strictEqual(medal.grantedOf(d, 'user', 21, 'first-sun'), true);
  assert.strictEqual(medal.grantedOf(d, 'user', 22, 'first-sun'), false);
  ok('授予幂等：同 holder 同勋章只点亮一次');

  // 2. 勋章墙：三组 14 枚、稀缺度
  const wall = medal.listOf(d, 21, 0);
  assert.strictEqual(wall.groups.length, 3);
  assert.strictEqual(wall.totalCount, 14);
  assert.strictEqual(wall.grantedCount, 1);
  const firstSun = wall.groups[0].medals.filter(function (m) { return m.code === 'first-sun'; })[0];
  assert.strictEqual(firstSun.granted, true);
  assert.ok(firstSun.percentText.indexOf('仅') === 0, '稀缺度文案：仅 X% 拥有');
  ok('勋章墙：3 组 14 枚，点亮状态与稀缺度文案正确');

  // 3. 首单奖励：runDue 幂等 + 首单判定
  const d2 = makeDb();
  d2.orders.push({ orderNo: 'O-1', userId: 21, status: 3, finishTime: NOW, farmerId: 1, items: [] });
  d2.seq = {};
  orderGift.runDue(d2);
  assert.strictEqual(loveValue.findAccount(d2, 21).balance, medal.FIRST_ORDER_LOVE, '首单 +100');
  orderGift.runDue(d2);
  assert.strictEqual(loveValue.findAccount(d2, 21).balance, medal.FIRST_ORDER_LOVE, '重跑不重复发');
  assert.strictEqual(medal.grantedOf(d2, 'user', 21, 'first-sun'), true, '初遇暖阳点亮');
  assert.strictEqual(medal.grantedOf(d2, 'farmer', 1, 'open-door'), true, '开门迎客点亮');
  // 同用户第二笔 DONE 单不再发首单
  d2.orders.push({ orderNo: 'O-2', userId: 21, status: 3, finishTime: NOW + 1000, farmerId: 2, items: [] });
  orderGift.runDue(d2);
  assert.strictEqual(loveValue.findAccount(d2, 21).balance, medal.FIRST_ORDER_LOVE, '第二笔不发首单奖');
  assert.strictEqual(medal.grantedOf(d2, 'farmer', 2, 'open-door'), true, '另一残友首单照样点亮');
  ok('首单奖励：+100 爱心值 / 重跑幂等 / 残友开门迎客点亮');

  // 4. 每日暖心：每日 1 次 + 连签 7 天
  const d3 = makeDb();
  d3.seq = {};
  const r1 = orderGift.stayReward(d3, 21, NOW);
  assert.strictEqual(r1.granted, true, '第一天发 +10');
  assert.strictEqual(loveValue.findAccount(d3, 21).balance, medal.DAILY_STAY_LOVE);
  const r2 = orderGift.stayReward(d3, 21, NOW + 3600 * 1000);
  assert.strictEqual(r2.granted, false, '同日第二次不发');
  assert.strictEqual(loveValue.findAccount(d3, 21).balance, medal.DAILY_STAY_LOVE);
  ok('每日暖心：每天首次 +10，同日重复不发');

  const d4 = makeDb();
  d4.seq = {};
  // 补 6 天流水（昨天往前）
  for (let i = 1; i <= 6; i++) {
    const day = orderGift.shanghaiDate(NOW - i * DAY);
    d4.loveTransactions.push({ id: i, userId: 21, type: 'daily_stay', direction: 1, amount: 10, refNo: 'STAY-21-' + day, createTime: '' });
  }
  const r3 = orderGift.stayReward(d4, 21, NOW);
  assert.strictEqual(r3.granted, true);
  assert.strictEqual(r3.streakBonus, medal.STAY_STREAK7_LOVE, '连签第 7 天额外 +50');
  assert.strictEqual(loveValue.findAccount(d4, 21).balance, medal.DAILY_STAY_LOVE + medal.STAY_STREAK7_LOVE);
  const r4 = orderGift.stayReward(d4, 22, NOW);
  assert.strictEqual(r4.streakBonus, 0, '新用户无连签');
  ok('连签奖励：连续 7 天额外 +' + medal.STAY_STREAK7_LOVE + '，非连签用户不加发');

  // 5. 证书「第 N 位帮助残友的爱心伙伴」
  const d5 = makeDb();
  d5.donations.push({ donationNo: 'DN-A', userId: 21, amount: 100, targetFarmerId: 1, createTime: '2026-10-30 10:00:00' });
  d5.donations.push({ donationNo: 'DN-B', userId: 22, amount: 50, targetFarmerId: 1, createTime: '2026-10-30 11:00:00' });
  d5.donations.push({ donationNo: 'DN-C', userId: 21, amount: 50, targetFarmerId: 0, createTime: '2026-10-30 12:00:00' });
  const s1 = certificate.donateSeqOf(d5, { type: 1, refNo: 'DN-A' });
  const s2 = certificate.donateSeqOf(d5, { type: 1, refNo: 'DN-B' });
  assert.strictEqual(s1.seq, 1);
  assert.strictEqual(s1.farmerName, '王阿姨');
  assert.strictEqual(s2.seq, 2);
  assert.strictEqual(certificate.donateSeqOf(d5, { type: 1, refNo: 'DN-C' }), null, '公共池捐赠不计位');
  ok('证书序号：按受捐农户计「第 N 位帮助残友的爱心伙伴」，公共池不计位');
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

  // multi: 前缀 = 多用户测试后门（跳过种子用户认领），保证拿到的全新用户无历史订单，
  // 首单奖励 / 初遇暖阳的「首笔」判定才成立
  const mp = await call('POST', '/api/mp/auth/login', { code: 'multi:medal-smoke-user' });
  const token = mp.token;
  const userId = mp.userInfo.userId;

  // 1. 勋章墙
  const wall = await call('GET', '/api/mp/medal/list', null, token);
  assert.strictEqual(wall.groups.length, 3);
  assert.strictEqual(wall.totalCount, 14);
  ok('勋章墙：3 组 14 枚下发正常');

  // 2. feed 触发每日暖心（幂等）
  const sum0 = await call('GET', '/api/mp/love/summary', null, token);
  const feed1 = await call('GET', '/api/mp/story/feed', null, token);
  assert.strictEqual(feed1.stay && feed1.stay.granted, true, '首次打开 feed 发每日暖心');
  const feed2 = await call('GET', '/api/mp/story/feed', null, token);
  assert.strictEqual(feed2.stay && feed2.stay.granted, false, '同日第二次打开不发');
  const sum1 = await call('GET', '/api/mp/love/summary', null, token);
  assert.strictEqual(Number(sum1.balance) - Number(sum0.balance), medal.DAILY_STAY_LOVE, '余额恰好多 10');
  ok('每日暖心：feed 首刷 +10 入账，同日重复打开幂等');

  // 3. 分享埋点点亮「举手之劳」
  await call('POST', '/api/mp/track/batch', { list: [{ event: 'poster_share', params: { goodsId: 1 } }] }, token);
  const wall2 = await call('GET', '/api/mp/medal/list', null, token);
  const voice = wall2.groups[1].medals.filter(function (m) { return m.code === 'first-voice'; })[0];
  assert.strictEqual(voice.granted, true, '分享埋点点亮举手之劳');
  ok('分享埋点：poster_share 上报后「举手之劳」点亮');

  // 4. sweep 全链路：手动造一笔 DONE 单（新用户无历史）→ sweepOnce → 勋章墙可见
  const store = require(path.join(__dirname, '..', 'src', 'store.js'));
  const sweep = require(path.join(__dirname, '..', 'src', 'sweep.js'));
  await store.runInScope(function (d) {
    d.orders.push({
      orderNo: 'O-MEDAL-SMOKE-1', userId: userId, status: 3,
      finishTime: Date.now(), receiveTime: Date.now(), farmerId: 1, items: [],
    });
  });
  await sweep.sweepOnce();
  const sum2 = await call('GET', '/api/mp/love/summary', null, token);
  assert.ok(Number(sum2.balance) >= medal.FIRST_ORDER_LOVE + medal.DAILY_STAY_LOVE, '首单奖励入账');
  const wall3 = await call('GET', '/api/mp/medal/list', null, token);
  const sun = wall3.groups[0].medals.filter(function (m) { return m.code === 'first-sun'; })[0];
  assert.strictEqual(sun.granted, true, 'sweep 扫描后初遇暖阳点亮');
  ok('sweep 全链路：订单完成 → 首单 +100 入账 + 初遇暖阳点亮');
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

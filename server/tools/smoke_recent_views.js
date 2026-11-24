/**
 * 最近浏览（浏览足迹）回归。
 *
 * 2026-11-16 反馈「最近浏览没有看过的店铺」：
 * 小程序埋点此前直接 wx.request，没带 Authorization，所有 track_events 都落到 user_id=0，
 * 按当前用户查不到任何足迹。这里验证：
 *   - 带登录态的 store_view / goods_detail_view 能按用户归属；
 *   - 同一农户多次查看累计 viewCount，按最近时间倒序；
 *   - 匿名埋点不会串到登录用户；
 *   - 返回农户资料与在售商品数/起售价。
 */

const os = require('os');
const path = require('path');

const PORT = 8790;
const BASE = 'http://127.0.0.1:' + PORT;
process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = path.join(os.tmpdir(), 'xz-recent-views-' + Date.now());
process.env.XZ_JWT_SECRET = 'recent-views-smoke';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';

const server = require('../src/app');

let passed = 0;
function ok(msg) { passed += 1; console.log('  [PASS] ' + msg); }

async function call(method, url, body, token) {
  const res = await fetch(BASE + url, {
    method: method,
    headers: Object.assign(
      { 'Content-Type': 'application/json' },
      token ? { Authorization: 'Bearer ' + token } : {}
    ),
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json = await res.json();
  if (json.code !== 0) throw new Error(url + ' → ' + json.code + ' ' + json.message);
  return json.data;
}

async function track(events, token) {
  return call('POST', '/api/mp/track/batch', { list: events }, token);
}

(async function run() {
  const deadline = Date.now() + 15000;
  while (true) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) break; } catch (e) {}
    if (Date.now() > deadline) throw new Error('boot timeout');
    await new Promise(function (r) { setTimeout(r, 200); });
  }

  await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的足迹污染计数

  const login = await call('POST', '/api/mp/auth/login', { code: 'recent-views-user' }, null);
  const token = login.token;

  const now = Date.now();
  await track([
    { event: 'store_view', params: { farmerId: 1, from: 'farmer_story' }, page: 'farmer-story', ts: now - 3000 },
    { event: 'goods_detail_view', params: { goodsId: 1, farmerId: 1 }, page: 'goods-detail', ts: now - 2000 },
    { event: 'store_view', params: { farmerId: 2, from: 'goods_list' }, page: 'goods-list', ts: now - 1000 },
    // 没有 farmerId / goodsId 的普通页面浏览不应生成足迹
    { event: 'page_view', params: { pageName: 'home_story' }, page: 'home', ts: now },
  ], token);

  const views = await call('GET', '/api/mp/farmer/recent-views?pageNum=1&pageSize=20', null, token);
  if (views.total !== 2) throw new Error('应有 2 家最近浏览，实际 ' + views.total);
  const first = views.list[0];
  if (Number(first.farmerId) !== 2) throw new Error('最近浏览应按时间倒序，最新是农户 2');
  const f1 = views.list.filter(function (x) { return Number(x.farmerId) === 1; })[0];
  if (!f1) throw new Error('农户 1 应出现在最近浏览');
  if (Number(f1.viewCount) !== 2) throw new Error('农户 1 应累计 2 次查看，实际 ' + f1.viewCount);
  if (!f1.name || !f1.disabilityText || !f1.viewTimeText) {
    throw new Error('足迹应带农户名称/残疾信息/时间文案');
  }
  if (!(Number(f1.goodsCount) >= 1) || !(Number(f1.minPriceFen) > 0)) {
    throw new Error('足迹应带在售商品数与起售价');
  }
  ok('最近浏览：2 家 / 农户 1 查看 2 次 / 最新在前 / 带在售数 + 起售价');

  // 匿名埋点不应影响登录用户的足迹
  await track([
    { event: 'store_view', params: { farmerId: 3 }, page: 'farmer-story', ts: now + 1000 },
  ], null);
  const viewsAfterAnon = await call('GET', '/api/mp/farmer/recent-views?pageNum=1&pageSize=20', null, token);
  if (viewsAfterAnon.total !== 2) throw new Error('匿名足迹不能串到登录用户，实际 ' + viewsAfterAnon.total);
  if (viewsAfterAnon.list.some(function (x) { return Number(x.farmerId) === 3; })) {
    throw new Error('匿名埋点的农户 3 不应出现');
  }
  ok('匿名埋点隔离：不会串入当前用户的最近浏览');

  console.log('========================================================');
  console.log('最近浏览回归通过：' + passed + ' 项');
  await harness.close(); // 关连接池，否则 MySQL 模式下进程不退出（断言全绿却 exit=124）
  setTimeout(function () {
    try { if (server && server.close) server.close(); } catch (e) {}
    process.exit(0);
  }, 200);
})().catch(function (e) {
  console.error(e.stack || e.message);
  setTimeout(function () {
    try { if (server && server.close) server.close(); } catch (err) {}
    process.exit(1);
  }, 200);
});

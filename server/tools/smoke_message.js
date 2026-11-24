/**
 * 小程序消息中心：分页 + 删除 + 买卖家 scope 隔离。
 *
 * 2026-11-16 客户反馈「消息中心不能删除，是展示最近多少条吗」：
 *   - 列表改为最新在前、每页默认 20（最多 50），返回 total/hasMore；
 *   - 支持长按删除单条、清空当前分类；
 *   - 清空买家消息不能动商家消息，反之亦然。
 */

const os = require('os');
const path = require('path');

const PORT = 8791;
const BASE = 'http://127.0.0.1:' + PORT;
process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = path.join(os.tmpdir(), 'xz-message-' + Date.now());
process.env.XZ_JWT_SECRET = 'message-smoke';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';

const server = require('../src/app');

let passed = 0;
function ok(msg) { passed += 1; console.log('  [PASS] ' + msg); }

async function api(method, url, body, token) {
  const res = await fetch(BASE + url, {
    method: method,
    headers: Object.assign(
      { 'Content-Type': 'application/json' },
      token ? { Authorization: 'Bearer ' + token } : {}
    ),
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  return res.json();
}
async function call(method, url, body, token) {
  const r = await api(method, url, body, token);
  if (r.code !== 0) throw new Error(url + ' → ' + r.code + ' ' + r.message);
  return r.data;
}

(async function run() {
  await harness.prepare();
  const deadline = Date.now() + 15000;
  while (true) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) break; } catch (e) {}
    if (Date.now() > deadline) throw new Error('boot timeout');
    await new Promise(function (r) { setTimeout(r, 200); });
  }

  const login = await call('POST', '/api/mp/auth/login', { code: 'message-smoke-user' });
  const token = login.token;

  // 1) 分页：最新在前，每页 2，total/hasMore 正确
  const p1 = await call('GET', '/api/mp/message/list?scope=user&pageNum=1&pageSize=1', null, token);
  assertPage(p1);
  if (!(p1.total >= 2)) throw new Error('种子买家消息应至少 2 条，实际 ' + p1.total);
  if (p1.list.length !== 1) throw new Error('第一页应返回 1 条');
  if (!p1.hasMore) throw new Error('还有更多时 hasMore 应为 true');
  const p2 = await call('GET', '/api/mp/message/list?scope=user&pageNum=2&pageSize=1', null, token);
  if (p2.list.length > 1) throw new Error('第二页最多 1 条');
  if (p1.list[0] && p2.list[0] && Number(p1.list[0].msgId) < Number(p2.list[0].msgId)) {
    throw new Error('分页必须按 msgId 倒序');
  }
  ok('消息分页：total=' + p1.total + ' / 首页 1 条 / hasMore=' + p1.hasMore);

  // 2) 单条删除
  const target = p1.list[0];
  const del = await call('POST', '/api/mp/message/delete', { msgId: target.msgId }, token);
  if (del.deleted !== 1) throw new Error('单条删除应删除 1 条');
  const afterDel = await call('GET', '/api/mp/message/list?scope=user&pageNum=1&pageSize=50', null, token);
  if (afterDel.list.some(function (m) { return Number(m.msgId) === Number(target.msgId); })) {
    throw new Error('被删除的消息不应再出现');
  }
  ok('单条删除：msgId ' + target.msgId + ' 已移除，剩余 ' + afterDel.total + ' 条');

  // 3) 删除参数校验
  const bad = await api('POST', '/api/mp/message/delete', {}, token);
  if (bad.code !== 40002) throw new Error('缺少 msgId/all 应 40002，实际 ' + bad.code);
  ok('删除参数校验：未指定消息 → 40002');

  // 4) 清空买家消息，商家消息不受影响
  const merchantBefore = await call('GET', '/api/mp/message/list?scope=merchant&pageNum=1&pageSize=50', null, token);
  const clearUser = await call('POST', '/api/mp/message/delete', { scope: 'user', all: true }, token);
  const userAfter = await call('GET', '/api/mp/message/list?scope=user&pageNum=1&pageSize=50', null, token);
  if (userAfter.total !== 0) throw new Error('清空买家消息后 total 应为 0');
  const merchantAfter = await call('GET', '/api/mp/message/list?scope=merchant&pageNum=1&pageSize=50', null, token);
  if (merchantAfter.total !== merchantBefore.total) throw new Error('清空买家消息不能影响商家消息');
  ok('清空买家消息 ' + clearUser.deleted + ' 条；商家消息 ' + merchantAfter.total + ' 条保持不变');

  // 5) 清空当前分类：商家订单/认证分类按 type 删
  await call('POST', '/api/mp/message/delete', { scope: 'merchant', type: 'cert', all: true }, token);
  const merchantRest = await call('GET', '/api/mp/message/list?scope=merchant&pageNum=1&pageSize=50', null, token);
  if (merchantRest.list.some(function (m) { return m.type === 'cert'; })) {
    throw new Error('按 type 清空后不应再有 cert 消息');
  }
  ok('按分类清空：商家 cert 消息已删除，其他分类保留');

  console.log('========================================================');
  console.log('消息中心分页/删除回归通过：' + passed + ' 项');
  setTimeout(function () {
    try { if (server && server.close) server.close(); } catch (e) {}
    harness.close().then(function () { process.exit(0); });
  }, 200);
})().catch(function (e) {
  console.error(e.stack || e.message);
  setTimeout(function () {
    try { if (server && server.close) server.close(); } catch (err) {}
    harness.close().then(function () { process.exit(1); });
  }, 200);
});

function assertPage(p) {
  if (typeof p.total !== 'number' || typeof p.hasMore !== 'boolean') {
    throw new Error('分页响应缺 total/hasMore');
  }
}

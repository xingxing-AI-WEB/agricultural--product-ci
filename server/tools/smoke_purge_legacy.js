process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * 已下线履约（老路径 / 自提）清理链路自测
 *
 * 复现升级现状：库里还留着两代旧履约的订单（fulfillType=0 老物流单 / =1 自提单）
 * 与自提话术站内信。断言两件事：
 *   ① 接口层不再认旧履约（fulfill=null）；
 *   ② 清理工具能把残留订单与自提话术站内信真的删掉，且**不误删快递话术**（快递是唯一合法履约）。
 * 用法：node tools/smoke_purge_legacy.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8797;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-smoke-purge-' + Date.now());

process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'smoke-purge-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
// 不关掉真实微信登录，demo code 会真的去打 code2session → 40100（脚本待修项）
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';

const { buildSeed } = require('../src/seed');

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

async function api(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, {
    method: method,
    headers: headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token) {
  const r = await api(method, url, body, token);
  assert.strictEqual(r.code, 0, url + ' 应成功，实际：' + r.message);
  return r.data;
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health')
        .then(function (r) { return r.json(); })
        .then(function (j) { return j.code === 0 ? resolve(j.data) : Promise.reject(new Error('health')); })
        .catch(function (e) {
          if (Date.now() > deadline) return reject(new Error('服务启动超时：' + e.message));
          setTimeout(poll, 200);
        });
    })();
  });
}

/** 造一份「已下线履约」的数据：一半订单 ft=0 老物流单、一半 ft=1 自提单 + 自提话术站内信 */
function buildLegacyData() {
  const d = buildSeed();
  d.orders.forEach(function (o, i) {
    // 偶数位老路径（ft=0，带旧快递轨迹），奇数位自提（ft=1，带自提码）
    if (i % 2 === 0) {
      o.fulfillType = 0;
      o.shopId = 0;
      o.freightAmount = 800;
      o.payAmount = o.totalAmount + 800;
      o.express = {
        company: '旧速递',
        no: 'OLD7531289900567' + i,
        traces: [{ time: '2026-09-27 20:12', text: '【长沙市】快件已到达 长沙岳麓网点，正在派送' }],
      };
    } else {
      o.fulfillType = 1;
      o.pickupCode = String(100000 + i);
      o.express = null;
    }
  });
  d.messages.unshift(
    { msgId: 901, userId: 1, type: 'order', title: '商家已接单，请到店自提', content: '订单 ' + d.orders[0].orderNo + ' 已备货，自提码 668812，请前往门店取货。', time: '2026-09-28 18:20', read: false },
    { msgId: 902, userId: 1, type: 'order', title: '商家已发货', content: '订单 ' + d.orders[1].orderNo + ' 已由中通快递发出，运单号 ZT20260928002，请注意查收。', time: '2026-09-27 18:00', read: false }
  );
  d.adminMessages.unshift(
    { id: 901, type: 'order', title: '自提核销提醒', content: '有自提订单待取货，请留意到店核销。', createTime: '2026-09-28 09:00', read: false }
  );
  return d;
}

async function main() {
  console.log('========================================================');
  console.log('① 造「已下线履约」数据（老路径 + 自提订单 + 自提话术站内信）');

  const legacy = buildLegacyData();
  // MySQL 下没有 db.json 可写：走 importSnapshot 全量灌入同一份「已下线履约」快照
  if (USE_MYSQL) {
    const mysqlStore = require('../src/drivers/mysqlStore');
    await mysqlStore.init();
    await mysqlStore.importSnapshot(legacy);
  } else {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(DATA_DIR, 'db.json'), JSON.stringify(legacy, null, 2));
  }
  assert.ok(legacy.orders.some(function (o) { return Number(o.fulfillType) === 0; }), '样本应含老路径订单');
  assert.ok(legacy.orders.some(function (o) { return Number(o.fulfillType) === 1; }), '样本应含自提订单');
  ok('样本数据：订单 ' + legacy.orders.length + ' 笔（ft=0 老路径 + ft=1 自提）+ 自提话术站内信');

  require('../src/app.js');
  await waitHealthy(15000);

  const login = await call('POST', '/api/mp/auth/login', { code: 'smoke-purge' });
  const token = login.token;
  const legacyNo = legacy.orders[0].orderNo;

  console.log('========================================================');
  console.log('② 接口层不再认旧履约');

  const det = await call('GET', '/api/mp/order/detail?orderNo=' + legacyNo, undefined, token);
  assert.strictEqual(det.fulfill, null, '老路径订单不应有履约块');
  assert.strictEqual(det.express, null, '老路径订单不应下发快递公司 / 运单号 / 轨迹');
  ok('订单详情：fulfill=null / express=null（旧履约信息被拦在下发之前）');

  const adminFirst = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
  const adminSecond = adminFirst;
  const adminToken = adminSecond.token;
  const adminDet = await call('GET', '/api/admin/order/detail?orderNo=' + legacyNo, undefined, adminToken);
  assert.strictEqual(adminDet.expressCompany, '', '老路径订单运营端不应显示快递公司');
  assert.strictEqual(adminDet.expressNo, '', '老路径订单运营端不应显示运单号');
  ok('运营端订单详情：旧履约快递公司 / 运单号 / 轨迹均为空');

  const beforeMsgs = await call('GET', '/api/mp/message/list', undefined, token);
  const pickupMsgs = beforeMsgs.list.filter(function (m) { return /自提码/.test(m.content); });
  assert.ok(pickupMsgs.length >= 1, '清理前站内信里确实还有自提话术');
  ok('清理前站内信仍含自提话术：' + pickupMsgs[0].title + ' | ' + String(pickupMsgs[0].content).slice(0, 40));

  console.log('========================================================');
  console.log('③ 清理工具：删残留订单 + 自提话术站内信，不误删快递话术');

  const store = require('../src/store');
  const legacyCleanup = require('../src/legacyCleanup');

  const planSc = await store.readScope();
  const planned = require('../src/scope').run(planSc.data, function () { return legacyCleanup.plan(planSc.data); });
  assert.strictEqual(planned.orders.length, legacy.orders.length, '体检应识别出全部残留订单（ft=0 与 ft=1 都算）');
  assert.ok(planned.messages.length >= 1, '体检应识别出自提话术站内信');
  ok('体检：残留订单 ' + planned.orders.length + ' 笔 / C 端站内信 ' + planned.messages.length
    + ' 条 / 运营端 ' + planned.adminMessages.length + ' 条');

  await store.runInScope(function (d) { legacyCleanup.apply(d); });

  const afterDetail = await api('GET', '/api/mp/order/detail?orderNo=' + legacyNo, undefined, token);
  assert.notStrictEqual(afterDetail.code, 0, '老路径订单应已从库里删除');
  const afterMsgs = await call('GET', '/api/mp/message/list', undefined, token);
  assert.ok(!afterMsgs.list.some(function (m) { return /自提|骑手|门店配送/.test(m.title + m.content); }),
    '自提话术站内信应已删除');
  // 快递是唯一合法履约：「已发货 / 运单号」话术绝不能被误删 —— 这条是本次语义反转的核心
  assert.ok(afterMsgs.list.some(function (m) { return /运单号/.test(m.content); }), '快递话术站内信应保留');
  ok('清理完成：残留订单已删除、自提话术站内信已删除、快递话术站内信保留');

  const leftOrders = await store.runInScope(function (d) { return d.orders.length; });
  assert.strictEqual(leftOrders, 0, '样本库里应已无订单');
  ok('库内残留订单归零（订单数 0）');

  console.log('========================================================');
  console.log('全部通过 ✅  共 ' + passed + ' 项断言');
}

main().then(function () {
  return harness.close();
}).then(function () {
  process.exit(0);
}).catch(function (e) {
  console.error('[FAIL] ' + (e && e.message));
  if (e && e.stack) console.error(String(e.stack).split('\n').slice(1, 4).join('\n'));
  harness.close().then(function () { process.exit(1); });
});

/**
 * 老路径（快递）清理链路自测
 *
 * 复现线上现状：库里还留着快递时代的订单（fulfill_type=0，带圆通/中通运单与轨迹）与站内信。
 * 断言两件事：① 接口层不再下发快递信息；② 清理工具能把老路径订单与快递话术站内信真的删掉。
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
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = 'json';
process.env.XZ_JWT_SECRET = 'smoke-purge-secret';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';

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

/** 造一份「快递时代」的数据：所有订单是 ft=0 快递单 + 快递话术站内信 */
function buildLegacyData() {
  const d = buildSeed();
  const mkExpress = function (no, company) {
    return {
      company: company,
      no: no,
      traces: [
        { time: '2026-09-27 20:12', text: '【长沙市】快件已到达 长沙岳麓网点，正在派送' },
        { time: '2026-09-27 09:01', text: '【商家已发货】' + company + '已揽收' },
      ],
    };
  };
  d.orders.forEach(function (o, i) {
    o.fulfillType = 0;
    o.shopId = 0;
    o.pickupCode = '';
    o.freightAmount = 800;
    o.payAmount = o.totalAmount + 800;
    o.express = mkExpress('7531289900567' + i, i % 2 ? '中通快递' : '圆通速递');
  });
  d.messages.unshift(
    { msgId: 901, userId: 1, type: 'order', title: '订单已发货', content: '您的订单 ' + d.orders[0].orderNo + ' 已由圆通速递发出，运单号 75312899001234。', time: '2026-09-27 18:00', read: false },
    { msgId: 902, userId: 1, type: 'order', title: '商家已接单，请到店自提', content: '订单 20260928002 已备货，自提码 668812，请前往门店取货。', time: '2026-09-28 18:20', read: false }
  );
  d.adminMessages.unshift(
    { id: 901, type: 'order', title: '3 笔订单待发货', content: '最早 2026-09-28 下单 · 超时 1 笔', createTime: '2026-09-28 09:00', read: false }
  );
  return d;
}

async function main() {
  console.log('========================================================');
  console.log('① 造「快递时代」数据（老路径订单 + 快递话术站内信）');

  const legacy = buildLegacyData();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, 'db.json'), JSON.stringify(legacy, null, 2));
  assert.ok(legacy.orders.every(function (o) { return Number(o.fulfillType) === 0; }), '样本订单应全是老路径');
  ok('样本数据：老路径订单 ' + legacy.orders.length + ' 笔（含圆通/中通运单）+ 快递话术站内信');

  require('../src/app.js');
  await waitHealthy(15000);

  const login = await call('POST', '/api/mp/auth/login', { code: 'smoke-purge' });
  const token = login.token;
  const legacyNo = legacy.orders[0].orderNo;

  console.log('========================================================');
  console.log('② 接口层不再下发快递信息');

  const det = await call('GET', '/api/mp/order/detail?orderNo=' + legacyNo, undefined, token);
  assert.strictEqual(det.fulfill, null, '老路径订单不应有履约块');
  assert.strictEqual(det.express, null, '老路径订单不应下发快递公司 / 运单号 / 轨迹');
  ok('订单详情：fulfill=null / express=null（圆通速递这类信息被拦在下发之前）');

  const adminFirst = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
  const adminSecond = await call('POST', '/api/admin/auth/mfa', { mfaToken: adminFirst.mfaToken, code: '123456' });
  const adminToken = adminSecond.token;
  const adminDet = await call('GET', '/api/admin/order/detail?orderNo=' + legacyNo, undefined, adminToken);
  assert.strictEqual(adminDet.expressCompany, '', '运营端不应显示快递公司');
  assert.strictEqual(adminDet.expressNo, '', '运营端不应显示运单号');
  ok('运营端订单详情：快递公司 / 运单号 / 轨迹均为空');

  const beforeMsgs = await call('GET', '/api/mp/message/list', undefined, token);
  const courierMsgs = beforeMsgs.list.filter(function (m) { return /圆通速递/.test(m.content); });
  assert.ok(courierMsgs.length >= 1, '清理前站内信里确实还有快递话术（用户看到「圆通发货」的来源）');
  ok('清理前站内信仍含快递话术：' + courierMsgs[0].title + ' | ' + String(courierMsgs[0].content).slice(0, 40));

  console.log('========================================================');
  console.log('③ 清理工具：删老路径订单 + 快递话术站内信');

  const store = require('../src/store');
  const legacyCleanup = require('../src/legacyCleanup');

  const planSc = await store.readScope();
  const planned = require('../src/scope').run(planSc.data, function () { return legacyCleanup.plan(planSc.data); });
  assert.strictEqual(planned.orders.length, legacy.orders.length, '体检应识别出全部老路径订单');
  assert.ok(planned.messages.length >= 1, '体检应识别出快递话术站内信');
  ok('体检：老路径订单 ' + planned.orders.length + ' 笔 / C 端站内信 ' + planned.messages.length
    + ' 条 / 运营端 ' + planned.adminMessages.length + ' 条');

  await store.runInScope(function (d) { legacyCleanup.apply(d); });

  const afterDetail = await api('GET', '/api/mp/order/detail?orderNo=' + legacyNo, undefined, token);
  assert.notStrictEqual(afterDetail.code, 0, '老路径订单应已从库里删除');
  const afterMsgs = await call('GET', '/api/mp/message/list', undefined, token);
  assert.ok(!afterMsgs.list.some(function (m) { return /快递|速递|运单号/.test(m.title + m.content); }),
    '快递话术站内信应已删除');
  assert.ok(afterMsgs.list.some(function (m) { return /自提码/.test(m.content); }), '门店履约站内信不应被误删');
  ok('清理完成：老路径订单已删除、快递话术站内信已删除、门店履约站内信保留');

  const leftOrders = await store.runInScope(function (d) { return d.orders.length; });
  assert.strictEqual(leftOrders, 0, '样本库里应已无订单');
  ok('库内老路径订单归零（订单数 0）');

  console.log('========================================================');
  console.log('全部通过 ✅  共 ' + passed + ' 项断言');
}

main().then(function () {
  process.exit(0);
}).catch(function (e) {
  console.error('[FAIL] ' + (e && e.message));
  if (e && e.stack) console.error(String(e.stack).split('\n').slice(1, 4).join('\n'));
  process.exit(1);
});

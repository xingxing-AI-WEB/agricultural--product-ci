process.env.XZ_MFA_DEMO_CODE = '123456';
/** 工作台 / 统计销售额口径回归：待付款、已取消、已退款不得计入成交额。 */

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8822;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-dashboard-stats-' + Date.now());

process.env.PORT = String(PORT);
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = 'json';
process.env.XZ_JWT_SECRET = 'dashboard-stats-smoke';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';

const server = require(path.join(__dirname, '..', 'src', 'app.js'));
const store = require(path.join(__dirname, '..', 'src', 'store'));

function ok(message) {
  console.log('  [PASS] ' + message);
}

async function api(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  assert.strictEqual(json.code, 0, url + ' 应成功：' + json.message);
  return json.data;
}

async function loginSuper() {
  const first = await api('POST', '/api/admin/auth/login', {
    account: 'superadmin',
    password: '123456',
  });
  if (!first.mfaRequired) return first.token;
  const second = await api('POST', '/api/admin/auth/mfa', {
    mfaToken: first.mfaToken,
    code: '123456',
  });
  return second.token;
}

function waitHealthy() {
  const deadline = Date.now() + 15000;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health')
        .then(function (res) { return res.json(); })
        .then(function (json) {
          if (json.code === 0) return resolve();
          throw new Error('health 异常');
        })
        .catch(function (error) {
          if (Date.now() >= deadline) return reject(error);
          setTimeout(poll, 200);
        });
    })();
  });
}

(async function run() {
  let failed = null;
  try {
    await waitHealthy();
    const token = await loginSuper();
    const now = Date.now();
    await store.runInScope(function (d) {
      d.orders.push({
        orderNo: 'STATS-UNPAID',
        status: 0,
        createTime: now,
        payAmount: 999999,
        items: [],
      });
      d.orders.push({
        orderNo: 'STATS-REFUNDED',
        status: 6,
        createTime: now,
        payAmount: 888888,
        items: [],
      });
    });

    const snapshot = (await store.readScope()).data;
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const expectedTodayFen = snapshot.orders
      .filter(function (order) {
        return Number(order.createTime) >= todayStart.getTime() &&
          [1, 2, 3, 5].indexOf(Number(order.status)) > -1;
      })
      .reduce(function (sum, order) { return sum + Number(order.payAmount || 0); }, 0);

    const dashboard = await api('GET', '/api/admin/dashboard/kpi', undefined, token);
    assert.strictEqual(dashboard.todayAmountFen, expectedTodayFen,
      '工作台销售额应只统计已付款且未退款的订单');
    ok('工作台销售额排除待付款 / 已退款订单');

    const stats = await api('GET', '/api/admin/stats/overview?range=today', undefined, token);
    assert.strictEqual(stats.amountFen, expectedTodayFen,
      '统计概览必须与工作台使用同一成交口径');
    ok('数据统计与工作台销售额口径一致');
  } catch (error) {
    failed = error;
    console.error('\n[FAIL] ' + error.message);
    console.error(error.stack);
  } finally {
    server.close();
    setTimeout(function () {
      process.exit(failed ? 1 : 0);
    }, 250);
  }
})();

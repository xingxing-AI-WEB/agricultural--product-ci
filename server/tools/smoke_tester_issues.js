process.env.XZ_MFA_DEMO_CODE = '123456';
/** 测试同学新增问题的后端回归：农户增收口径、资金台账旧代理过滤与门店筛选。 */

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8823;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-tester-issues-' + Date.now());

process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'tester-issues-smoke';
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
    await harness.prepare();
    await waitHealthy();
    const token = await loginSuper();
    const fixture = await store.runInScope(function (d) {
      const farmer = d.farmers[0];
      const baseline = (d.farmerIncome || [])
        .filter(function (row) { return Number(row.farmerId) === Number(farmer.farmerId); })
        .reduce(function (sum, row) { return sum + Number(row.incomeFen || 0); }, 0);
      if (!d.farmerIncome) d.farmerIncome = [];
      const maxIncomeId = d.farmerIncome.reduce(function (max, row) {
        return Math.max(max, Number(row.incomeId || 0));
      }, 0);
      d.farmerIncome.push({
        incomeId: maxIncomeId + 1,
        farmerId: Number(farmer.farmerId),
        orderNo: 'TESTER-INCOME-PENDING',
        date: '2026-11-11',
        goodsName: '待结算增收测试商品',
        spec: '默认',
        qty: 1,
        amountFen: 5000,
        incomeFen: 3500,
        settleStatus: 0,
        settleDate: '',
      });

      if (!d.platformLedger) d.platformLedger = [];
      const last = d.platformLedger.reduce(function (acc, row) {
        return Number(row.id) > Number(acc.id) ? row : acc;
      }, { id: 0, balanceFen: 0 });
      let nextId = Number(last.id) + 1;
      let balance = Number(last.balanceFen || 0);
      balance += 1234;
      d.platformLedger.push({
        id: nextId,
        bizType: 'order_in',
        orderNo: 'TESTER-SHOP-1',
        shopId: 1,
        userId: 0,
        direction: 1,
        amountFen: 1234,
        balanceFen: balance,
        reverseOf: 0,
        adjustedBy: 0,
        remark: '门店 1 测试流水',
        createTime: '2026-11-11 10:00:00',
      });
      nextId += 1;
      balance -= 500;
      d.platformLedger.push({
        id: nextId,
        bizType: 'agent_bonus',
        orderNo: 'TESTER-LEGACY-AGENT',
        shopId: 1,
        userId: 0,
        direction: -1,
        amountFen: 500,
        balanceFen: balance,
        reverseOf: 0,
        adjustedBy: 0,
        remark: '历史区域代理返点',
        createTime: '2026-11-11 10:01:00',
      });
      return {
        farmerId: Number(farmer.farmerId),
        farmerName: farmer.name,
        expectedIncomeFen: baseline + 3500,
      };
    });

    const farmerSummary = await api('GET', '/api/admin/farmer/summary', undefined, token);
    const snapshot = (await store.readScope()).data;
    const allFarmersIncome = snapshot.farmers.reduce(function (sum, farmer) {
      const rows = (snapshot.farmerIncome || []).filter(function (row) {
        return Number(row.farmerId) === Number(farmer.farmerId);
      });
      return sum + rows.reduce(function (inner, row) {
        return inner + Number(row.incomeFen || 0);
      }, 0);
    }, 0);
    assert.strictEqual(farmerSummary.incomeTotalFen, allFarmersIncome,
      '农户管理累计增收应汇总待结算与已结算真实收益行');
    const farmerList = await api('GET', '/api/admin/farmer/list?pageNum=1&pageSize=200', undefined, token);
    const farmerRow = farmerList.list.filter(function (row) {
      return Number(row.id) === fixture.farmerId;
    })[0];
    assert.ok(farmerRow, '应能查到测试农户');
    assert.strictEqual(farmerRow.incomeFen, fixture.expectedIncomeFen,
      '订单完成后的待结算收益应计入农户累计增收');
    const farmerDetail = await api(
      'GET',
      '/api/admin/farmer/detail?farmerId=' + fixture.farmerId,
      undefined,
      token
    );
    const pendingIncome = farmerDetail.incomeList.filter(function (row) {
      return row.orderNo === 'TESTER-INCOME-PENDING';
    })[0];
    assert.ok(pendingIncome, '农户详情应展示待结算收益明细');
    assert.strictEqual(pendingIncome.settleStatusText, '待结算',
      '订单完成但尚未分账时应明确标注“待结算”');
    ok('农户累计增收包含订单完成后的待结算收益');

    const ledger = await api('GET', '/api/admin/finance/ledger?shopId=1&pageNum=1&pageSize=50', undefined, token);
    assert.ok(ledger.list.some(function (row) { return row.orderNo === 'TESTER-SHOP-1'; }),
      '门店 ID=1 应能查到对应流水');
    assert.ok(ledger.list.every(function (row) { return row.shopId === 1; }),
      '门店筛选不得混入其他门店');
    assert.ok(ledger.list.every(function (row) { return row.bizType !== 'agent_bonus'; }),
      '资金台账不得展示已下线的区域代理流水');
    assert.ok(ledger.summary.excludedCount >= 1, '台账应明确提示已隐藏历史代理流水');
    assert.ok(ledger.summary.shopOptions.some(function (shop) {
      return Number(shop.shopId) === 1;
    }), '资金台账应下发可筛选的门店选项');
    ok('门店 ID 筛选有效，历史代理奖励已从列表和汇总中剥离');

    const exported = await api('GET', '/api/admin/finance/ledger/export?shopId=1', undefined, token);
    assert.ok(exported.csv.indexOf('TESTER-SHOP-1') > -1, '导出应保留门店 1 的新流水');
    assert.ok(exported.csv.indexOf('TESTER-LEGACY-AGENT') === -1, '导出不得包含历史代理流水');
    ok('资金台账导出与页面筛选口径一致');
  } catch (error) {
    failed = error;
    console.error('\n[FAIL] ' + error.message);
    console.error(error.stack);
  } finally {
    server.close();
    await harness.close();
    setTimeout(function () {
      process.exit(failed ? 1 : 0);
    }, 250);
  }
})();

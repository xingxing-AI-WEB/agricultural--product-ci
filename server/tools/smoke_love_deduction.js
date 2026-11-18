/** 爱心值购物抵扣：报价、平台承担、退款退回与互斥约束。 */

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8821;
const BASE = 'http://127.0.0.1:' + PORT;
process.env.PORT = String(PORT);
process.env.NODE_ENV = 'test';
process.env.XZ_PAY_MODE = 'mock';
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
} else {
  process.env.DB_DRIVER = 'json';
  process.env.XZ_DATA_DIR = path.join(os.tmpdir(), 'xz-love-deduct-' + Date.now());
}
process.env.XZ_JWT_SECRET = 'love-deduct-smoke-secret';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD = 'true';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';

const store = require('../src/store');
const loveValue = require('../src/loveValue');
const settlementConfig = require('../src/settlementConfig');

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

async function api(method, url, body, token) {
  const res = await fetch(BASE + url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json = await res.json();
  return { code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token) {
  const out = await api(method, url, body, token);
  assert.strictEqual(out.code, 0, url + ' 应成功：' + out.message);
  return out.data;
}

async function waitHealthy() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE + '/api/health');
      if (res.ok) return;
    } catch (e) {
      // retry
    }
    await new Promise(function (resolve) { setTimeout(resolve, 200); });
  }
  throw new Error('服务启动超时');
}

(async function run() {
  let server = null;
  try {
    await store.init();
    if (USE_MYSQL) {
      if (!/_smoke/i.test(store.config.mysql.database)) {
        throw new Error('MySQL love deduction smoke 只允许 *_smoke 测试库');
      }
      await store.reset();
    }
    const userId = await store.runInScope(function (d) {
      settlementConfig.save(d, { adminId: 1, name: 'SMOKE' }, {
        level: 1,
        scopeId: '0',
        supplierRateBp: 7000,
        platformRateBp: 1000,
        promoterRateBp: 2000,
        commissionPoolRateBp: 2000,
        selfShareRateBp: 8000,
        referrerRateBp: 2000,
        techFeeMode: 'separate',
        taxRateBp: 0,
        settleDays: 7,
        afterSaleDays: 7,
        loveRate: 10,
        loveDeductMaxBp: 1000,
        autoConfirmDays: 15,
        exchangeEnabled: 1,
        donateEnabled: 1,
        allowProcessedFood: 0,
      });
      const user = d.users[0];
      loveValue.credit(d, {
        userId: user.userId,
        type: loveValue.TX_TYPE.COMMISSION,
        amount: 200,
        bucket: 'cash',
        refNo: 'SMOKE-LOVE-DEDUCT',
        remark: '购物抵扣测试余额',
      });
      return user.userId;
    });

    server = require('../src/app');
    await waitHealthy();
    const login = await call('POST', '/api/mp/auth/login', { code: 'love-deduction-smoke' });
    const token = login.token;
    const detail = await call('GET', '/api/mp/goods/detail?goodsId=1');
    const sku = detail.skus[0];
    const item = [{ goodsId: detail.goodsId, skuId: sku.skuId, qty: 1 }];

    const quote = await call('POST', '/api/mp/order/quote', {
      items: item,
      useLoveDeduct: true,
    }, token);
    assert.strictEqual(quote.selfBuy, false);
    assert.ok(quote.loveDeductFen > 0, '可兑余额应可抵扣');
    assert.ok(quote.loveDeductFen <= Math.floor(quote.totalAmount * 0.1),
      '抵扣不得超过货款 10%');
    assert.strictEqual(quote.payAmountAfterDeduct, quote.totalAmount - quote.loveDeductFen);
    ok('报价使用可兑爱心值，封顶货款 10%，不涉及运费');

    const order = await call('POST', '/api/mp/order/create', {
      items: item,
      fulfillType: 2,
      addressId: 1,
      shopId: detail.shopId,
      useLoveDeduct: true,
      idempotentKey: 'love-deduct-order',
    }, token);
    assert.strictEqual(order.loveDeductFen, quote.loveDeductFen);
    assert.strictEqual(order.payAmount,
      quote.totalAmount + order.freightAmount - quote.loveDeductFen);

    const afterCreate = await store.runInScope(function (d) {
      const snap = (d.settlementSnapshots || []).filter(function (row) {
        return row.orderNo === order.orderNo;
      })[0];
      const summary = loveValue.summaryOf(d, userId);
      return { snap: snap, summary: summary };
    });
    assert.strictEqual(afterCreate.summary.exchangeableBalance, 200 - quote.loveDeductLove);
    assert.strictEqual(afterCreate.snap.loveSubsidyFen, quote.loveDeductFen);
    assert.strictEqual(afterCreate.snap.supplierFen + afterCreate.snap.platformFen +
      afterCreate.snap.promoterFen, afterCreate.snap.amountFen);
    ok('订单扣减爱心值，结算快照由平台科目承担且三科目守恒');

    await call('POST', '/api/mp/order/pay', { orderNo: order.orderNo }, token);
    await call('POST', '/api/mp/order/cancel', {
      orderNo: order.orderNo,
      reason: '测试退款退回抵扣',
    }, token);
    const restored = await store.runInScope(function (d) {
      return loveValue.summaryOf(d, userId).exchangeableBalance;
    });
    assert.strictEqual(restored, 200, '取消退款应退回抵扣爱心值');
    await call('POST', '/api/mp/order/cancel', { orderNo: order.orderNo }, token);
    const restoredAgain = await store.runInScope(function (d) {
      return loveValue.summaryOf(d, userId).exchangeableBalance;
    });
    assert.strictEqual(restoredAgain, 200, '重复取消不能重复退回');
    ok('退款退回抵扣爱心值，重复取消幂等');

    await store.runInScope(function (d) {
      if (!d.distributors.some(function (row) { return Number(row.userId) === Number(userId); })) {
        d.distributors.push({
          userId: userId,
          inviteCode: 'LOVE01',
          inviterUserId: 0,
          bindTime: 0,
          status: 1,
          isLocked: true,
        });
      }
    });
    const conflict = await api('POST', '/api/mp/order/quote', {
      items: item,
      useLoveDeduct: true,
    }, token);
    assert.notStrictEqual(conflict.code, 0);
    assert.ok(conflict.message.indexOf('不能同时使用') > -1);
    ok('自购抵扣与爱心值抵扣互斥');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
    server.close();
    await store.close();
    process.exit(0);
  } catch (error) {
    if (server) server.close();
    try { await store.close(); } catch (e) { /* ignore */ }
    console.error('\n[FAIL] ' + error.message);
    console.error(error.stack);
    process.exit(1);
  }
})();

/**
 * 生产快照下单冒烟。
 *
 * 只允许在 *_smoke 数据库运行。优先使用生产数据中的「测试」商品和真实地址，
 * 走完整 HTTP 鉴权、库存扣减、订单主表/明细写回链路。
 */

const assert = require('assert');

const database = String(process.env.DB_NAME || '');
if (!/_smoke/i.test(database)) {
  console.error('[REFUSE] 只允许在 *_smoke 数据库运行，当前为 ' + database);
  process.exit(1);
}

process.env.PORT = process.env.XZ_PROD_ORDER_PORT || '8792';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';

const server = require('../src/app.js');
const store = require('../src/store.js');
const mysqlStore = require('../src/drivers/mysqlStore.js');
const auth = require('../src/auth.js');

const BASE = 'http://127.0.0.1:' + process.env.PORT;

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

async function waitHealthy() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE + '/api/health');
      const json = await res.json();
      if (res.ok && json.code === 0) return;
    } catch (e) {}
    await sleep(200);
  }
  throw new Error('服务启动超时');
}

(async function run() {
  let failed = null;
  try {
    await waitHealthy();
    const scope = await store.readScope({ cache: false });
    const d = scope.data;

    const user = (d.users || []).filter(function (u) {
      return (d.addresses || []).some(function (a) { return Number(a.userId) === Number(u.userId); });
    })[0];
    assert.ok(user, '生产快照中应有一个有效用户及其收货地址');
    const address = (d.addresses || []).filter(function (a) {
      return Number(a.userId) === Number(user.userId);
    })[0];

    const sellable = (d.goods || []).filter(function (g) {
      if (Number(g.status) !== 1 || !Number(g.shopId)) return false;
      return (d.skus || []).some(function (s) {
        return String(s.goodsId) === String(g.goodsId) && Number(s.stock) > 0;
      });
    });
    assert.ok(sellable.length, '生产快照中应有挂店且有库存的在售商品');
    const goods = sellable.filter(function (g) { return String(g.name).trim() === '测试'; })[0] || sellable[0];
    const sku = (d.skus || []).filter(function (s) {
      return String(s.goodsId) === String(goods.goodsId) && Number(s.stock) > 0;
    })[0];
    assert.ok(sku, '目标商品应有可售规格');

    const token = auth.signToken({
      scope: 'mp',
      userId: user.userId,
      openid: user.openid || '',
    }, 3600000);
    const res = await fetch(BASE + '/api/mp/order/create', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: JSON.stringify({
        fulfillType: 2,
        shopId: goods.shopId,
        addressId: address.addressId,
        idempotentKey: 'prod-snapshot-' + Date.now(),
        items: [{ goodsId: goods.goodsId, skuId: sku.skuId, qty: 1 }],
      }),
    });
    const json = await res.json();
    assert.strictEqual(json.code, 0, '生产快照立即购买应成功：' + json.message);
    assert.ok(json.data && json.data.orderNo, '应返回订单号');

    console.log(
      '  [PASS] 生产快照立即购买：' + goods.name + ' / SKU ' + sku.skuId +
      ' / 店铺 ' + goods.shopId + ' / 订单 ' + json.data.orderNo
    );
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
  } finally {
    if (server && server.close) server.close();
    try {
      await mysqlStore.close();
    } catch (e) {}
    setTimeout(function () { process.exit(failed ? 1 : 0); }, 200);
  }
})();

/**
 * 商家购买自己商品专项：
 * 主账号、门店 ownerUserId、绑定同一主店铺的子账号都必须被前台隐藏和后台拒绝。
 */

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8809;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-own-purchase-guard-' + Date.now());

process.env.PORT = String(PORT);
process.env.DB_DRIVER = 'json';
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'own-purchase-guard-secret';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';
delete process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD;

const store = require('../src/store');

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

async function api(method, url, body, token) {
  const res = await fetch(BASE + url, {
    method: method,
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
    } catch (e) {}
    await new Promise(function (resolve) { setTimeout(resolve, 200); });
  }
  throw new Error('服务启动超时');
}

(async function run() {
  let server = null;
  try {
    await store.init();
    server = require('../src/app');
    await waitHealthy();

    const ownerLogin = await call('POST', '/api/mp/auth/login', { code: 'own-guard-owner' });
    const ownerToken = ownerLogin.token;
    const ownerId = Number(ownerLogin.userInfo.userId);
    assert.strictEqual(ownerId, 1, '种子商户主账号应为 userId=1');

    const ownDetail = await call('GET', '/api/mp/goods/detail?goodsId=1', undefined, ownerToken);
    assert.strictEqual(ownDetail.isOwnGoods, true, '商品详情必须标记为自己店铺商品');
    const skuId = ownDetail.skus[0].skuId;

    const ownCart = await api('POST', '/api/mp/cart/add', {
      goodsId: 1, skuId: skuId, qty: 1,
    }, ownerToken);
    assert.strictEqual(ownCart.code, 40036, '主账号加购自己商品必须拒绝');
    assert.strictEqual(ownCart.message, '禁止购买自己店铺的商品');

    const ownQuote = await api('POST', '/api/mp/order/quote', {
      items: [{ goodsId: 1, skuId: skuId, qty: 1 }],
    }, ownerToken);
    assert.strictEqual(ownQuote.code, 40036, '主账号试算自己商品必须拒绝');

    const ownOrder = await api('POST', '/api/mp/order/create', {
      items: [{ goodsId: 1, skuId: skuId, qty: 1 }],
      fulfillType: 2,
    }, ownerToken);
    assert.strictEqual(ownOrder.code, 40036, '主账号提交自己商品订单必须拒绝');
    ok('主账号：详情标记、加购、试算和创建订单均被拦截');

    const buyerLogin = await call('POST', '/api/mp/auth/login', { code: 'multi:own-guard-buyer' });
    const buyerToken = buyerLogin.token;
    const buyerId = Number(buyerLogin.userInfo.userId);
    const shareGoods = await call(
      'GET', '/api/mp/distribute/share-goods?pageNum=1&pageSize=20', undefined, buyerToken
    );
    assert.ok(shareGoods.total > 0, '首次进入小摊也必须能看到可分享商品');
    ok('未创建分销身份的普通用户仍能读取选品货架');
    const address = await call('POST', '/api/mp/address/save', {
      name: '测试买家', phone: '13800007777',
      region: '湖南省 长沙市 岳麓区', detail: '测试路 77 号', isDefault: 1,
    }, buyerToken);
    const buyerDetail = await call('GET', '/api/mp/goods/detail?goodsId=1', undefined, buyerToken);
    assert.strictEqual(buyerDetail.isOwnGoods, false, '普通买家不能标记为商品所有者');
    const buyerOrder = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: 1, skuId: skuId, qty: 1 }],
      fulfillType: 2, addressId: address.addressId,
    }, buyerToken);
    assert.ok(buyerOrder.orderNo, '普通买家应能正常下单');
    ok('非商家账号可正常购买');

    await store.runInScope(function (d) {
      d.adminUsers.push({
        adminId: 999,
        account: 'guard_subaccount',
        password: 'not-used',
        name: '测试客服子账号',
        shopId: 1,
        farmerId: 0,
        mpUserId: buyerId,
        status: 1,
        roleCodes: ['AU'],
      });
    });

    const subDetail = await call('GET', '/api/mp/goods/detail?goodsId=1', undefined, buyerToken);
    assert.strictEqual(subDetail.isOwnGoods, true, '子账号绑定主店铺后必须识别为同店商家');
    const subCart = await api('POST', '/api/mp/cart/add', {
      goodsId: 1, skuId: skuId, qty: 1,
    }, buyerToken);
    assert.strictEqual(subCart.code, 40036, '子账号加购同店商品必须拒绝');
    const subOrder = await api('POST', '/api/mp/order/create', {
      items: [{ goodsId: 1, skuId: skuId, qty: 1 }],
      fulfillType: 2, addressId: address.addressId,
    }, buyerToken);
    assert.strictEqual(subOrder.code, 40036, '子账号创建同店商品订单必须拒绝');
    ok('客服等子账号绑定主店铺后，同样不能加购或下单');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
    server.close();
    await store.close();
    process.exit(0);
  } catch (error) {
    if (server) server.close();
    try { await store.close(); } catch (e) {}
    console.error('\n[FAIL] ' + error.message);
    console.error(error.stack);
    process.exit(1);
  }
})();

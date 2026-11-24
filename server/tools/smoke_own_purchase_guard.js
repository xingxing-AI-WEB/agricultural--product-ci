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

// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
process.env.PORT = String(PORT);
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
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
let skipped = 0;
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
    await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的数据污染断言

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
        account: 'guard_bound_user',
        password: 'not-used',
        name: '测试代管账号',
        shopId: 1,
        farmerId: 0,
        mpUserId: buyerId,
        status: 1,
        roleCodes: ['AU'],
      });
    });

    /*
     * ⚠️ 边界说明（plans/009）——读这条之前先读这段。
     *
     * 这里是在**测试内直接注入** adminUsers.mpUserId，验证的只是
     * 「映射层能落库 + identityOf 能识别同店身份」这条判定链路本身。
     *
     * 生产环境**没有任何接口写这个字段**，全库存恒为 0，所以：
     *   本条断言绿 ≠ 线上对「家人代管」的自购拦截已生效。
     *
     * 而且当前产品模型是「一家店一个工号」，根本不存在第二个操作人可绑；
     * 店主本人靠 farmers.user_id 就能被正确识别，不依赖这个字段。
     * 真实需求（家人代管）要先设计「一个店铺多个操作人」的模型，
     * 单列 mp_user_id 存不下多个历史微信号，见 plans/009。
     */
    const subDetail = await call('GET', '/api/mp/goods/detail?goodsId=1', undefined, buyerToken);
    assert.strictEqual(subDetail.isOwnGoods, true, '绑定同店身份后必须识别为同店商家');
    const subCart = await api('POST', '/api/mp/cart/add', {
      goodsId: 1, skuId: skuId, qty: 1,
    }, buyerToken);
    assert.strictEqual(subCart.code, 40036, '绑定同店身份后加购同店商品必须拒绝');
    const subOrder = await api('POST', '/api/mp/order/create', {
      items: [{ goodsId: 1, skuId: skuId, qty: 1 }],
      fulfillType: 2, addressId: address.addressId,
    }, buyerToken);
    assert.strictEqual(subOrder.code, 40036, '绑定同店身份后创建同店商品订单必须拒绝');
    // 文案里显式带上「测试注入」，让门禁日志自己说话，不靠读代码才能不被误读
    ok('绑定后的自购判定链路正确（测试注入 mpUserId；生产无写入方，见 plans/009）');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言' +
      (skipped ? '（另有 ' + skipped + ' 项 SKIP，见上方 [SKIP] 原因）' : ''));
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

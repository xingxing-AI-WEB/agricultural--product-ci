/**
 * 并发「立即购买」库存超卖拦截（双驱动）
 *
 * 用法：
 *   node tools/smoke_oversell.js                      # JSON 驱动（临时目录，天然干净）
 *   SMOKE_DRIVER=mysql node tools/smoke_oversell.js   # MySQL（独立 smoke 库，会 reset）
 *
 * 场景：同一 SKU 库存 S，并发发起 C 笔、每笔 qty=Q 的下单请求。
 * 期望：成功笔数 = floor(S/Q)，其余请求必须返回 40005（库存不足），
 *       最终库存 = S - 成功笔数 × Q，且永不为负。
 */

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8795;
const BASE = 'http://127.0.0.1:' + PORT;
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');

process.env.PORT = String(PORT);
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
  if (!process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_youxuan_smoke';
} else {
  process.env.XZ_DATA_DIR = path.join(os.tmpdir(), 'xz-oversell-' + Date.now());
  process.env.DB_DRIVER = 'json';
}
process.env.XZ_JWT_SECRET = 'oversell-secret';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
// 拉长待付款超时，避免后台 sweep 在并发窗口里释放库存干扰断言
process.env.XZ_ORDER_TIMEOUT_MS = String(10 * 60 * 1000);
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
// 本脚本自行创建登录用户并按 meUserId 充值；不继承 run_regression 的认领预置用户开关
process.env.XZ_ALLOW_OPENID_CLAIM = 'false';
process.env.NODE_ENV = 'test';

require(path.join(__dirname, '..', 'src', 'app.js'));

async function api(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, {
    method: method,
    headers: headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.json();
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health').then(function (r) { return r.json(); }).then(function (j) {
        if (j.code === 0) return resolve(j.data);
        throw new Error('health 返回异常');
      }).catch(function (e) {
        if (Date.now() > deadline) return reject(new Error('服务启动超时：' + e.message));
        setTimeout(poll, 200);
      });
    })();
  });
}

(async function run() {
  try {
    await waitHealthy(15000);
    if (USE_MYSQL) {
      const store = require(path.join(__dirname, '..', 'src', 'store'));
      await store.init();
      await store.reset();
    }

    const login = await api('POST', '/api/mp/auth/login', { code: 'oversell_code' });
    assert.strictEqual(login.code, 0, '登录应成功');
    const token = login.data.token;
    /*
     * 2026-12-04 修：记下真实登录用户 id。
     *
     * 种子用户（userId=1）的 openid 是空串，登录会**新建**一个用户，
     * 而下面「爱心值并发扣减」那段硬编码 credit 给 userId 1 ——
     * 于是余额充到用户 1 身上、请求却带着新用户的 token → summary 余额恒 0。
     * 这是夹具用错了人（同 smoke_fulfill 的 40403 同源），不是并发逻辑的问题。
     */
    const meUserId = Number(login.data.userInfo.userId);

    const detail = (await api('GET', '/api/mp/goods/detail?goodsId=20')).data;
    assert.ok(detail && detail.skus && detail.skus.length, '商品详情应含 SKU');
    const sku = detail.skus.filter(function (s) { return Number(s.stock) >= 30; })[0] || detail.skus[0];
    const qty = 30;
    const stockBefore = Number(sku.stock);
    const shopId = Number(detail.shopId);
    const rounds = Math.floor(stockBefore / qty);
    const concurrency = rounds + 3; // 至少多 3 个必失败请求

    console.log('并发下单测试：goodsId=' + detail.goodsId + ' skuId=' + sku.skuId +
      ' 库存=' + stockBefore + ' 每笔=' + qty + ' 并发=' + concurrency);
    assert.ok(rounds >= 1, '库存需至少够一笔测试');

    /*
     * 2026-12-04 补收货地址：快递下单必须有地址，否则每笔都 40003，
     * 测不到「超卖」这件事本身（原脚本只在没有地址校验的旧版本能跑）。
     */
    const addrRes = await api('POST', '/api/mp/address/save', {
      name: '超卖冒烟收货人', phone: '13800001234',
      region: '湖南省长沙市岳麓区', detail: '麓谷大道 88 号 12F', isDefault: 1,
    }, token);
    assert.strictEqual(addrRes.code, 0, '收货地址应创建成功：' + addrRes.message);
    const addressId = addrRes.data.addressId;

    const requests = [];
    for (let i = 0; i < concurrency; i++) {
      requests.push(api('POST', '/api/mp/order/create', {
        items: [{ goodsId: detail.goodsId, skuId: sku.skuId, qty: qty }],
        fulfillType: 2,
        shopId: shopId,
        addressId: addressId,
      }, token));
    }
    const results = await Promise.all(requests);

    const success = results.filter(function (r) { return r.code === 0; });
    const soldOut = results.filter(function (r) { return r.code === 40005; });
    const other = results.filter(function (r) { return r.code !== 0 && r.code !== 40005; });

    assert.strictEqual(other.length, 0,
      '并发下单不应出现其它错误：' + JSON.stringify(other.map(function (r) { return r.code + ':' + r.message; })));
    assert.strictEqual(success.length, rounds,
      '成功笔数应等于 floor(库存/每笔) = ' + rounds + '，实际 ' + success.length);
    assert.strictEqual(soldOut.length, concurrency - rounds,
      '其余请求应全部被库存拦截（40005），实际 ' + soldOut.length);

    const after = (await api('GET', '/api/mp/goods/detail?goodsId=' + detail.goodsId)).data;
    const skuAfter = after.skus.filter(function (s) { return String(s.skuId) === String(sku.skuId); })[0];
    const expected = stockBefore - rounds * qty;
    assert.ok(Number(skuAfter.stock) >= 0, '库存不能为负');
    assert.strictEqual(Number(skuAfter.stock), expected,
      '最终库存应为 ' + expected + '，实际 ' + skuAfter.stock);

    console.log('[PASS] 并发超卖拦截：库存 ' + stockBefore + ' → ' + skuAfter.stock +
      '；成功 ' + success.length + ' 笔，拦截 ' + soldOut.length + ' 笔（40005）');

    /*
     * 第二个并发场景：爱心支持（捐赠）扣爱心值。
     * 余额 50，两个请求各捐 30：只能成功一笔，另一笔必须余额不足；
     * 最终余额 20，任何时刻都不能为负 —— 验证 love_accounts.version 的 CAS。
     */
    const store = require(path.join(__dirname, '..', 'src', 'store'));
    const loveValue = require(path.join(__dirname, '..', 'src', 'loveValue'));
    await store.runInScope(function (d) {
      loveValue.credit(d, {
        userId: meUserId, type: 'admin_grant', amount: 50, loveRate: 10,
        refNo: 'sup-' + Date.now(), remark: '并发支持测试充值',
      });
    });
    const beforeSum = (await api('GET', '/api/mp/love/summary', undefined, token)).data;
    assert.strictEqual(Number(beforeSum.balance), 50, '测试余额应为 50');

    const donate = function () {
      return api('POST', '/api/mp/love/donate', { agreementAccepted: true, 
        amount: 30, targetFarmerId: 1, blessing: '加油，日子会越来越好',
      }, token);
    };
    const donated = await Promise.all([donate(), donate()]);
    const donateOk = donated.filter(function (r) { return r.code === 0; });
    const donateFail = donated.filter(function (r) { return r.code !== 0; });
    assert.strictEqual(donateOk.length, 1, '并发支持应只成功一笔，实际 ' + donateOk.length);
    assert.strictEqual(donateFail.length, 1, '另一笔应被余额校验拦下');
    assert.strictEqual(donateFail[0].code, 40072,
      '应返回 40072（爱心值余额不足），实际 ' + donateFail[0].code);

    const afterSum = (await api('GET', '/api/mp/love/summary', undefined, token)).data;
    assert.strictEqual(Number(afterSum.balance), 20, '最终余额应为 20，实际 ' + afterSum.balance);
    assert.ok(Number(afterSum.balance) >= 0, '爱心值不能为负');
    console.log('[PASS] 并发支持扣爱心值：余额 50 → ' + afterSum.balance +
      '；成功 1 笔，拦截 1 笔（40072）');

    console.log('驱动：' + (USE_MYSQL ? 'mysql' : 'json') + '，全部通过 ✅');
    process.exit(0);
  } catch (e) {
    console.error('[FAIL] ' + (e && e.message));
    if (e && e.stack) console.error(e.stack);
    process.exit(1);
  }
})();

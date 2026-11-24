/**
 * 首次上架前的「店铺设置确认」专项。
 *
 * 背景：农户认证通过时系统自动建店，运费是平台默认值（3 元）。
 * 商家一次都没进过店铺设置就上架，买家会被按默认运费收钱，
 * 商家自己也说不清「这 3 块是系统给的还是我设的」。
 *
 * 断言：
 *   A 新建店（setupTime=0、无在售）→ 上架被 40310 拦下，工作台给出待办提示
 *   B 保存一次店铺设置 → 门槛解除，同一件商品可以上架
 *   C 老库/在营店（有成交史，setupTime=0）→ 不被拦，不会把在营商家锁死
 *   D 店里已有在售商品（setupTime=0）→ 上架新商品不被拦
 */
process.env.XZ_MFA_DEMO_CODE = '123456';

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8809;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-shop-setup-gate-' + Date.now());

process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'shop-setup-gate-secret';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_PAY_MODE = 'mock';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';

const store = require('../src/store');
const farmerProfile = require('../src/farmerProfile');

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
      // 继续等
    }
    await new Promise(function (r) { setTimeout(r, 200); });
  }
  throw new Error('服务启动超时');
}

/** 把店铺改回「从没确认过设置」的初始态 */
function resetSetup(d, shopId, patch) {
  const shop = (d.shops || []).filter(function (s) {
    return Number(s.shopId) === Number(shopId);
  })[0];
  assert.ok(shop, '门店不存在：' + shopId);
  shop.setupTime = 0;
  Object.assign(shop, patch || {});
  return shop;
}

(async function run() {
  try {
    console.log('店铺设置确认 · 首次上架门槛专项');
    console.log('========================================================');
    await store.init();

    const server = require('../src/app');
    await waitHealthy();
    await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的数据污染断言

    const login = await call('POST', '/api/mp/auth/login', { code: 'shop-setup-gate' });
    const token = login.token;
    const uid = Number((login.userInfo && login.userInfo.userId) || login.userId || 0);
    assert.ok(uid > 0, '登录应返回 userId');
    ok('商家微信账户登录（userId=' + uid + '）');

    const fx = await store.runInScope(function (d) {
      const farmer = d.farmers[0];
      farmer.userId = uid;
      farmer.certStatus = 1;
      const shop = farmerProfile.createShopForFarmer(d, farmer);
      shop.status = 1;
      shop.ownerUserId = uid;
      shop.freightTemplateId = 0;
      shop.soldCount = 0;
      shop.phone = shop.phone || '13800009999';
      shop.address = shop.address || '湖南省长沙市测试路 1 号';
      shop.businessHours = shop.businessHours || '08:00-19:00';

      const own = d.goods.filter(function (g) {
        return Number(g.farmerId) === Number(farmer.farmerId);
      });
      assert.ok(own.length, '种子里应有该农户的商品');
      own.forEach(function (g) { g.status = 0; g.stock = 8; });
      const first = own[0];

      // 第二件商品：验证「店里已有在售商品时不再拦」
      const clone = JSON.parse(JSON.stringify(first));
      const maxId = (d.goods || []).reduce(function (m, g) {
        return Math.max(m, Number(g.goodsId) || 0);
      }, 0);
      clone.goodsId = maxId + 1;
      clone.name = String(first.name || '商品') + '（二号）';
      clone.status = 1;
      clone.stock = 8;
      if (Array.isArray(clone.skus)) {
        clone.skus.forEach(function (s, i) {
          s.skuId = clone.goodsId * 100 + i + 1;
          s.goodsId = clone.goodsId;
          s.stock = 8;
        });
      }
      d.goods.push(clone);
      if (!d.seq) d.seq = {};
      d.seq.goods = clone.goodsId;

      return {
        farmerId: Number(farmer.farmerId),
        shopId: Number(shop.shopId),
        goodsId: Number(first.goodsId),
        goods2Id: Number(clone.goodsId),
      };
    });
    assert.strictEqual(fx.shopId > 0, true);
    ok('准备数据：认证通过 + 自动建店（未确认设置）+ 两件待上架商品');

    /* ---------------------------------------------------------------- A 新店 */
    const ctxA = await call('GET', '/api/mp/merchant/context', undefined, token);
    assert.strictEqual(ctxA.shopSetupDone, false, '新店应判定为「设置未确认」');
    ok('工作台上下文：shopSetupDone=false');

    assert.ok(/3\.00/.test(String(ctxA.shopSetupFeeText || '')),
      '默认运费应显示为 ¥3.00，实际：' + ctxA.shopSetupFeeText);
    ok('待办提示带上默认运费：' + ctxA.shopSetupFeeText);

    const shopA = await call('GET', '/api/mp/merchant/shop', undefined, token);
    assert.strictEqual(shopA.setupDone, false);
    assert.strictEqual(Number(shopA.deliveryFeeFen), 300);
    ok('店铺设置页：setupDone=false，回显默认运费 3 元');

    // 先把「二号」商品下架，保证没有别的在售商品
    await store.runInScope(function (d) {
      (d.goods || []).forEach(function (g) {
        if (Number(g.shopId) === fx.shopId) g.status = 0;
      });
      return null;
    });

    const blocked = await api('POST', '/api/mp/merchant/goods/status',
      { goodsId: fx.goodsId, status: 1 }, token);
    assert.strictEqual(blocked.code, 40310, '未确认设置时应返回 40310，实际：' + blocked.code);
    assert.ok(/店铺设置/.test(String(blocked.message || '')), '文案应指引去店铺设置：' + blocked.message);
    ok('未确认设置时上架被拦：' + blocked.code + ' ' + blocked.message);

    /* ---------------------------------------------------------------- B 确认后放行 */
    const saved = await call('POST', '/api/mp/merchant/shop/save', {
      name: '测试小店',
      phone: '13800009999',
      address: '湖南省长沙市测试路 1 号',
      businessHours: '08:00-19:00',
      deliveryFeeFen: 0,
      freeDeliveryFen: 0,
      minOrderFen: 2000,
    }, token);
    assert.strictEqual(saved.setupDone, true, '保存后应返回 setupDone=true');
    assert.ok(Number(saved.setupTime) > 0);
    ok('保存店铺设置：setupTime 已写入');

    const ctxB = await call('GET', '/api/mp/merchant/context', undefined, token);
    assert.strictEqual(ctxB.shopSetupDone, true);
    assert.ok(/免运费/.test(String(ctxB.shopSetupFeeText || '')),
      '改成 0 元后应显示免运费，实际：' + ctxB.shopSetupFeeText);
    ok('工作台待办消失，运费口径跟着改成：' + ctxB.shopSetupFeeText);

    const onSale = await call('POST', '/api/mp/merchant/goods/status',
      { goodsId: fx.goodsId, status: 1 }, token);
    assert.strictEqual(Number(onSale.status), 1);
    ok('确认设置后同一件商品可正常上架');

    /* ---------------------------------------------------------------- C 老店兼容 */
    await store.runInScope(function (d) {
      resetSetup(d, fx.shopId, { soldCount: 3 });
      (d.goods || []).forEach(function (g) {
        if (Number(g.shopId) === fx.shopId) g.status = 0;
      });
      return null;
    });
    const legacy = await call('POST', '/api/mp/merchant/goods/status',
      { goodsId: fx.goodsId, status: 1 }, token);
    assert.strictEqual(Number(legacy.status), 1);
    ok('有成交史的老店（setupTime 缺失）不被拦，在营商家不会被锁死');

    /* ---------------------------------------------------------------- D 已有在售 */
    await store.runInScope(function (d) {
      resetSetup(d, fx.shopId, { soldCount: 0 });
      (d.goods || []).forEach(function (g) {
        if (Number(g.goodsId) === fx.goods2Id) g.status = 1;
        if (Number(g.goodsId) === fx.goodsId) g.status = 0;
      });
      return null;
    });
    const second = await call('POST', '/api/mp/merchant/goods/status',
      { goodsId: fx.goodsId, status: 1 }, token);
    assert.strictEqual(Number(second.status), 1);
    ok('店里已有在售商品时，上架新商品不再要求先确认设置');

    console.log('========================================================');
    console.log('全部通过：' + passed + ' 项');
    if (server && typeof server.close === 'function') server.close();
    await harness.close(); // 关连接池，否则 MySQL 模式下进程不退出（断言全绿却 exit=124）
    process.exit(0);
  } catch (err) {
    console.error('FAILED:', err && err.message);
    console.error(err && err.stack);
    await harness.close();
    process.exit(1);
  }
})();

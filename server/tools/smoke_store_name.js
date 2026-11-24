/**
 * 店名规则专项（2026-11-20）
 *
 * 背景：入驻表单第一个字段早年叫「农户 / 农场名称」，建店只能取联系人姓名拼
 * 「X的小店」；表单后来改名成「店铺名称」（如「星云卖瓜」），规则没跟着改，
 * 于是审核通过后店里挂的是「肖作龙的小店」—— 商家自己起的名字被丢掉了。
 *
 * 这里锁住四条：
 *   ① 新建店 = 入驻填的店铺名称（不再取联系人）
 *   ② 老数据（旧规则店名 + 商家没确认过设置）→ 建店入口自动纠正
 *   ③ 商家已确认设置（setupTime>0）→ 名字可能是他自己改的，不动
 *   ④ 商家改名 / 运营改名 → 两边互相同步，买家端与运营端不会各显示一个
 *
 * 用法：node tools/smoke_store_name.js
 * 只跑 JSON 临时目录，不碰开发库/MySQL。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_DIR = path.join(os.tmpdir(), 'xz-storename-' + Date.now());
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  process.env.XZ_DATA_DIR = DATA_DIR;
}

const store = require('../src/store');
const farmerProfile = require('../src/farmerProfile');
const farmerStore = require('../src/farmerStore');

let passed = 0;
function ok(msg) { passed += 1; console.log('  [PASS] ' + msg); }

function farmer(id, name, contactName) {
  return {
    farmerId: id, userId: id, name: name, contactName: contactName,
    phone: '1380000' + String(id).padStart(4, '0'), certStatus: 1,
    regionJson: ['湖南省', '湘西州', '十八洞村'], regionFull: '湖南省 湘西州 十八洞村',
    story: '自家种的瓜', materials: [],
  };
}

(async function run() {
  await harness.prepare();

  /* ① 新店名 = 店铺名称 */
  await store.runInScope(function (d) {
    d.farmers = [farmer(201, '星云卖瓜', '肖作龙')];
    d.shops = [];
    d.farmerStores = [];
    d.pickupPoints = [];
    const shop = farmerProfile.createShopForFarmer(d, d.farmers[0]);
    assert.strictEqual(shop.name, '星云卖瓜', '店名应取店铺名称，实际：' + shop.name);
    const st = (d.farmerStores || []).filter(function (s) { return Number(s.farmerId) === 201; })[0];
    assert.ok(st, '应同时建出门店');
    assert.strictEqual(st.storeName, '星云卖瓜', '门店名应与门店一致，实际：' + st.storeName);
    ok('新建店：店铺名称「星云卖瓜」= 店名 / 门店名（不再是「肖作龙的小店」）');
    return true;
  });

  /* ② 旧规则店名 + 未确认设置 → 自动纠正 */
  await store.runInScope(function (d) {
    const f = d.farmers[0];
    const shop = d.shops.filter(function (s) { return Number(s.farmerId) === 201; })[0];
    shop.name = '肖作龙的小店';
    shop.setupTime = 0;
    const st = d.farmerStores.filter(function (s) { return Number(s.farmerId) === 201; })[0];
    st.storeName = '肖作龙的小店';
    farmerProfile.createShopForFarmer(d, f);
    assert.strictEqual(shop.name, '星云卖瓜', '历史店名应自愈，实际：' + shop.name);
    assert.strictEqual(st.storeName, '星云卖瓜', '门店名应一起自愈，实际：' + st.storeName);
    ok('历史店名自愈：肖作龙的小店 → 星云卖瓜（商家没确认过设置）');
    return true;
  });

  /* ③ 商家确认过设置 → 不改名 */
  await store.runInScope(function (d) {
    const f = d.farmers[0];
    const shop = d.shops.filter(function (s) { return Number(s.farmerId) === 201; })[0];
    shop.name = '肖作龙的小店';
    shop.setupTime = Date.now();
    farmerProfile.createShopForFarmer(d, f);
    assert.strictEqual(shop.name, '肖作龙的小店', '商家确认过设置的名字不能被覆盖，实际：' + shop.name);
    ok('商家确认过设置（setupTime>0）：名字保持不动');
    return true;
  });

  /* ④ 商家改名 → 同步运营端 */
  await store.runInScope(function (d) {
    const shop = d.shops.filter(function (s) { return Number(s.farmerId) === 201; })[0];
    // 改名前的真实状态：商家端和运营端都还是旧名
    shop.name = '星云卖瓜';
    const st0 = d.farmerStores.filter(function (s) { return Number(s.farmerId) === 201; })[0];
    st0.storeName = '星云卖瓜';
    const prev = '星云卖瓜';
    const n = farmerStore.syncStoreNameOfShop(d, shop, '星云生态瓜园', prev);
    const st = d.farmerStores.filter(function (s) { return Number(s.farmerId) === 201; })[0];
    assert.strictEqual(n, 1, '应同步 1 行门店');
    assert.strictEqual(st.storeName, '星云生态瓜园', '运营端应看到新名，实际：' + st.storeName);
    ok('商家改名同步运营端：门店名 → 星云生态瓜园');
    return true;
  });

  /* ⑤ 运营改名 → 同步买家端；商家自己改过的不同步 */
  await store.runInScope(function (d) {
    const shop = d.shops.filter(function (s) { return Number(s.farmerId) === 201; })[0];
    const st = d.farmerStores.filter(function (s) { return Number(s.farmerId) === 201; })[0];
    shop.name = '星云生态瓜园';
    st.storeName = '星云生态瓜园';
    const done = farmerStore.syncShopNameOfStore(d, st, '星云瓜园旗舰', '星云生态瓜园');
    assert.strictEqual(done, true, '两边一致时应同步');
    assert.strictEqual(shop.name, '星云瓜园旗舰', '买家端应看到新名，实际：' + shop.name);
    // 商家端已改成别的名字时，运营改名不回写，避免互相覆盖
    shop.name = '星云瓜园';
    farmerStore.syncShopNameOfStore(d, st, '运营专用名', '星云生态瓜园');
    assert.strictEqual(shop.name, '星云瓜园', '商家自己改过的名字不能被运营覆盖，实际：' + shop.name);
    ok('运营改名同步买家端；商家已改过的名字不被覆盖');
    return true;
  });

  await harness.close();
  console.log('');
  console.log('全部通过：' + passed + ' 项');
  process.exit(0);
})().catch(async function (e) {
  console.error('');
  console.error('[FAIL] ' + (e && e.message || e));
  try { await harness.close(); } catch (e2) {}
  process.exit(1);
});

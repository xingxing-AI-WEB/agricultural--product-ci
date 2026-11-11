/** 真实数据导入器离线校验：不连接数据库、不执行 --apply。 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const bootstrap = require('./bootstrap_real_data');

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

function merchant(index) {
  return {
    farmerId: index,
    merchantKey: 'merchant-' + index,
    name: '测试商家 ' + index,
    contactName: '测试联系人 ' + index,
    phone: '1380000000' + index,
    province: '湖南省',
    city: '长沙市',
    district: '岳麓区',
    village: '测试村 ' + index,
    disabilityType: '肢体残疾',
    disabilityLevel: index,
    story: '这是用于离线校验的测试故事。',
    certStatus: 1,
  };
}

function fixture() {
  const merchants = [1, 2, 3].map(merchant);
  const shops = merchants.map(function (row) {
    return {
      shopId: row.farmerId,
      farmerId: row.farmerId,
      name: row.name + '直供店',
      address: row.province + row.city + row.district + row.village,
      businessHours: '08:00-19:00',
      deliveryEnabled: 1,
      deliveryFeeFen: 300,
      freeDeliveryFen: 4900,
      minOrderFen: 0,
    };
  });
  const goods = [];
  merchants.forEach(function (row) {
    for (let i = 0; i < 2; i++) {
      goods.push({
        goodsId: row.farmerId * 10 + i,
        farmerId: row.farmerId,
        name: row.name + '商品 ' + i,
        categoryKey: 'fruit',
        priceFen: 1000 + i,
        stock: 10 + i,
        goodsType: 1,
        specs: ['500g', '1kg'],
        images: ['/assets/images/goods-apple.jpg'],
        description: '测试商品简介',
      });
    }
  });
  return { merchants, shops, goods };
}

(function run() {
  try {
    console.log('真实数据导入器离线校验');
    console.log('========================================================');
    const data = fixture();
    const result = bootstrap.validateManifest(data, {
      categories: [{ categoryKey: 'fruit' }],
    });
    assert.strictEqual(result.ok, true, result.errors.join('; '));
    assert.strictEqual(result.counts.merchants, 3);
    assert.strictEqual(result.counts.goods, 6);
    assert.strictEqual(result.counts.publishable, 6);
    ok('3 商家 / 3 门店 / 每商家 2 商品校验通过');

    const broken = JSON.parse(JSON.stringify(data));
    broken.goods.pop();
    broken.goods.push(Object.assign({}, broken.goods[0], { goodsId: 999, stock: -1 }));
    const rejected = bootstrap.validateManifest(broken, { categories: [] });
    assert.strictEqual(rejected.ok, false);
    assert.ok(rejected.errors.some(function (error) { return error.indexOf('2-3') > -1; }));
    assert.ok(rejected.errors.some(function (error) { return error.indexOf('stock') > -1; }));
    ok('任一商家商品数量或库存非法时整批拒绝');

    const codes = bootstrap.generateCodes(data.merchants);
    assert.strictEqual(codes.length, 3);
    assert.strictEqual(new Set(codes.map(function (row) { return row.code; })).size, 3);
    codes.forEach(function (row) { assert.ok(/^\d{6}$/.test(row.code)); });
    const built = bootstrap.buildRecords(data, codes);
    assert.strictEqual(built.farmers.length, 3);
    assert.strictEqual(built.shops.length, 3);
    assert.strictEqual(built.goods.length, 6);
    assert.strictEqual(built.skus.length, 12);
    assert.ok(built.farmers.every(function (row) { return row.enrollCode.length === 6 && row.userId === 0; }));
    assert.ok(built.goods.every(function (row) { return row.status === 1 && row.shopId > 0; }));
    ok('生成唯一 6 位认领码，并自动上架资料完整商品');

    const communityPlan = require('../src/communityData').plan({
      farmers: built.farmers,
      shops: built.shops,
      goods: built.goods,
      skus: built.skus,
    });
    assert.strictEqual(communityPlan.communityGoodsMissing.length, 0,
      '真实数据启动时不应补回 seed 101~110 社区商品');
    ok('真实数据快照不会触发 seed 社区商品回填');

    const rerunCodes = bootstrap.generateCodes(data.merchants, built.farmers);
    assert.deepStrictEqual(
      rerunCodes.map(function (row) { return row.code; }),
      codes.map(function (row) { return row.code; }),
      '未认领时重跑必须复用同一批认领码'
    );
    ok('未认领状态下重跑复用认领码，不重复生成');

    const builtAgain = bootstrap.buildRecords(data, codes);
    assert.deepStrictEqual(
      built.goods.map(function (row) { return [row.goodsId, row.status, row.shopId]; }),
      builtAgain.goods.map(function (row) { return [row.goodsId, row.status, row.shopId]; })
    );
    ok('相同 manifest 重复构建不会改变商品归属与上架结果');

    const source = require('../src/seed').buildSeed();
    const preserved = {};
    ['categories', 'roles', 'adminUsers', 'freightTemplates', 'settlementConfigs',
      'auditLogs', 'materialLogs'].forEach(function (key) { preserved[key] = source[key]; });
    const next = bootstrap.clearBusinessData(source, preserved, built);
    assert.strictEqual(next.orders.length, 0);
    assert.strictEqual(next.users.length, 0);
    assert.strictEqual(next.storyVideos.length, 0);
    assert.strictEqual(next.exposures.length, 0);
    assert.ok(next.adminUsers.length > 0);
    assert.ok(next.adminUsers.every(function (admin) {
      return (admin.roleCodes || []).indexOf('AU') === -1 && !Number(admin.shopId || 0) && !Number(admin.farmerId || 0);
    }));
    assert.ok(next.roles.length === source.roles.length);
    assert.ok(next.categories.length === source.categories.length);
    assert.ok(next.freightTemplates.length === source.freightTemplates.length);
    ok('清业务数据时保留平台账号/角色/分类/运费/结算配置，并移除旧商家账号与运行数据');

    source.users.push({ userId: 9, openid: 'claimed-merchant' });
    const claimedCodes = codes.map(function (row, index) {
      return Object.assign({}, row, { claimedUserId: index === 0 ? 9 : 0 });
    });
    const claimedBuilt = bootstrap.buildRecords(data, claimedCodes);
    const rerun = bootstrap.clearBusinessData(source, preserved, claimedBuilt);
    assert.strictEqual(rerun.users.length, 1);
    assert.strictEqual(rerun.users[0].userId, 9);
    assert.strictEqual(rerun.farmers[0].userId, 9);
    ok('已认领商家重跑时保留对应微信用户映射，不清成孤立 farmer.userId');

    const noManifest = spawnSync(process.execPath, [
      path.join(__dirname, 'bootstrap_real_data.js'),
      '--manifest',
      path.join(os.tmpdir(), 'definitely-missing-real-data-' + Date.now() + '.json'),
      '--dry-run',
    ], { encoding: 'utf8' });
    assert.notStrictEqual(noManifest.status, 0);
    assert.ok(String(noManifest.stderr).indexOf('manifest 不存在') > -1);
    ok('无 manifest 时拒绝执行');

    const applyWithoutManifest = spawnSync(process.execPath, [
      path.join(__dirname, 'bootstrap_real_data.js'),
      '--apply',
    ], { encoding: 'utf8' });
    assert.notStrictEqual(applyWithoutManifest.status, 0);
    assert.ok(String(applyWithoutManifest.stderr).indexOf('必须显式提供 --manifest') > -1);
    ok('--apply 必须同时显式提供 --manifest');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
  } catch (error) {
    console.error('\n[FAIL] ' + error.message);
    console.error(error.stack);
    process.exit(1);
  }
})();

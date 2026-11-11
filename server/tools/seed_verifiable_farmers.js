#!/usr/bin/env node
/**
 * Replace legacy demo farmers with the four public-video-verifiable merchants
 * supplied in 残疾人供货人名单.md.
 *
 * Default is dry-run. Apply is explicit and requires the target database name.
 * Phone, ID card, disability-card, street-address and disability-level fields
 * remain blank until the operator supplies evidence.
 */

const config = require('../src/config');
const store = require('../src/store');
const domainData = require('../src/domainData');
const verified = require('../src/verifiedFarmerData');

function hasFlag(name) {
  return process.argv.indexOf(name) > -1;
}

function arg(name) {
  const prefix = name + '=';
  const inline = process.argv.filter((value) => value.startsWith(prefix))[0];
  if (inline) return inline.slice(prefix.length);
  const index = process.argv.indexOf(name);
  return index > -1 ? process.argv[index + 1] : '';
}

function buildReplacement() {
  const goodsRows = verified.goodsStories();
  return {
    farmers: verified.farmerStories(),
    shops: verified.shopStories(),
    goods: goodsRows.map((row) => row.goods),
    skus: goodsRows.flatMap((row) => row.skus),
  };
}

function report(data) {
  console.log('可核验农户数据预演');
  console.log('  目标数据库：' + config.mysql.database);
  console.log('  农户：' + data.farmers.map((row) => `${row.farmerId} ${row.contactName}`).join('、'));
  console.log('  店铺：' + data.shops.length + ' 家');
  console.log('  商品：' + data.goods.length + ' 件 / SKU：' + data.skus.length + ' 个');
  console.log('  公开视频来源：残疾人供货人名单.md');
  console.log('  手机号、身份证、残疾证、详细门牌、残疾等级：未提供，保持空白');
}

async function inspect() {
  await store.init();
  const scope = await store.readScope();
  const d = scope.data;
  const data = {
    farmers: (d.farmers || []).length,
    shops: (d.shops || []).length,
    goods: (d.goods || []).length,
    orders: (d.orders || []).length,
    storyVideos: (d.storyVideos || []).length,
  };
  console.log('当前数据：' + JSON.stringify(data));
}

async function apply(data) {
  await store.init();
  const result = await store.runInScope(async (d) => {
    const farmerIds = new Set(data.farmers.map((row) => Number(row.farmerId)));
    const oldStoryVideos = (d.storyVideos || []).length;
    let unboundVideos = 0;

    (d.storyVideos || []).forEach((video) => {
      if (farmerIds.has(Number(video.farmerId))) return;
      video.enabled = false;
      video.farmerId = 0;
      video.shopId = 0;
      video.goodsId = 0;
      video.primaryGoodsId = 0;
      unboundVideos += 1;
    });
    d.storyVideoGoods = [];
    d.goodsQualificationBindings = [];
    d.farmerQualifications = [];

    d.farmers = data.farmers;
    d.shops = data.shops;
    d.goods = data.goods;
    d.skus = data.skus;
    d.farmerStores = [];
    d.pickupPoints = [];
    d.farmerIncome = [];
    d.farmerMaterials = data.farmers.map((farmer) => ({
      farmerId: farmer.farmerId,
      certStatus: 1,
      submitTime: Date.now(),
      auditTime: Date.now(),
      auditReason: '公开视频经营场景可核验；证件材料待补充',
      materialDeleted: true,
      materials: [],
    }));

    if (!d.seq) d.seq = {};
    d.seq.farmer = Math.max(Number(d.seq.farmer || 0), 104);
    d.seq.shop = Math.max(Number(d.seq.shop || 0), 104);
    d.seq.goods = Math.max(Number(d.seq.goods || 0), 1104);
    d.seq.farmerIncome = Math.max(Number(d.seq.farmerIncome || 0), 0);

    domainData.ensure(d);

    return {
      farmers: d.farmers.length,
      shops: d.shops.length,
      farmerStores: d.farmerStores.length,
      pickupPoints: d.pickupPoints.length,
      goods: d.goods.length,
      storyVideos: oldStoryVideos,
      unboundVideos,
    };
  });
  console.log('应用完成：' + JSON.stringify(result));
  const checkScope = await store.readScope();
  const d = checkScope.data;
  const check = (() => {
    const badShops = (d.shops || []).filter((shop) => {
      const farmer = (d.farmers || []).filter((row) => Number(row.farmerId) === Number(shop.farmerId))[0];
      return !farmer || Number(farmer.certStatus) !== 1;
    });
    const badGoods = (d.goods || []).filter((goods) => {
      const farmer = (d.farmers || []).filter((row) => Number(row.farmerId) === Number(goods.farmerId))[0];
      const shop = (d.shops || []).filter((row) => Number(row.shopId) === Number(goods.shopId))[0];
      return !farmer || !shop || Number(shop.farmerId) !== Number(goods.farmerId);
    });
    return {
      farmers: (d.farmers || []).length,
      certified: (d.farmers || []).filter((row) => Number(row.certStatus) === 1).length,
      shops: (d.shops || []).length,
      goods: (d.goods || []).length,
      badShops: badShops.length,
      badGoods: badGoods.length,
    };
  })();
  console.log('关系复核：' + JSON.stringify(check));
  if (check.badShops || check.badGoods) throw new Error('农户、店铺、商品关系复核失败');
}

(async function main() {
  const data = buildReplacement();
  report(data);
  await inspect();
  if (!hasFlag('--apply')) {
    console.log('\n当前为 dry-run。确认无误后执行：');
    console.log('  node tools/seed_verifiable_farmers.js --apply --confirm-database=' + config.mysql.database);
    return;
  }
  if (arg('--confirm-database') !== config.mysql.database) {
    throw new Error('必须用 --confirm-database=' + config.mysql.database + ' 明确确认目标库');
  }
  await apply(data);
})().then(async () => {
  await store.close();
  process.exit(0);
}).catch(async (error) => {
  console.error('[FAIL] ' + error.message);
  try { await store.close(); } catch {}
  process.exit(1);
});

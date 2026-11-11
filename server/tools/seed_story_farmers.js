/**
 * 批次 G：4 位故事视频供货人入数据（幂等回填）
 *
 * 背景：肖作龙提供 4 条真实残疾人故事视频（竖版 mp4），需要把对应的 4 位
 * 供货人（农户档案 + 最小在售品 + 社区直供点）灌进当前库 —— 老库的
 * farmers/shops/goods 集合是 seed 初始化时快照的，直接改 seed.js 不会生效。
 *
 * 补什么（与 seed.js 同源，按 farmerId 15–18 / shopId 15–18 / goodsId 17–20）：
 *   - farmers 15–18（视障秀妈 / 单手强哥 / 阿远 / 无腿小军）
 *   - shops 15–18（社区直供点，shopId = farmerId，与 1–8 同规则）
 *   - goods 17–20 + skus（每个农户 1 款最小在售品，故事流只收有货的农户）
 *
 * 不补什么：videoUrl/videoPoster/videoDurationSec 一律走运营端
 * 「故事视频」上传链路（POST /api/admin/upload/video + /api/admin/farmer/video），
 * 保持「上传即生效」的真实路径，不在脚本里编地址。
 *
 * 用法：
 *   node tools/seed_story_farmers.js            # 只体检、只报告（默认）
 *   node tools/seed_story_farmers.js --apply    # 真的写库
 *
 * JSON 驱动是进程内镜像：脚本写完后正在运行的后端需重启才能读到。
 */

const store = require('../src/store');
const scope = require('../src/scope');
const seed = require('../src/seed');

const APPLY = process.argv.indexOf('--apply') > -1;

const FARMER_IDS = [15, 16, 17, 18];
const SHOP_IDS = [15, 16, 17, 18];
const GOODS_IDS = [17, 18, 19, 20];

/** 与 seed.buildGoods 保持同构（只处理本批次的 4 款） */
function buildGoodsRow(g) {
  const farmer = seed.FARMERS.filter(function (f) { return f.farmerId === g.farmerId; })[0] || seed.FARMERS[0];
  const shop = seed.SHOPS.filter(function (s) { return s.shopId === g.farmerId; })[0];
  const mainImage = seed.IMG[g.img];
  const skus = g.specs.map(function (s, i) {
    return {
      skuId: g.id * 100 + i + 1,
      goodsId: g.id,
      specName: s[0],
      price: s[1],
      stock: s[2],
      soldCount: Math.round(g.sold / g.specs.length),
    };
  });
  return {
    goodsId: g.id,
    name: g.name,
    categoryId: g.cat,
    categoryKey: g.cat,
    farmerId: g.farmerId,
    farmerName: farmer.name,
    farmerRegion: farmer.regionFull,
    farmerDisability: farmer.disabilityType,
    farmerBusiness: farmer.businessType,
    price: g.price,
    originPrice: g.origin,
    mainImage: mainImage,
    images: [mainImage, seed.IMG[g.img === 'basket' ? 'fungus' : 'basket'], seed.IMG.honey],
    tags: g.handmade ? ['助残手作', '乡村振兴', '产地直发'] : ['助残直供', '乡村振兴', '产地直发'],
    isCharity: 1,
    isHandmade: g.handmade ? 1 : 0,
    soldCount: g.sold,
    soldText: '月销' + g.sold,
    stock: g.stock,
    status: 1,
    sort: 100 - g.id,
    services: ['快递配送', '坏果包赔'],
    desc: '来自' + farmer.regionFull + '的' + farmer.name + '，' + farmer.businessType + '直供，订单收益直达农户。',
    skus: skus,
    shopId: shop ? shop.shopId : 0,
    lng: shop ? shop.lng : 0,
    lat: shop ? shop.lat : 0,
    geoHash: shop ? shop.geoHash : '',
    fulfillTypes: ['delivery'],
  };
}

async function main() {
  const target = store.describe();
  console.log('批次 G · 故事视频供货人回填' + (APPLY ? '（--apply 已写库）' : '（预演，未改库；加 --apply 生效）'));
  console.log('  存储驱动：' + target.driver + '  →  ' + target.target);
  console.log('');

  await store.init();

  const plan = {
    farmers: seed.FARMERS.filter(function (f) { return FARMER_IDS.indexOf(f.farmerId) > -1; }),
    shops: seed.SHOPS.filter(function (s) { return SHOP_IDS.indexOf(s.shopId) > -1; }),
    goods: seed.RAW_GOODS.filter(function (g) { return GOODS_IDS.indexOf(g.id) > -1; }),
  };

  const outcome = await store.readScope().then(function (sc) {
    const todo = scope.run(sc.data, function () {
      const d = sc.data;
      const todo = {
        farmers: plan.farmers.filter(function (f) {
          return !(d.farmers || []).some(function (x) { return Number(x.farmerId) === Number(f.farmerId); });
        }),
        shops: plan.shops.filter(function (s) {
          return !(d.shops || []).some(function (x) { return Number(x.shopId) === Number(s.shopId); });
        }),
        goods: plan.goods.filter(function (g) {
          return !(d.goods || []).some(function (x) { return Number(x.goodsId) === Number(g.id); });
        }),
      };
      if (APPLY) {
        todo.farmers.forEach(function (f) { d.farmers.push(JSON.parse(JSON.stringify(f))); });
        todo.shops.forEach(function (s) { d.shops.push(JSON.parse(JSON.stringify(s))); });
        todo.goods.forEach(function (g) {
          const row = buildGoodsRow(g);
          d.goods.push(row);
          row.skus.forEach(function (sku) { d.skus.push(sku); });
        });
      }
      return todo;
    });
    const changed = todo.farmers.length + todo.shops.length + todo.goods.length > 0;
    if (!APPLY || !changed) return Promise.resolve({ todo: todo, changed: false });
    return sc.commit().then(function () { return { todo: todo, changed: true }; });
  });

  const todo = outcome.todo;
  console.log('  待补：农户 ' + todo.farmers.length + ' 位'
    + (todo.farmers.length ? '：' + todo.farmers.map(function (f) { return f.farmerId + '·' + f.name; }).join('、') : ''));
  console.log('        直供点 ' + todo.shops.length + ' 家 / 在售品 ' + todo.goods.length + ' 款（含 SKU）');
  console.log('');

  if (!outcome.changed) {
    if (APPLY) {
      console.log('  ✅ 数据已完整，无需修补（幂等：可重复执行）。');
    } else {
      console.log('  以上为预演结果，未修改任何数据。确认后执行：node tools/seed_story_farmers.js --apply');
    }
    return;
  }
  console.log('  ✅ 已写入 4 位供货人 + 4 个直供点 + 4 款在售品（含 SKU）。');
  console.log('  下一步：用运营端「故事视频」上传链路挂视频 →');
  console.log('    node tools/upload_story_videos.js <视频目录>');
  if (target.driver === 'json') {
    console.log('  ⚠ JSON 驱动有进程内快照，正在运行的后端需重启后才会读到本次修补。');
  }
}

main().catch(function (e) {
  console.error('[FAIL] ' + (e && e.message));
  process.exitCode = 1;
}).then(function () {
  return Promise.resolve(store.close()).catch(function () {});
});

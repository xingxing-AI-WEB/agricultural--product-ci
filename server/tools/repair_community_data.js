/**
 * v0.4 社区电商数据修补（门店 / 商品挂门店 / 社区自营商品）
 *
 * 现象（本脚本要解决的线上问题）：
 *   - 小程序结算页选不出「到店自提 / 商家配送」，提交时提示
 *     「部分商品未关联门店，暂时无法下单」；
 *   - 首页「身边的好店」为空、门店详情 404。
 * 原因：老库只跑过 `migrate_v04.js`（只加表加列），没有 v0.4 的门店数据，
 *   商品 `goods.shop_id` 全是 0；而 `backfill_v04.js` 明确「不猜商品归属」，
 *   运营端也没有「商品挂门店」入口 —— 于是下单链路整条断掉。
 *
 * 本脚本按 **seed.js 的确定性规则**补数（不是猜）：
 *   goods.farmer_id === shops.shop_id → 挂到该农户的「社区直供点」，
 *   并补齐门店坐标 / geo_hash / fulfill_types 与 v0.4 的城市门店自营商品。
 * 幂等：只补不删，已有 shop_id 的商品与已有门店不覆盖，可重复执行。
 *
 * 用法：
 *   node tools/repair_community_data.js            # 只体检、只报告（默认）
 *   node tools/repair_community_data.js --apply    # 真的写库
 *   DB_DRIVER=json node tools/repair_community_data.js --apply   # 离线数据目录
 *
 * 说明：MySQL 驱动下可直接对线上库执行（多实例共享同一份数据，无需重启服务）；
 *   JSON 驱动是进程内内存镜像，脚本改完需要重启后端进程才会生效。
 */

const store = require('../src/store');
const communityData = require('../src/communityData');

const APPLY = process.argv.indexOf('--apply') > -1;

async function main() {
  const target = store.describe();
  console.log('v0.4 社区电商数据修补' + (APPLY ? '（--apply 已写库）' : '（预演，未改库；加 --apply 生效）'));
  console.log('  存储驱动：' + target.driver + '  →  ' + target.target);
  console.log('');

  await store.init();
  const out = await communityData.runRepair(store, APPLY);
  const p = out.plan;

  console.log('  体检结果：');
  console.log('    · 门店：现有 ' + p.shopsTotal + ' 家，缺失 ' + p.shopsMissing.length + ' 家'
    + (p.shopsMissing.length ? '：' + p.shopsMissing.map(function (s) { return s.shopId + '·' + s.name; }).join('、') : ''));
  console.log('    · 商品：共 ' + p.goodsTotal + ' 件，其中 ' + p.goodsLinked + ' 件有门店归属');
  console.log('      待挂门店 ' + p.goodsToLink.length + ' 件'
    + (p.goodsToLink.length
      ? '：' + p.goodsToLink.map(function (r) { return '#' + r.goods.goodsId + r.goods.name + '→' + r.shop.name; }).join('、')
      : ''));
  console.log('      社区自营商品缺失 ' + p.communityGoodsMissing.length + ' 件'
    + (p.communityGoodsMissing.length
      ? '：' + p.communityGoodsMissing.map(function (g) { return '#' + g.goodsId + g.name; }).join('、')
      : ''));
  if (p.unlinkableGoods.length) {
    console.log('      ⚠ 无法自动归属（需人工挂门店）' + p.unlinkableGoods.length + ' 件：'
      + p.unlinkableGoods.map(function (g) { return '#' + g.goodsId + g.name + '（farmerId=' + g.farmerId + '）'; }).join('、'));
    console.log('        说明：这类商品没有对应的农户门店，不会自动归属；请运营端补建门店后再挂。');
  }
  console.log('');

  if (!p.needed) {
    console.log('  ✅ 数据已完整，无需修补（幂等：可重复执行）。');
    return;
  }

  if (!APPLY) {
    console.log('  以上为预演结果，未修改任何数据。确认后执行：node tools/repair_community_data.js --apply');
    return;
  }

  const r = out.result;
  console.log('  ✅ 已修补：' + communityData.describe(p, r));
  console.log('     门店 +' + r.shopsInserted + ' 家 / 商品挂门店 ' + r.goodsLinked + ' 件 / 社区自营商品 +'
    + r.communityGoodsInserted + ' 件（SKU +' + r.skusInserted + '）');
  if (target.driver === 'json') {
    console.log('  ⚠ JSON 驱动有进程内快照，正在运行的后端需重启后才会读到本次修补。');
  }
  console.log('  建议自测：node tools/smoke_api.js （履约 / 下单链路）');
}

main().catch(function (e) {
  console.error('[FAIL] ' + (e && e.code ? e.code + ' ' : '') + (e && e.message));
  process.exitCode = 1;
}).then(function () {
  return Promise.resolve(store.close()).catch(function () {});
});

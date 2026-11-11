/**
 * 旧商品媒体回填（《商品详情处理方案》第二阶段）
 *
 * MySQL 环境可只用 sql/migrate_goods_media.sql；本脚本两种驱动都能跑，
 * 用于 JSON 演示库与「SQL 回填后再兜一次」的场景。
 *
 * 幂等：已有媒体行的商品会跳过，不会重复插入。
 *
 * 用法：
 *   node tools/migrate_goods_media.js            # 只看将要回填多少商品
 *   node tools/migrate_goods_media.js --apply    # 实际写入
 */

const store = require('../src/store');
const goodsMedia = require('../src/goodsMedia');

async function main() {
  const apply = process.argv.indexOf('--apply') > -1;
  await store.init();
  const result = await store.runInScope(function (d) {
    const goodsList = d.goods || [];
    let todo = 0;
    let done = 0;
    let skipped = 0;
    const details = [];
    goodsList.forEach(function (g) {
      const has = goodsMedia.listOf(d, g.goodsId).length > 0;
      if (has) { skipped += 1; return; }
      const derived = goodsMedia.derived(g);
      if (!derived.length) { skipped += 1; return; }
      todo += 1;
      if (apply) {
        goodsMedia.syncFromLegacy(d, g);
        done += 1;
      }
      if (details.length < 10) {
        details.push('  · goodsId=' + g.goodsId + ' 图片 ' +
          derived.filter(function (x) { return x.type === 'image'; }).length +
          ' 张 / 视频 ' + (derived.some(function (x) { return x.type === 'video'; }) ? 1 : 0));
      }
    });
    return { total: goodsList.length, todo: todo, done: done, skipped: skipped, details: details };
  });
  console.log('商品总数：' + result.total);
  console.log('待回填：' + result.todo + '，已写入：' + result.done + '，跳过：' + result.skipped);
  result.details.forEach(function (line) { console.log(line); });
  if (!apply) console.log('\n（演练模式：加 --apply 才会写入）');
}

main().then(function () {
  return store.close && store.close();
}).catch(function (e) {
  console.error('回填失败：', e.message);
  process.exit(1);
});

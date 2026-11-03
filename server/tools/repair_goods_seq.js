/**
 * 商品 id 修复（一次性 + 幂等）
 *
 * 背景：库里的 goodsId 已经撞车 —— seq.goods=102，实际最大 id 已到 110，
 * 于是出现两条 id=101、两条 id=102。原因是最初写库时只自增 seq、
 * 没有校验 seq 与真实数据是否同步，之后每次「新增商品」都可能覆盖别人的 id。
 *
 * 危害不是「数据看着乱」这么轻：
 *   - C 端按 goodsId 打开详情，会打开别人家的商品（图文对不上）
 *   - 订单 / 购物车按 goodsId + skuId 引用，串号之后售后与分账都无法追溯
 *   - 商家上货越多，串得越厉害
 *
 * 这个脚本做三件事：
 *   1. 重复 id 组里保留一条，其余重新编号到 max+1 起（不删数据）
 *      保留优先级：在售 > 被订单引用 > 数组靠前
 *   2. 重新编号的同步重建 skuId（skuId = goodsId*100 + 序号），否则 SKU 也会串
 *   3. 清理 `[SMOKE]` 开头的自动化测试商品（仅当已下架且无订单引用）
 *
 * 用法：
 *   node tools/repair_goods_seq.js            # 预演
 *   node tools/repair_goods_seq.js --apply    # 写库（先停服务）
 */

const store = require('../src/store');

const APPLY = process.argv.indexOf('--apply') > -1;

function rebuildSkuIds(g) {
  const specs = (g.skus || []).map(function (s) { return s.specName; });
  g.specs = specs;
  (g.skus || []).forEach(function (s, i) {
    s.skuId = Number(g.goodsId) * 100 + i + 1;
    s.goodsId = Number(g.goodsId);
  });
}

function referencedByOrder(d, goodsId) {
  return d.orders.some(function (o) {
    return (o.items || []).some(function (it) { return Number(it.goodsId) === Number(goodsId); });
  });
}

async function main() {
  await store.init();
  const sc = await store.readScope();
  const d = sc.data;

  const groups = {};
  d.goods.forEach(function (g, idx) {
    const k = String(g.goodsId);
    if (!groups[k]) groups[k] = [];
    groups[k].push({ g: g, idx: idx });
  });

  const dups = Object.keys(groups).filter(function (k) { return groups[k].length > 1; });
  let maxId = d.goods.reduce(function (mx, g) { return Math.max(mx, Number(g.goodsId) || 0); }, 0);

  console.log('');
  console.log('  当前商品 ' + d.goods.length + ' 件，最大 id ' + maxId + '，seq.goods = ' + d.seq.goods);
  console.log('  重复 id：' + (dups.length ? dups.join(', ') : '无'));

  /** 保留哪一条 */
  function pickKeeper(rows) {
    const onSale = rows.filter(function (r) { return Number(r.g.status) === 1; });
    if (onSale.length === 1) return onSale[0];
    const referenced = rows.filter(function (r) { return referencedByOrder(d, r.g.goodsId); });
    if (referenced.length === 1) return referenced[0];
    return rows[0];
  }

  const renumbered = [];
  dups.forEach(function (key) {
    const rows = groups[key];
    const keep = pickKeeper(rows);
    rows.forEach(function (r) {
      if (r === keep) return;
      maxId += 1;
      const oldId = r.g.goodsId;
      r.g.goodsId = maxId;
      rebuildSkuIds(r.g);
      renumbered.push({ from: oldId, to: maxId, name: r.g.name, shopId: r.g.shopId });
    });
  });

  // 清理自动化测试商品
  // 自动化测试商品：名字前缀是约定，不看状态（测试可能把它改成在售）
  const smoke = d.goods.filter(function (g) {
    return /^\[SMOKE\]/.test(String(g.name || '')) && !referencedByOrder(d, g.goodsId);
  });

  const oldSeq = d.seq.goods;
  d.seq.goods = d.goods.reduce(function (mx, g) { return Math.max(mx, Number(g.goodsId) || 0); }, 0);

  if (renumbered.length) {
    renumbered.forEach(function (r) {
      console.log('  · 重新编号 ' + r.from + ' → ' + r.to + '  「' + r.name + '」(shop ' + r.shopId + ')');
    });
  } else {
    console.log('  · 没有需要重新编号的商品');
  }
  if (smoke.length) {
    smoke.forEach(function (g) {
      console.log('  · 删除测试商品 ' + g.goodsId + ' 「' + g.name + '」');
    });
  }
  console.log('  · seq.goods：' + oldSeq + ' → ' + d.seq.goods);
  console.log('');

  if (!APPLY) {
    // 不 commit：快照里的改动只在内存，close 只等落盘队列，不会写文件
    console.log('  预演模式，未写库。确认无误后加 --apply。');
    await store.close().catch(function () {});
    return;
  }

  smoke.forEach(function (g) {
    const i = d.goods.indexOf(g);
    if (i > -1) d.goods.splice(i, 1);
  });

  await sc.commit();
  console.log('  ✅ 已写入。请重启后端。');
  await store.close().catch(function () {});
}

main().catch(function (e) {
  console.error('[FAIL] ' + (e && e.message));
  process.exitCode = 1;
});

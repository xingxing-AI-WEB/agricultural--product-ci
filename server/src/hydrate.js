/**
 * 快照补链：把分散存储的行按业务关系重新挂回同一批对象
 *
 * 为什么需要：SKU 既在 `d.skus`（扁平表，供 findSku / 加购 / 库存扣减用），
 * 也挂在 `d.goods[].skus`（商品详情 / 列表用）。如果两处是不同的对象，
 * 一处改了另一处看不到，写库也会漏 —— 这里统一成同一批引用。
 */

function relinkSkus(d) {
  const byGoods = {};
  (d.skus || []).forEach(function (s) {
    (byGoods[s.goodsId] = byGoods[s.goodsId] || []).push(s);
  });
  (d.goods || []).forEach(function (g) {
    g.skus = (byGoods[g.goodsId] || []).sort(function (a, b) { return a.skuId - b.skuId; });
  });
  return d;
}

module.exports = { relinkSkus };

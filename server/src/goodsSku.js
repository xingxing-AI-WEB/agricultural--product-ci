/**
 * 商品规格（SKU）唯一同步入口。
 *
 * skuId 是购物车、订单与分账引用的稳定键。编辑规格时优先按 skuId 合并，
 * 其次按规格名匹配；只有确实新增的规格才分配新 id，不能按数组下标复用。
 */

function normalizeSpecs(specs) {
  const seen = {};
  const out = [];
  (Array.isArray(specs) ? specs : []).forEach(function (value) {
    const spec = String(value || '').trim().slice(0, 40);
    if (!spec || seen[spec]) return;
    seen[spec] = true;
    out.push(spec);
  });
  return out.length ? out : ['默认'];
}

function rebuild(g, specs, priceFen, stock, skuRows, catalogSkus) {
  const list = normalizeSpecs(specs);
  const rows = Array.isArray(skuRows) ? skuRows : [];
  const catalog = Array.isArray(catalogSkus) ? catalogSkus : [];
  const oldById = {};
  const oldByName = {};
  (g.skus || []).forEach(function (sku) {
    oldById[String(sku.skuId)] = sku;
    oldByName[String(sku.specName)] = sku;
  });

  const used = {};
  const occupied = {};
  catalog.forEach(function (sku) {
    if (Number(sku.goodsId) !== Number(g.goodsId)) {
      occupied[String(sku.skuId)] = true;
    }
  });
  let maxId = (g.skus || []).concat(catalog).reduce(function (max, sku) {
    return Math.max(max, Number(sku.skuId) || 0);
  }, 0);
  const fallbackStock = Math.max(0, Math.round(Number(stock) || 0));
  const perStock = list.length ? Math.max(0, Math.round(fallbackStock / list.length)) : fallbackStock;

  g.specs = list;
  g.skus = list.map(function (spec, index) {
    const input = rows.filter(function (row) {
      return String(row && (row.spec || row.specName) || '') === spec;
    })[0] || rows[index] || {};
    let skuId = Number(input.skuId || 0);
    if (!oldById[String(skuId)]) skuId = Number((oldByName[spec] || {}).skuId || 0);
    if (!skuId || used[skuId]) {
      /*
       * 新商品优先使用 goodsId 派生号段。生产库已有历史 skuId=1，
       * 若新商品再从 1 开始分配，会撞主键并让整次商品保存回滚。
       * 号段被旧数据占用时再退到全局最大值之后，保证跨商品唯一。
       */
      const preferred = Number(g.goodsId) * 100 + index + 1;
      if (preferred > 0 && !used[preferred] && !occupied[String(preferred)]) {
        skuId = preferred;
      } else {
        maxId += 1;
        while (used[maxId] || occupied[String(maxId)]) maxId += 1;
        skuId = maxId;
      }
    }
    used[skuId] = true;
    const old = oldById[String(skuId)] || oldByName[spec] || {};
    const rawPrice = input.priceFen !== undefined
      ? input.priceFen
      : (input.price !== undefined ? input.price : priceFen);
    const rawStock = input.stock !== undefined ? input.stock : perStock;
    const price = Number(rawPrice);
    const rowStock = Number(rawStock);
    return {
      skuId: skuId,
      goodsId: Number(g.goodsId),
      specName: spec,
      price: Number.isFinite(price) ? Math.max(0, Math.round(price)) : Math.max(0, Math.round(Number(priceFen) || 0)),
      stock: Number.isFinite(rowStock) ? Math.max(0, Math.round(rowStock)) : perStock,
      soldCount: Number(old.soldCount || input.soldCount || 0),
    };
  });

  if (g.skus.length) {
    g.price = Math.min.apply(null, g.skus.map(function (sku) { return sku.price; }));
    g.stock = g.skus.reduce(function (sum, sku) { return sum + sku.stock; }, 0);
  }
  return g;
}

function sync(d, g) {
  if (!d.skus) d.skus = [];
  d.skus = d.skus
    .filter(function (sku) { return Number(sku.goodsId) !== Number(g.goodsId); })
    .concat(g.skus || []);
}

module.exports = { normalizeSpecs, rebuild, sync };

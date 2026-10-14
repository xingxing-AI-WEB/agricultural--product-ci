/**
 * 购物车 Store
 * 规则（需求文档 6.1）：
 *  - 判重键 goodsId + skuId；已存在则累加，不存在则新增且 checked = true
 *  - 单 SKU 上限 99；数量减到 0 自动移除（交互上用「撤销」而非二次确认，Q7）
 *  - TabBar 角标 = Σ qty（不区分勾选）；「去结算(n)」= 已勾选条目数
 *  - 失效商品（下架/售罄）自动取消勾选、置灰、不计入合计
 */

const config = require('../config/index');
const { createStore } = require('./store');
const { genId } = require('../utils/util');

const MAX_QTY = config.const.MAX_CART_QTY;

const store = createStore({ items: [] }, { persistKey: 'xz_cart' });

function getItems() {
  return store.getState().items || [];
}

function setItems(list) {
  store.setState({ items: list });
}

/** 新增 / 合并 */
function add(payload, qty) {
  const q = Math.max(1, Math.min(MAX_QTY, parseInt(qty, 10) || 1));
  const list = getItems().slice();
  const idx = list.findIndex(function (i) {
    return String(i.goodsId) === String(payload.goodsId) && String(i.skuId) === String(payload.skuId);
  });

  if (idx > -1) {
    const merged = Math.min(MAX_QTY, list[idx].qty + q);
    list[idx] = Object.assign({}, list[idx], {
      qty: merged,
      checked: true,
      invalid: false,
      price: payload.price,
      stock: payload.stock,
      name: payload.name,
      image: payload.image,
      farmerName: payload.farmerName,
      tag: payload.tag,
      spec: payload.spec,
      // v0.4 社区电商：门店归属随单落库，结算页据此分流履约方式
      shopId: Number(payload.shopId || 0),
      isCommunity: Number(payload.shopId || 0) > 0,
      fulfillTypes: payload.fulfillTypes || [],
    });
  } else {
    list.push({
      cartId: genId('c'),
      goodsId: payload.goodsId,
      skuId: payload.skuId,
      spec: payload.spec,
      price: payload.price,
      stock: payload.stock,
      name: payload.name,
      image: payload.image,
      farmerName: payload.farmerName,
      tag: payload.tag,
      // v0.4 社区电商：门店归属随单落库，结算页据此分流履约方式
      shopId: Number(payload.shopId || 0),
      isCommunity: Number(payload.shopId || 0) > 0,
      fulfillTypes: payload.fulfillTypes || [],
      qty: q,
      checked: true,
      invalid: false,
      addedAt: Date.now(),
    });
  }
  setItems(list);
  return idx > -1 ? { merged: true, qty: list[idx].qty } : { merged: false, qty: q };
}

function remove(cartIds) {
  const ids = Array.isArray(cartIds) ? cartIds : [cartIds];
  setItems(
    getItems().filter(function (i) {
      return ids.indexOf(i.cartId) === -1;
    })
  );
}

function updateQty(cartId, qty) {
  const q = parseInt(qty, 10) || 0;
  if (q <= 0) {
    remove(cartId);
    return 0;
  }
  const capped = Math.min(MAX_QTY, q);
  setItems(
    getItems().map(function (i) {
      return i.cartId === cartId ? Object.assign({}, i, { qty: capped }) : i;
    })
  );
  return capped;
}

function toggle(cartId, checked) {
  setItems(
    getItems().map(function (i) {
      if (i.cartId !== cartId) return i;
      if (i.invalid) return i;
      return Object.assign({}, i, { checked: typeof checked === 'boolean' ? checked : !i.checked });
    })
  );
}

function toggleAll(checked) {
  setItems(
    getItems().map(function (i) {
      return Object.assign({}, i, { checked: i.invalid ? false : checked });
    })
  );
}

function clear() {
  setItems([]);
}

/** 下单成功后移除已购条目 */
function removeSelected() {
  setItems(
    getItems().filter(function (i) {
      return !i.checked;
    })
  );
}

/** 拉取最新价格/库存后刷新本地（标记失效） */
function refreshFromGoods(goodsMap) {
  const list = getItems().map(function (i) {
    const g = goodsMap[i.goodsId];
    if (!g) return Object.assign({}, i, { invalid: true, checked: false });
    const sku = (g.skus || []).filter(function (s) { return String(s.skuId) === String(i.skuId); })[0];
    const offline = g.status !== 1;
    const stock = sku ? sku.stock : g.stock;
    const invalid = offline || !sku || stock <= 0;
    const priceChanged = sku && sku.price !== i.price;
    return Object.assign({}, i, {
      invalid: invalid,
      checked: invalid ? false : i.checked,
      price: sku ? sku.price : i.price,
      stock: stock,
      name: g.name,
      image: g.mainImage,
      priceChanged: !!priceChanged,
      // v0.4 社区电商：透传门店归属，结算页据此分流履约方式
      shopId: Number(g.shopId || 0),
      isCommunity: Number(g.shopId || 0) > 0,
      fulfillTypes: g.fulfillTypes || [],
    });
  });
  setItems(list);
}

/* ---------------- 派生量 ---------------- */

function count() {
  return getItems().reduce(function (s, i) { return s + i.qty; }, 0);
}

function selectedItems() {
  return getItems().filter(function (i) { return i.checked && !i.invalid; });
}

function selCount() {
  return selectedItems().length;
}

function selQty() {
  return selectedItems().reduce(function (s, i) { return s + i.qty; }, 0);
}

function selTotal() {
  return selectedItems().reduce(function (s, i) { return s + i.price * i.qty; }, 0);
}

function allChecked() {
  const its = getItems().filter(function (i) { return !i.invalid; });
  return its.length > 0 && its.every(function (i) { return i.checked; });
}

module.exports = {
  getItems: getItems,
  add: add,
  remove: remove,
  updateQty: updateQty,
  toggle: toggle,
  toggleAll: toggleAll,
  clear: clear,
  removeSelected: removeSelected,
  refreshFromGoods: refreshFromGoods,
  subscribe: store.subscribe,
  count: count,
  selCount: selCount,
  selQty: selQty,
  selTotal: selTotal,
  allChecked: allChecked,
  selectedItems: selectedItems,
};

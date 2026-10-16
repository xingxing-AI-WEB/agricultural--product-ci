/**
 * 购物车
 * - 角标 = 全部数量；「去结算(n)」= 已勾选条目数；合计只算勾选项
 * - 数量减到 0 自动移除，使用「撤销」Toast 而非二次确认弹窗（Q7）
 * - 失效商品（下架/售罄）自动取消勾选、置灰、不计入合计
 */

const api = require('../../api/mp');
const cart = require('../../store/cart');
const money = require('../../utils/money');
const track = require('../../utils/track');

const UNDO_MS = 5000;

Page({
  data: {
    list: [],
    totalText: '0.00',
    selCount: 0,
    allChecked: false,
    cartCount: 0,
    manage: false,
    loaded: false,
    undoItem: null,
  },

  onLoad: function () {
    const self = this;
    this._unsub = cart.subscribe(function () {
      self.render();
    });
    this.render();
  },

  onShow: function () {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 2 });
    }
    this.render();
    this.refreshFromServer();
  },

  onUnload: function () {
    if (this._unsub) this._unsub();
    if (this._undoTimer) clearTimeout(this._undoTimer);
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    this.refreshFromServer().then(function () {
      wx.stopPullDownRefresh();
    });
  },

  /** 渲染（从本地 store 派生，即时反馈） */
  render: function () {
    const items = cart.getItems();
    const list = items.map(function (i) {
      return Object.assign({}, i, { priceText: money.fen2yuan(i.price) });
    });
    this.setData({
      list: list,
      totalText: money.fen2yuan(cart.selTotal()),
      selCount: cart.selCount(),
      allChecked: cart.allChecked(),
      cartCount: cart.count(),
      loaded: true,
    });
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().refreshBadge();
    }
  },

  /** 静默刷新价格 / 库存 / 失效态 */
  refreshFromServer: function () {
    const self = this;
    const ids = cart.getItems().map(function (i) { return i.goodsId; });
    if (!ids.length) return Promise.resolve();
    return api
      .getGoodsBatch({ goodsIds: ids.join(',') })
      .then(function (map) {
        cart.refreshFromGoods(map || {});
        self.render();
      })
      .catch(function () {});
  },

  /* ---------------- 选择与数量 ---------------- */

  onToggle: function (e) {
    const id = e.currentTarget.dataset.id;
    cart.toggle(id);
    this.render();
    track.track('cart_check', { selCount: cart.selCount(), selTotal: cart.selTotal() }, 'cart');
  },

  onToggleAll: function () {
    cart.toggleAll(!this.data.allChecked);
    this.render();
    track.track('cart_check', { all: true, selCount: cart.selCount(), selTotal: cart.selTotal() }, 'cart');
  },

  onQtyChange: function (e) {
    const id = e.currentTarget.dataset.id;
    cart.updateQty(id, e.detail.value);
    this.render();
    track.track('cart_qty_change', { cartId: id, qty: e.detail.value }, 'cart');
  },

  /** 数量已是 1 仍点减号 → 移除（带撤销） */
  onQtyMinus: function (e) {
    const id = e.currentTarget.dataset.id;
    this.removeWithUndo(id);
  },

  onQtyOverMax: function () {
    // stepper 的 max 已按库存封顶（refreshFromServer 同步库存），这里给统一解释
    wx.showToast({ title: '已达可购上限（库存或 99 件封顶）', icon: 'none' });
  },

  onDelete: function (e) {
    const id = e.currentTarget.dataset.id;
    this.removeWithUndo(id);
  },

  /* ---------------- 移除 + 撤销 ---------------- */

  removeWithUndo: function (cartId) {
    const items = cart.getItems();
    const index = items.findIndex(function (i) { return i.cartId === cartId; });
    if (index === -1) return;
    const snapshot = Object.assign({}, items[index]);

    cart.remove(cartId);
    this.render();

    const self = this;
    this.setData({ undoItem: snapshot });
    if (this._undoTimer) clearTimeout(this._undoTimer);
    this._undoTimer = setTimeout(function () {
      self.setData({ undoItem: null });
    }, UNDO_MS);
  },

  onUndo: function () {
    const item = this.data.undoItem;
    if (!item) return;
    if (this._undoTimer) clearTimeout(this._undoTimer);
    // 通过公开 API 重新合并（保持 store 单一写入口）
    cart.add(
      {
        goodsId: item.goodsId,
        skuId: item.skuId,
        spec: item.spec,
        price: item.price,
        stock: item.stock,
        name: item.name,
        image: item.image,
        farmerName: item.farmerName,
        tag: item.tag,
        shopId: item.shopId || 0,
        fulfillTypes: item.fulfillTypes || [],
      },
      item.qty
    );
    this.setData({ undoItem: null });
    this.render();
    wx.showToast({ title: '已恢复', icon: 'none' });
  },

  /* ---------------- 管理模式 ---------------- */

  onToggleManage: function () {
    this.setData({ manage: !this.data.manage });
  },

  onDeleteSelected: function () {
    if (!cart.selCount()) {
      wx.showToast({ title: '请先勾选商品', icon: 'none' });
      return;
    }
    const n = cart.selCount();
    const self = this;
    wx.showModal({
      title: '删除商品',
      content: '确定删除已勾选的 ' + n + ' 件商品吗？',
      confirmColor: '#2E6B4A',
      success: function (res) {
        if (res.confirm) {
          cart.removeSelected();
          self.render();
          wx.showToast({ title: '已删除', icon: 'none' });
        }
      },
    });
  },

  /* ---------------- 跳转 ---------------- */

  onSettle: function () {
    if (!cart.selCount()) {
      wx.showToast({ title: '请先勾选商品', icon: 'none' });
      return;
    }
    track.track('cart_settle_click', { selCount: cart.selCount(), selTotal: cart.selTotal() }, 'cart');
    wx.navigateTo({ url: '/pages/order-confirm/index?from=cart' });
  },

  onGoShopping: function () {
    track.track('cart_empty_click', {}, 'cart');
    wx.switchTab({ url: '/pages/home/index' });
  },

  onGoodsTap: function (e) {
    const id = e.currentTarget.dataset.id;
    // 失效商品（下架 / 售罄 / 已删除）不要跳详情：跳过去只会看到「商品不存在或已删除」，
    // 回到购物车却还在列表里，用户会以为商品还在卖（反馈里的第 1 个问题就是这个观感）。
    const item = cart.getItems().filter(function (i) { return String(i.goodsId) === String(id); })[0];
    if (item && item.invalid) {
      wx.showToast({ title: '该商品已失效，请在「管理」里删除后重新选购', icon: 'none' });
      return;
    }
    wx.navigateTo({ url: '/pages/goods-detail/index?goodsId=' + id + '&from=cart' });
  },
});

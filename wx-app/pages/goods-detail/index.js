/**
 * 商品详情
 * - 沉浸式顶部浮层（固定实心，Q4 不做透明→实心过渡）
 * - 内容区上浮压在主图上
 * - 规格单选（默认第 1 项）；数量 1~99 且不超过库存
 * - 加购按「商品 + 当前规格」合并，成功后不跳转
 */

const api = require('../../api/mp');
const cart = require('../../store/cart');
const money = require('../../utils/money');
const track = require('../../utils/track');
const config = require('../../config/index');

Page({
  data: {
    goodsId: '',
    from: '',
    statusBarHeight: 20,
    loading: true,
    notFound: false,
    offline: false,
    // 商品
    images: [],
    imageIndex: 0,
    name: '',
    tags: [],
    services: [],
    desc: '',
    skus: [],
    skuIndex: 0,
    spec: '',
    priceText: '0.00',
    originText: '',
    soldText: '',
    stock: 0,
    soldOut: false,
    farmer: null,
    qty: 1,
    maxQty: 99,
    cartCount: 0,
  },

  onLoad: function (query) {
    const g = getApp().globalData || {};
    this.setData({
      goodsId: (query && query.goodsId) || '',
      from: (query && query.from) || 'home_rec',
      statusBarHeight: g.statusBarHeight || 20,
    });
    this.loadDetail();
  },

  onShow: function () {
    this.setData({ cartCount: cart.count() });
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  loadDetail: function () {
    const self = this;
    this.setData({ loading: true, notFound: false, offline: false });
    return api
      .getGoodsDetail({ goodsId: this.data.goodsId })
      .then(function (d) {
        if (!d) {
          self.setData({ loading: false, notFound: true });
          return;
        }
        if (d.status !== 1) {
          self.setData({ loading: false, offline: true, name: d.name });
          return;
        }
        const skuIndex = 0;
        const sku = d.skus[skuIndex] || { price: d.price, stock: d.stock, spec: '' };
        self.setData({
          loading: false,
          notFound: false,
          offline: false,
          images: d.images || [],
          imageIndex: 0,
          name: d.name,
          tags: d.tags || [],
          services: d.services || [],
          desc: d.desc || '',
          skus: d.skus || [],
          skuIndex: skuIndex,
          spec: sku.spec,
          priceText: money.fen2yuan(sku.price),
          originText: d.originPrice ? money.fen2yuan(d.originPrice) : '',
          soldText: d.soldText || '',
          stock: sku.stock,
          soldOut: sku.stock <= 0,
          farmer: d.farmer || null,
          qty: 1,
          // v0.4 社区电商：门店归属（加购随单落库，结算页据此分流履约方式）
          shopId: Number(d.shopId || 0),
          fulfillTypes: d.fulfillTypes || [],
          maxQty: Math.max(1, Math.min(config.const.MAX_CART_QTY, sku.stock)),
          cartCount: cart.count(),
        });
        track.track('goods_detail_view', { goodsId: d.goodsId, from: self.data.from }, 'goods-detail');
      })
      .catch(function () {
        self.setData({ loading: false, notFound: true });
      });
  },

  /* ---------------- 交互 ---------------- */

  onImageChange: function (e) {
    this.setData({ imageIndex: e.detail.current });
  },

  onSkuTap: function (e) {
    const index = Number(e.currentTarget.dataset.index);
    const sku = this.data.skus[index];
    if (!sku) return;
    const maxQty = Math.max(1, Math.min(config.const.MAX_CART_QTY, sku.stock));
    this.setData({
      skuIndex: index,
      spec: sku.spec,
      priceText: money.fen2yuan(sku.price),
      stock: sku.stock,
      soldOut: sku.stock <= 0,
      maxQty: maxQty,
      qty: Math.min(this.data.qty, maxQty),
    });
    track.track('spec_select', { goodsId: this.data.goodsId, skuId: sku.skuId, spec: sku.spec }, 'goods-detail');
  },

  onQtyChange: function (e) {
    const v = e.detail.value;
    this.setData({ qty: v });
    track.track('qty_change', { goodsId: this.data.goodsId, qty: v }, 'goods-detail');
  },

  onQtyOverMax: function () {
    wx.showToast({ title: '已达该规格库存上限', icon: 'none' });
  },

  /* ---------------- 加购 / 立即购买 ---------------- */

  currentSku: function () {
    return this.data.skus[this.data.skuIndex] || null;
  },

  onAddCart: function () {
    const sku = this.currentSku();
    if (!sku) return;
    if (skulessGuard(this.data)) return;
    if (this.data.soldOut) {
      wx.showToast({ title: '该规格暂时缺货', icon: 'none' });
      return;
    }
    cart.add(
      {
        goodsId: this.data.goodsId,
        skuId: sku.skuId,
        spec: sku.spec,
        price: sku.price,
        stock: sku.stock,
        name: this.data.name,
        image: this.data.images[0] || '',
        farmerName: this.data.farmer ? this.data.farmer.name : '',
        tag: this.data.tags[0] || '',
        shopId: this.data.shopId || 0,
        fulfillTypes: this.data.fulfillTypes || [],
      },
      this.data.qty
    );
    this.setData({ cartCount: cart.count() });
    track.track('add_to_cart', { goodsId: this.data.goodsId, skuId: sku.skuId, qty: this.data.qty, from: 'detail' }, 'goods-detail');
    wx.showToast({ title: '已加入购物车 · ' + this.data.name, icon: 'none', duration: 1800 });
  },

  onBuyNow: function () {
    const sku = this.currentSku();
    if (!sku) return;
    if (skulessGuard(this.data)) return;
    if (this.data.soldOut) {
      wx.showToast({ title: '该规格暂时缺货', icon: 'none' });
      return;
    }
    track.track('buy_now_click', { goodsId: this.data.goodsId, skuId: sku.skuId, qty: this.data.qty }, 'goods-detail');
    wx.navigateTo({
      url:
        '/pages/order-confirm/index?from=buynow&goodsId=' +
        this.data.goodsId +
        '&skuId=' +
        sku.skuId +
        '&qty=' +
        this.data.qty,
    });
  },

  onGoCart: function () {
    wx.switchTab({ url: '/pages/cart/index' });
  },

  onService: function () {
    wx.showToast({ title: '客服功能建设中', icon: 'none' });
  },

  onFarmerStory: function () {
    if (!this.data.farmer || !this.data.farmer.storyEntry) return;
    track.track('farmer_story_click', { farmerId: this.data.farmer.farmerId }, 'goods-detail');
    wx.navigateTo({ url: '/pages/farmer-story/index?farmerId=' + this.data.farmer.farmerId });
  },

  onBack: function () {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack({ delta: 1 });
    } else {
      wx.switchTab({ url: '/pages/home/index' });
    }
  },

  onHome: function () {
    wx.switchTab({ url: '/pages/home/index' });
  },

  /** 仅微信原生分享（Q6） */
  onShareAppMessage: function () {
    return {
      title: this.data.name || '乡助优选 · 助农好物',
      path: '/pages/goods-detail/index?goodsId=' + this.data.goodsId,
      imageUrl: this.data.images[0] || '',
    };
  },
});

function skulessGuard(data) {
  if (!data.skus || !data.skus.length) {
    wx.showToast({ title: '商品信息加载中，请稍后', icon: 'none' });
    return true;
  }
  return false;
}

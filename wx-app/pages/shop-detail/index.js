/**
 * 门店详情（M2 · LBS）
 *
 * 结构：门店头（距离 / 履约能力 / 营业信息） + 在售商品列表
 * 履约说明（自提点地址、备货时长、配送范围）在头部直接讲清，
 * 避免用户下单后才发现不能自提/不能配送。
 */

const api = require('../../api/mp');
const cart = require('../../store/cart');
const config = require('../../config/index');
const location = require('../../utils/location');
const track = require('../../utils/track');

Page({
  data: {
    shopId: 0,
    shop: null,
    goods: [],
    goodsCount: 0,

    /* 头部展示用的加工字段 */
    scoreText: '5.0',
    soldText: '',
    typeLabel: '',
    canPickup: false,
    canDelivery: false,
    pickupFeeText: '自提免配送费',
    deliveryFeeText: '',
    deliveryRangeText: '',
    hoursText: '',

    loading: false,
    failed: false,
  },

  onLoad: function (query) {
    const q = query || {};
    const shopId = parseInt(q.shopId, 10);
    if (!shopId) {
      this.setData({ failed: true });
      wx.showToast({ title: '缺少门店 ID', icon: 'none' });
      return;
    }
    this.setData({ shopId: shopId });
    this.location = null;

    // 定位用于算距离；拿不到不影响进店（服务端会回落默认城市）
    location.current({
      silent: true,
      done: function (loc) {
        this.location = loc;
        this.loadDetail();
      }.bind(this),
    });
    this.loadDetail();

    track.track('page_view', { pageName: 'shop_detail', shopId: shopId }, 'shop-detail');
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    const self = this;
    this.loadDetail().then(function () {
      wx.stopPullDownRefresh();
    });
  },

  loadDetail: function () {
    const self = this;
    if (this.data.loading) return Promise.resolve();
    this.setData({ loading: true, failed: false });

    const params = Object.assign({}, location.toParams(this.location), {
      shopId: this.data.shopId,
    });

    return api
      .getShopDetail(params)
      .then(function (res) {
        const shop = (res && res.shop) || null;
        if (!shop) throw new Error('门店不存在');
        const goods = (res && res.goods) || [];

        const canPickup = !!Number(shop.pickupEnabled);
        const canDelivery = !!Number(shop.deliveryEnabled);
        const free = Number(shop.freeDeliveryFen || 0);
        const fee = Number(shop.deliveryFeeFen || 0);

        self.setData({
          shop: shop,
          goods: goods,
          goodsCount: (res && res.goodsCount) || goods.length,
          scoreText: shop.score ? Number(shop.score).toFixed(1) : '5.0',
          soldText: shop.soldCount ? '已售 ' + shop.soldCount : '',
          typeLabel: shop.shopTypeLabel || config.SHOP_TYPE_LABEL[shop.shopType] || '门店',
          canPickup: canPickup,
          canDelivery: canDelivery,
          pickupFeeText: '自提免配送费',
          deliveryFeeText: canDelivery
            ? (free > 0 ? '满 ¥' + (free / 100).toFixed(2) + ' 免配送费' : '配送 ¥' + (fee / 100).toFixed(2))
            : '',
          deliveryRangeText: canDelivery && shop.deliveryRangeM
            ? shop.deliveryRangeM / 1000 + 'km 内配送'
            : '',
          hoursText: shop.businessHours ? '营业 ' + shop.businessHours : '',
          loading: false,
          failed: false,
        });
        wx.setNavigationBarTitle({ title: shop.name });
      })
      .catch(function (err) {
        self.setData({ loading: false, failed: true });
        if (err && err.message) wx.showToast({ title: err.message, icon: 'none' });
      });
  },

  /* ---------- 交互 ---------- */

  onCall: function () {
    const shop = this.data.shop;
    if (!shop || !shop.phone) {
      wx.showToast({ title: '该门店未留电话', icon: 'none' });
      return;
    }
    wx.makePhoneCall({ phoneNumber: shop.phone });
  },

  onGoodsTap: function (e) {
    const d = e.detail;
    wx.navigateTo({ url: '/pages/goods-detail/index?goodsId=' + d.goodsId + '&from=shop_detail' });
  },

  onGoodsAdd: function (e) {
    const g = e.detail.goods;
    if (!g || !g.defaultSku) {
      wx.showToast({ title: '该商品暂不支持快捷加购', icon: 'none' });
      return;
    }
    const sku = g.defaultSku;
    cart.add(
      {
        goodsId: g.goodsId,
        skuId: sku.skuId,
        spec: sku.spec,
        price: sku.price,
        stock: sku.stock,
        name: g.name,
        image: g.mainImage,
        farmerName: g.farmerName,
        tag: g.tag,
        shopId: g.shopId || 0,
        fulfillTypes: g.fulfillTypes || [],
      },
      1
    );
    wx.showToast({ title: '已加入购物车', icon: 'none' });
  },

  /** 只有一种履约方式时直接进履约选择，省一步（M3 接入后走完整流程） */
  onFulfillTap: function (e) {
    const t = Number(e.currentTarget.dataset.type);
    if (!t) return;
    track.track('shop_fulfill_enter', { shopId: this.data.shopId, fulfillType: t }, 'shop-detail');
    wx.showToast({
      title: '请在结算页选择' + (config.FULFILL_TEXT[t] || '履约方式'),
      icon: 'none',
    });
  },

  onRetry: function () {
    this.loadDetail();
  },

  onShareAppMessage: function () {
    const shop = this.data.shop || {};
    return {
      title: shop.name ? shop.name + ' · 乡助优选' : '乡助优选 · 身边的好店',
      path: '/pages/shop-detail/index?shopId=' + this.data.shopId,
    };
  },
});
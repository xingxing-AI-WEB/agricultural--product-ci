/**
 * 门店详情（M2 · LBS）
 *
 * 结构：门店头（距离 / 配送能力 / 营业信息） + 在售商品列表
 * 批次 4：履约只剩全国快递，头部直接讲清快递费与包邮门槛。
 */

const api = require('../../api/mp');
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
    canDelivery: false,
    deliveryFeeText: '',
    hoursText: '',
    /** 可被定向支持的农户（店铺商品挂农户时才有；纯商家自营店没有） */
    supportFarmerId: 0,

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

        const canDelivery = !!Number(shop.deliveryEnabled);
        const free = Number(shop.freeDeliveryFen || 0);
        const fee = Number(shop.deliveryFeeFen || 0);
        // 定向捐赠只能落到农户：店铺商品里带 farmerId 才有「支持这家店」入口
        const supportFarmerId = ((goods || []).filter(function (g) {
          return Number(g.farmerId) > 0;
        })[0] || {}).farmerId || 0;

        self.setData({
          shop: shop,
          goods: goods,
          goodsCount: (res && res.goodsCount) || goods.length,
          scoreText: shop.score ? Number(shop.score).toFixed(1) : '5.0',
          soldText: shop.soldCount ? '已售 ' + shop.soldCount : '',
          typeLabel: shop.shopTypeLabel || config.const.SHOP_TYPE_LABEL[shop.shopType] || '门店',
          canDelivery: canDelivery,
          deliveryFeeText: canDelivery
            ? (free > 0 ? '满 ¥' + (free / 100).toFixed(2) + ' 包邮' : '快递 ¥' + (fee / 100).toFixed(2))
            : '',
          hoursText: shop.businessHours ? '营业 ' + shop.businessHours : '',
          supportFarmerId: Number(supportFarmerId) || 0,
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

  /**
   * 支持这家店（2026-11-03 客户反馈「找不到捐赠给店铺入口」）：
   *   - 店铺商品挂了农户 → 定向捐赠，计入 TA 店铺的「谁支持了我」公示；
   *   - 纯商家自营店（无农户关联）→ 助残公益池，不再隐藏入口。
   */
  onSupportTap: function () {
    const fid = Number(this.data.supportFarmerId || 0);
    track.track('shop_support_enter', { shopId: this.data.shopId, farmerId: fid }, 'shop-detail');
    wx.navigateTo({
      url: '/pages/love-donate/index' + (fid ? '?farmerId=' + fid : ''),
    });
  },

  onGoodsTap: function (e) {
    const d = e.detail;
    if (!d || !d.goodsId) return;
    wx.navigateTo({ url: '/pages/goods-detail/index?goodsId=' + d.goodsId + '&from=shop_detail' });
  },

  /** 快递说明行点击（批次 4：只剩快递，引导去结算页看运费） */
  onFulfillTap: function () {
    track.track('shop_fulfill_enter', { shopId: this.data.shopId, fulfillType: 2 }, 'shop-detail');
    wx.showToast({ title: '下单时按全国快递配送', icon: 'none' });
  },

  onRetry: function () {
    this.loadDetail();
  },

  onShareAppMessage: function () {
    const shop = this.data.shop || {};
    return {
      title: shop.name ? shop.name + ' · 乡善集' : '乡善集 · 身边的好店',
      path: '/pages/shop-detail/index?shopId=' + this.data.shopId,
    };
  },
});
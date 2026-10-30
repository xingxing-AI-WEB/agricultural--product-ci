/**
 * 农户故事（运营后台录入 + 先审后发，Q11）
 * 合规：前端不展示任何证件号；故事需取得农户本人书面授权后方可发布
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const cart = require('../../store/cart');
const money = require('../../utils/money');
const track = require('../../utils/track');

Page({
  data: {
    farmerId: '',
    farmer: null,
    incomeText: '0',
    goods: [],
    loading: true,
    failed: false,
  },

  onLoad: function (query) {
    this.setData({ farmerId: (query && query.farmerId) || '' });
    this.loadFarmer();
    track.track('page_view', { pageName: 'farmer_story' }, 'farmer-story');
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  loadFarmer: function () {
    const self = this;
    return api
      .getFarmerDetail({ farmerId: this.data.farmerId })
      .then(function (f) {
        self.setData({
          farmer: f,
          incomeText: money.fen2wan(f.incomeTotal),
          loading: false,
          failed: false,
        });
        // 按 farmerId 取她家的货（后端支持 farmerId 过滤）；别用 farmerName 比对，同名会串
        return api.getGoodsList({ farmerId: f.farmerId, pageNum: 1, pageSize: 50 });
      })
      .then(function (page) {
        if (!page) return;
        self.setData({ goods: page.list || [] });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  onRetry: function () {
    this.loadFarmer();
  },

  onGoodsTap: function (e) {
    const d = e.detail;
    if (!d || !d.goodsId) return;
    wx.navigateTo({ url: '/pages/goods-detail/index?goodsId=' + d.goodsId + '&from=farmer_story' });
  },

  /** 定向支持（二期）：带 farmerId 进捐赠页，捐赠挂到该农户名下（未登录会被 auth 拦截） */
  onSupportTap: function () {
    if (!auth.isLogin()) {
      wx.showToast({ title: '请先登录后再支持', icon: 'none' });
      return;
    }
    wx.navigateTo({ url: '/pages/love-donate/index?farmerId=' + this.data.farmerId });
  },

  /** 农货卡片的「+」：加入购物车（与分类 / 搜索页同一套落库字段） */
  onGoodsAdd: function (e) {
    const g = e.detail && e.detail.goods;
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
    track.track('goods_quick_add', { goodsId: g.goodsId, from: 'farmer_story' }, 'farmer-story');
    wx.showToast({ title: '已加入购物车', icon: 'none' });
  },

  onShareAppMessage: function () {
    return {
      title: this.data.farmer ? this.data.farmer.name + ' · 助残农户故事' : '乡善集',
      path: '/pages/farmer-story/index?farmerId=' + this.data.farmerId,
    };
  },
});

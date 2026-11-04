/**
 * 农户故事（运营后台录入 + 先审后发，Q11）
 * 合规：前端不展示任何证件号；故事需取得农户本人书面授权后方可发布
 *
 * v1 播放体验优化（2026-11-02）新增「谁关爱了他」：
 * 头像附近展示最近关爱者的头像叠放 + 人数，点击展开完整列表。
 * 与首页故事流共用 utils/carers 的展示口径，两处不会各长一个样。
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const cart = require('../../store/cart');
const money = require('../../utils/money');
const track = require('../../utils/track');
const carersUtil = require('../../utils/carers');

Page({
  data: {
    farmerId: '',
    farmer: null,
    incomeText: '0',
    goods: [],
    loading: true,
    failed: false,
    /* ---------- 谁关爱了他 ---------- */
    careTotal: 0,
    carers: [],
    carersHidden: false,
    careNote: '',
    carersSheet: false,
    carersAll: [],
    carersAllTotal: 0,
  },

  onLoad: function (query) {
    this.setData({ farmerId: (query && query.farmerId) || '' });
    this.loadFarmer();
    this.loadCarers();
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

  /**
   * 关爱者头像列表。
   * 单独一个请求、单独失败：关爱数据拉不到不能把整页拖成「加载失败」——
   * 用户是来看故事和买菜的，社交数据是附加信息。
   */
  loadCarers: function () {
    const self = this;
    const farmerId = this.data.farmerId;
    if (!farmerId) return;
    api.getCareCarers(farmerId, 5).then(function (res) {
      const list = ((res && res.list) || []).map(carersUtil.decorate);
      self.setData({
        careTotal: (res && res.total) || 0,
        carers: list,
        carersHidden: !!(res && res.hidden),
        careNote: list.length ? '等 ' + ((res && res.total) || 0) + ' 人关爱了他' : '已有 ' + ((res && res.total) || 0) + ' 人关爱他',
      });
    }).catch(function () {});
  },

  onOpenCarers: function () {
    const self = this;
    if (!this.data.careTotal) return;
    this.setData({
      carersSheet: true,
      carersAll: this.data.carers,
      carersAllTotal: this.data.careTotal,
    });
    api.getCareCarers(this.data.farmerId, 30).then(function (res) {
      self.setData({
        carersAll: ((res && res.list) || []).map(carersUtil.decorate),
        carersAllTotal: (res && res.total) || self.data.careTotal,
      });
    }).catch(function () {});
  },

  onCloseCarers: function () {
    this.setData({ carersSheet: false });
  },

  onNoop: function () {},

  onRetry: function () {
    this.loadFarmer();
    this.loadCarers();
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

  /**
   * 我来帮（1104 会议）：一键支持 = 买 TA 家的农货。
   * 底栏主按钮：有农货就把页面滚到商品区选品；没有就说明现状并引导定向支持。
   */
  onHelpTap: function () {
    const self = this;
    if (this.data.goods && this.data.goods.length) {
      wx.pageScrollTo({ selector: '.fs-goods-hd', duration: 300, offsetTop: -20 });
      return;
    }
    wx.showToast({ title: 'TA 家农货整理上架中，可先定向支持', icon: 'none', duration: 2200 });
    setTimeout(function () {
      self.onSupportTap();
    }, 2200);
  },

  /**
   * 分享爱（1104 会议，从首页底栏下沉至此）：
   * 走海报页（按 goodsId 取农户信息与主图，2026-11-03 起不带 goodsId 会报「商品不存在」）
   */
  onShareTap: function () {
    track.track('story_to_share', { farmerId: this.data.farmerId }, 'farmer-story');
    const g = this.data.goods || [];
    const goodsId = (g[0] && g[0].goodsId) || 0;
    if (!goodsId) {
      wx.showToast({ title: '这条故事暂无可分享的商品', icon: 'none', duration: 2000 });
      return;
    }
    wx.navigateTo({ url: '/pages/poster/index?goodsId=' + goodsId });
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

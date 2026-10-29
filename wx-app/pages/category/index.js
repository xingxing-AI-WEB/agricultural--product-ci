/**
 * 分类页
 * - 左右分栏：左一级分类（仅一级，Q14），右侧头图 + 商品横向行
 * - 分类与商品分两次请求；切分类只请求商品列表，并重置右侧滚动到顶部
 * - 已加载分类走内存缓存，返回时先渲染缓存再静默刷新
 */

const api = require('../../api/mp');
const cart = require('../../store/cart');
const track = require('../../utils/track');

Page({
  data: {
    categories: [],
    currentKey: '',
    currentName: '',
    heroImage: '',
    goods: [],
    loading: false,
    failed: false,
    contentHeight: 600,
  },

  onLoad: function () {
    this._cache = {}; // categoryKey -> list
    this._scrollTop = 0;
    this.computeHeight();
    this.loadCategories();
  },

  onShow: function () {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 1 });
    }
    // 消费首页金刚区传来的分类 key
    const app = getApp();
    const pending = app && app.globalData ? app.globalData.pendingCategory : '';
    if (pending) {
      app.globalData.pendingCategory = '';
      this.switchCategory(pending, true);
    }
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  computeHeight: function () {
    const g = getApp().globalData || {};
    const info = g.systemInfo || {};
    const screenWidth = info.screenWidth || 375;
    const windowHeight = info.windowHeight || 600;
    const tabBarPx = (100 * screenWidth) / 750 + (g.safeBottom || 0);
    const h = windowHeight - (g.navTotalHeight || 64) - tabBarPx;
    this.setData({ contentHeight: Math.max(300, Math.round(h)) });
  },

  /* ---------------- 数据 ---------------- */

  loadCategories: function () {
    const self = this;
    return api
      .getCategoryList()
      .then(function (list) {
        const cats = list || [];
        self.setData({ categories: cats });
        const key = self.data.currentKey || (cats[0] && cats[0].categoryKey) || '';
        if (key) self.switchCategory(key, true);
        track.track('page_view', { pageName: 'category' }, 'category');
      })
      .catch(function () {
        self.setData({ failed: true });
      });
  },

  switchCategory: function (key, force) {
    if (!key) return;
    if (!force && key === this.data.currentKey) return;

    const cat = this.data.categories.filter(function (c) { return c.categoryKey === key; })[0] || {};
    const cached = this._cache[key];

    this.setData({
      currentKey: key,
      currentName: cat.name || '',
      heroImage: cat.heroImage || '',
      goods: cached || [],
      loading: !cached,
      failed: false,
    });

    track.track('category_switch', { categoryKey: key }, 'category');

    const self = this;
    api
      .getGoodsList({ categoryKey: key, pageNum: 1, pageSize: 50 })
      .then(function (page) {
        self._cache[key] = page.list;
        if (self.data.currentKey === key) {
          self.setData({ goods: page.list, loading: false, failed: false });
        }
      })
      .catch(function () {
        if (self.data.currentKey === key) {
          self.setData({ loading: false, failed: !cached });
        }
      });
  },

  onSideTap: function (e) {
    const key = e.currentTarget.dataset.key;
    this.switchCategory(key, false);
  },

  onHeroError: function () {
    // 头图缺失时保持灰块占位，不撑破布局
    this.setData({ heroImage: '' });
  },

  onRetry: function () {
    if (!this.data.categories.length) {
      this.loadCategories();
    } else {
      this.switchCategory(this.data.currentKey, true);
    }
  },

  /* ---------------- 跳转与加购 ---------------- */

  onSearchTap: function () {
    wx.navigateTo({ url: '/pages/search/index?categoryKey=' + this.data.currentKey });
  },

  onGoodsTap: function (e) {
    const d = e.detail;
    if (!d || !d.goodsId) return;
    track.track('goods_card_click', { goodsId: d.goodsId, from: 'category' }, 'category');
    wx.navigateTo({ url: '/pages/goods-detail/index?goodsId=' + d.goodsId + '&from=category' });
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
    track.track('goods_quick_add', { goodsId: g.goodsId }, 'category');
    wx.showToast({ title: '已加入购物车', icon: 'none' });
  },

  onShareAppMessage: function () {
    return { title: '乡助优选 · 助你买到好农货', path: '/pages/home/index' };
  },
});

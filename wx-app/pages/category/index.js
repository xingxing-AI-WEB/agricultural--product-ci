/**
 * 分类页
 * - 左右分栏：左一级分类（仅一级，Q14），右侧头图 + 商品横向行
 * - 分类与商品分两次请求；切分类只请求商品列表，并重置右侧滚动到顶部
 * - 已加载分类走内存缓存，返回时先渲染缓存再静默刷新
 */

const api = require('../../api/mp');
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
    /** 右侧列表滚动位置：切分类时重置到顶部（QA 一般项修复） */
    scrollTop: 0,
    /** 分类副标（QA：此前只在 setData 写入、data 未声明，wxml 首帧读到 undefined） */
    currentSub: '',
  },

  onLoad: function () {
    this._cache = {}; // categoryKey -> list
    this._scrollTop = 0;
    this.computeHeight();
    this.loadCategories();
  },

  onShow: function () {
    /*
     * 2026-12-07 删掉死代码：这里原来调 getTabBar().setData({selected: 1})，
     * 但 category 并不在 app.json 的 tabBar 三项（home/love/mine）里，
     * 这段永远不会真的选中任何东西，只会让人误以为它是 tab 页。
     */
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
        /*
         * 左栏首项「全部」（2026-12-07 补）。
         *
         * 设计稿 M01 左栏第一项就是「全部」：「全部、时令鲜果、山野干货……」，
         * 但接口只返回真实分类，页面直接渲染，用户没法回到「看所有货」。
         * 这里在列表头插一条虚拟项（categoryKey 为空），switchCategory 收到空 key
         * 时走「不带 categoryKey 的商品列表」，即全部商品。
         */
        const withAll = [{ categoryKey: '', name: '全部' }].concat(cats);
        self.setData({ categories: withAll });
        const key = self.data.currentKey !== undefined && self.data.currentKey !== ''
          ? self.data.currentKey
          : (withAll[0] ? withAll[0].categoryKey : '');
        if (key !== undefined) self.switchCategory(key, true);
        track.track('page_view', { pageName: 'category' }, 'category');
      })
      .catch(function () {
        self.setData({ failed: true });
      });
  },

  switchCategory: function (key, force) {
    // 「全部」的 key 是空串，也算合法值（不能直接 return）
    if (key === undefined || key === null) return;
    if (!force && key === this.data.currentKey) return;

    const cat = this.data.categories.filter(function (c) { return c.categoryKey === key; })[0] || {};
    const cached = this._cache[key];

    /*
     * QA 一般项：切分类回到顶部。scroll-top 是受控属性，同值不触发滚动，
     * 所以先用 1 再回 0（两段），保证从任意位置都能滚回顶部。
     */
    const prevScrollTop = this.data.scrollTop;
    this.setData({
      currentKey: key,
      currentName: cat.name || '全部',
      // 「全部」没有专属头图，用第一个真实分类的图，避免头卡空白
      heroImage: cat.heroImage ||
        ((this.data.categories.filter(function (c) { return c.heroImage; })[0] || {}).heroImage || ''),
      // 头图副标：设计稿 M01 要求「山里晒足 180 天」这类一句描述
      currentSub: String(cat.sub || cat.desc || ''),
      goods: cached || [],
      loading: !cached,
      failed: false,
      scrollTop: prevScrollTop === 0 ? 1 : 0,
    });
    const self2 = this;
    setTimeout(function () { self2.setData({ scrollTop: 0 }); }, 0);

    track.track('category_switch', { categoryKey: key }, 'category');

    const self = this;
    const query = { pageNum: 1, pageSize: 50 };
    // 空 key = 全部：不传 categoryKey，后端即返回全部在售商品
    if (key) query.categoryKey = key;
    api
      .getGoodsList(query)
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

  onShareAppMessage: function () {
    return { title: '乡助优选 · 助你买到好农货', path: '/pages/home/index' };
  },
});

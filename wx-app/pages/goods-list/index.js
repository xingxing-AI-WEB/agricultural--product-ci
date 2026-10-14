/**
 * 分类商品列表（金刚区「更多」入口）
 * 支持：分类筛选（可选）+ 排序（综合 / 销量 / 价格升降）+ 分页加载
 */

const api = require('../../api/mp');
const cart = require('../../store/cart');
const config = require('../../config/index');
const track = require('../../utils/track');

const PAGE_SIZE = 10;

Page({
  data: {
    categoryKey: '',
    title: '全部商品',
    keyword: '',
    sorts: [
      { key: 'default', name: '综合' },
      { key: 'sales', name: '销量' },
      { key: 'price_asc', name: '价格升序' },
      { key: 'price_desc', name: '价格降序' },
    ],
    sort: 'default',
    categories: [],
    goods: [],
    pageNum: 1,
    hasMore: true,
    loading: false,
    failed: false,
    firstLoading: true,
  },

  onLoad: function (query) {
    const q = query || {};
    this.setData({
      categoryKey: q.categoryKey || '',
      keyword: q.keyword || '',
      title: q.title || '全部商品',
    });
    this.loadCategories();
    this.loadList(true);
    track.track('page_view', { pageName: 'goods_list', categoryKey: q.categoryKey || '' }, 'goods-list');
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    this.loadList(true).then(function () {
      wx.stopPullDownRefresh();
    });
  },

  onReachBottom: function () {
    if (!this.data.hasMore || this.data.loading) return;
    this.loadList(false);
  },

  loadCategories: function () {
    const self = this;
    api
      .getCategoryList()
      .then(function (list) {
        const cats = list || [];
        self.setData({ categories: cats });
        if (self.data.categoryKey) {
          const c = cats.filter(function (x) { return x.categoryKey === self.data.categoryKey; })[0];
          if (c) self.setData({ title: c.name });
        }
      })
      .catch(function () {});
  },

  loadList: function (reset) {
    const self = this;
    if (this.data.loading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ loading: true, failed: false });

    return api
      .getGoodsList({
        categoryKey: this.data.categoryKey,
        keyword: this.data.keyword,
        sort: this.data.sort,
        pageNum: pageNum,
        pageSize: PAGE_SIZE,
      })
      .then(function (page) {
        self.setData({
          goods: reset ? page.list : self.data.goods.concat(page.list),
          pageNum: pageNum,
          hasMore: page.hasMore,
          loading: false,
          failed: false,
          firstLoading: false,
        });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true, firstLoading: false });
      });
  },

  onSortTap: function (e) {
    const key = e.currentTarget.dataset.key;
    if (key === this.data.sort) return;
    this.setData({ sort: key, goods: [], hasMore: true });
    this.loadList(true);
  },

  onChipTap: function (e) {
    const key = e.currentTarget.dataset.key || '';
    const cats = this.data.categories;
    const c = cats.filter(function (x) { return x.categoryKey === key; })[0];
    this.setData({
      categoryKey: key,
      title: key ? (c ? c.name : '全部商品') : '全部商品',
      goods: [],
      hasMore: true,
    });
    this.loadList(true);
  },

  onSearchTap: function () {
    wx.navigateTo({ url: '/pages/search/index' });
  },

  onRetry: function () {
    this.loadList(true);
  },

  onGoodsTap: function (e) {
    const d = e.detail;
    track.track('goods_card_click', { goodsId: d.goodsId, from: 'goods_list' }, 'goods-list');
    wx.navigateTo({ url: '/pages/goods-detail/index?goodsId=' + d.goodsId + '&from=goods_list' });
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

  onShareAppMessage: function () {
    return { title: '乡助优选 · 助农好物', path: '/pages/home/index' };
  },
});

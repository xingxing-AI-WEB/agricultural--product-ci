/**
 * 她的产品（原「分类商品列表」）
 *
 * v2 起没有分类页、没有搜索：这个页面只做一件事 —— 从「她的店」点「全部 N 件」进来，
 * 按 farmerId 列这个农户在售的商品。所以去掉了分类 chips、搜索入口与排序，
 * 只保留分页加载。加购按钮随购物车一起下线（下单走单品直购）。
 */

const api = require('../../api/mp');
const track = require('../../utils/track');

const PAGE_SIZE = 10;

Page({
  data: {
    farmerId: '',
    farmerName: '',
    title: '她的产品',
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
      farmerId: q.farmerId || '',
      farmerName: q.farmerName || '',
      title: q.farmerName ? q.farmerName + '的产品' : '她的产品',
    });
    this.loadList(true);
    track.track('page_view', { pageName: 'farmer_goods', farmerId: q.farmerId || '' }, 'goods-list');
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

  loadList: function (reset) {
    const self = this;
    if (this.data.loading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ loading: true, failed: false });

    return api
      .getGoodsList({
        farmerId: this.data.farmerId,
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

  onRetry: function () {
    this.loadList(true);
  },

  onGoodsTap: function (e) {
    const d = e.detail;
    if (!d || !d.goodsId) return;
    track.track('goods_card_click', { goodsId: d.goodsId, from: 'farmer_goods' }, 'goods-list');
    wx.navigateTo({ url: '/pages/goods-detail/index?goodsId=' + d.goodsId + '&from=farmer_goods' });
  },

  onShareAppMessage: function () {
    const self = this;
    return {
      title: (this.data.farmerName ? this.data.farmerName + '的农货' : '乡善集') + ' · 助农好物',
      path: '/pages/farmer-story/index?farmerId=' + self.data.farmerId,
    };
  },
});

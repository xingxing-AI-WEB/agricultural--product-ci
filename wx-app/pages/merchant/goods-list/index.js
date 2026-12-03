/**
 * 商家版 · 商品列表（自己的货）
 * 上/下架、编辑；数据域由服务端按登录态收窄。
 */

const api = require('../../../api/mp');
const track = require('../../../utils/track');
const money = require('../../../utils/money');

Page({
  data: {
    loading: true,
    failed: false,
    tab: 'all',
    tabs: [
      { key: 'all', name: '全部' },
      { key: '1', name: '在售' },
      { key: '0', name: '已下架' },
      { key: '2', name: '平台下架' },
    ],
    list: [],
    pageNum: 1,
    hasMore: false,
    toggling: 0,
    stockFilter: '',
  },

  onLoad: function (query) {
    this.setData({
      stockFilter: query && query.stock === 'alert' ? 'alert' : '',
    });
    track.track('page_view', { pageName: 'merchant_goods' }, 'merchant');
    this.loadCounts();
  },

  /**
   * 页签上的数量（设计稿 M20：「全部 8 / 在售 5 / 已下架 2 / 平台下架 1」）。
   * 单独打四个统计请求，失败就留空——数量只是辅助信息，不该拖垮列表。
   */
  loadCounts: function () {
    const self = this;
    const keys = ['all', '1', '0', '2'];
    return Promise.all(keys.map(function (key) {
      return api
        .getMerchantGoods({ status: key, pageNum: 1, pageSize: 1 })
        .then(function (res) {
          return { key: key, count: (res && res.total !== undefined) ? res.total : (res && res.list ? res.list.length : 0) };
        })
        .catch(function () {
          return { key: key, count: undefined };
        });
    })).then(function (rows) {
      const map = {};
      rows.forEach(function (r) { map[r.key] = r.count; });
      const tabs = self.data.tabs.map(function (t) {
        return Object.assign({}, t, { count: map[t.key] });
      });
      self.setData({ tabs: tabs });
    }).catch(function () {});
  },

  onShow: function () {
    this.load(true);
  },

  onPullDownRefresh: function () {
    const self = this;
    this.load(true).then(function () { wx.stopPullDownRefresh(); });
  },

  onReachBottom: function () {
    if (!this.data.hasMore || this.data.loading) return;
    this.load(false);
  },

  load: function (reset) {
    const self = this;
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ loading: true, failed: false });
    return api
      .getMerchantGoods({
        status: this.data.tab,
        stock: this.data.stockFilter,
        pageNum: pageNum,
        pageSize: 20,
      })
      .then(function (res) {
        const rows = ((res && res.list) || []).map(function (g) {
          const stock = Number(g.stock || 0);
          return Object.assign({}, g, {
            priceText: money.fen2yuan(g.priceFen || 0),
            stockState: stock <= 0 ? 'soldout' : (stock <= 5 ? 'low' : ''),
            stockTag: stock <= 0 ? '卖完了' : (stock <= 5 ? '只剩 ' + stock + ' 件' : ''),
          });
        });
        self.setData({
          loading: false,
          list: reset ? rows : self.data.list.concat(rows),
          pageNum: pageNum,
          hasMore: !!(res && res.hasMore),
        });
        return res;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  onTab: function (e) {
    const key = e.currentTarget.dataset.key;
    if (key === this.data.tab && !this.data.stockFilter) return;
    this.setData({ tab: key, stockFilter: '', list: [], pageNum: 1 });
    this.load(true);
  },

  onClearStock: function () {
    this.setData({ stockFilter: '', list: [], pageNum: 1 });
    this.load(true);
  },

  onAdd: function () {
    wx.navigateTo({ url: '/pages/merchant/goods-edit/index' });
  },

  onEdit: function (e) {
    wx.navigateTo({ url: '/pages/merchant/goods-edit/index?id=' + e.currentTarget.dataset.id });
  },

  onToggle: function (e) {
    const id = Number(e.currentTarget.dataset.id);
    const row = (this.data.list || []).filter(function (g) {
      return Number(g.goodsId) === id;
    })[0];
    if (row && (Number(row.status) === 2 || row.reviewStatus === 'pending')) {
      wx.navigateTo({
        url: '/pages/merchant/goods-edit/index?id=' + id + '&resubmit=1',
      });
      return;
    }
    const status = Number(e.currentTarget.dataset.status) === 1 ? 0 : 1;
    if (this.data.toggling) return;
    this.setData({ toggling: id });
    const self = this;
    api
      // silent：40310（店铺设置没确认）要弹「去设置」，不能先弹一句底部提示再弹弹窗
      .setMerchantGoodsStatus(id, status, { silent: true })
      .then(function () {
        wx.showToast({ title: status === 1 ? '已上架' : '已下架', icon: 'none' });
        return self.load(true);
      })
      .catch(function (err) {
        const e = err || {};
        if (Number(e.code) === 40310) {
          wx.showModal({
            title: '先确认店铺设置',
            content: e.message || '上架前请先确认运费和起送价',
            confirmText: '去设置',
            cancelText: '稍后',
            success: function (res) {
              if (res.confirm) wx.navigateTo({ url: '/pages/merchant/shop/index' });
            },
          });
          return;
        }
        wx.showToast({ title: e.message || '操作失败', icon: 'none' });
      })
      .then(function () {
        self.setData({ toggling: 0 });
      });
  },

  onRetry: function () {
    this.load(true);
  },
});

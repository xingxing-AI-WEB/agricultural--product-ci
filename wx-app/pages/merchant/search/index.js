const api = require('../../../api/mp');
const money = require('../../../utils/money');
const track = require('../../../utils/track');

const HISTORY_KEY = 'merchant_search_history';

Page({
  data: {
    keyword: '',
    loading: false,
    searched: false,
    failed: false,
    history: [],
    orders: [],
    goods: [],
    buyers: [],
    resultCount: 0,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'merchant_search' }, 'merchant');
    let history = [];
    try {
      history = wx.getStorageSync(HISTORY_KEY) || [];
    } catch (e) {
      history = [];
    }
    this.setData({ history: Array.isArray(history) ? history.slice(0, 6) : [] });
  },

  onUnload: function () {
    if (this._timer) clearTimeout(this._timer);
  },

  onInput: function (e) {
    const keyword = String(e.detail.value || '');
    this.setData({ keyword: keyword });
    if (this._timer) clearTimeout(this._timer);
    if (!keyword.trim()) {
      this.setData({
        searched: false,
        loading: false,
        orders: [],
        goods: [],
        buyers: [],
        resultCount: 0,
      });
      return;
    }
    const self = this;
    this._timer = setTimeout(function () {
      self.search();
    }, 300);
  },

  onConfirm: function () {
    if (this._timer) clearTimeout(this._timer);
    this.search();
  },

  /** 搜索框右侧的清除按钮（设计稿 M27） */
  onClearKeyword: function () {
    if (this._timer) clearTimeout(this._timer);
    this.setData({
      keyword: '',
      searched: false,
      loading: false,
      orders: [],
      goods: [],
      buyers: [],
      resultCount: 0,
    });
  },

  search: function () {
    const keyword = String(this.data.keyword || '').trim();
    if (!keyword) return Promise.resolve(null);
    const self = this;
    this.setData({ loading: true, failed: false });
    this.remember(keyword);
    return api.searchMerchant(keyword)
      .then(function (res) {
        const data = res || {};
        const orders = (data.orders || []).map(function (item) {
          return Object.assign({}, item, {
            amountText: money.fen2yuan(item.amountFen || 0),
          });
        });
        const goods = (data.goods || []).map(function (item) {
          const stock = Number(item.stock || 0);
          return Object.assign({}, item, {
            priceText: money.fen2yuan(item.priceFen || 0),
            // 设计稿 M27：商品行显示「¥58.00 · 库存 12」
            stockText: '库存 ' + stock,
            stockState: stock <= 0 ? 'soldout' : (stock <= 5 ? 'low' : ''),
          });
        });
        const buyers = (data.buyers || []).map(function (item) {
          return Object.assign({}, item, {
            initial: String(item.nickname || '买').slice(0, 1),
          });
        });
        self.setData({
          loading: false,
          failed: false,
          searched: true,
          orders: orders,
          goods: goods,
          buyers: buyers,
          resultCount: orders.length + goods.length + buyers.length,
        });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true, searched: true });
      });
  },

  remember: function (keyword) {
    const history = [keyword].concat((this.data.history || []).filter(function (item) {
      return item !== keyword;
    })).slice(0, 6);
    this.setData({ history: history });
    try {
      wx.setStorageSync(HISTORY_KEY, history);
    } catch (e) {}
  },

  onHistory: function (e) {
    const keyword = e.currentTarget.dataset.keyword;
    this.setData({ keyword: keyword });
    this.search();
  },

  onClearHistory: function () {
    this.setData({ history: [] });
    try {
      wx.removeStorageSync(HISTORY_KEY);
    } catch (e) {}
  },

  onOrder: function (e) {
    wx.navigateTo({
      url: '/pages/merchant/order-detail/index?orderNo=' +
        encodeURIComponent(e.currentTarget.dataset.no),
    });
  },

  onGoods: function (e) {
    wx.navigateTo({
      url: '/pages/merchant/goods-edit/index?id=' + e.currentTarget.dataset.id,
    });
  },

  onBuyer: function (e) {
    const orderNo = e.currentTarget.dataset.order;
    if (!orderNo) return;
    wx.navigateTo({
      url: '/pages/merchant/order-detail/index?orderNo=' + encodeURIComponent(orderNo),
    });
  },

  onRetry: function () {
    this.search();
  },
});

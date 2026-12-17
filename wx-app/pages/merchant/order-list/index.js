/**
 * 商家版 · 订单发货
 * 只看自己名下的订单行；待发货订单可填快递公司 + 运单号发货。
 */

const api = require('../../../api/mp');
const money = require('../../../utils/money');
const track = require('../../../utils/track');
const merchantShipping = require('../../../utils/merchantShipping');

Page({
  data: {
    loading: true,
    failed: false,
    tab: '1',
    tabs: [
      // QA 严重项：status=2 的真实语义是「待收货」（已发货、等买家确认），
      // 此前 tab 写「已发货」，商家按字面理解会以为这是「我发完货的单」清单
      { key: '1', name: '待发货' },
      { key: '2', name: '待收货' },
      { key: '5', name: '售后中' },
      { key: 'all', name: '全部' },
    ],
    list: [],
    pageNum: 1,
    hasMore: false,
    shipping: '',
    focusOrderNo: '',
  },

  onLoad: function (query) {
    const tab = query && ['1', '2', '5', 'all'].indexOf(String(query.tab)) > -1
      ? String(query.tab)
      : '1';
    this.setData({ tab: tab, focusOrderNo: query && query.focus ? String(query.focus) : '' });
    track.track('page_view', { pageName: 'merchant_orders' }, 'merchant');
    this.loadCounts();
  },

  /**
   * 页签数量角标（设计稿 M21：待发货 3 / 售后中 1）。
   * 单独打四个统计请求；失败就留空 —— 角标只是辅助信息，不该拖垮列表。
   */
  loadCounts: function () {
    const self = this;
    const keys = ['1', '2', '5', 'all'];
    return Promise.all(keys.map(function (key) {
      return api
        .getMerchantOrders({ status: key, pageNum: 1, pageSize: 1 })
        .then(function (res) {
          const total = res && res.total !== undefined
            ? res.total
            : (res && res.list ? res.list.length : 0);
          return { key: key, count: total };
        })
        .catch(function () {
          return { key: key, count: 0 };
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
      .getMerchantOrders({ status: this.data.tab, pageNum: pageNum, pageSize: 20 })
      .then(function (res) {
        const rows = ((res && res.list) || []).map(function (o) {
          return Object.assign({}, o, { payText: money.fen2yuan(o.payAmount) });
        });
        self.setData({
          loading: false,
          list: reset ? rows : self.data.list.concat(rows),
          pageNum: pageNum,
          hasMore: !!(res && res.hasMore),
        });
        if (reset && self.data.focusOrderNo) {
          const orderNo = self.data.focusOrderNo;
          self.setData({ focusOrderNo: '' });
          wx.navigateTo({
            url: '/pages/merchant/order-detail/index?orderNo=' + encodeURIComponent(orderNo),
          });
        }
        return res;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  onTab: function (e) {
    const key = e.currentTarget.dataset.key;
    if (key === this.data.tab) return;
    this.setData({ tab: key, list: [], pageNum: 1 });
    this.load(true);
  },

  onShip: function (e) {
    const orderNo = e.currentTarget.dataset.no;
    const self = this;
    if (this.data.shipping) return;
    merchantShipping.chooseShipment(function (shipment) {
      self.setData({ shipping: orderNo });
      api
        .acceptMerchantOrder({
          orderNo: orderNo,
          expressCompany: shipment.expressCompany,
          expressNo: shipment.expressNo,
        })
        .then(function () {
          wx.showToast({ title: '已发货', icon: 'success' });
          return self.load(true);
        })
        .catch(function () {})
        .then(function () { self.setData({ shipping: '' }); });
    });
  },

  onOpenDetail: function (e) {
    const orderNo = e.currentTarget.dataset.no;
    if (!orderNo) return;
    wx.navigateTo({ url: '/pages/merchant/order-detail/index?orderNo=' + encodeURIComponent(orderNo) });
  },

  onOpenRefund: function (e) {
    const orderNo = e.currentTarget.dataset.no;
    if (!orderNo) return;
    wx.navigateTo({
      url: '/pages/merchant/order-detail/index?orderNo=' + encodeURIComponent(orderNo) + '&focus=refund',
    });
  },

  onRetry: function () {
    this.load(true);
  },
});

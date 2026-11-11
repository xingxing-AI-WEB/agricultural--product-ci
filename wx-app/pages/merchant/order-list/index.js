/**
 * 商家版 · 订单发货
 * 只看自己名下的订单行；待发货订单可填快递公司 + 运单号发货。
 */

const api = require('../../../api/mp');
const money = require('../../../utils/money');
const track = require('../../../utils/track');

const COURIERS = ['中通快递', '圆通速递', '韵达快递', '申通快递', '极兔速递', '顺丰速运', '京东物流', '邮政快递包裹'];

Page({
  data: {
    loading: true,
    failed: false,
    tab: '1',
    tabs: [
      { key: '1', name: '待发货' },
      { key: '2', name: '已发货' },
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
    wx.showActionSheet({
      itemList: COURIERS,
      success: function (r) {
        const company = COURIERS[r.tapIndex];
        wx.showModal({
          title: '填写运单号',
          editable: true,
          placeholderText: company + ' 运单号',
          success: function (m) {
            if (!m.confirm) return;
            const no = String(m.content || '').trim();
            if (!no) return wx.showToast({ title: '请填写运单号', icon: 'none' });
            if (!/^[A-Za-z0-9 ]{6,64}$/.test(no)) {
              return wx.showToast({ title: '运单号至少 6 位，只能包含字母和数字', icon: 'none' });
            }
            self.setData({ shipping: orderNo });
            api
              .acceptMerchantOrder({ orderNo: orderNo, expressCompany: company, expressNo: no })
              .then(function () {
                wx.showToast({ title: '已发货', icon: 'success' });
                return self.load(true);
              })
              .catch(function () {})
              .then(function () { self.setData({ shipping: '' }); });
          },
        });
      },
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

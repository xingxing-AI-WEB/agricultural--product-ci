/**
 * 售后申请（仅退款，不退货，Q15）
 * - 退款原因为必填；金额默认全额（本期不支持部分退款，页面置灰展示）
 * - 提交后订单进入 [5 售后中]，运营审核通过后变 [6 已退款]
 */

const api = require('../../api/mp');
const config = require('../../config/index');
const money = require('../../utils/money');
const track = require('../../utils/track');

Page({
  data: {
    orderNo: '',
    order: null,
    reasons: config.REFUND_REASONS,
    reasonIndex: -1,
    desc: '',
    images: [],
    amountText: '0.00',
    payText: '0.00',
    submitting: false,
    loading: true,
  },

  onLoad: function (query) {
    this.setData({ orderNo: (query && query.orderNo) || '' });
    this.loadOrder();
    track.track('page_view', { pageName: 'refund_apply' }, 'refund-apply');
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  loadOrder: function () {
    const self = this;
    return api
      .getOrderDetail({ orderNo: this.data.orderNo })
      .then(function (o) {
        const items = (o.items || []).map(function (i) {
          return Object.assign({}, i, { priceText: money.fen2yuan(i.price) });
        });
        self.setData({
          loading: false,
          order: Object.assign({}, o, { items: items }),
          amountText: money.fen2yuan(o.payAmount),
          payText: money.fen2yuan(o.payAmount),
        });
      })
      .catch(function () {
        self.setData({ loading: false });
      });
  },

  onReasonTap: function (e) {
    this.setData({ reasonIndex: Number(e.currentTarget.dataset.index) });
  },

  onDescInput: function (e) {
    this.setData({ desc: e.detail.value });
  },

  onChooseImage: function () {
    const self = this;
    wx.chooseMedia({
      count: 3 - this.data.images.length,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: function (res) {
        const paths = (res.tempFiles || []).map(function (f) { return f.tempFilePath; });
        self.setData({ images: self.data.images.concat(paths).slice(0, 3) });
      },
    });
  },

  onRemoveImage: function (e) {
    const index = Number(e.currentTarget.dataset.index);
    const images = this.data.images.slice();
    images.splice(index, 1);
    this.setData({ images: images });
  },

  onSubmit: function () {
    const self = this;
    if (this.data.submitting) return;
    if (this.data.reasonIndex < 0) {
      wx.showToast({ title: '请选择退款原因', icon: 'none' });
      return;
    }
    this.setData({ submitting: true });
    api
      .refundOrder({
        orderNo: this.data.orderNo,
        reason: this.data.reasons[this.data.reasonIndex],
        desc: this.data.desc,
        images: this.data.images,
      })
      .then(function () {
        self.setData({ submitting: false });
        wx.showToast({ title: '申请已提交', icon: 'success' });
        setTimeout(function () {
          wx.redirectTo({ url: '/pages/order-detail/index?orderNo=' + self.data.orderNo });
        }, 900);
      })
      .catch(function (err) {
        self.setData({ submitting: false });
        if (err && err.message) wx.showToast({ title: err.message, icon: 'none' });
      });
  },
});

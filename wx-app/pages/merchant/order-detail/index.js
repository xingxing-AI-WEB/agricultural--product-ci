const api = require('../../../api/mp');
const money = require('../../../utils/money');
const merchantShipping = require('../../../utils/merchantShipping');

Page({
  data: {
    loading: true,
    failed: false,
    orderNo: '',
    order: null,
    shipping: false,
    auditing: false,
  },

  onLoad: function (query) {
    this.setData({ orderNo: String(query && query.orderNo || '') });
  },

  onShow: function () {
    this.load();
  },

  load: function () {
    const self = this;
    if (!this.data.orderNo) {
      this.setData({ loading: false, failed: true });
      return Promise.resolve(null);
    }
    this.setData({ loading: true, failed: false });
    return api.getMerchantOrderDetail(this.data.orderNo)
      .then(function (order) {
        const express = order.express ? Object.assign({}, order.express, {
          verifyText: ({
            verified: '物流轨迹已核验',
            pending_pickup: '等待快递员揽收',
            accepted: '物流单号已受理',
            provider_unavailable: '物流轨迹待同步',
            format_valid: '单号格式已校验',
          })[order.express.verifyStatus] || '',
          // 同 order-detail：轨迹时间只到分钟，wx:key="time" 可能撞车
          traces: ((order.express && order.express.traces) || []).map(function (t, i) {
            return Object.assign({}, t, { traceKey: 't' + i + '_' + String(t.time || '') });
          }),
        }) : null;
        const view = Object.assign({}, order, {
          orderPayText: money.fen2yuan(order.orderPayAmountFen || 0),
          refundAmountText: money.fen2yuan(order.refund && order.refund.amountFen || 0),
          express: express,
          // 状态流水同理：同一分钟可能连续发生两次状态迁移
          statusLogs: (order.statusLogs || []).map(function (g, i) {
            return Object.assign({}, g, { logKey: 'l' + i + '_' + String(g.time || '') });
          }),
          items: (order.items || []).map(function (item, idx) {
            return Object.assign({}, item, {
              priceText: money.fen2yuan(item.priceFen || 0),
              // 与 wx:key 同口径的复合行标识（goodsId:skuId，与 adminRules 一致）；
              // 末尾带下标兜底，避免两字段都缺时所有行撞同一个 key
              lineKey: String(item.goodsId) + ':' + String(item.skuId) + '#' + idx,
            });
          }),
        });
        self.setData({ loading: false, order: view });
        return view;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  onShip: function () {
    const self = this;
    const order = this.data.order;
    if (!order || !order.canShip || this.data.shipping) return;
    merchantShipping.chooseShipment(function (shipment) {
      self.setData({ shipping: true });
      api.acceptMerchantOrder({
        orderNo: order.orderNo,
        expressCompany: shipment.expressCompany,
        expressNo: shipment.expressNo,
      }).then(function () {
        wx.showToast({ title: '已发货', icon: 'success' });
        return self.load();
      }).catch(function () {}).then(function () {
        self.setData({ shipping: false });
      });
    });
  },

  onApproveRefund: function () {
    const self = this;
    const order = this.data.order;
    if (!order || !order.canAuditRefund || this.data.auditing) return;
    wx.showModal({
      title: '同意退款',
      content: '确认同意后，将按原支付渠道退款 ¥' + order.refundAmountText + '。',
      confirmText: '同意退款',
      success: function (res) {
        if (!res.confirm) return;
        self.setData({ auditing: true });
        api.approveMerchantRefund(order.orderNo).then(function () {
          wx.showToast({ title: '已发起退款', icon: 'success' });
          return self.load();
        }).catch(function () {}).then(function () {
          self.setData({ auditing: false });
        });
      },
    });
  },

  onRejectRefund: function () {
    const self = this;
    const order = this.data.order;
    if (!order || !order.canAuditRefund || this.data.auditing) return;
    wx.showModal({
      title: '驳回退款',
      editable: true,
      placeholderText: '请填写驳回原因',
      success: function (res) {
        if (!res.confirm) return;
        const reason = String(res.content || '').trim();
        if (!reason) {
          wx.showToast({ title: '请填写驳回原因', icon: 'none' });
          return;
        }
        self.setData({ auditing: true });
        api.rejectMerchantRefund(order.orderNo, reason).then(function () {
          wx.showToast({ title: '已驳回', icon: 'success' });
          return self.load();
        }).catch(function () {}).then(function () {
          self.setData({ auditing: false });
        });
      },
    });
  },

  onRetry: function () {
    this.load();
  },
});

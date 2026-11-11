const api = require('../../../api/mp');
const money = require('../../../utils/money');

const COURIERS = ['中通快递', '圆通速递', '韵达快递', '申通快递', '极兔速递', '顺丰速运', '京东物流', '邮政快递包裹'];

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
        }) : null;
        const view = Object.assign({}, order, {
          orderPayText: money.fen2yuan(order.orderPayAmountFen || 0),
          refundAmountText: money.fen2yuan(order.refund && order.refund.amountFen || 0),
          express: express,
          items: (order.items || []).map(function (item) {
            return Object.assign({}, item, {
              priceText: money.fen2yuan(item.priceFen || 0),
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
    wx.showActionSheet({
      itemList: COURIERS,
      success: function (res) {
        const company = COURIERS[res.tapIndex];
        wx.showModal({
          title: '填写运单号',
          editable: true,
          placeholderText: company + ' 运单号',
          success: function (modal) {
            if (!modal.confirm) return;
            const expressNo = String(modal.content || '').trim();
            if (!expressNo) {
              wx.showToast({ title: '请填写运单号', icon: 'none' });
              return;
            }
            if (!/^[A-Za-z0-9 ]{6,64}$/.test(expressNo)) {
              wx.showToast({ title: '运单号至少 6 位，只能包含字母和数字', icon: 'none' });
              return;
            }
            self.setData({ shipping: true });
            api.acceptMerchantOrder({
              orderNo: order.orderNo,
              expressCompany: company,
              expressNo: expressNo,
            }).then(function () {
              wx.showToast({ title: '已发货', icon: 'success' });
              return self.load();
            }).catch(function () {}).then(function () {
              self.setData({ shipping: false });
            });
          },
        });
      },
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

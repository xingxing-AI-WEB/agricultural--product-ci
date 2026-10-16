/**
 * 订单详情
 * - 状态头 + 待付款 15 分钟倒计时
 * - 配送进度时间轴（商家配送单展示门店配送轨迹）
 * - v0.4 社区履约：自提码大码展示 / 配送进度 / 门店信息
 * - 金额明细、订单信息（订单号可复制）
 * - 底部操作按状态机映射
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const config = require('../../config/index');
const money = require('../../utils/money');
const util = require('../../utils/util');
const track = require('../../utils/track');

const ACTION_TEXT = {
  pay: '去支付',
  cancel: '取消订单',
  logistics: '查看进度',
  confirm: '确认收货',
  detail: '查看详情',
  refund: '申请售后',
  'pickup-code': '出示自提码',
};

/** 社区订单状态头副文案（按履约方式区分，不复用快递文案） */
function communitySubText(ft, status) {
  if (ft === 1) {
    if (status === 1) return '门店已收到订单，正在备货';
    if (status === 2) return '货已备好，请到店出示自提码取货';
    if (status === 3) return '已到店取货，感谢支持社区门店';
    return '到店自提免配送费';
  }
  if (ft === 2) {
    if (status === 1) return '门店已收到订单，正在备货';
    if (status === 2) return '门店正在配送，请注意查收';
    if (status === 3) return '已送达，感谢支持社区门店';
    return '由门店配送上门';
  }
  return '';
}

Page({
  data: {
    orderNo: '',
    order: null,
    totalText: '0.00',
    freightText: '0.00',
    payText: '0.00',
    itemTotalQty: 0,
    countdown: '',
    loading: true,
    failed: false,
    statusTone: 'green',
    /* v0.4 履约 */
    fulfillSubText: '',
    pickupCode: '',
    pickupCodeShop: '',
    pickupReadyAtText: '',
  },

  onLoad: function (query) {
    this.setData({ orderNo: (query && query.orderNo) || '' });
    this.loadDetail();
    track.track('page_view', { pageName: 'order_detail' }, 'order-detail');
  },

  onShow: function () {
    if (this._needRefresh) {
      this._needRefresh = false;
      this.loadDetail();
    }
    this.startTick();
  },

  onHide: function () {
    this.stopTick();
  },

  onUnload: function () {
    this.stopTick();
    track.flushOnUnload();
  },

  startTick: function () {
    const self = this;
    this.stopTick();
    this._tick = setInterval(function () {
      self.updateCountdown();
    }, 1000);
    this.updateCountdown();
  },

  stopTick: function () {
    if (this._tick) {
      clearInterval(this._tick);
      this._tick = null;
    }
  },

  updateCountdown: function () {
    const o = this.data.order;
    if (!o || !o.expireAt) return;
    const left = o.expireAt - Date.now();
    if (left <= 0) {
      this.setData({ countdown: '00:00' });
      if (!this._reloaded) {
        this._reloaded = true;
        this.loadDetail();
      }
      return;
    }
    this.setData({ countdown: util.countdownText(left) });
  },

  loadDetail: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api
      .getOrderDetail({ orderNo: this.data.orderNo })
      .then(function (o) {
        const st = config.ORDER_STATUS[o.status] || {};
        self._reloaded = false;
        const items = (o.items || []).map(function (i) {
          return Object.assign({}, i, { priceText: money.fen2yuan(i.price) });
        });
        const refund = o.refund
          ? Object.assign({}, o.refund, { amountText: money.fen2yuan(o.refund.amount) })
          : null;
        // v0.4 履约视图：全部订单均为社区履约单，fulfill 由服务端统一返回
        const f = o.fulfill || null;
        // 预格式化配送费文案（WXML 不支持 .toFixed() 方法调用）
        const fulfill = f ? Object.assign({}, f, {
          deliveryFeeText: f.deliveryFee === 0 ? '免配送费' : '¥' + money.fen2yuan(f.deliveryFee),
        }) : null;
        self.setData({
          loading: false,
          failed: false,
          order: Object.assign({}, o, {
            items: items,
            refund: refund,
            fulfill: fulfill,
            // 自提码单独拉取：只有待取货才有码，未接单时不暴露
            pickupCodeVisible: !!(f && f.type === 1 && o.status === 2),
            actionList: (o.actions || []).map(function (a) {
              return { key: a, text: ACTION_TEXT[a] || a, primary: a === 'pay' || a === 'confirm' || a === 'pickup-code' };
            }),
          }),
          fulfillSubText: f ? communitySubText(f.type, o.status) : '',
          totalText: money.fen2yuan(o.totalAmount),
          freightText: o.freightAmount === 0 ? '免配送费' : money.fen2yuan(o.freightAmount),
          payText: money.fen2yuan(o.payAmount),
          itemTotalQty: (o.items || []).reduce(function (s, i) { return s + i.qty; }, 0),
          statusTone: st.tone || 'green',
        });
        if (self.data.order.pickupCodeVisible) self.loadPickupCode();
        self.updateCountdown();
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  onRetry: function () {
    this.loadDetail();
  },

  /** 拉取自提码（仅自提待取货可用；失败不阻断详情展示） */
  loadPickupCode: function () {
    const self = this;
    return api
      .getPickupCode({ orderNo: this.data.orderNo })
      .then(function (res) {
        self.setData({
          pickupCode: res.pickupCode,
          pickupCodeShop: res.shopName,
          pickupReadyAtText: res.readyAtText || '',
        });
      })
      .catch(function () {});
  },

  /** 打开门店详情 */
  onShopTap: function (e) {
    const shopId = e.currentTarget.dataset.shopId;
    if (!shopId) return;
    wx.navigateTo({ url: '/pages/shop-detail/index?shopId=' + shopId });
  },

  /** 出示自提码：弹大码，方便店员扫码/核对 */
  onShowPickupCode: function () {
    if (!this.data.pickupCode) return;
    const self = this;
    wx.showModal({
      title: '自提码',
      content: self.data.pickupCode,
      confirmText: '复制',
      confirmColor: '#2E6B4A',
      success: function (res) {
        if (!res.confirm) return;
        wx.setClipboardData({
          data: self.data.pickupCode,
          success: function () { wx.showToast({ title: '自提码已复制', icon: 'none' }); },
        });
      },
    });
  },

  /* ---------------- 操作 ---------------- */

  onCopy: function (e) {
    const text = e.currentTarget.dataset.text;
    if (!text) return;
    wx.setClipboardData({
      data: String(text),
      success: function () {
        wx.showToast({ title: '已复制', icon: 'none' });
      },
    });
  },

  onAction: function (e) {
    const action = e.currentTarget.dataset.action;
    const orderNo = this.data.orderNo;
    const self = this;
    track.track('order_action_click', { action: action, orderNo: orderNo }, 'order-detail');

    if (action === 'refund') {
      this._needRefresh = true;
      wx.navigateTo({ url: '/pages/refund-apply/index?orderNo=' + orderNo });
      return;
    }
    if (action === 'pickup-code') {
      this.onShowPickupCode();
      return;
    }
    if (action === 'logistics') {
      // 已在详情页展示配送进度，这里滚动提示即可
      wx.showToast({ title: '配送进度见上方时间轴', icon: 'none' });
      return;
    }
    if (action === 'pay') {
      auth
        .ensureLogin()
        .then(function () {
          return api.payOrder({ orderNo: orderNo });
        })
        .then(function () {
          track.track('pay_result', { orderNo: orderNo, result: 'success' }, 'order-detail');
          wx.showToast({ title: '支付成功', icon: 'success' });
          self.loadDetail();
          if (getApp().refreshOrderBadges) getApp().refreshOrderBadges();
        })
        .catch(function () {});
      return;
    }
    if (action === 'cancel') {
      wx.showModal({
        title: '取消订单',
        content: '取消后库存将被释放，确定取消吗？',
        confirmColor: '#2E6B4A',
        success: function (res) {
          if (!res.confirm) return;
          // 失败提示由 request 层统一 toast，这里只兜底防 unhandled
          api.cancelOrder({ orderNo: orderNo }).then(function () {
            wx.showToast({ title: '订单已取消', icon: 'none' });
            self.loadDetail();
            if (getApp().refreshOrderBadges) getApp().refreshOrderBadges();
          }).catch(function () {});
        },
      });
      return;
    }
    if (action === 'confirm') {
      wx.showModal({
        title: '确认收货',
        content: '确认已收到商品？',
        confirmColor: '#2E6B4A',
        success: function (res) {
          if (!res.confirm) return;
          api.confirmOrder({ orderNo: orderNo }).then(function () {
            wx.showToast({ title: '已确认收货', icon: 'success' });
            self.loadDetail();
            if (getApp().refreshOrderBadges) getApp().refreshOrderBadges();
          }).catch(function () {});
        },
      });
    }
  },
});

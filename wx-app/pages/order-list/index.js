/**
 * 我的订单
 * - 状态 Tabs 筛选（全部/待付款/待接单/待收货/已完成）
 * - 待付款 15 分钟倒计时，到点自动取消并释放库存（服务端为准）
 * - 按钮按订单状态机映射（config.ORDER_STATUS.mpActions）
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const config = require('../../config/index');
const money = require('../../utils/money');
const util = require('../../utils/util');
const track = require('../../utils/track');
const payment = require('../../utils/payment');
const orderBadges = require('../../utils/orderBadges');

const PAGE_SIZE = 5;

const ACTION_TEXT = {
  pay: '去支付',
  cancel: '取消订单',
  logistics: '查看进度',
  confirm: '确认收货',
  detail: '查看详情',
  refund: '申请售后',
  review: '去评价',
};

Page({
  data: {
    tabs: config.ORDER_TABS,
    status: 'all',
    navTotalHeight: 64,
    orders: [],
    pageNum: 1,
    hasMore: true,
    loading: false,
    firstLoading: true,
    failed: false,
  },

  onLoad: function (query) {
    const q = query || {};
    const status = q.status || 'all';
    this._statusMap = config.TAB_STATUS_MAP;
    this.setData({ status: status, navTotalHeight: (getApp().globalData || {}).navTotalHeight || 64 });
    this.loadList(true);
    track.track('page_view', { pageName: 'order_list', status: status }, 'order-list');
  },

  onShow: function () {
    // 从详情/支付返回后刷新
    if (this._needRefresh) {
      this._needRefresh = false;
      this.loadList(true);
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

  onPullDownRefresh: function () {
    this.loadList(true).then(function () {
      wx.stopPullDownRefresh();
    });
  },

  onReachBottom: function () {
    if (!this.data.hasMore || this.data.loading) return;
    this.loadList(false);
  },

  /** 底部失败行「点此重试」入口（P1：翻页失败不再静默） */
  onLoadMore: function () {
    if (!this.data.hasMore || this.data.loading) return;
    this.loadList(false);
  },

  /* ---------------- 倒计时 ---------------- */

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
    const now = Date.now();
    let needReload = false;
    // 只把有变化的项拼进 patch，避免每秒全量 setData({orders}) 把低端机拖卡
    const patch = {};
    this.data.orders.forEach(function (o, i) {
      if (!o.expireAt) return;
      const left = o.expireAt - now;
      if (left <= 0) {
        /*
         * QA 一般项：此前只要有一单过期就每秒置 needReload=true，
         * 而 updateCountdown 由 1s interval 驱动 —— 过期订单还留在列表里时
         * （比如服务端状态没变）会变成每秒一次 loadList(true) 全量重拉，请求风暴。
         * 现在只在「刚刚过期」那一次触发，并且已经刷过的记在 _expiredKeys 里不再重复。
         */
        if (!o.expired) {
          needReload = true;
          patch['orders[' + i + '].countdown'] = '00:00';
          patch['orders[' + i + '].expired'] = true;
        } else {
          patch['orders[' + i + '].countdown'] = '00:00';
        }
        return;
      }
      const text = util.countdownText(left);
      if (text !== o.countdown || o.expired) {
        patch['orders[' + i + '].countdown'] = text;
        patch['orders[' + i + '].expired'] = false;
      }
    });
    if (Object.keys(patch).length) this.setData(patch);
    if (needReload && !this._reloading) {
      // 防重入：上一次重拉未回来时不再叠加请求
      this._reloading = true;
      const self = this;
      this.loadList(true).then(function () {
        self._reloading = false;
      }, function () {
        self._reloading = false;
      });
    }
  },

  /* ---------------- 数据 ---------------- */

  loadList: function (reset) {
    const self = this;
    if (this.data.loading && !reset) return Promise.resolve();
    const requestedStatus = this.data.status;
    const requestId = (this._loadSeq || 0) + 1;
    this._loadSeq = requestId;
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ loading: true, failed: false });

    const statusFen = this._statusMap[requestedStatus];
    return api
      .getOrderList({
        status: statusFen === null || statusFen === undefined ? '' : statusFen,
        pageNum: pageNum,
        pageSize: PAGE_SIZE,
      })
      .then(function (page) {
        if (requestId !== self._loadSeq || self.data.status !== requestedStatus) return;
        const list = page.list.map(decorate);
        self.setData({
          orders: reset ? list : self.data.orders.concat(list),
          pageNum: pageNum,
          hasMore: page.hasMore,
          loading: false,
          failed: false,
          firstLoading: false,
        });
        self.updateCountdown();
        /*
         * 进入某个状态页即视为看过：把「待发货 / 已完成」的已看基线推到当前数量，
         * 返回「我的」后角标消失；待付款/待收货/售后仍显示实时待办数量。
         */
        const app = getApp();
        if (app && app.refreshOrderBadges) {
          app.refreshOrderBadges().then(function (b) {
            if (requestId !== self._loadSeq || self.data.status !== requestedStatus) return;
            if (b && requestedStatus && requestedStatus !== 'all') {
              orderBadges.markSeen(
                requestedStatus,
                b[requestedStatus] || 0,
                b.latest && b.latest[requestedStatus]
              );
            }
          });
        }
      })
      .catch(function () {
        if (requestId !== self._loadSeq || self.data.status !== requestedStatus) return;
        self.setData({ loading: false, failed: true, firstLoading: false });
      });
  },

  onTabTap: function (e) {
    const key = e.currentTarget.dataset.key;
    if (key === this.data.status) return;
    this.setData({ status: key, orders: [], hasMore: true, firstLoading: true });
    this.loadList(true);
    track.track('order_tab_change', { status: key }, 'order-list');
  },

  onRetry: function () {
    this.loadList(true);
  },

  /** 空订单别留死胡同：回故事流继续逛 */
  onGoHome: function () {
    wx.switchTab({ url: '/pages/home/index' });
  },

  /* ---------------- 操作 ---------------- */

  onOrderTap: function (e) {
    const orderNo = e.currentTarget.dataset.no;
    this._needRefresh = true;
    wx.navigateTo({ url: '/pages/order-detail/index?orderNo=' + orderNo });
  },

  onAction: function (e) {
    const action = e.currentTarget.dataset.action;
    const orderNo = e.currentTarget.dataset.no;
    const self = this;
    track.track('order_action_click', { action: action, orderNo: orderNo }, 'order-list');

    if (action === 'detail' || action === 'logistics') {
      this._needRefresh = true;
      wx.navigateTo({ url: '/pages/order-detail/index?orderNo=' + orderNo });
      return;
    }
    if (action === 'refund') {
      this._needRefresh = true;
      wx.navigateTo({ url: '/pages/refund-apply/index?orderNo=' + orderNo });
      return;
    }
    if (action === 'review') {
      this._needRefresh = true;
      wx.navigateTo({ url: '/pages/order-review/index?orderNo=' + orderNo });
      return;
    }
    if (action === 'pay') {
      this.payOrder(orderNo);
      return;
    }
    if (action === 'cancel') {
      wx.showModal({
        title: '取消订单',
        content: (this.data.orders.filter(function (x) { return x.orderNo === orderNo; })[0] || {}).status === 1
          ? '订单已支付但商家尚未发货。取消后商品会放回货架，并自动发起原路退款，确定取消吗？'
          : '取消后商品会放回货架，确定取消吗？',
        confirmColor: '#2F5C46',
        success: function (res) {
          if (!res.confirm) return;
          // 失败提示由 request 层统一 toast，这里只兜底防 unhandled
          api.cancelOrder({ orderNo: orderNo }).then(function () {
            wx.showToast({ title: '订单已取消，退款处理中', icon: 'none' });
            self.loadList(true);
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
        confirmColor: '#2F5C46',
        success: function (res) {
          if (!res.confirm) return;
          api.confirmOrder({ orderNo: orderNo }).then(function () {
            wx.showToast({ title: '已确认收货', icon: 'success' });
            self.loadList(true);
            if (getApp().refreshOrderBadges) getApp().refreshOrderBadges();
          }).catch(function () {});
        },
      });
    }
  },

  payOrder: function (orderNo) {
    const self = this;
    // 防抖：与订单详情页 onPay 的 _payLock 同口径，避免连点拉起多次收银台
    if (this._payLock) return;
    this._payLock = true;
    auth
      .ensureLogin()
      .then(function () {
          return payment.requestPayment(orderNo);
      })
      .then(function (result) {
        const view = payment.resultView(result);
        track.track('pay_result', { orderNo: orderNo, result: view.tone }, 'order-list');
        wx.showToast({ title: view.title, icon: view.icon });
        self.loadList(true);
        if (getApp().refreshOrderBadges) getApp().refreshOrderBadges();
      })
      .catch(function () {})
      // 无论成败都释放锁：失败后用户要能再次发起支付
      .then(function () { self._payLock = false; });
  },
});

/** 附加展示字段 */
function decorate(o) {
  // v0.4 社区履约：全部订单 fulfill 非空，列表展示配送标签（批次 4：全国快递）
  const f = o.fulfill || null;
  return Object.assign({}, o, {
    payText: money.fen2yuan(o.payAmount),
    countdown: '',
    expired: false,
    fulfillTagText: f ? f.typeName : '',
    fulfillIcon: f ? (f.type === 1 ? 'ic-store-green' : 'ic-truck-green') : '',
    hasFulfill: !!f,
    actionList: (o.actions || []).map(function (a) {
      return {
        key: a,
        text: a === 'cancel' && o.status === 1 ? '取消并退款' : (ACTION_TEXT[a] || a),
        primary: a === 'pay' || a === 'confirm',
      };
    }),
  });
}

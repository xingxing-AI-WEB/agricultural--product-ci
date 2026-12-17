/**
 * 订单详情
 * - 状态头 + 待付款 15 分钟倒计时
 * - 批次 4：履约只剩全国快递，展示快递公司 + 运单号（可复制）
 * - 金额明细、订单信息（订单号可复制）
 * - 底部操作按状态机映射
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const config = require('../../config/index');
const money = require('../../utils/money');
const util = require('../../utils/util');
const track = require('../../utils/track');
const payment = require('../../utils/payment');

const ACTION_TEXT = {
  pay: '去支付',
  cancel: '取消订单',
  logistics: '查看进度',
  confirm: '确认收货',
  detail: '查看详情',
  refund: '申请售后',
  review: '评价晒单',
};

/** 状态头副文案（快递单口径；ft=1 仅作历史自提单兜底） */
function communitySubText(ft, status) {
  if (ft === 1) {
    return '该订单为历史自提订单';
  }
  if (ft === 2) {
    if (status === 1) return '商家已收到订单，正在备货发货';
    if (status === 2) return '包裹已发出，请注意查收';
    if (status === 3) return '已签收，感谢支持助农';
    return '产地直发，快递配送上门';
  }
  return '';
}

Page({
  data: {
    orderNo: '',
    order: null,
    totalText: '0.00',
    freightText: '0.00',
    loveDeductText: '0.00',
    payText: '0.00',
    itemTotalQty: 0,
    countdown: '',
    loading: true,
    failed: false,
    statusTone: 'green',
    /* v0.4 履约（批次 4：全国快递） */
    fulfillSubText: '',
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
      /*
       * QA 一般项：这里只在首次过期时重拉一次详情，避免每秒一次请求。
       * 关键点：_reloaded 不能在 loadDetail 成功回调里重置为 false ——
       * 若服务端状态未变（订单仍待付款、expireAt 仍是过去时间），
       * 重置后下一 tick 又会触发重拉，形成每秒一次的死循环。
       * 只在「过期时间变成未来」时才允许再次触发。
       */
      if (!this._reloaded) {
        this._reloaded = true;
        this.loadDetail();
      }
      return;
    }
    // expireAt 回到未来（服务端延长了支付时限）：允许下次过期再重拉
    this._reloaded = false;
    this.setData({ countdown: util.countdownText(left) });
  },

  loadDetail: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api
      .getOrderDetail({ orderNo: this.data.orderNo })
      .then(function (o) {
        const st = config.ORDER_STATUS[o.status] || {};
        // 不在这里重置 _reloaded：是否可再次触发由 updateCountdown 依据 expireAt 判定
        const items = (o.items || []).map(function (i, idx) {
          return Object.assign({}, i, {
            priceText: money.fen2yuan(i.price),
            // 一单可能多件同商品不同 SKU，单用 skuId 在 skuId 为空时会重复；
            // 用 goodsId:skuId 复合键，与 adminRules 的行标识同口径。
            // 末尾带下标兜底：极端情况下两个字段都缺，也不能让所有行撞同一个 key。
            lineKey: String(i.goodsId) + ':' + String(i.skuId) + '#' + idx,
          });
        });
        const refund = o.refund
          ? Object.assign({}, o.refund, { amountText: money.fen2yuan(o.refund.amount) })
          : null;
        const express = o.express ? Object.assign({}, o.express, {
          verifyText: ({
            verified: '物流轨迹已核验',
            pending_pickup: '等待快递员揽收',
            accepted: '物流单号已受理',
            provider_unavailable: '物流轨迹待同步',
            format_valid: '单号格式已校验',
          })[o.express.verifyStatus] || '',
          // 轨迹用 wx:key="time" 会在同一分钟多条轨迹时冲突（时间戳精度只到分钟），
          // 这里补一个下标参与的稳定键，列表刷新时才不会复用错行。
          traces: ((o.express && o.express.traces) || []).map(function (t, i) {
            return Object.assign({}, t, { traceKey: 't' + i + '_' + String(t.time || '') });
          }),
        }) : null;
        const freightDetail = o.freightDetail ? Object.assign({}, o.freightDetail, {
          chargeableWeightText: o.freightDetail.chargeableWeightG
            ? (Number(o.freightDetail.chargeableWeightG) / 1000).toFixed(1) + 'kg'
            : '',
        }) : null;
        // v0.4 履约视图：全部订单均为社区履约单，fulfill 由服务端统一返回
        const f = o.fulfill || null;
        // 预格式化快递费文案（WXML 不支持 .toFixed() 方法调用）
        const fulfill = f ? Object.assign({}, f, {
          deliveryFeeText: f.deliveryFee === 0 ? '包邮' : '¥' + money.fen2yuan(f.deliveryFee),
        }) : null;
        self.setData({
          loading: false,
          failed: false,
          order: Object.assign({}, o, {
            items: items,
            express: express,
            freightDetail: freightDetail,
            refund: refund,
            fulfill: fulfill,
            // P1-9（2026-11-04）：帮扶可感知 —— 农户收益去向 + 推广员待解冻回馈
            impact: o.impact || null,
            // 「查看详情」在详情页是重复入口：保留它只会变成一个点了没反应的死按钮
            actionList: (o.actions || []).filter(function (a) { return a !== 'detail'; }).map(function (a) {
              return {
                key: a,
                text: a === 'cancel' && o.status === 1 ? '取消并退款' : (ACTION_TEXT[a] || a),
                primary: a === 'pay' || a === 'confirm',
              };
            }),
          }),
          fulfillSubText: f ? communitySubText(f.type, o.status) : '',
          totalText: money.fen2yuan(o.totalAmount),
          // 统一由 JS 出「已含货币符号」的文案：
          // 之前 JS 给纯数字、WXML 再拼 '¥'，包邮时拼成「¥包邮」、非 0 时被二次拼接
          freightText: o.freightAmount === 0 ? '包邮' : ('¥' + money.fen2yuan(o.freightAmount)),
          loveDeductText: money.fen2yuan(o.loveDeductFen || 0),
          payText: money.fen2yuan(o.payAmount),
          itemTotalQty: (o.items || []).reduce(function (s, i) { return s + i.qty; }, 0),
          statusTone: st.tone || 'green',
        });
        self.updateCountdown();
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  onRetry: function () {
    this.loadDetail();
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

  /** 预览买家自己提交的举证图片（F2） */
  onPreviewRefundImage: function (e) {
    const images = (this.data.order && this.data.order.refund && this.data.order.refund.images) || [];
    if (!images.length) return;
    const index = Number((e.currentTarget.dataset || {}).index || 0);
    wx.previewImage({ current: images[index] || images[0], urls: images });
  },

  onAction: function (e) {
    const action = e.currentTarget.dataset.action;
    const orderNo = this.data.orderNo;
    const self = this;
    track.track('order_action_click', { action: action, orderNo: orderNo }, 'order-detail');

    if (action === 'detail') {
      // 兜底：正常情况下 actionList 已过滤掉 detail，避免历史数据/服务端新增时出现死按钮
      wx.showToast({ title: '当前已是订单详情', icon: 'none' });
      return;
    }
    if (action === 'review') {
      if (this._reviewLock) return;
      this._reviewLock = true;
      this._needRefresh = true;
      wx.navigateTo({
        url: '/pages/order-review/index?orderNo=' + orderNo,
        complete: function () { self._reviewLock = false; },
      });
      return;
    }
    if (action === 'refund') {
      // 防抖：跳转中忽略连点，避免打开两个售后页
      if (this._refundLock) return;
      this._refundLock = true;
      this._needRefresh = true;
      wx.navigateTo({
        url: '/pages/refund-apply/index?orderNo=' + orderNo,
        complete: function () { self._refundLock = false; },
      });
      return;
    }
    if (action === 'logistics') {
      // 已在详情页展示配送进度，这里滚动提示即可
      wx.showToast({ title: '配送进度在上方', icon: 'none' });
      return;
    }
    if (action === 'pay') {
      // 防抖：支付进行中忽略重复点击，避免拉起多次收银台
      if (this._payLock) return;
      this._payLock = true;
      auth
        .ensureLogin()
        .then(function () {
          return payment.requestPayment(orderNo);
        })
        .then(function (result) {
          const view = payment.resultView(result);
          track.track('pay_result', { orderNo: orderNo, result: view.tone }, 'order-detail');
          wx.showToast({ title: view.title, icon: view.icon });
          self.loadDetail();
          if (getApp().refreshOrderBadges) getApp().refreshOrderBadges();
        })
        .catch(function (err) {
          /*
           * QA 一般项：支付失败此前是空 catch —— 用户点了「立即支付」，收银台没弹起来
           * 或下单失败时，除了按钮解锁什么都不会发生，看不出到底成了没有。
           */
          wx.showToast({
            title: (err && err.message) || '支付未完成，请重试',
            icon: 'none',
            duration: 2200,
          });
        })
        .then(function () {
          // 无论成功失败都解锁（catch 后的 then 兼当 finally）
          self._payLock = false;
        });
      return;
    }
    if (action === 'cancel') {
      wx.showModal({
        title: '取消订单',
        content: this.data.order && this.data.order.status === 1
          ? '订单已支付但商家尚未发货。取消后商品会放回货架，并自动发起原路退款，确定取消吗？'
          : '取消后商品会放回货架，确定取消吗？',
        confirmColor: '#2F5C46',
        success: function (res) {
          if (!res.confirm) return;
          // 失败提示由 request 层统一 toast，这里只兜底防 unhandled
          api.cancelOrder({ orderNo: orderNo }).then(function () {
            wx.showToast({ title: '订单已取消，退款处理中', icon: 'none' });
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
        confirmColor: '#2F5C46',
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

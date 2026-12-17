/**
 * 视频加热：爱心值兑换后提升商家全部视频权重。
 * 不再选择图片推荐位、素材或商品，也不再做二次素材审核。
 */

const api = require('../../api/mp');
const track = require('../../utils/track');

function pad(n) {
  return n < 10 ? '0' + n : String(n);
}

function dateLabel(d, i) {
  const monthDay = pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  if (i === 0) return '今天 ' + monthDay;
  if (i === 1) return '明天 ' + monthDay;
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
  return monthDay + ' ' + week;
}

function buildDates() {
  const out = [];
  const base = new Date();
  for (let i = 0; i < 30; i++) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i);
    out.push({
      value: d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()),
      label: dateLabel(d, i),
    });
  }
  return out;
}

Page({
  data: {
    loading: true,
    failed: false,
    certified: false,
    plans: [],
    cycle: 'day',
    dates: buildDates(),
    dateIndex: 0,
    orders: [],
    loveCost: 0,
    weight: 3,
    creating: false,
    payingNo: '',
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'video_boost' }, 'exposure-buy');
    this.load();
  },

  onPullDownRefresh: function () {
    const self = this;
    this.load().then(function () { wx.stopPullDownRefresh(); });
  },

  load: function () {
    const self = this;
    this.setData({ failed: false });
    return api.getFarmerCenter()
      .then(function (c) {
        const certified = !!c && Number(c.certStatus) === 1;
        self.setData({ certified: certified });
        if (!certified) return null;
        return Promise.all([api.getExposurePlans(), api.getExposureOrders()]);
      })
      .then(function (res) {
        if (!res) {
          self.setData({ loading: false });
          return;
        }
        const plans = (res[0] && res[0].list) || [];
        // 设计稿 M17：30 天档标「推荐」（最长周期优先推荐）
        const marked = plans.map(function (p) {
          return Object.assign({}, p, { recommended: p.cycle === 'month' || Number(p.cycleDays) >= 30 });
        });
        self.setData({
          loading: false,
          plans: marked,
          orders: (res[1] && res[1].list) || [],
          weight: Number((res[0] && res[0].weight) || 3),
          loveCost: self.costOf(marked, self.data.cycle),
        });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  costOf: function (plans, cycle) {
    const row = (plans || []).filter(function (x) { return x.cycle === cycle; })[0];
    return row ? Number(row.loveCost || 0) : 0;
  },

  onCycle: function (e) {
    const cycle = e.currentTarget.dataset.cycle;
    this.setData({ cycle: cycle, loveCost: this.costOf(this.data.plans, cycle) });
  },

  onDate: function (e) {
    this.setData({ dateIndex: Number(e.detail.value) });
  },

  onCreatePay: function () {
    const self = this;
    if (this.data.creating) return;
    if (!this.data.certified) {
      wx.showToast({ title: '认证通过后才能兑换', icon: 'none' });
      return;
    }
    this.setData({ creating: true });
    api.createExposureOrder({
      cycle: this.data.cycle,
      startDate: this.data.dates[this.data.dateIndex].value,
    })
      .then(function (order) {
        return api.payExposureOrder({ orderNo: order.orderNo }).then(function () { return order; });
      })
      .then(function (order) {
        track.track('video_boost_paid', {
          orderNo: order.orderNo,
          cycle: self.data.cycle,
        }, 'exposure-buy');
        wx.showModal({
          title: '视频加热已开通',
          content: '已扣减爱心值。生效期间，你当前和活动期内新发布的全部视频都会获得 3 倍展示权重。',
          showCancel: false,
        });
        return self.load();
      })
      .catch(function (err) {
        wx.showToast({ title: (err && err.message) || '兑换失败', icon: 'none' });
      })
      .then(function () {
        self.setData({ creating: false });
      });
  },

  onPay: function (e) {
    const self = this;
    const orderNo = e.currentTarget.dataset.no;
    if (this.data.payingNo) return;
    this.setData({ payingNo: orderNo });
    api.payExposureOrder({ orderNo: orderNo })
      .then(function () {
        wx.showToast({ title: '支付成功', icon: 'success' });
        return self.load();
      })
      .catch(function (err) {
        /*
         * QA 一般项：曝光位支付失败此前是空 catch —— 用户点了「去支付」，
         * 按钮解锁但没有任何提示，不知道这一单到底付上了没有。
         */
        wx.showToast({
          title: (err && err.message) || '支付未完成，请重试',
          icon: 'none',
          duration: 2200,
        });
      })
      .then(function () { self.setData({ payingNo: '' }); });
  },

  onGoCert: function () {
    wx.navigateTo({ url: '/pages/farmer-apply/index' });
  },
});

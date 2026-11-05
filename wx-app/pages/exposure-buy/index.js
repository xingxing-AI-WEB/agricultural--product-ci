/**
 * 曝光位推广（农户购买故事流推荐位）
 *
 * 口径：已认证农户 → 选位置/周期/日期/商品 → 下单 → 支付（演示）→ 运营审核 → 上刊
 * 展示必须带「推广」标；同一位置同一时段只卖一单，后端校验冲突。
 */

const api = require('../../api/mp');
const track = require('../../utils/track');

const CYCLES = [
  { key: 'day', name: '1 天' },
  { key: 'week', name: '7 天' },
  { key: 'month', name: '30 天' },
];

function pad(n) {
  return n < 10 ? '0' + n : String(n);
}

function dateLabel(d, i) {
  const m = pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  if (i === 0) return '今天 ' + m;
  if (i === 1) return '明天 ' + m;
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
  return m + ' ' + week;
}

function buildDates() {
  const out = [];
  const base = new Date();
  for (let i = 0; i < 7; i++) {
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
    slots: [],
    slot: 0,
    cycles: CYCLES,
    cycle: 'day',
    dates: buildDates(),
    dateIndex: 0,
    goods: [],
    goodsIndex: 0,
    orders: [],
    totalText: '0.00',
    creating: false,
    /** 正在支付的订单号：非空时锁住该单的「去支付」，连点不会重复扣款 */
    payingNo: '',
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'exposure_buy' }, 'exposure-buy');
    this.load();
  },

  onPullDownRefresh: function () {
    const self = this;
    this.load().then(function () { wx.stopPullDownRefresh(); });
  },

  load: function () {
    const self = this;
    this.setData({ failed: false });
    return api
      .getFarmerCenter()
      .then(function (c) {
        const certified = c && c.certStatus === 1;
        self.setData({ certified: certified });
        if (!certified) return null;
        return Promise.all([api.getExposureSlots(), api.getFarmerGoods(), api.getExposureOrders()]);
      })
      .then(function (res) {
        if (!res) {
          self.setData({ loading: false });
          return;
        }
        const slots = (res[0] && res[0].list) || [];
        const goods = ((res[1] && res[1].list) || []).filter(function (g) { return g.status === 1; });
        const orders = (res[2] && res[2].list) || [];
        const slot = slots[0] ? slots[0].slot : 0;
        self.setData({
          loading: false,
          slots: slots,
          slot: slot,
          goods: goods,
          goodsIndex: 0,
          orders: orders,
          totalText: self.priceText(slots, slot, self.data.cycle),
        });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  priceText: function (slots, slot, cycle) {
    const s = (slots || []).filter(function (x) { return x.slot === slot; })[0];
    if (!s || !s.prices[cycle]) return '0.00';
    return s.prices[cycle].text;
  },

  onSlot: function (e) {
    const slot = Number(e.currentTarget.dataset.pos);
    this.setData({ slot: slot, totalText: this.priceText(this.data.slots, slot, this.data.cycle) });
    track.track('exposure_slot', { slot: slot }, 'exposure-buy');
  },

  onCycle: function (e) {
    const cycle = e.currentTarget.dataset.cycle;
    this.setData({ cycle: cycle, totalText: this.priceText(this.data.slots, this.data.slot, cycle) });
  },

  onDate: function (e) {
    this.setData({ dateIndex: Number(e.detail.value) });
  },

  onGoods: function (e) {
    this.setData({ goodsIndex: Number(e.detail.value) });
  },

  onCreatePay: function () {
    const self = this;
    if (this.data.creating) return;
    if (!this.data.certified) return wx.showToast({ title: '认证通过后才能购买', icon: 'none' });
    const goods = this.data.goods[this.data.goodsIndex];
    if (!goods) return wx.showToast({ title: '先上架一个商品再投放', icon: 'none' });
    const date = this.data.dates[this.data.dateIndex];

    this.setData({ creating: true });
    api
      .createExposureOrder({
        slot: this.data.slot,
        cycle: this.data.cycle,
        startDate: date.value,
        goodsId: goods.goodsId,
      })
      .then(function (order) {
        return api.payExposureOrder({ orderNo: order.orderNo }).then(function () {
          return order;
        });
      })
      .then(function (order) {
        track.track('exposure_paid', { orderNo: order.orderNo, slot: self.data.slot }, 'exposure-buy');
        wx.showModal({
          title: '支付成功',
          content: '已提交运营审核，通过后按档期投放；可在下方「我的曝光位」查看状态。',
          showCancel: false,
        });
        return self.load();
      })
      .catch(function (err) {
        wx.showToast({ title: (err && err.message) || '下单失败', icon: 'none' });
      })
      .then(function () {
        self.setData({ creating: false });
      });
  },

  onPay: function (e) {
    const self = this;
    const orderNo = e.currentTarget.dataset.no;
    // 防抖：一笔在途时忽略所有「去支付」，否则连点会重复扣款
    if (this.data.payingNo) return;
    this.setData({ payingNo: orderNo });
    api
      .payExposureOrder({ orderNo: orderNo })
      .then(function () {
        wx.showToast({ title: '支付成功，待审核', icon: 'success' });
        return self.load();
      })
      .catch(function () {
        // 失败提示由 request 层统一 toast，这里只兜底防 unhandled
      })
      .then(function () {
        self.setData({ payingNo: '' });
      });
  },

  onGoCert: function () {
    wx.navigateTo({ url: '/pages/farmer-apply/index' });
  },
});

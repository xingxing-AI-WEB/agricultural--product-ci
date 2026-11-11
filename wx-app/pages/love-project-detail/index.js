const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');

Page({
  data: {
    loading: true,
    failed: false,
    projectId: 0,
    project: null,
    balance: 0,
    cashBalance: 0,
    loveRate: 10,
    minLove: 10,
    amount: '',
    amountText: '0.00',
    submitting: false,
    canDonate: false,
    tip: '',
  },

  onLoad: function (query) {
    this.setData({ projectId: Number(query && query.projectId || 0) });
    track.track('page_view', { pageName: 'love_project_detail' }, 'love');
    this.load();
  },

  load: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    const projectTask = this.data.projectId
      ? api.getLoveProjectDetail(this.data.projectId)
      : api.getRecommendedLoveProject();
    return Promise.all([projectTask, api.getLoveSummary()])
      .then(function (res) {
        const p = res[0];
        if (!p) throw new Error('项目不存在');
        const sum = res[1] || {};
        const loveRate = Number(sum.loveRate) || 10;
        const cashBalance = Number(sum.cashBalance) || 0;
        const minLove = Number(sum.donateMinLove) || 10;
        self.setData({
          loading: false,
          project: Object.assign({}, p, {
            raisedText: money.fen2yuan(p.raisedFen || 0),
            goalText: money.fen2yuan(p.goalFen || 0),
          }),
          projectId: Number(p.projectId),
          balance: Number(sum.balance) || 0,
          cashBalance: cashBalance,
          loveRate: loveRate,
          minLove: minLove,
          canDonate: !!sum.donateEnabled && p.active && cashBalance >= minLove,
          tip: !sum.donateEnabled
            ? '爱心项目捐赠暂未开放'
            : (!p.active ? '该项目已结束或停用' : (cashBalance < minLove
              ? '可兑换爱心值不足 ' + minLove + '，项目捐赠仅支持可兑换爱心值'
              : '项目捐赠仅使用可兑换爱心值')),
        });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  onRetry: function () {
    this.load();
  },

  onAllProjects: function () {
    wx.navigateTo({ url: '/pages/love-project-list/index' });
  },

  onAmountInput: function (e) {
    let v = String(e.detail.value || '').replace(/\D/g, '').replace(/^0+(?=\d)/, '');
    const amount = Number(v || 0);
    this.setData({
      amount: v,
      amountText: money.fen2yuan(Math.round(amount * 100 / (this.data.loveRate || 10))),
    });
  },

  onAll: function () {
    const max = Math.floor(this.data.cashBalance / this.data.loveRate) * this.data.loveRate;
    this.setData({
      amount: String(max),
      amountText: money.fen2yuan(Math.round(max * 100 / (this.data.loveRate || 10))),
    });
  },

  onSubmit: function () {
    const self = this;
    const amount = Number(this.data.amount || 0);
    if (this.data.submitting || !this.data.canDonate) return;
    if (!Number.isInteger(amount) || amount < this.data.minLove) {
      wx.showToast({ title: '至少捐 ' + this.data.minLove + ' 个爱心值', icon: 'none' });
      return;
    }
    if (amount > this.data.cashBalance) {
      wx.showToast({ title: '可兑换爱心值不足', icon: 'none' });
      return;
    }
    this.setData({ submitting: true });
    api.donateLove({ amount: amount, targetProjectId: this.data.projectId })
      .then(function (res) {
        track.track('love_project_donate', { projectId: self.data.projectId, amount: amount }, 'love');
        wx.showModal({
          title: '捐赠成功',
          content: '已向「' + self.data.project.title + '」捐出 ' + amount + ' 个爱心值。',
          showCancel: false,
          success: function () { self.load(); },
        });
      })
      .catch(function (e) {
        if (e && e.message) wx.showToast({ title: e.message, icon: 'none' });
      })
      .then(function () {
        self.setData({ submitting: false, amount: '', amountText: '0.00' });
      });
  },
});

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

  /**
   * 不满足捐赠条件时，按钮仍然保留（以前直接隐藏，用户只能看到内容，
   * 不知道是不能捐还是页面坏了）。点一下给出具体原因和下一步。
   */
  onDisabledTap: function () {
    if (this.data.submitting) return;
    const tip = this.data.tip || '当前暂不可捐赠';
    const canTopUp = /可兑换爱心值不足/.test(tip);
    wx.showModal({
      title: '暂不可捐赠',
      content: tip + (canTopUp ? '。可以先去「我的爱心」查看余额和爱心值来源。' : ''),
      showCancel: canTopUp,
      cancelText: '知道了',
      confirmText: canTopUp ? '去爱心值' : '知道了',
      success: function (res) {
        if (canTopUp && res.confirm) {
          // 爱心值页是 tabBar 页：navigateTo 会静默失败，必须 switchTab
          wx.switchTab({ url: '/pages/love/index' });
        }
      },
    });
  },

  onMyLove: function () {
    // 同上：tabBar 页只能用 switchTab
    wx.switchTab({ url: '/pages/love/index' });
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
    // 按钮始终存在：不满足条件时点击走「说明原因」而不是静默无反应
    if (!this.data.canDonate) {
      this.onDisabledTap();
      return;
    }
    if (this.data.submitting) return;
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
        const cert = (res && res.cert) || null;
        wx.showModal({
          title: '捐赠成功',
          content: '已向「' + self.data.project.title + '」捐出 ' + amount + ' 个爱心值。' +
            (cert
              ? '\n捐赠证书 ' + cert.certNo + ' 已自动发放，可在「我的证书」查看。'
              : ''),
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

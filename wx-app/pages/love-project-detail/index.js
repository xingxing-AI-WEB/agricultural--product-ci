/**
 * 公益项目详情 + 捐赠卡
 *
 * 混合可用口径（2026-11-30 P1）：项目捐赠与农户捐赠共用同一份可用爱心资产
 * （暖心值 + 公益积分 + 公益余额），服务端按 公益积分→暖心值→公益余额 自动拆桶（R2），
 * 前端不感知桶，只展示总数 + 分桶明细，校验只对总数。
 * 老服务端缺三桶字段时只展示总数（hasBuckets=false），不白屏。
 */

const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');

Page({
  data: {
    loading: true,
    failed: false,
    projectId: 0,
    project: null,
    // 可用爱心资产（P1 混合口径）：总数 + 三桶明细
    assets: 0,
    assetsText: '0',
    giftText: '0',
    welfareText: '0',
    cashText: '0',
    hasBuckets: false,
    loveRate: 10,
    minLove: 1,
    amount: '',
    amountText: '0.00',
    submitting: false,
    /** 本次捐赠的幂等键（2026-12-04）：同一次提交复用，成功后清空 */
    requestId: '',
    canDonate: false,
    tip: '',
    /** 输入超过可用合计时的差额提示（R4）；空串 = 无 */
    inputTip: '',
    showGuide: false,
    /** 快捷档 1/5/20/50/全部（全部 = 可用合计） */
    tiers: [],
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
        // P0 起服务端 donateMinLove 默认 1；老服务端缺字段时也按 1，与 placeholder「至少 1 个」一致
        const minLove = Number(sum.donateMinLove) || 1;
        // 可用合计 = balance（暖心值 + 公益积分 + 公益余额）；分桶只作展示，
        // 拆桶由服务端完成（undefined 判存在性，0 是合法余额）
        const assets = Number(sum.balance) || 0;
        const hasBuckets = sum.giftBalance !== undefined &&
          sum.welfareBalance !== undefined && sum.cashBalance !== undefined;
        self.setData({
          loading: false,
          project: Object.assign({}, p, {
            raisedText: money.fen2yuan(p.raisedFen || 0),
            goalText: money.fen2yuan(p.goalFen || 0),
          }),
          projectId: Number(p.projectId),
          assets: assets,
          assetsText: money.groupLove(assets),
          hasBuckets: hasBuckets,
          giftText: money.groupLove(Number(sum.giftBalance) || 0),
          welfareText: money.groupLove(Number(sum.welfareBalance) || 0),
          cashText: money.groupLove(Number(sum.cashBalance) || 0),
          loveRate: loveRate,
          minLove: minLove,
          canDonate: !!sum.donateEnabled && p.active && assets >= minLove,
          tip: !sum.donateEnabled
            ? '爱心项目捐赠暂未开放'
            : (!p.active ? '该项目已结束或停用' : (assets < minLove
              ? '可用爱心资产不足 ' + minLove + ' 个，攒够就能捐啦'
              : '')),
          // 快捷档（R5）：全部 = 可用合计
          tiers: [1, 5, 20, 50].map(function (n) {
            return { love: n, label: String(n) };
          }).concat([{ love: assets, label: '全部' }]),
          // 余额刷新后旧提示失效：收起差额引导与提示
          inputTip: '',
          showGuide: false,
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
    const canTopUp = /可用爱心资产不足/.test(tip);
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
    this.applyAmount(String(e.detail.value || '').replace(/\D/g, '').replace(/^0+(?=\d)/, ''));
  },

  /**
   * 统一从「个数字符串」推出个数、折算金额与提示。
   * 项目捐赠由服务端自动拆桶，前端不感知桶，校验只对可用合计（R4：超出时给差额引导）。
   */
  applyAmount: function (v) {
    const amount = Number(v || 0);
    const over = amount > this.data.assets;
    this.setData({
      amount: v,
      amountText: money.fen2yuan(Math.round(amount * 100 / (this.data.loveRate || 10))),
      inputTip: over ? '还差 ' + (amount - this.data.assets) + ' 个即可捐出' : '',
      showGuide: over,
    });
  },

  /** 快捷档（R5）：1/5/20/50/全部，「全部」= 可用合计 */
  onTierTap: function (e) {
    const love = Number(e.currentTarget.dataset.love) || 0;
    if (love <= 0) return;
    track.track('love_project_tier', { projectId: this.data.projectId, love: love }, 'love');
    this.applyAmount(String(love));
  },

  /** 差额引导（R4）：去赚暖心值 —— 我的爱心是 tabBar 页，只能 switchTab */
  onGoEarn: function () {
    wx.switchTab({ url: '/pages/love/index' });
  },

  /** 差额引导（R4）：改输「全部可用」，仍走正常确认流程 */
  onDonateAll: function () {
    if (this.data.assets <= 0) return;
    this.applyAmount(String(this.data.assets));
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
    if (this.data.inputTip) {
      // 差额不足：提示与引导区口径一致（还差 N 个即可捐出）
      wx.showToast({ title: this.data.inputTip, icon: 'none' });
      return;
    }
    // R6 大额确认：≥500 个先弹确认并追加核对提醒；小额维持原有直接提交
    if (amount >= 500) {
      wx.showModal({
        title: '确认捐赠',
        content: '将向「' + ((this.data.project && this.data.project.title) || '该项目') +
          '」捐出 ' + amount + ' 个爱心值。捐赠即时生效、不可撤回。本笔为大额捐赠，请再次核对目标与金额。',
        confirmText: '确认捐赠',
        cancelText: '再想想',
        success: function (r) {
          if (r.confirm) self.doDonate(amount);
        },
      });
      return;
    }
    this.doDonate(amount);
  },

  doDonate: function (amount) {
    const self = this;
    /*
     * 幂等键（2026-12-04 补）。
     *
     * love-donate 页早就有 requestId，项目详情页一直没传 —— 服务端只在收到
     * requestId 时才建幂等键，于是「网络超时后用户再点一次」会真实产生第二笔捐赠。
     * 捐赠不可撤回，属于实质资损，必须补上。
     * 复用同一次提交流程里的 requestId：改金额（重新输入）才换新的键。
     */
    const requestId = this.data.requestId ||
      ('wxpj-' + Date.now() + '-' + Math.floor(Math.random() * 1000000));
    this.setData({ submitting: true, requestId: requestId });
    api.donateLove({ amount: amount, targetProjectId: this.data.projectId, requestId: requestId })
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
        /*
         * 结束后清空 requestId（2026-12-04）：成功则本次幂等键用完即弃，
         * 失败则下次重试重新取键 —— 复用旧键会把「真的想再捐一笔」判成重复提交。
         */
        self.setData({
          submitting: false, amount: '', amountText: '0.00', inputTip: '', showGuide: false,
          requestId: '',
        });
      });
  },
});

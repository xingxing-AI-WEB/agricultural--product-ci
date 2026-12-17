/**
 * 农户中心（助残农户端工作台）
 * - 只承载农户本人视角：认证状态、收益汇总、材料访问记录入口
 * - 认证状态由运营端 admin-web 一级审核决定，本页只读展示
 * - 数据一律经 api/mp.js，禁止直接读 mock/
 */

const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');

/** 农户侧功能入口（认证未通过时仅开放认证相关入口） */
const ENTRIES = [
  {
    key: 'material',
    name: '材料访问记录',
    desc: '谁在何时查看了我的认证材料',
    icon: 'shield-check',
    bg: '#EFE7D3',
    color: 'green',
    url: '/pages/farmer-material-log/index',
  },
  {
    key: 'cert',
    name: '认证档案',
    desc: '资料、审核状态与合规说明',
    icon: 'file-text',
    bg: '#FAE6D2',
    color: 'green',
    url: '/pages/farmer-apply/index',
  },
];

/** 认证状态 → 主按钮文案 */
function ctaText(status) {
  if (status === 0) return '查看已提交材料';
  if (status === 1) return '查看认证档案';
  if (status === 2) return '重新提交认证材料';
  return '立即提交认证材料';
}

/** 认证进度：横向时间轴，每步带日期（设计稿 M41） */
function buildTimeline(c) {
  const st = c.certStatus;
  if (st === -1 || st === undefined || st === null) return [];
  const submittedAt = c.submitTimeText || '';
  const reviewAt = c.reviewTimeText || c.certTimeText || '';
  const doneAt = c.certTimeText || '';
  return [
    { key: 'submit', label: '提交材料', date: submittedAt, state: 'done' },
    { key: 'review', label: '平台审核', date: reviewAt,
      state: st === 0 ? 'doing' : (st === 1 ? 'done' : 'fail') },
    { key: 'result', label: '认证通过', date: st === 1 ? doneAt : '',
      state: st === 1 ? 'done' : (st === 2 ? 'fail' : 'todo') },
  ];
}

Page({
  data: {
    loading: true,
    failed: false,
    center: null,
    certTone: 'ink3',
    ctaText: '立即提交认证材料',
    incomeTotalText: '0.00',
    incomeMonthText: '0.00',
    incomePendingText: '0.00',
    entries: ENTRIES,
    certified: false,
    timeline: [],
    certStatus: -1,
    merchantAvailable: false,
    /*
     * QA 一般项：以下三个字段此前只在 setData 里写、data 未声明，
     * 而 wxml 首帧就读它们 —— 首屏会闪一下 undefined/空白。
     */
    certPassDate: '',
    careReceivedText: '',
    careListVisible: false,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'farmer_center' }, 'farmer-center');
  },

  /** 认证状态可能在「认证档案」页被改变，回来自动刷新 */
  onShow: function () {
    this.load();
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    const self = this;
    this.load().then(function () {
      wx.stopPullDownRefresh();
    });
  },

  load: function () {
    const self = this;
    return Promise.all([
      api.getFarmerCenter(),
      api.getMerchantContext().catch(function () { return null; }),
    ])
      .then(function (res) {
        const c = res[0];
        const merchant = res[1];
        const stat = c.stat || {};
        self.setData({
          center: c,
          certTone: c.certTone || 'ink3',
          certStatus: c.certStatus,
          timeline: buildTimeline(c),
          ctaText: ctaText(c.certStatus),
          certified: c.certStatus === 1,
          certPassDate: c.certTimeText || '',
          incomeTotalText: money.fen2yuan(stat.incomeTotalFen),
          incomeMonthText: money.fen2yuan(stat.monthIncomeFen),
          incomePendingText: money.fen2yuan(stat.pendingSettleFen),
          careReceivedText: String(stat.careReceived || 0),
          // 关爱隐私开关（缺省开）：被关爱者可以关掉「谁关爱了我」的头像展示
          careListVisible: c.careListVisible !== false,
          merchantAvailable: !!(merchant && merchant.canSwitch),
          loading: false,
          failed: false,
        });
        return c;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  /**
   * 关爱隐私开关：关掉后别人只能看到「已有 N 人关爱」，
   * 看不到具体是谁 —— 头像属于个人信息，人数属于公益透明度，两者分开。
   * 失败要回滚开关状态：switch 是受控的，不回滚会出现「显示关了其实没关」。
   */
  onCareVisibleChange: function (e) {
    const self = this;
    const visible = !!(e && e.detail && e.detail.value);
    const prev = this.data.careListVisible;
    this.setData({ careListVisible: visible });
    api.setCareVisible(visible).then(function (res) {
      self.setData({ careListVisible: !!(res && res.careListVisible) });
      wx.showToast({ title: visible ? '别人可以看到谁关爱了你' : '已隐藏关爱者头像', icon: 'none' });
    }).catch(function () {
      self.setData({ careListVisible: prev });
      wx.showToast({ title: '设置没保存成功，请稍后再试', icon: 'none' });
    });
  },

  onCtaTap: function () {
    track.track('farmer_cert_entry', { from: 'center' }, 'farmer-center');
    wx.navigateTo({ url: '/pages/farmer-apply/index' });
  },

  /** 输入驻码认领店铺（二期多商家账号）：运营代建后把 6 位码发给商家 */
  onEnrollTap: function () {
    const self = this;
    track.track('farmer_enroll_entry', { from: 'center' }, 'farmer-center');
    wx.showModal({
      title: '认领店铺',
      content: '请输入运营发放的 6 位入驻码',
      editable: true,
      placeholderText: '6 位数字入驻码',
      confirmText: '认领',
      confirmColor: '#2F5C46',
      success: function (r) {
        if (!r.confirm) return;
        const code = String(r.content || '').trim();
        if (!/^\d{6}$/.test(code)) {
          wx.showToast({ title: '请输入 6 位数字入驻码', icon: 'none' });
          return;
        }
        api.enrollFarmer(code).then(function (res) {
          track.track('farmer_enroll_done', { farmerId: res.farmerId }, 'farmer-center');
          wx.showToast({ title: '已认领「' + res.name + '」', icon: 'none', duration: 2200 });
          self.load();
        }).catch(function () {
          wx.showToast({ title: '认领失败，请稍后再试', icon: 'none' });
        });
      },
    });
  },

  onEntryTap: function (e) {
    const item = e.currentTarget.dataset.item;
    track.track('farmer_function_click', { function: item.key }, 'farmer-center');
    wx.navigateTo({ url: item.url });
  },

  onMerchantTap: function () {
    track.track('farmer_switch_merchant', { from: 'farmer_center' }, 'farmer-center');
    wx.navigateTo({ url: '/pages/merchant/workbench/index' });
  },

  /** 认证结果（设计稿 M60）：商家工号与激活码都在那一页 */
  onCertResultTap: function () {
    track.track('farmer_cert_result_view', { from: 'farmer_center' }, 'farmer-center');
    wx.navigateTo({ url: '/pages/farmer-cert-result/index' });
  },

  onRetry: function () {
    this.setData({ loading: true });
    this.load();
  },
});

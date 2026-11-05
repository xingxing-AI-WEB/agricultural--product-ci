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
    key: 'income',
    name: '收益账单',
    desc: '只读明细 · 次日人工打款',
    icon: 'wallet',
    bg: '#DDE9DA',
    color: 'green',
    url: '/pages/farmer-income/index',
  },
  {
    key: 'exposure',
    name: '曝光位推广',
    desc: '买故事流推荐位 · 按天/周/月',
    // 这里填的是「图标基名」，wxml 会拼成 ic-{icon}-{color}；
    // 原来写成 'star-gold' + color 'gold' → ic-star-gold-gold，图标整块渲染成空白。
    icon: 'star',
    bg: '#F8EBCB',
    color: 'gold',
    url: '/pages/exposure-buy/index',
  },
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

/** 认证进度：提交材料 → 平台审核 → 结果，解决「提交后不知道走到哪」 */
function buildTimeline(c) {
  const s = c.certStatus;
  if (s === -1 || s === undefined || s === null) return [];
  const submitted = c.submitTimeText ? '已提交 ' + c.submitTimeText : '材料已提交';
  const doneAt = c.certTimeText ? ' · ' + c.certTimeText : '';
  return [
    { key: 'submit', label: '提交材料', desc: submitted, state: 'done' },
    {
      key: 'review',
      label: '平台审核',
      desc: s === 0 ? '审核中 · 预计 1 个工作日内完成'
        : (s === 1 ? '审核通过' + doneAt : '审核未通过' + doneAt),
      state: s === 0 ? 'doing' : (s === 1 ? 'done' : 'fail'),
    },
    {
      key: 'result',
      label: '认证结果',
      desc: s === 1 ? '已认证，商品可正常上架'
        : (s === 2 ? '请按驳回原因补充材料后重新提交' : '待出结果'),
      state: s === 1 ? 'done' : (s === 2 ? 'fail' : 'todo'),
    },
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
    return api
      .getFarmerCenter()
      .then(function (c) {
        const stat = c.stat || {};
        self.setData({
          center: c,
          certTone: c.certTone || 'ink3',
          certStatus: c.certStatus,
          timeline: buildTimeline(c),
          ctaText: ctaText(c.certStatus),
          certified: c.certStatus === 1,
          incomeTotalText: money.fen2yuan(stat.incomeTotalFen),
          incomeMonthText: money.fen2yuan(stat.monthIncomeFen),
          incomePendingText: money.fen2yuan(stat.pendingSettleFen),
          careReceivedText: String(stat.careReceived || 0),
          // 关爱隐私开关（缺省开）：被关爱者可以关掉「谁关爱了我」的头像展示
          careListVisible: c.careListVisible !== false,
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

  onRetry: function () {
    this.setData({ loading: true });
    this.load();
  },
});

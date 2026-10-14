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
    desc: '只读明细 · T+1 人工结算',
    icon: 'wallet',
    bg: '#E4F1E9',
    color: 'green',
    url: '/pages/farmer-income/index',
  },
  {
    key: 'material',
    name: '材料访问记录',
    desc: '谁在何时查看了我的认证材料',
    icon: 'shield-check',
    bg: '#E8F1FB',
    color: 'green',
    url: '/pages/farmer-material-log/index',
  },
  {
    key: 'cert',
    name: '认证档案',
    desc: '资料、审核状态与合规说明',
    icon: 'file-text',
    bg: '#FBEEDD',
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
          ctaText: ctaText(c.certStatus),
          certified: c.certStatus === 1,
          incomeTotalText: money.fen2yuan(stat.incomeTotalFen),
          incomeMonthText: money.fen2yuan(stat.monthIncomeFen),
          incomePendingText: money.fen2yuan(stat.pendingSettleFen),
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

  onCtaTap: function () {
    track.track('farmer_cert_entry', { from: 'center' }, 'farmer-center');
    wx.navigateTo({ url: '/pages/farmer-apply/index' });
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

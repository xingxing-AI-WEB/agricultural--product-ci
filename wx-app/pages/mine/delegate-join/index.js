/**
 * 我的 · 加入商家（代管）—— 代管人侧入口（plans/009）
 *
 * 兑换成功后直接进「代管发货」页：家人来这里的目的就是帮忙发货，
 * 不要再让他自己在商家工作台里找入口——完整工作台对代管人本来就没有意义。
 */

const api = require('../../../api/mp');
const track = require('../../../utils/track');

Page({
  data: {
    code: '',
    /** 邀请码展示格：按实际长度流式铺（服务端契约 32 位 hex），短码兼容 */
    codeGrid: [],
    submitting: false,
    current: null,
    loadingCurrent: true,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'delegate_join' }, 'mine');
  },

  onShow: function () {
    this.loadCurrent();
  },

  /**
   * 已经代管某家店时，页面上半部分换成「当前代管状态」，不让人再输一遍码。
   *
   * 用 context 而不是 delegate/list：后者在商家端授权层里**故意没开**给代管人
   * （plans/009 D14 已记录该决定），代管人调用会拿到 40305。
   * context 是白名单接口，且恰好带 delegated / ownerName。
   */
  loadCurrent: function () {
    const self = this;
    return api
      .getMerchantContext()
      .then(function (res) {
        const c = res || {};
        const delegated = !!(c.canSwitch && c.delegated);
        self.setData({
          loadingCurrent: false,
          current: delegated ? {
            ownerName: c.ownerName || c.shopName || '',
            shopName: c.shopName || '',
            pendingShipCount: Number(c.pendingShipCount || 0),
            role: c.role || 'deliver',
          } : null,
        });
      })
      .catch(function () {
        // 没登录 / 不是商家：都是正常分支，不打扰用户
        self.setData({ loadingCurrent: false, current: null });
      });
  },

  /** 邀请码 → 展示格（每 4 位一组的视觉分隔由 CSS gap 承担，这里只铺字符） */
  syncCodeGrid: function () {
    const code = String(this.data.code || '');
    const grid = code.split('').map(function (ch, i) {
      return { ch: ch, filled: true };
    });
    this.setData({ codeGrid: grid });
  },

  onInput: function (e) {
    this.setData({ code: String((e.detail && e.detail.value) || '').trim() });
    this.syncCodeGrid();
  },

  onPaste: function () {
    const self = this;
    wx.getClipboardData({
      success: function (r) {
        const text = String(r.data || '').trim();
        if (!text) {
          wx.showToast({ title: '剪贴板是空的', icon: 'none' });
          return;
        }
        self.setData({ code: text });
        self.syncCodeGrid();
      },
      fail: function () {
        wx.showToast({ title: '读取剪贴板失败，请长按输入框粘贴', icon: 'none' });
      },
    });
  },

  onSubmit: function () {
    const self = this;
    const code = String(this.data.code || '').trim().toLowerCase();
    if (this.data.submitting) return;
    if (!code) {
      wx.showToast({ title: '请先粘贴邀请码', icon: 'none' });
      return;
    }
    this.setData({ submitting: true });
    api
      .acceptDelegateInvite(code)
      .then(function (res) {
        const owner = (res && (res.ownerName || res.shopName)) || '家人';
        self.setData({ submitting: false, code: '' });
        wx.showModal({
          title: '已加入',
          content: '你现在可以代管 ' + owner + ' 的店铺，只能处理发货。',
          showCancel: false,
          confirmText: '去发货',
          success: function () {
            wx.redirectTo({ url: '/pages/merchant/deliver/index' });
          },
        });
      })
      .catch(function () {
        self.setData({ submitting: false });
      });
  },

  onEnterWorkbench: function () {
    wx.redirectTo({ url: '/pages/merchant/deliver/index' });
  },

  onExit: function () {
    const self = this;
    wx.showModal({
      title: '退出代管',
      content: '退出后将看不到这家店的订单，也不能再帮忙发货。',
      confirmText: '退出代管',
      success: function (r) {
        if (!r.confirm) return;
        api
          .revokeDelegate()
          .then(function () {
            wx.showToast({ title: '已退出代管', icon: 'success' });
            self.setData({ current: null });
          })
          .catch(function () {});
      },
    });
  },
});

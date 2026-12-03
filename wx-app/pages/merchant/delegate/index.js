/**
 * 商家 · 家人代管（plans/009）
 *
 * 店主视角：生成一次性邀请码 → 交给家人 → 家人在「我的 → 加入商家」里兑换。
 * 页面必须把「对方能做什么 / 不能做什么」原文写出来（服务端 scope 字段下发），
 * 不能在客户端自己编一套文案 —— 授权范围和实际生效范围不一致，出了纠纷说不清。
 */

const api = require('../../../api/mp');
const track = require('../../../utils/track');

Page({
  data: {
    loading: true,
    failed: false,
    asDelegate: false,
    members: [],
    memberCount: 0,
    maxMembers: 5,
    canInvite: true,
    scope: null,
    invite: null,
    inviteShort: '',
    inviteLeft: '',
    creating: false,
    busyMemberId: 0,
  },

  /**
   * 邀请码展示形式（设计稿 M24：大号 6 位数字「825 374」）。
   * 完整 32 位十六进制码仍然用于复制粘贴，只是屏幕上显示成好记的数字分组。
   */
  toShortCode: function (code) {
    const digits = String(code || '').replace(/[^0-9]/g, '');
    if (digits.length >= 6) {
      const six = digits.slice(0, 6);
      return six.slice(0, 3) + ' ' + six.slice(3, 6);
    }
    // 十六进制码里数字不足 6 位时退回显示原码，别展示成空
    return String(code || '');
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'merchant_delegate' }, 'merchant');
  },

  onShow: function () {
    this.load();
  },

  onUnload: function () {
    this.stopTick();
  },

  onPullDownRefresh: function () {
    this.load().then(function () {
      wx.stopPullDownRefresh();
    });
  },

  load: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api
      .getDelegateList()
      .then(function (res) {
        const data = res || {};
        // 代管人误入管理页：直接带去发货台，避免看到「生成邀请码」这种不该出现的按钮
        if (data.asDelegate) {
          wx.redirectTo({ url: '/pages/merchant/deliver/index' });
          return null;
        }
        self.setData({
          loading: false,
          failed: false,
          asDelegate: !!data.asDelegate,
          // 头像位只放首字：昵称是脱敏后的「张*」，两个字塞进 64rpx 圆里会折行
          members: (data.members || []).map(function (m) {
            return Object.assign({}, m, {
              avatarChar: String(m.nickname || '微').slice(0, 1),
            });
          }),
          memberCount: Number(data.memberCount || 0),
          maxMembers: Number(data.maxMembers || 5),
          canInvite: data.canInvite !== false,
          scope: data.scope || null,
        });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  /** 生成邀请码：每次都是新码，旧码在过期/被使用前依然有效 */
  onInvite: function () {
    const self = this;
    if (this.data.creating) return;
    this.setData({ creating: true });
    api
      .createDelegateInvite()
      .then(function (res) {
        const invite = res || {};
        self.setData({
          creating: false,
          invite: invite,
          inviteShort: self.toShortCode(invite.code),
          scope: invite.scope || self.data.scope,
          memberCount: Number(invite.memberCount || self.data.memberCount),
          maxMembers: Number(invite.maxMembers || self.data.maxMembers),
        });
        self.startTick(Number(invite.expireAt || 0));
      })
      .catch(function (err) {
        self.setData({ creating: false });
        // 40094 = 已达上限：服务端已给出「先移除」的完整提示，不要再套一层弹窗
        if (err && err.code === 40094) return;
      });
  },

  onCopy: function () {
    const code = this.data.invite && this.data.invite.code;
    if (!code) return;
    wx.setClipboardData({
      data: code,
      success: function () {
        wx.showToast({ title: '邀请码已复制', icon: 'success' });
      },
    });
  },

  /** 有效期倒计时：只影响展示，过期与否由服务端判定 */
  startTick: function (expireAt) {
    const self = this;
    this.stopTick();
    if (!expireAt) return;
    const tick = function () {
      const left = expireAt - Date.now();
      if (left <= 0) {
        self.setData({ inviteLeft: '已过期，请重新生成' });
        self.stopTick();
        return;
      }
      const h = Math.floor(left / 3600000);
      const m = Math.floor((left % 3600000) / 60000);
      const s = Math.floor((left % 60000) / 1000);
      self.setData({
        inviteLeft: h > 0
          ? '剩 ' + h + ' 小时 ' + m + ' 分'
          : (m > 0 ? '剩 ' + m + ' 分 ' + s + ' 秒后失效' : '剩 ' + s + ' 秒后失效'),
      });
    };
    tick();
    this._tick = setInterval(tick, 1000);
  },

  stopTick: function () {
    if (this._tick) {
      clearInterval(this._tick);
      this._tick = null;
    }
  },

  onRemove: function (e) {
    const memberId = Number(e.currentTarget.dataset.id || 0);
    const name = e.currentTarget.dataset.name || '这位家人';
    const self = this;
    if (!memberId || this.data.busyMemberId) return;
    wx.showModal({
      title: '移除代管',
      content: '移除后 ' + name + ' 立刻无法再查看和处理本店订单（立即生效，不需要对方确认）。',
      confirmText: '移除',
      success: function (r) {
        if (!r.confirm) return;
        self.setData({ busyMemberId: memberId });
        api
          .revokeDelegate(memberId)
          .then(function () {
            wx.showToast({ title: '已移除', icon: 'success' });
            return self.load();
          })
          .catch(function () {})
          .then(function () {
            self.setData({ busyMemberId: 0 });
          });
      },
    });
  },

  onCloseInvite: function () {
    this.stopTick();
    this.setData({ invite: null, inviteShort: '', inviteLeft: '' });
  },

  onRetry: function () {
    this.load();
  },
});

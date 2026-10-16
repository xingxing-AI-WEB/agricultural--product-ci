/**
 * 我的
 * - 爱心口径（Q9）：爱心订单数 = 已完成订单数；爱心值 = 每完成 1 单 +1（只展示不抵扣）
 * - 订单入口 4 个角标与订单列表各状态数量一致（来自服务端 order/count）
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const userStore = require('../../store/user');
const config = require('../../config/index');
const track = require('../../utils/track');
const util = require('../../utils/util');

Page({
  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    profile: null,
    badges: { pay: 0, ship: 0, receive: 0, done: 0, total: 0 },
    entries: config.MINE_ORDER_ENTRIES,
    functions: [
      /*
       * 图标配色：浅底 + 深色图标（对比度 ≥ 4.5:1）
       * 原设计稿为「浅底 + stroke:#fff」，实测对比度约 1.1:1，肉眼几乎不可见；
       * 见《小程序端-待确认项与评审说明》事项 1（方案 B），此处按方案 B 落地。
       */
      { key: 'distribute', name: '邀请与佣金', icon: 'gift', bg: '#E4F1E9', color: 'green', url: '/pages/distribute/index' },
      { key: 'address', name: '收货地址', icon: 'location', bg: '#E4F1E9', color: 'green', url: '/pages/address-list/index' },
      { key: 'charity', name: '助残帮扶', icon: 'shield', bg: '#FBEEDD', color: 'green', url: '/pages/farmer-list/index' },
      { key: 'help', name: '帮助与客服', icon: 'headset', bg: '#E8F1FB', color: 'green', url: '' },
      { key: 'about', name: '关于我们', icon: 'info', bg: '#EFE9DC', color: 'green', url: '' },
    ],
    // 农户中心入口（认证状态摘要）
    farmerTag: '农户入驻',
    farmerDesc: '完成助残农户认证，订单收益直达本人账户',
    loading: true,
    /* 微信登录与资料 */
    profileDone: false,
    avatarUrl: '',
    profileVisible: false,
    draftAvatarUrl: '',
    draftNickname: '',
    draftAvatarPath: '',
    saving: false,
  },

  onLoad: function () {
    const g = getApp().globalData || {};
    this.setData({
      statusBarHeight: g.statusBarHeight || 20,
      navBarHeight: g.navBarHeight || 44,
    });
    const cached = userStore.getProfile();
    if (cached) this.setData({ profile: cached });
    track.track('mine_view', {}, 'mine');
  },

  onShow: function () {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 3 });
    }
    this.loadProfile();
    this.loadBadges();
    this.loadFarmer();
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    const self = this;
    Promise.all([this.loadProfile(), this.loadBadges(), this.loadFarmer()]).then(function () {
      wx.stopPullDownRefresh();
    });
  },

  /** 农户中心入口摘要：未认证也照常展示，作为入驻入口 */
  loadFarmer: function () {
    const self = this;
    return api
      .getFarmerCenter()
      .then(function (c) {
        const map = {
          '-1': { tag: '农户入驻', desc: '完成助残农户认证，订单收益直达本人账户' },
          '0': { tag: '待审核', desc: '认证材料审核中，1 个工作日内出结果' },
          '1': { tag: '已认证', desc: '查看收益账单与材料访问记录' },
          '2': { tag: '已驳回', desc: '请根据驳回原因补充材料后重新提交' },
        };
        const hit = map[String(c.certStatus)] || map['-1'];
        self.setData({ farmerTag: hit.tag, farmerDesc: hit.desc });
        return c;
      })
      .catch(function () {
        return null;
      });
  },

  loadProfile: function () {
    const self = this;
    return auth
      .refreshProfile()
      .then(function (p) {
        if (p) userStore.setProfile(p);
        self.applyProfile(p);
      })
      .catch(function () {
        self.setData({ loading: false });
      });
  },

  /** 资料 → 视图状态（头像走绝对地址，服务端只存相对路径） */
  applyProfile: function (p) {
    const profile = p || null;
    this.setData({
      profile: profile,
      profileDone: auth.profileCompleted(profile),
      avatarUrl: profile ? util.absoluteUrl(profile.avatar) : '',
      loading: false,
    });
  },

  loadBadges: function () {
    const self = this;
    const app = getApp();
    return api
      .getOrderCount()
      .then(function (b) {
        userStore.setOrderBadges(b);
        self.setData({ badges: b });
      })
      .catch(function () {});
  },

  /** 未完善资料时点头像 = 微信登录入口；已完善则进入修改 */
  onLoginTap: function () {
    const p = this.data.profile || {};
    this.setData({
      profileVisible: true,
      draftAvatarUrl: p.avatar ? util.absoluteUrl(p.avatar) : '',
      draftAvatarPath: '',
      draftNickname: this.data.profileDone ? p.nickname || '' : '',
    });
    track.track('login_entry_click', { done: this.data.profileDone }, 'mine');
  },

  noop: function () {},

  closeProfileDlg: function () {
    if (this.data.saving) return;
    this.setData({ profileVisible: false });
  },

  /** 头像昵称填写能力：选择微信头像（返回临时文件路径） */
  onChooseAvatar: function (e) {
    const path = (e && e.detail && e.detail.avatarUrl) || '';
    if (!path) return;
    this.setData({ draftAvatarPath: path, draftAvatarUrl: path });
  },

  onNickInput: function (e) {
    this.setData({ draftNickname: (e && e.detail && e.detail.value) || '' });
  },

  onSaveProfile: function () {
    const self = this;
    if (this.data.saving) return;

    const nickname = String(this.data.draftNickname || '').trim();
    const hasAvatar = !!this.data.draftAvatarPath;
    if (!nickname && !hasAvatar) {
      wx.showToast({ title: '请选择头像或填写昵称', icon: 'none' });
      return;
    }

    this.setData({ saving: true });
    auth
      .saveProfile({ nickname: nickname, avatarFilePath: this.data.draftAvatarPath })
      .then(function (user) {
        self.setData({ saving: false, profileVisible: false });
        if (user) self.applyProfile(user);
        wx.showToast({ title: '已保存', icon: 'success' });
        track.track('login_profile_saved', { avatar: hasAvatar }, 'mine');
        self.loadBadges();
        self.loadFarmer();
      })
      .catch(function (err) {
        self.setData({ saving: false });
        wx.showToast({ title: (err && err.message) || '保存失败，请重试', icon: 'none' });
      });
  },

  onOrderEntry: function (e) {
    const key = e.currentTarget.dataset.key;
    track.track('order_entry_click', { status: key }, 'mine');
    wx.navigateTo({ url: '/pages/order-list/index?status=' + key });
  },

  onFunctionTap: function (e) {
    const item = e.currentTarget.dataset.item;
    track.track('mine_function_click', { function: item.key }, 'mine');
    if (!item.url) {
      if (item.key === 'help') return this.onHelpTap();
      wx.navigateTo({ url: '/pages/about/index' });
      return;
    }
    wx.navigateTo({ url: item.url });
  },

  /** 帮助与客服：演示用占位热线，上线前替换为真实客服号或 button open-type="contact" */
  onHelpTap: function () {
    wx.showModal({
      title: '联系客服',
      content: '客服热线：400-000-0000\n服务时间 9:00 - 21:00',
      confirmText: '拨打',
      confirmColor: '#2E6B4A',
      success: function (res) {
        if (!res.confirm) return;
        wx.makePhoneCall({ phoneNumber: '4000000000' }).catch(function () {});
      },
    });
  },

  onFarmerTap: function () {
    track.track('farmer_entry_click', { from: 'mine' }, 'mine');
    wx.navigateTo({ url: '/pages/farmer-center/index' });
  },

  onSettingTap: function () {
    const self = this;
    if (!auth.isLogin()) {
      // 未登录不冷拒绝：引导走微信登录，成功后回来刷新资料
      auth
        .ensureLogin()
        .then(function () {
          wx.showToast({ title: '登录成功', icon: 'success' });
          self.loadProfile();
          self.loadBadges();
          self.loadFarmer();
        })
        .catch(function () {});
      return;
    }
    wx.showModal({
      title: '退出登录',
      content: '退出后需要重新微信登录，购物车等本地数据会保留。',
      confirmText: '退出登录',
      confirmColor: '#D64541',
      success: function (res) {
        if (!res.confirm) return;
        auth.logout();
        userStore.setProfile(null);
        userStore.setOrderBadges({ pay: 0, ship: 0, receive: 0, done: 0, total: 0 });
        userStore.setUnread(0);
        self.setData({
          profile: null,
          profileDone: false,
          avatarUrl: '',
          badges: { pay: 0, ship: 0, receive: 0, done: 0, total: 0 },
        });
        wx.showToast({ title: '已退出登录', icon: 'none' });
      },
    });
  },

  onShareAppMessage: function () {
    return { title: '乡助优选 · 助残增收 农货直供', path: '/pages/home/index' };
  },
});

/**
 * 我的
 * - 爱心值口径（v0.5 单轨）：佣金池份额不发现金，确认收货 + T+N 解冻时按汇率
 *   （默认 1 元 = 10 爱心值）折算入账；数字以 /api/mp/love/summary 为准，
 *   接口失败时回退到 profile.lovePoint（服务端同源的账户余额）。
 *   旧口径「每完成 1 单 +1」已废止，勿再按订单数推算。
 * - 爱心订单数 = 已完成订单数（只统计，不代表爱心值）
 * - 订单入口 4 个角标与订单列表各状态数量一致（来自服务端 order/count）
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const userStore = require('../../store/user');
const config = require('../../config/index');
const money = require('../../utils/money');
const track = require('../../utils/track');
const util = require('../../utils/util');

const TAB_PAGES = ['/pages/home/index', '/pages/love/index', '/pages/mine/index'];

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
      { key: 'love', name: '我的爱心值', icon: 'star', bg: '#F8EBCB', color: 'gold', url: '/pages/love/index' },
      { key: 'distribute', name: '我的小摊', icon: 'gift', bg: '#DDE9DA', color: 'green', url: '/pages/distribute/index' },
      /*
       * 消息中心：设计稿只给了首页铃铛一个入口，但「我的」是用户最常停留的页面，
       * 爱心值到账提醒（fund 类站内信）如果只能从首页进，等于没有入口。
       * 这里复用同一份未读数（store/user 的 unreadMessage），不额外打接口。
       */
      { key: 'message', name: '消息中心', icon: 'bell', bg: '#EFE7D3', color: 'green', url: '/pages/message/index' },
      { key: 'address', name: '收货地址', icon: 'location', bg: '#DDE9DA', color: 'green', url: '/pages/address-list/index' },
      { key: 'charity', name: '助残帮扶', icon: 'shield', bg: '#FAE6D2', color: 'green', url: '/pages/farmer-list/index' },
      /*
       * 我要供货（E 批次）：招商线索表单，与「农户中心」的农户认证入口是两回事——
       * 认证是给已入驻农户用的，这里收的是「想入驻还没入驻」的供货人，
       * 提交后进运营端线索池人工跟进。命名避开「入驻」字样防混淆。
       */
      { key: 'lead', name: '我要供货', icon: 'handshake', bg: '#DDE9DA', color: 'green', url: '/pages/lead-form/lead-form' },
      // 我的证书（2026-11-02 起只保留捐赠证书：捐出爱心值自动发证）
      { key: 'cert', name: '我的证书', icon: 'star', bg: '#FBF3E2', color: 'amber', url: '/pages/cert-list/index' },
      // 我的勋章（批次 G）：首单 / 分享 / 残友首单点亮破冰勋章，勋章墙三组展示
      { key: 'medal', name: '我的勋章', icon: 'award', bg: '#FBF3E2', color: 'gold', url: '/pages/medal-wall/index' },
      { key: 'help', name: '帮助与客服', icon: 'headset', bg: '#EFE7D3', color: 'green', url: '' },
      { key: 'about', name: '关于我们', icon: 'info', bg: '#EFE9DC', color: 'green', url: '' },
    ],
    // 爱心值展示（love/summary 优先，未回来前用 profile 兜底）
    loveText: '-',
    loveLoaded: false,
    // 消息中心未读数（与首页铃铛同源：store 缓存 + app.refreshUnread）
    msgUnread: 0,
    // 农户中心入口（认证状态摘要）
    farmerTag: '农户入驻',
    farmerDesc: '完成助残农户认证，订单收益直达本人账户',
    loading: true,
    /* 微信登录与资料 */
    profileDone: false,
    avatarUrl: '',
    /** 头像勋章角标：已点亮数量 + 最近一枚 */
    medalCount: 0,
    medalTop: null,
    /** 头像角标用哪枚图标（只有这些图标有金色版本；其余用奖章兜底） */
    medalIcon: '',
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
      // 先用缓存值上屏，避免未读数从 0 闪成 N
      msgUnread: userStore.getUnread(),
    });
    const cached = userStore.getProfile();
    if (cached) this.setData({ profile: cached });
    track.track('mine_view', {}, 'mine');
  },

  onShow: function () {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 2 });
    }
    this.loadProfile();
    this.loadBadges();
    this.loadFarmer();
    this.loadLove();
    this.loadUnread();
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    const self = this;
    Promise.all([
      this.loadProfile(),
      this.loadBadges(),
      this.loadFarmer(),
      this.loadLove(),
      this.loadUnread(),
    ]).then(function () {
      wx.stopPullDownRefresh();
    });
  },

  /**
   * 消息未读数：复用 app.refreshUnread（内部打 message/list 并回写 store），
   * 首页铃铛与这里读的是同一个 store 字段，不会出现两处数字不一致。
   */
  loadUnread: function () {
    const self = this;
    const app = getApp();
    if (!app || !app.refreshUnread) return Promise.resolve(0);
    return app
      .refreshUnread()
      .then(function (n) {
        self.setData({ msgUnread: n || 0 });
        return n;
      })
      .catch(function () {
        return 0;
      });
  },

  /**
   * 爱心值余额：以账户接口为准（爱心值页与这里必须同源）
   * 失败时不报错也不清零——保留 profile.lovePoint 兜底值，避免数字闪成 0。
   */
  loadLove: function () {
    const self = this;
    return api
      .getLoveSummary()
      .then(function (s) {
        self.setData({
          loveLoaded: true,
          loveText: money.groupInt((s || {}).balance),
        });
        return s;
      })
      .catch(function () {
        return null;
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
    const medal = (profile && profile.medal) || null;
    const patch = {
      profile: profile,
      profileDone: auth.profileCompleted(profile),
      avatarUrl: profile ? util.absoluteUrl(profile.avatar) : '',
      // 头像勋章角标：只展示最近点亮的一枚 + 总数（抖音式小角标）
      medalCount: medal ? Number(medal.count) || 0 : 0,
      medalTop: (medal && medal.top) || null,
      medalIcon: (function () {
        const icon = medal && medal.top ? String(medal.top.icon || '') : '';
        // 图标表里只有这几枚有 -gold 版本，其余用奖章兜底，避免头像上出现空圆
        const goldOk = ['sun', 'heart', 'award', 'star', 'shield'];
        return icon ? 'ic-' + (goldOk.indexOf(icon) > -1 ? icon : 'award') + '-gold' : '';
      })(),
      loading: false,
    };
    // 爱心值以 love/summary 为准；它还没回来之前，先用资料里的余额兜底，避免出现 0
    if (!this.data.loveLoaded) {
      patch.loveText = profile ? money.groupInt(profile.lovePoint) : '-';
    }
    this.setData(patch);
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

  /** 点头像上的勋章角标 → 勋章墙（不触发头像编辑） */
  onMedalTap: function () {
    track.track('mine_medal_badge_tap', { count: this.data.medalCount }, 'mine');
    wx.navigateTo({ url: '/pages/medal-wall/index' });
  },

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
        // 头像受限（机型/基础库）时昵称其实已经存好了，不能一律报「已保存」
        if (user && user.__avatarFailed) {
          wx.showToast({ title: '昵称已保存，头像上传失败', icon: 'none' });
        } else {
          wx.showToast({ title: '已保存', icon: 'success' });
        }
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

  /** 头像加载失败（域名未配 / 图片被删 / 网络异常）→ 回退到默认头像，不留白块 */
  onAvatarError: function () {
    this.setData({ avatarUrl: '' });
  },

  /** 爱心订单数 → 已完成订单列表 */
  onLoveOrderTap: function () {
    track.track('mine_love_order_click', {}, 'mine');
    wx.navigateTo({ url: '/pages/order-list/index?status=done' });
  },

  /** 购物券功能尚未接入：给明确反馈，不做点了没反应的死入口 */
  onCouponTap: function () {
    track.track('mine_coupon_click', {}, 'mine');
    wx.showToast({ title: '购物券功能即将开放', icon: 'none' });
  },

  /** 头部爱心值数字 → 爱心值账户页（v2 起是 TabBar 页，必须 switchTab） */
  onLoveTap: function () {
    track.track('mine_love_click', {}, 'mine');
    wx.switchTab({ url: '/pages/love/index' });
  },

  onFunctionTap: function (e) {
    const item = e.currentTarget.dataset.item;
    track.track('mine_function_click', { function: item.key }, 'mine');
    if (!item.url) {
      if (item.key === 'help') return this.onHelpTap();
      wx.navigateTo({ url: '/pages/about/index' });
      return;
    }
    // TabBar 页只能用 switchTab，用 navigateTo 会静默失败
    if (TAB_PAGES.indexOf(item.url) > -1) {
      wx.switchTab({ url: item.url });
      return;
    }
    wx.navigateTo({ url: item.url });
  },

  /** 帮助与客服：客服尚未接入，禁止暴露假热线；先引导走消息中心留痕 */
  onHelpTap: function () {
    wx.showModal({
      title: '客服即将上线',
      content: '客服功能正在接入中。如有订单或售后问题，请先在「消息中心」留言，运营会尽快回复。',
      showCancel: false,
      confirmText: '知道了',
      confirmColor: '#2F5C46',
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
          self.loadUnread();
        })
        .catch(function () {});
      return;
    }
    wx.showModal({
      title: '退出登录',
      content: '退出后需要重新微信登录，购物车等本地数据会保留。',
      confirmText: '退出登录',
      confirmColor: '#C44B3B',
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
          loveText: '-',
          loveLoaded: false,
          msgUnread: 0,
          badges: { pay: 0, ship: 0, receive: 0, done: 0, total: 0 },
        });
        wx.showToast({ title: '已退出登录', icon: 'none' });
      },
    });
  },

  onShareAppMessage: function () {
    return { title: '乡善集 · 助残增收 农货直供', path: '/pages/home/index' };
  },
});

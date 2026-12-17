/**
 * 乡善集 · 小程序端
 * 全局入口：系统信息、静默登录、订单角标
 */

const auth = require('./utils/auth');
const api = require('./api/mp');
const userStore = require('./store/user');
const track = require('./utils/track');

const LOCAL_DATA_VERSION_KEY = 'xz_local_data_version';
const LOCAL_DATA_VERSION = '2026-11-09-online-farmers-v1';

/** 数据切换后只清一次旧身份缓存，避免继续显示已删除的演示农户。 */
function migrateLocalIdentity() {
  try {
    if (wx.getStorageSync(LOCAL_DATA_VERSION_KEY) === LOCAL_DATA_VERSION) return false;
    ['xz_token', 'xz_token_at', 'xz_user', 'xz_user_store', 'xz_logged_out'].forEach(function (key) {
      wx.removeStorageSync(key);
    });
    userStore.setProfile(null);
    wx.setStorageSync(LOCAL_DATA_VERSION_KEY, LOCAL_DATA_VERSION);
    return true;
  } catch (e) {
    return false;
  }
}

App({
  globalData: {
    statusBarHeight: 20, // 状态栏高度（px）
    navBarHeight: 44, // 导航栏内容高度（px）
    navTotalHeight: 64, // 状态栏 + 导航栏（px）
    capsuleBottom: 64,
    capsuleLeft: 279,
    capsuleWidth: 96,
    safeBottom: 0,
    pendingCategory: '', // switchTab 不支持带参，用此字段在 Tab 间传递分类 key
    systemInfo: null,
  },

  onLaunch: function (options) {
    this.initSystemInfo();
    migrateLocalIdentity();
    this.captureInviteCode(options);
    this.initLogin();
  },

  onShow: function (options) {
    // 热启动从分享卡片进来时也要接住推荐码（冷启动在 onLaunch 里已处理）
    this.captureInviteCode(options);
    this.refreshOrderBadges();
  },

  onHide: function () {
    track.flush();
  },

  /** 系统信息与自定义导航栏高度 */
  initSystemInfo: function () {
    let info = {};
    try {
      info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    } catch (e) {
      info = { statusBarHeight: 20, screenWidth: 375, safeArea: null };
    }
    this.globalData.systemInfo = info;
    const statusBarHeight = info.statusBarHeight || 20;
    let navBarHeight = 44;
    try {
      const rect = wx.getMenuButtonBoundingClientRect();
      if (rect && rect.height) {
        navBarHeight = (rect.top - statusBarHeight) * 2 + rect.height;
      }
      if (rect && rect.left) {
        this.globalData.capsuleLeft = Math.round(rect.left);
        if (info.screenWidth) {
          this.globalData.capsuleWidth = Math.max(70, Math.round(info.screenWidth - rect.left + 7));
        }
      }
      this.globalData.capsuleBottom = Math.round(rect && rect.bottom || statusBarHeight + navBarHeight);
    } catch (e) {}
    this.globalData.statusBarHeight = statusBarHeight;
    this.globalData.navBarHeight = Math.round(navBarHeight);
    this.globalData.navTotalHeight = Math.round(statusBarHeight + navBarHeight);
    this.globalData.capsuleBottom = this.globalData.capsuleBottom || this.globalData.navTotalHeight;
    if (info.safeArea && info.screenHeight) {
      this.globalData.safeBottom = Math.max(0, info.screenHeight - info.safeArea.bottom);
    }
  },

  /** 静默登录：拿到 token 与用户信息 */
  initLogin: function () {
    const self = this;
    auth
      .silentLogin()
      .then(function (profile) {
        if (profile) userStore.setProfile(profile);
        self.refreshOrderBadges();
        self.refreshUnread();
        // 登录后才能调带鉴权的接口，推荐码只能在这之后绑定
        self.consumeInviteCode();
        /*
         * 协议同意检查（2026-12-10）：登录拿到身份后才能落留痕。
         * 只在「确实需要重新同意」时才跳转，避免每次启动都打扰用户；
         * 检查本身静默失败，绝不因为协议接口异常把用户堵在启动页。
         */
        self.checkAgreement();
      });
  },

  /**
   * 协议同意检查：需要重新同意时跳协议页。
   *
   * 为什么放在 app 里而不是每个页面各判一次：同意是全局状态，
   * 各页面重复判断既会重复请求，也会出现「这页拦了那页没拦」的漏洞。
   */
  checkAgreement: function () {
    const api = require('./api/mp');
    return api
      .getAgreementStatus()
      .then(function (st) {
        if (!st || !st.needsReconsent) return;
        // 已经在协议页（用户可能正主动查看）就不再重复跳
        const pages = getCurrentPages ? getCurrentPages() : [];
        const top = pages.length ? pages[pages.length - 1] : null;
        const route = (top && (top.route || top.__route__)) || '';
        if (route.indexOf('pages/agreement/index') > -1) return;
        wx.navigateTo({
          url: '/pages/agreement/index?reason=reconsent',
          fail: function () {
            /* 跳转失败（页面栈满等）不该影响主流程 */
          },
        });
      })
      .catch(function () {
        /* 静默：拿不到状态就不拦人，不能把用户堵在门外 */
      });
  },

  /**
   * 接住分享链接里的推荐码
   *
   * 卖货人分享出去的商品卡片带 inviteCode，朋友点进来如果什么都不做，
   * 这条链路就是断的 —— 对方成交了也不会有任何回馈，卖货人白分享。
   * 这里只负责「落到本地」，绑定放在登录成功之后（接口要鉴权）。
   */
  captureInviteCode: function (options) {
    const q = (options && options.query) || {};
    const raw = String(q.inviteCode || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
    if (raw.length !== 6) return;
    try {
      wx.setStorageSync('pendingInviteCode', raw);
    } catch (e) {}
  },

  /**
   * 消费本地暂存的推荐码：绑定一级推荐关系（永久，只绑一次）
   *
   * 兜住三种必然失败的情况，都不打扰用户：
   *   ① 自己点开自己的分享 —— 后端拒（不能填自己的推荐码）
   *   ② 已经绑过别人 —— 后端拒（关系固定，不可更改）
   *   ③ 码对应的账号已停用 —— 后端拒
   * 无论成败都清掉暂存，避免每次启动都重试一遍。
   */
  consumeInviteCode: function () {
    let code = '';
    try {
      code = wx.getStorageSync('pendingInviteCode') || '';
    } catch (e) {
      code = '';
    }
    if (!code) return Promise.resolve(null);
    try {
      wx.removeStorageSync('pendingInviteCode');
    } catch (e) {}

    return api
      .bindDistributeInvite({ inviteCode: code })
      .then(function () {
        // 绑成功了要说一声：关系是永久的，用户有权知道它什么时候建立的
        wx.showToast({ title: '已绑定好友的推荐码', icon: 'none' });
        return true;
      })
      .catch(function () {
        return null;
      });
  },

  /** 订单角标（我的页 4 个入口 + 消息未读） */
  refreshOrderBadges: function () {
    return api
      .getOrderCount()
      .then(function (data) {
        userStore.setOrderBadges(data);
        return data;
      })
      .catch(function () {
        return null;
      });
  },

  refreshUnread: function () {
    return api
      .getMessageList({})
      .then(function (data) {
        userStore.setUnread(data.unread || 0);
        return data.unread;
      })
      .catch(function () {
        return 0;
      });
  },
});

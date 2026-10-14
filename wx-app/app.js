/**
 * 乡助优选 · 小程序端
 * 全局入口：系统信息、静默登录、订单角标
 */

const auth = require('./utils/auth');
const api = require('./api/mp');
const userStore = require('./store/user');
const track = require('./utils/track');

App({
  globalData: {
    statusBarHeight: 20, // 状态栏高度（px）
    navBarHeight: 44, // 导航栏内容高度（px）
    navTotalHeight: 64, // 状态栏 + 导航栏（px）
    safeBottom: 0,
    pendingCategory: '', // switchTab 不支持带参，用此字段在 Tab 间传递分类 key
    systemInfo: null,
  },

  onLaunch: function () {
    this.initSystemInfo();
    this.initLogin();
  },

  onShow: function () {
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
    } catch (e) {}
    this.globalData.statusBarHeight = statusBarHeight;
    this.globalData.navBarHeight = Math.round(navBarHeight);
    this.globalData.navTotalHeight = Math.round(statusBarHeight + navBarHeight);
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

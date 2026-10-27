/**
 * 首页 · 故事流（原型 v2）
 *
 * 设计红线（客户原话「怎么简单怎么来」）：
 *   - 首屏不要分类导航、不要搜索框、不要活动 banner
 *   - 打开就是一条故事，故事下面两个按钮：「我也来卖」「看看她的店」
 *   - 不做主动找货的路径，流量只走「故事 → 她的店 → 下单」和分享裂变
 *
 * 素材现状：农户没有视频，先用「商品主图 + 字幕 + 分段进度」做出分镜感；
 * 等客户给了竖版视频，把 image 换成 video 组件即可，结构不用动。
 */

const api = require('../../api/mp');
const userStore = require('../../store/user');
const track = require('../../utils/track');

Page({
  data: {
    loading: true,
    failed: false,
    stories: [],
    total: 0,
    index: 0,
    current: null,
    // 全屏故事没有 nav-bar，状态栏高度得自己带（Android 上 env() 取不到）
    statusBarHeight: 20,
    // 署名比字幕晚一步出现，跟着「先看完一句话」的节奏
    showWho: false,
    unread: 0,
  },

  onLoad: function () {
    const app = getApp();
    if (app && app.globalData && app.globalData.statusBarHeight) {
      this.setData({ statusBarHeight: app.globalData.statusBarHeight });
    }
    track.track('page_view', { pageName: 'home_story' }, 'home');
    this.loadFeed();
  },

  onShow: function () {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 0 });
    }
    this.setData({ unread: userStore.getUnread() });
  },

  onUnload: function () {
    if (this._whoTimer) clearTimeout(this._whoTimer);
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    this.loadFeed().then(function () {
      wx.stopPullDownRefresh();
    });
  },

  /* ---------------- 数据 ---------------- */

  loadFeed: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api
      .getStoryFeed()
      .then(function (res) {
        const list = (res && res.list) || [];
        self.setData({
          loading: false,
          stories: list,
          total: list.length,
          index: 0,
          current: list[0] || null,
          showWho: false,
        });
        if (list.length) self.fadeWho();
        return res;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  /** 署名比字幕晚 600ms 出现，跟着「看完一句话」的节奏走 */
  fadeWho: function () {
    const self = this;
    if (this._whoTimer) clearTimeout(this._whoTimer);
    this._whoTimer = setTimeout(function () {
      self.setData({ showWho: true });
    }, 600);
  },

  /* ---------------- 交互 ---------------- */

  /** 跳过 / 下一条：到头回到第一条。故事流是循环的，不做「没有更多」的死胡同 */
  onNext: function () {
    const total = this.data.total;
    if (!total) return;
    const next = (this.data.index + 1) % total;
    this.setData({ index: next, current: this.data.stories[next], showWho: false });
    this.fadeWho();
    track.track('story_skip', { farmerId: this.data.stories[next].farmerId, index: next }, 'home');
  },

  /** 看看她的店 */
  onVisit: function () {
    const cur = this.data.current;
    if (!cur) return;
    track.track('story_to_shop', { farmerId: cur.farmerId }, 'home');
    wx.navigateTo({ url: '/pages/farmer-story/index?farmerId=' + cur.farmerId });
  },

  /** 我也来卖：进我的分销（未开通的走开通引导） */
  onSell: function () {
    track.track('story_to_sell', {}, 'home');
    wx.navigateTo({ url: '/pages/distribute/index' });
  },

  onRetry: function () {
    this.loadFeed();
  },
});

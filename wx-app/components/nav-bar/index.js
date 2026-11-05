/**
 * 自定义导航栏
 * - 适配状态栏高度与右上角胶囊，避免内容被胶囊遮挡
 * - mode: search（搜索框）| title（居中标题）| blank（仅返回）
 */
Component({
  options: { styleIsolation: 'apply-shared', multipleSlots: true },

  properties: {
    mode: { type: String, value: 'title' },
    title: { type: String, value: '' },
    back: { type: Boolean, value: false },
    searchText: { type: String, value: '搜索农副产品 / 助残农户' },
    bg: { type: String, value: '#FBF6E8' },
    fixed: { type: Boolean, value: true },
  },

  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    navTotalHeight: 64,
    capsuleWidth: 96,
  },

  lifetimes: {
    attached: function () {
      const app = getApp();
      const g = (app && app.globalData) || {};
      const info = g.systemInfo || {};
      let capsuleWidth = 96;
      try {
        const rect = wx.getMenuButtonBoundingClientRect();
        if (rect && rect.left && info.screenWidth) {
          capsuleWidth = Math.max(70, info.screenWidth - rect.left + 7);
        }
      } catch (e) {}
      this.setData({
        statusBarHeight: g.statusBarHeight || 20,
        navBarHeight: g.navBarHeight || 44,
        navTotalHeight: g.navTotalHeight || 64,
        capsuleWidth: capsuleWidth,
      });
    },
  },

  methods: {
    onBack: function () {
      const pages = getCurrentPages();
      if (pages.length > 1) {
        wx.navigateBack({ delta: 1 });
      } else {
        wx.switchTab({ url: '/pages/home/index' });
      }
      this.triggerEvent('back');
    },
    onSearch: function () {
      this.triggerEvent('search');
    },
    onTitleTap: function () {
      this.triggerEvent('titletap');
    },
  },
});

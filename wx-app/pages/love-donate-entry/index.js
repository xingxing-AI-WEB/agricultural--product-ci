const api = require('../../api/mp');
const track = require('../../utils/track');

Page({
  data: {
    projectLoading: true,
    recommended: null,
  },

  onLoad: function () {
    const self = this;
    track.track('page_view', { pageName: 'love_donate_entry' }, 'love');
    api.getRecommendedLoveProject()
      .then(function (p) {
        self.setData({ projectLoading: false, recommended: p || null });
      })
      .catch(function () {
        self.setData({ projectLoading: false, recommended: null });
      });
  },

  onFarmer: function () {
    track.track('love_donate_choose', { targetType: 'farmer' }, 'love');
    wx.navigateTo({ url: '/pages/love-donate/index' });
  },

  onProject: function () {
    const p = this.data.recommended;
    track.track('love_donate_choose', { targetType: 'project', projectId: p && p.projectId || 0 }, 'love');
    if (p && p.projectId) {
      wx.navigateTo({ url: '/pages/love-project-detail/index?projectId=' + p.projectId });
      return;
    }
    wx.navigateTo({ url: '/pages/love-project-list/index' });
  },

  onAllProjects: function () {
    wx.navigateTo({ url: '/pages/love-project-list/index' });
  },
});

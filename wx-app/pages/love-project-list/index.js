const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');

Page({
  data: {
    loading: true,
    failed: false,
    list: [],
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'love_project_list' }, 'love');
    this.load();
  },

  load: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api.getLoveProjects({ pageNum: 1, pageSize: 50 })
      .then(function (res) {
        const list = ((res && res.list) || []).map(function (p) {
          return Object.assign({}, p, {
            raisedText: money.fen2yuan(p.raisedFen || 0),
            goalText: money.fen2yuan(p.goalFen || 0),
          });
        });
        self.setData({ loading: false, list: list });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  onRetry: function () {
    this.load();
  },

  onOpen: function (e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/love-project-detail/index?projectId=' + id });
  },
});

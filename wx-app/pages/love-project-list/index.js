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
          // 公益项目金额按整数元 + 千分位展示（设计稿 M13：¥68,420 / ¥100,000）
          const yuan = function (fen) {
            const v = Math.round((Number(fen) || 0) / 100);
            return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
          };
          return Object.assign({}, p, {
            raisedText: yuan(p.raisedFen),
            goalText: yuan(p.goalFen),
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

/**
 * 农户故事（运营后台录入 + 先审后发，Q11）
 * 合规：前端不展示任何证件号；故事需取得农户本人书面授权后方可发布
 */

const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');

Page({
  data: {
    farmerId: '',
    farmer: null,
    incomeText: '0',
    goods: [],
    loading: true,
    failed: false,
  },

  onLoad: function (query) {
    this.setData({ farmerId: (query && query.farmerId) || '' });
    this.loadFarmer();
    track.track('page_view', { pageName: 'farmer_story' }, 'farmer-story');
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  loadFarmer: function () {
    const self = this;
    return api
      .getFarmerDetail({ farmerId: this.data.farmerId })
      .then(function (f) {
        self.setData({
          farmer: f,
          incomeText: money.fen2wan(f.incomeTotal),
          loading: false,
          failed: false,
        });
        // 按 farmerId 取她家的货（后端支持 farmerId 过滤）；别用 farmerName 比对，同名会串
        return api.getGoodsList({ farmerId: f.farmerId, pageNum: 1, pageSize: 50 });
      })
      .then(function (page) {
        if (!page) return;
        self.setData({ goods: page.list || [] });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  onRetry: function () {
    this.loadFarmer();
  },

  onGoodsTap: function (e) {
    const d = e.detail;
    wx.navigateTo({ url: '/pages/goods-detail/index?goodsId=' + d.goodsId + '&from=farmer_story' });
  },

  onShareAppMessage: function () {
    return {
      title: this.data.farmer ? this.data.farmer.name + ' · 助残农户故事' : '乡助优选',
      path: '/pages/farmer-story/index?farmerId=' + this.data.farmerId,
    };
  },
});

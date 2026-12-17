const api = require('../../api/mp');
const money = require('../../utils/money');
const util = require('../../utils/util');
const track = require('../../utils/track');

Page({
  data: {
    loading: true,
    firstLoading: true,
    failed: false,
    list: [],
    total: 0,
    pageNum: 1,
    hasMore: false,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'my_following' }, 'mine');
    this.load(true);
  },

  onPullDownRefresh: function () {
    this.load(true).then(function () { wx.stopPullDownRefresh(); });
  },

  onReachBottom: function () {
    if (this.data.hasMore && !this.data.loading) this.load(false);
  },

  load: function (reset) {
    const self = this;
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ loading: true, failed: false });
    return api.getFollowing({ pageNum: pageNum, pageSize: 20 })
      .then(function (res) {
        const rows = ((res && res.list) || []).map(function (item) {
          return Object.assign({}, item, {
            // QA 严重项：服务端 coverImage 是 /uploads/... 相对路径，不拼 baseUrl 会破图
            cover: util.serverAssetUrl(item.coverImage || ''),
            priceText: item.minPriceFen ? money.fen2yuan(item.minPriceFen) : '',
          });
        });
        self.setData({
          loading: false,
          firstLoading: false,
          failed: false,
          list: reset ? rows : self.data.list.concat(rows),
          total: Number(res && res.total || rows.length),
          pageNum: pageNum,
          hasMore: !!(res && res.hasMore),
        });
      })
      .catch(function () {
        self.setData({ loading: false, firstLoading: false, failed: true });
      });
  },

  onOpen: function (e) {
    const item = e.currentTarget.dataset.item;
    if (!item || !item.farmerId) return;
    track.track('following_store_open', { farmerId: item.farmerId }, 'mine');
    wx.navigateTo({
      url: '/pages/goods-list/index?farmerId=' + item.farmerId +
        '&farmerName=' + encodeURIComponent(item.name || ''),
    });
  },

  onRetry: function () {
    this.load(true);
  },
});

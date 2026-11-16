const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');

Page({
  data: {
    loading: false,
    firstLoading: true,
    failed: false,
    list: [],
    total: 0,
    pageNum: 1,
    hasMore: false,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'farmer_views' }, 'mine');
  },

  /*
   * 每次显示都重新拉取：从浏览足迹点进农户故事、再返回时，
   * 新的 store_view 可能刚写入（或刚补发），只在 onLoad 加载会一直显示旧数据/0。
   */
  onShow: function () {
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
    if (this.data.loading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ loading: true, failed: false });
    return api.getRecentStoreViews({ pageNum: pageNum, pageSize: 20 })
      .then(function (res) {
        const rows = ((res && res.list) || []).map(function (item) {
          return Object.assign({}, item, {
            cover: item.coverImage || '',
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
    // 只传基础类型：data-item 传整个对象时，部分基础库会序列化成字符串，
    // dataset.item.farmerId 变成 undefined，点卡片没反应。
    const farmerId = Number(e.currentTarget.dataset.id || 0);
    if (!farmerId) return;
    const name = String(e.currentTarget.dataset.name || '');
    wx.navigateTo({
      url: '/pages/goods-list/index?farmerId=' + farmerId +
        '&farmerName=' + encodeURIComponent(name),
    });
  },

  onRetry: function () {
    this.load(true);
  },
});

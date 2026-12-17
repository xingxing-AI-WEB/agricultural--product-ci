const api = require('../../api/mp');
const money = require('../../utils/money');
const util = require('../../utils/util');
const track = require('../../utils/track');
const recentViews = require('../../utils/recentViews');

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
            // QA 严重项：coverImage 是 /uploads/... 相对路径，不拼 baseUrl 会破图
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
        /*
         * 打开最近浏览页即视为「已看」：记住本页最新一条的 viewedAt，
         * 返回「我的」时红点才会消失；之后有新浏览（viewedAt 更新）再重新出现。
         * 只在首屏成功加载时记，翻页/失败不改变已读基线。
         */
        if (reset) {
          recentViews.markSeenAt(recentViews.maxViewedAt(rows));
        }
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

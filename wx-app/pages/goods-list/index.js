/**
 * TA 的产品（原「分类商品列表」）
 *
 * v2 起没有分类页、没有搜索：这个页面只做一件事 —— 从首页故事卡点「我来帮」进来，
 * 按 farmerId 列这个农户在售的商品。所以去掉了分类 chips、搜索入口与排序，
 * 只保留分页加载。加购按钮随购物车一起下线（下单走单品直购）。
 */

const api = require('../../api/mp');
const track = require('../../utils/track');

const PAGE_SIZE = 10;

/**
 * 入口是用 encodeURIComponent 传中文农户名的，这里必须解一次 ——
 * 不解就直接把「%E5%91%A8%E5%8F%94」显示在导航栏上了。
 * 另外真机基础库对 query 的解码时机不统一，解失败就原样用，不能再崩。
 */
function decodeName(raw) {
  if (!raw) return '';
  try {
    return decodeURIComponent(String(raw));
  } catch (e) {
    return String(raw);
  }
}

Page({
  data: {
    farmerId: '',
    farmerName: '',
    // 农户名没传过来时的兜底标题：不用「她」—— 李大哥这类男农户也会走这里
    title: 'TA 的产品',
    goods: [],
    pageNum: 1,
    hasMore: true,
    loading: false,
    failed: false,
    firstLoading: true,
  },

  onLoad: function (query) {
    const q = query || {};
    const farmerName = decodeName(q.farmerName);
    this.setData({
      farmerId: q.farmerId || '',
      farmerName: farmerName,
      title: farmerName ? farmerName + '的产品' : 'TA 的产品',
    });
    this.loadList(true);
    track.track('page_view', { pageName: 'farmer_goods', farmerId: q.farmerId || '' }, 'goods-list');
    if (q.farmerId) {
      track.track('store_view', { farmerId: q.farmerId, from: 'goods_list' }, 'goods-list');
    }
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    this.loadList(true).then(function () {
      wx.stopPullDownRefresh();
    });
  },

  onReachBottom: function () {
    if (!this.data.hasMore || this.data.loading) return;
    this.loadList(false);
  },

  /** 底部失败行「点此重试」入口（P1：翻页失败不再静默） */
  onLoadMore: function () {
    if (!this.data.hasMore || this.data.loading) return;
    this.loadList(false);
  },

  loadList: function (reset) {
    const self = this;
    if (this.data.loading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ loading: true, failed: false });

    return api
      .getGoodsList({
        farmerId: this.data.farmerId,
        pageNum: pageNum,
        pageSize: PAGE_SIZE,
      })
      .then(function (page) {
        // query 里没带名字（分享链接进来的就是这种）时，用商品上挂的农户名补标题
        const first = page.list[0] || {};
        const patch = {
          goods: reset ? page.list : self.data.goods.concat(page.list),
          pageNum: pageNum,
          hasMore: page.hasMore,
          loading: false,
          failed: false,
          firstLoading: false,
        };
        if (reset && !self.data.farmerName && first.farmerName) {
          patch.farmerName = first.farmerName;
          patch.title = first.farmerName + '的产品';
        }
        self.setData(patch);
      })
      .catch(function () {
        self.setData({ loading: false, failed: true, firstLoading: false });
      });
  },

  onRetry: function () {
    this.loadList(true);
  },

  onGoodsTap: function (e) {
    const d = e.detail;
    if (!d || !d.goodsId) return;
    track.track('goods_card_click', { goodsId: d.goodsId, from: 'farmer_goods' }, 'goods-list');
    wx.navigateTo({ url: '/pages/goods-detail/index?goodsId=' + d.goodsId + '&from=farmer_goods' });
  },

  onShareAppMessage: function () {
    const self = this;
    return {
      title: (this.data.farmerName ? this.data.farmerName + '的农货' : '乡善集') + ' · 助农好物',
      path: '/pages/farmer-story/index?farmerId=' + self.data.farmerId,
    };
  },
});

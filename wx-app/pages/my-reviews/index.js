/**
 * 我的评价
 *
 * 入口：「我的」页 → 我的评价。
 * 两块内容：
 *   - 待评价：已确认收货、还有商品没评的订单；
 *   - 已评价：我提交过的评价，含商家回复。
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const track = require('../../utils/track');

const PAGE_SIZE = 10;

Page({
  data: {
    tab: 'pending',
    navTotalHeight: 64,
    pending: [],
    pendingCount: 0,
    pendingItemCount: 0,
    reviewed: [],
    reviewedTotal: 0,
    pageNum: 1,
    hasMore: false,
    pendingPageNum: 1,
    pendingHasMore: false,
    loading: true,
    loadingMore: false,
    loadingPendingMore: false,
    failed: false,
    stars: [1, 2, 3, 4, 5],
  },

  onLoad: function (query) {
    const q = query || {};
    const tab = q.tab === 'reviewed' ? 'reviewed' : 'pending';
    this.setData({
      tab: tab,
      navTotalHeight: (getApp().globalData || {}).navTotalHeight || 64,
    });
    const self = this;
    auth.ensureLogin().then(function () {
      self.load(true);
    }).catch(function () {
      self.setData({ loading: false, failed: true });
    });
    track.track('page_view', { pageName: 'my_reviews', tab: tab }, 'my-reviews');
  },

  onShow: function () {
    if (this._needRefresh) {
      this._needRefresh = false;
      this.load(true);
    }
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    this.load(true).then(function () {
      wx.stopPullDownRefresh();
    });
  },

  onReachBottom: function () {
    if (this.data.tab === 'pending') {
      this.loadPendingMore();
      return;
    }
    if (!this.data.hasMore || this.data.loadingMore) return;
    this.load(false);
  },

  load: function (reset) {
    const self = this;
    if (reset) this.setData({ loading: true, failed: false, pageNum: 1 });
    else this.setData({ loadingMore: true });
    const pageNum = reset ? 1 : Number(this.data.pageNum || 1) + 1;
    return api.getMyReviews({
      pageNum: pageNum,
      pageSize: PAGE_SIZE,
      pendingPageNum: reset ? 1 : Number(this.data.pendingPageNum || 1),
      pendingPageSize: PAGE_SIZE,
    })
      .then(function (res) {
        const data = res || {};
        const incoming = data.reviewed || [];
        const reviewed = reset ? incoming : self.data.reviewed.concat(incoming);
        self.setData({
          loading: false,
          loadingMore: false,
          loadingPendingMore: false,
          failed: false,
          pending: reset ? (data.pending || []) : self.data.pending,
          pendingCount: Number(data.pendingCount || 0),
          pendingItemCount: Number(data.pendingItemCount || 0),
          pendingPageNum: reset ? Number(data.pendingPageNum || 1) : self.data.pendingPageNum,
          pendingHasMore: reset ? !!data.pendingHasMore : self.data.pendingHasMore,
          reviewed: reviewed,
          reviewedTotal: Number(data.reviewedTotal || reviewed.length),
          pageNum: Number(data.pageNum || pageNum),
          hasMore: !!data.hasMore,
        });
        // 待评价为空但已有评价时，自动切到已评价，避免进来就是空页
        if (reset && self.data.tab === 'pending' &&
            !(data.pending || []).length && Number(data.reviewedTotal || 0) > 0) {
          self.setData({ tab: 'reviewed' });
        }
        return data;
      })
      .catch(function () {
        self.setData({ loading: false, loadingMore: false, failed: true });
        return null;
      });
  },

  loadPendingMore: function () {
    const self = this;
    if (!this.data.pendingHasMore || this.data.loadingPendingMore) return Promise.resolve(null);
    const pageNum = Number(this.data.pendingPageNum || 1) + 1;
    this.setData({ loadingPendingMore: true });
    return api.getMyReviews({
      pageNum: 1,
      pageSize: 1,
      pendingPageNum: pageNum,
      pendingPageSize: PAGE_SIZE,
    }).then(function (res) {
      const data = res || {};
      const incoming = data.pending || [];
      const seen = {};
      const pending = self.data.pending.concat(incoming).filter(function (row) {
        const key = String(row.orderNo || '');
        if (!key || seen[key]) return false;
        seen[key] = true;
        return true;
      });
      self.setData({
        pending: pending,
        pendingCount: Number(data.pendingCount || pending.length),
        pendingItemCount: Number(data.pendingItemCount || self.data.pendingItemCount),
        pendingPageNum: Number(data.pendingPageNum || pageNum),
        pendingHasMore: !!data.pendingHasMore,
        loadingPendingMore: false,
      });
      return data;
    }).catch(function () {
      self.setData({ loadingPendingMore: false });
      return null;
    });
  },

  onRetry: function () {
    this.load(true);
  },

  onTabTap: function (e) {
    const tab = e.currentTarget.dataset.tab === 'reviewed' ? 'reviewed' : 'pending';
    if (tab === this.data.tab) return;
    this.setData({ tab: tab });
  },

  /** 去评价：订单评价页按订单聚合，可继续补评未评商品 */
  onGoReview: function (e) {
    const orderNo = e.currentTarget.dataset.no || '';
    if (!orderNo) return;
    this._needRefresh = true;
    track.track('my_reviews_go_review', { orderNo: orderNo }, 'my-reviews');
    wx.navigateTo({ url: '/pages/order-review/index?orderNo=' + orderNo });
  },

  onOrderTap: function (e) {
    const orderNo = e.currentTarget.dataset.no || '';
    if (!orderNo) return;
    this._needRefresh = true;
    wx.navigateTo({ url: '/pages/order-detail/index?orderNo=' + orderNo });
  },

  onGoodsTap: function (e) {
    const goodsId = Number(e.currentTarget.dataset.gid || 0);
    if (!goodsId) return;
    wx.navigateTo({ url: '/pages/goods-detail/index?goodsId=' + goodsId });
  },

  onGoHome: function () {
    wx.switchTab({ url: '/pages/home/index' });
  },
});

/**
 * 商家版 · 买家评价
 *
 * 只展示自己店铺/农户名下商品的评价；可以回复或修改回复。
 * 归属由服务端按登录态判定，前端不传 farmerId/shopId。
 */

const api = require('../../../api/mp');
const track = require('../../../utils/track');

Page({
  data: {
    loading: true,
    failed: false,
    list: [],
    total: 0,
    pageNum: 1,
    hasMore: false,
    stars: [1, 2, 3, 4, 5],
    replySheet: false,
    replyReview: null,
    replyContent: '',
    replySubmitting: false,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'merchant_reviews' }, 'merchant');
  },

  onShow: function () {
    this.load(true);
  },

  onPullDownRefresh: function () {
    const self = this;
    this.load(true).then(function () { wx.stopPullDownRefresh(); });
  },

  onReachBottom: function () {
    if (!this.data.hasMore || this.data.loading) return;
    this.load(false);
  },

  load: function (reset) {
    const self = this;
    if (!reset && this.data.loading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ loading: true, failed: false });
    return api.getMerchantReviews({ pageNum: pageNum, pageSize: 10 })
      .then(function (res) {
        const rows = (res && res.list) || [];
        // 头像首字（设计稿 M25：深绿圆 + 白字）
        const withInitial = rows.map(function (r) {
          return Object.assign({}, r, {
            nicknameInitial: String(r.nickname || '客').charAt(0),
          });
        });
        self.setData({
          loading: false,
          failed: false,
          list: reset ? withInitial : self.data.list.concat(withInitial),
          pageNum: pageNum,
          hasMore: !!(res && res.hasMore),
          total: Number((res && res.total) || (reset ? withInitial.length : self.data.total) || 0),
        });
        return res;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  onRetry: function () {
    this.load(true);
  },

  onOpenReply: function (e) {
    const id = Number(e.currentTarget.dataset.id);
    const review = this.data.list.filter(function (r) { return Number(r.reviewId) === id; })[0];
    if (!review) return;
    this.setData({
      replySheet: true,
      replyReview: review,
      replyContent: review.replyContent || '',
    });
  },

  onCloseReply: function () {
    if (this.data.replySubmitting) return;
    this.setData({ replySheet: false, replyReview: null, replyContent: '' });
  },

  onNoop: function () {},

  onReplyInput: function (e) {
    this.setData({ replyContent: e.detail.value || '' });
  },

  onSubmitReply: function () {
    const self = this;
    if (this.data.replySubmitting) return;
    const review = this.data.replyReview;
    if (!review) return;
    const content = String(this.data.replyContent || '').trim();
    if (!content) {
      wx.showToast({ title: '请输入回复内容', icon: 'none' });
      return;
    }
    this.setData({ replySubmitting: true });
    api.replyMerchantReview({ reviewId: review.reviewId, content: content })
      .then(function (out) {
        const list = self.data.list.map(function (r) {
          return Number(r.reviewId) === Number(review.reviewId)
            ? Object.assign({}, r, {
              replyContent: (out && out.replyContent) || content,
              replyTimeText: (out && out.replyTimeText) || '',
              replyByName: (out && out.replyByName) || '',
            })
            : r;
        });
        self.setData({
          list: list,
          replySheet: false,
          replyReview: null,
          replyContent: '',
          replySubmitting: false,
        });
        wx.showToast({ title: '回复已发布', icon: 'success' });
      })
      .catch(function () {
        self.setData({ replySubmitting: false });
      });
  },
});

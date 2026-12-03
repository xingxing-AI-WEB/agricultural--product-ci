/**
 * 评价订单
 *
 * 入口：订单详情「评价晒单」。只允许对已完成订单、未评价过的商品分件评价；
 * 星级与文字都由用户填，归属/状态/重复评价由服务端校验。
 */

const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');

const RATING_TEXTS = {
  1: '差评',
  2: '一般',
  3: '还行',
  4: '满意',
  5: '非常满意',
};

Page({
  data: {
    orderNo: '',
    loading: true,
    failed: false,
    order: null,
    items: [],
    stars: [1, 2, 3, 4, 5],
    ratingTexts: RATING_TEXTS,
    /** 星级档位说明（设计稿 M39：差评 / 一般 / 还行 / 满意 / 非常满意） */
    scaleLabels: ['差评', '一般', '还行', '满意', '非常满意'],
    hasPending: false,
    submitting: false,
  },

  onLoad: function (query) {
    this.setData({ orderNo: (query && query.orderNo) || '' });
    this.load();
    track.track('page_view', { pageName: 'order_review', orderNo: (query && query.orderNo) || '' }, 'order-review');
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  load: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api.getOrderDetail({ orderNo: this.data.orderNo })
      .then(function (o) {
        if (!o) {
          self.setData({ loading: false, failed: true });
          return;
        }
        const items = (o.items || []).map(function (it) {
          return Object.assign({}, it, {
            rating: Number(it.reviewRating || 0),
            content: String(it.reviewContent || ''),
            replyContent: String(it.reviewReply || ''),
            // 设计稿 M39：商品行右侧显示单价
            priceText: it.priceText || money.fen2yuan(it.price || 0),
          });
        });
        self.setData({
          loading: false,
          order: o,
          items: items,
          hasPending: items.some(function (it) { return !it.reviewed; }),
        });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  onRetry: function () {
    this.load();
  },

  onStar: function (e) {
    const index = Number(e.currentTarget.dataset.index);
    const star = Number(e.currentTarget.dataset.star);
    const item = this.data.items[index];
    if (!item || item.reviewed || !star) return;
    const items = this.data.items.slice();
    items[index] = Object.assign({}, item, { rating: star });
    this.setData({ items: items });
  },

  onContent: function (e) {
    const index = Number(e.currentTarget.dataset.index);
    const item = this.data.items[index];
    if (!item || item.reviewed) return;
    const items = this.data.items.slice();
    items[index] = Object.assign({}, item, { content: e.detail.value || '' });
    this.setData({ items: items });
  },

  onSubmit: function () {
    const self = this;
    if (this.data.submitting) return;
    const payload = this.data.items.filter(function (it) {
      return !it.reviewed && Number(it.rating) > 0;
    }).map(function (it) {
      return {
        goodsId: it.goodsId,
        skuId: it.skuId,
        rating: Number(it.rating),
        content: it.content || '',
      };
    });
    if (!payload.length) {
      wx.showToast({ title: '请先给商品打分', icon: 'none' });
      return;
    }
    this.setData({ submitting: true });
    api.submitOrderReview({ orderNo: this.data.orderNo, items: payload })
      .then(function (res) {
        self.setData({ submitting: false });
        // 让订单详情/我的评价/我的页都重新拉取「已评价」状态与角标
        const pages = getCurrentPages();
        pages.forEach(function (p) {
          if (!p) return;
          p._needRefresh = true;
          if (typeof p.loadReviewSummary === 'function') p.loadReviewSummary();
          if (typeof p.loadBadges === 'function') p.loadBadges();
        });
        wx.showToast({
          title: '评价已发布' + ((res && res.count) ? '（' + res.count + ' 件）' : ''),
          icon: 'success',
        });
        setTimeout(function () { wx.navigateBack(); }, 500);
      })
      .catch(function () {
        self.setData({ submitting: false });
      });
  },
});

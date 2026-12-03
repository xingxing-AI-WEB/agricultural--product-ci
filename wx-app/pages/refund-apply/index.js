/**
 * 售后申请（仅退款，不退货）
 * - 退款原因为必填；金额默认全额（本期不支持部分退款，页面置灰展示）
 * - 待收货 / 已完成均可申请；待收货按“未收到货”提交
 * - 提交后订单进入 [5 售后中]，商家/运营审核并等待渠道退款确认
 */

const api = require('../../api/mp');
const config = require('../../config/index');
const money = require('../../utils/money');
const track = require('../../utils/track');

Page({
  data: {
    orderNo: '',
    order: null,
    reasons: config.REFUND_REASONS,
    reasonIndex: -1,
    desc: '',
    images: [],
    amountText: '0.00',
    payText: '0.00',
    submitting: false,
    loading: true,
    failed: false,
    scenarioTitle: '仅退款',
    scenarioTip: '提交后将由商家审核，审核通过后原路退款。',
    /** 收到情况：0=未收到货，1=已收到货（设计稿 M38 顶部单选） */
    received: 0,
  },

  /** 切换「未收到货 / 已收到货」 */
  onSceneTap: function (e) {
    this.setData({ received: Number(e.currentTarget.dataset.v) });
  },

  onLoad: function (query) {
    this.setData({ orderNo: (query && query.orderNo) || '' });
    this.loadOrder();
    track.track('page_view', { pageName: 'refund_apply' }, 'refund-apply');
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  loadOrder: function () {
    const self = this;
    return api
      .getOrderDetail({ orderNo: this.data.orderNo })
      .then(function (o) {
        const items = (o.items || []).map(function (i) {
          return Object.assign({}, i, { priceText: money.fen2yuan(i.price) });
        });
        self.setData({
          loading: false,
          order: Object.assign({}, o, { items: items }),
          amountText: money.fen2yuan(o.payAmount),
          payText: money.fen2yuan(o.payAmount),
          // 收到情况默认跟随订单状态：待收货(2)=未收到货，其余=已收到货
          received: o.status === 2 ? 0 : 1,
          scenarioTitle: o.status === 2 ? '未收到货 · 仅退款' : '已收到货 · 仅退款',
          scenarioTip: o.status === 2
            ? '商品尚未确认收货，请选择退款原因并补充物流/沟通凭证；商家审核通过后原路退款。'
            : '确认收货后 7 天内可申请仅退款；审核通过并完成渠道退款后会原路退回。',
        });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  onRetry: function () {
    this.setData({ loading: true, failed: false });
    this.loadOrder();
  },

  onReasonTap: function (e) {
    this.setData({ reasonIndex: Number(e.currentTarget.dataset.index) });
  },

  onDescInput: function (e) {
    this.setData({ desc: e.detail.value });
  },

  /**
   * 选图 → 立刻上传换回永久 URL
   *
   * 改造前这里直接把 wx.chooseMedia 的 tempFilePath 存进 images 并提交，
   * 那个路径只在本次会话有效：运营端审核时打不开，用户重开小程序也失效。
   * 现在读成 base64 上传，用服务端返回的永久 URL 覆盖，上传失败的图不进列表。
   */
  onChooseImage: function () {
    const self = this;
    const room = 3 - this.data.images.length;
    if (room <= 0) {
      wx.showToast({ title: '最多 3 张', icon: 'none' });
      return;
    }
    wx.chooseMedia({
      count: room,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: function (res) {
        const files = res.tempFiles || [];
        wx.showLoading({ title: '上传凭证', mask: true });
        const tasks = files.map(function (f) {
          return self.uploadOne(f.tempFilePath);
        });
        Promise.all(tasks)
          .then(function (urls) {
            wx.hideLoading();
            const okUrls = urls.filter(Boolean);
            const failCount = urls.length - okUrls.length;
            // 成功的照常保留（已上传的凭证不丢），失败的张数明确告知重试
            if (okUrls.length) {
              self.setData({ images: self.data.images.concat(okUrls).slice(0, 3) });
            }
            if (failCount) {
              wx.showToast({ title: failCount + ' 张上传失败，请重试', icon: 'none' });
            } else if (!okUrls.length) {
              wx.showToast({ title: '凭证上传失败，请重试', icon: 'none' });
            }
          })
          .catch(function () {
            wx.hideLoading();
            wx.showToast({ title: '凭证上传失败，请重试', icon: 'none' });
          });
      },
    });
  },

  /** 单张：读 base64 → 上传 → 返回永久 URL（失败返回 null） */
  uploadOne: function (tempPath) {
    return new Promise(function (resolve) {
      const fs = wx.getFileSystemManager();
      fs.readFile({
        filePath: tempPath,
        encoding: 'base64',
        success: function (r) {
          const ext = (String(tempPath).split('.').pop() || 'jpg').toLowerCase();
          api.uploadImage({ scene: 'refund', data: r.data, ext: ext })
            .then(function (res) { resolve(res && res.url ? res.url : null); })
            .catch(function () { resolve(null); });
        },
        fail: function () { resolve(null); },
      });
    });
  },

  onRemoveImage: function (e) {
    const index = Number(e.currentTarget.dataset.index);
    const images = this.data.images.slice();
    images.splice(index, 1);
    this.setData({ images: images });
  },

  onSubmit: function () {
    const self = this;
    if (this.data.submitting) return;
    if (this.data.reasonIndex < 0) {
      wx.showToast({ title: '请选择退款原因', icon: 'none' });
      return;
    }
    this.setData({ submitting: true });
    api
      .refundOrder({
        orderNo: this.data.orderNo,
        reason: this.data.reasons[this.data.reasonIndex],
        desc: this.data.desc,
        images: this.data.images,
      })
      .then(function () {
        self.setData({ submitting: false });
        wx.showToast({ title: '申请已提交', icon: 'success' });
        setTimeout(function () {
          wx.redirectTo({ url: '/pages/order-detail/index?orderNo=' + self.data.orderNo });
        }, 900);
      })
      .catch(function (err) {
        self.setData({ submitting: false });
        if (err && err.message) wx.showToast({ title: err.message, icon: 'none' });
      });
  },
});

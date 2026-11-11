/**
 * 商品详情
 * - 沉浸式顶部浮层（固定实心，Q4 不做透明→实心过渡）
 * - 内容区上浮压在主图上
 * - 规格单选（默认第 1 项）；数量 1~99 且不超过库存
 * - 加购按「商品 + 当前规格」合并，成功后不跳转
 * - 售罄分两级：goodsSoldOut（全部规格无货，停分发）/ 当前规格缺货，文案要分开
 * - 推广承诺由服务端 promotion 字段决定：售罄时 enabled=false 并给出原因
 */

const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');
const config = require('../../config/index');

Page({
  data: {
    goodsId: '',
    from: '',
    statusBarHeight: 20,
    navTotalHeight: 64,
    capsuleWidth: 96,
    loading: true,
    notFound: false,
    loadError: false,
    offline: false,
    // 商品
    images: [],
    videoUrl: '',
    videoPoster: '',
    imageIndex: 0,
    /** 每张主图的加载失败标记（binderror 兜底展示占位） */
    imageErrors: [],
    name: '',
    tags: [],
    services: [],
    desc: '',
    skus: [],
    skuIndex: 0,
    spec: '',
    priceText: '0.00',
    originText: '',
    soldText: '',
    stock: 0,
    /** 当前规格是否缺货 */
    skuSoldOut: false,
    /** 商品级售罄：全部规格无货，已停止推广分发 */
    goodsSoldOut: false,
    /** 是否不可购买（商品售罄 或 当前规格缺货） */
    soldOut: false,
    /** 当前登录人是否是该商品所属商家；是则不展示购买入口 */
    isOwnGoods: false,
    /** 推广承诺：{ enabled, reason, promoterRateText, promoterRateConfigured } */
    promotion: null,
    farmer: null,
    /** 包邮进度：{ thresholdText, needText, reached, progress } */
    freightPreview: null,
    qty: 1,
    maxQty: 99,
  },

  onLoad: function (query) {
    const g = getApp().globalData || {};
    this.setData({
      goodsId: (query && query.goodsId) || '',
      from: (query && query.from) || 'home_rec',
      statusBarHeight: g.statusBarHeight || 20,
      // 导航行高度按胶囊实测，不写死 44：胶囊更高的机型上写死会让浮层压住内容
      navTotalHeight: g.navTotalHeight || 64,
      capsuleWidth: g.capsuleWidth || 96,
    });
    this.loadDetail();
  },

  onShow: function () {
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  /**
   * 加载详情
   * 注意：只有服务端明确回 40401 才是「商品不存在或已删除」。
   * 网络抖动 / 超时 / 服务端 5xx 不能骗用户说商品没了 —— 列表里明明还有这件商品
   * （旧实现把所有失败都渲染成「商品不存在或已删除」，正是用户反馈的第 1 个问题）。
   * 因此：非 404 失败先自动重试一次，仍失败才展示「加载失败 + 重新加载」。
   */
  loadDetail: function (opts) {
    const self = this;
    const isRetry = !!(opts && opts.retry);
    const goodsId = this.data.goodsId;
    if (!goodsId) {
      // 没带 goodsId（分享链接被裁剪 / 手动改参）时不能发一次注定 404 的请求
      this.setData({ loading: false, notFound: true, loadError: false, offline: false });
      return Promise.resolve();
    }
    this.setData({ loading: true, notFound: false, loadError: false, offline: false });
    return api
      .getGoodsDetail({ goodsId: goodsId }, { silent: true })
      .then(function (d) {
        if (!d) {
          self.setData({ loading: false, notFound: true });
          return;
        }
        if (d.status !== 1) {
          self.setData({ loading: false, offline: true, notFound: false, loadError: false, name: d.name });
          return;
        }
        const skuIndex = 0;
        const sku = d.skus[skuIndex] || { price: d.price, stock: d.stock, spec: '' };
        // 商品级售罄以服务端为准（= 全部 SKU 无货）；当前规格缺货单独标记
        const goodsSoldOut = !!d.soldOut;
        const skuSoldOut = sku.stock <= 0;
        self.setData({
          loading: false,
          notFound: false,
          loadError: false,
          offline: false,
          images: d.images || [],
          // 商品视频：服务端下发相对路径，video 组件需要完整 URL
          videoUrl: (function (u) {
            if (!u) return '';
            return /^https?:\/\//.test(u) ? u : config.baseUrl + u;
          })(d.videoUrl),
          videoPoster: (function (u) {
            if (!u) return '';
            return /^https?:\/\//.test(u) ? u : config.baseUrl + u;
          })(d.videoPoster),
          imageIndex: 0,
          imageErrors: [],
          name: d.name,
          tags: d.tags || [],
          services: d.services || [],
          desc: d.desc || '',
          skus: d.skus || [],
          skuIndex: skuIndex,
          spec: sku.spec,
          priceText: money.fen2yuan(sku.price),
          originText: d.originPrice ? money.fen2yuan(d.originPrice) : '',
          soldText: d.soldText || '',
          stock: sku.stock,
          goodsSoldOut: goodsSoldOut,
          skuSoldOut: skuSoldOut,
          soldOut: goodsSoldOut || skuSoldOut,
          isOwnGoods: !!d.isOwnGoods,
          promotion: d.promotion || null,
          farmer: d.farmer || null,
          freightPreview: (function () {
            const fp = d.freightPreview;
            if (!fp || !fp.freeThresholdFen) return null;
            return {
              thresholdText: money.fen2yuan(fp.freeThresholdFen),
              needText: money.fen2yuan(fp.needFen),
              reached: !!fp.reached,
              progress: Math.max(0, Math.min(100, Math.round((Number(sku.price) / fp.freeThresholdFen) * 100))),
              feeText: money.fen2yuan(fp.feeFen),
              weightText: fp.weightBilling && fp.weightText ? '单件 ' + fp.weightText : '',
              weightFeeText: fp.weightBilling && fp.weightFeeFen > 0 ? money.fen2yuan(fp.weightFeeFen) : '',
              singleFreightText: fp.weightBilling ? money.fen2yuan(fp.singleFreightFen) : '',
            };
          })(),
          qty: 1,
          // v0.4 社区电商：门店归属（加购随单落库，结算页据此分流履约方式）
          shopId: Number(d.shopId || 0),
          fulfillTypes: d.fulfillTypes || [],
          maxQty: Math.max(1, Math.min(config.const.MAX_CART_QTY, sku.stock)),
        });
        track.track('goods_detail_view', {
          goodsId: d.goodsId,
          farmerId: d.farmer && d.farmer.farmerId || 0,
          from: self.data.from,
        }, 'goods-detail');
        if (d.isOwnGoods) {
          wx.showToast({
            title: '这是您自己的商品，无法购买哦~',
            icon: 'none',
            duration: 2500,
          });
        }
      })
      .catch(function (err) {
        const e = err || {};
        const reallyNotFound = String(e.code) === '40401';
        if (!reallyNotFound && !isRetry) {
          // 网络/超时/5xx：自动重试一次再定性（服务端刚重启时偶发，重试基本能恢复）
          return new Promise(function (resolve) { setTimeout(resolve, 500); }).then(function () {
            return self.loadDetail({ retry: true });
          });
        }
        self.setData({
          loading: false,
          notFound: reallyNotFound,
          loadError: !reallyNotFound,
          offline: false,
        });
        if (!reallyNotFound) {
          // 落一条埋点：线上排查「明明有商品却提示不存在」时能区分是 404 还是网络/服务端异常
          track.track('goods_detail_load_fail', {
            goodsId: goodsId,
            code: e.code || -1,
            message: e.message || '',
            retried: isRetry,
          }, 'goods-detail');
        }
      });
  },

  /** 加载失败后的手动重试 */
  onReload: function () {
    if (this.data.loading) return;
    this.loadDetail();
  },

  /* ---------------- 交互 ---------------- */

  onImageChange: function (e) {
    this.setData({ imageIndex: e.detail.current });
  },

  /** 主图加载失败：标记该张，wxml 显示浅灰占位而不是破图 */
  onImageError: function (e) {
    const i = Number(e.currentTarget.dataset.index);
    if (this.data.imageErrors[i]) return;
    const next = this.data.imageErrors.slice();
    next[i] = true;
    this.setData({ imageErrors: next });
  },

  onSkuTap: function (e) {
    const index = Number(e.currentTarget.dataset.index);
    const sku = this.data.skus[index];
    if (!sku) return;
    const maxQty = Math.max(1, Math.min(config.const.MAX_CART_QTY, sku.stock));
    const skuSoldOut = sku.stock <= 0;
    this.setData({
      skuIndex: index,
      spec: sku.spec,
      priceText: money.fen2yuan(sku.price),
      stock: sku.stock,
      skuSoldOut: skuSoldOut,
      soldOut: this.data.goodsSoldOut || skuSoldOut,
      maxQty: maxQty,
      qty: Math.min(this.data.qty, maxQty),
    });
    track.track('spec_select', { goodsId: this.data.goodsId, skuId: sku.skuId, spec: sku.spec }, 'goods-detail');
  },

  onQtyChange: function (e) {
    const v = e.detail.value;
    this.setData({ qty: v });
    track.track('qty_change', { goodsId: this.data.goodsId, qty: v }, 'goods-detail');
  },

  onQtyOverMax: function () {
    wx.showToast({ title: '这个规格只剩这些了', icon: 'none' });
  },

  /* ---------------- 加购 / 立即购买 ---------------- */

  currentSku: function () {
    return this.data.skus[this.data.skuIndex] || null;
  },

  /** 不可购买时的统一提示：商品售罄与单规格缺货要分开说 */
  soldOutToast: function () {
    if (this.data.goodsSoldOut) {
      wx.showToast({ title: '这件卖完了，看看别的吧', icon: 'none' });
      return true;
    }
    if (this.data.skuSoldOut) {
      wx.showToast({ title: '这个规格暂时没货，换个规格看看', icon: 'none' });
      return true;
    }
    return false;
  },

  onBuyNow: function () {
    if (this.data.isOwnGoods) {
      wx.showToast({ title: '这是您自己的商品，无法购买哦~', icon: 'none' });
      return;
    }
    // 防抖：锁住期间忽略连点，避免 push 两个 order-confirm 页（300ms 后自动释放）
    if (this._locking) return;
    const sku = this.currentSku();
    if (!sku) return;
    if (skulessGuard(this.data)) return;
    if (this.soldOutToast()) return;
    this._locking = true;
    const self = this;
    setTimeout(function () { self._locking = false; }, 300);
    track.track('buy_now_click', { goodsId: this.data.goodsId, skuId: sku.skuId, qty: this.data.qty }, 'goods-detail');
    wx.navigateTo({
      url:
        '/pages/order-confirm/index?from=buynow&goodsId=' +
        this.data.goodsId +
        '&skuId=' +
        sku.skuId +
        '&qty=' +
        this.data.qty,
    });
  },

  onFarmerStory: function () {
    if (!this.data.farmer || !this.data.farmer.storyEntry) return;
    track.track('farmer_story_click', { farmerId: this.data.farmer.farmerId }, 'goods-detail');
    track.track('store_view', { farmerId: this.data.farmer.farmerId, from: 'goods_detail' }, 'goods-detail');
    wx.navigateTo({ url: '/pages/farmer-story/index?farmerId=' + this.data.farmer.farmerId });
  },

  onService: function () {
    const self = this;
    const farmer = this.data.farmer || {};
    const items = ['查看店铺介绍', '帮助与客服'];
    wx.showActionSheet({
      itemList: items,
      success: function (result) {
        if (result.tapIndex === 0) {
          if (!farmer.farmerId) {
            wx.showToast({ title: '暂时没有店铺介绍', icon: 'none' });
            return;
          }
          if (farmer.storyEntry) {
            self.onFarmerStory();
            return;
          }
          wx.navigateTo({ url: '/pages/goods-list/index?farmerId=' + farmer.farmerId });
          return;
        }
        wx.navigateTo({ url: '/pages/help/index' });
      },
    });
  },

  onBack: function () {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack({ delta: 1 });
    } else {
      wx.switchTab({ url: '/pages/home/index' });
    }
  },

  onHome: function () {
    wx.switchTab({ url: '/pages/home/index' });
  },

  /** 仅微信原生分享（Q6） */
  onShareAppMessage: function () {
    return {
      title: this.data.name || '乡善集 · 乡里的好农货',
      path: '/pages/goods-detail/index?goodsId=' + this.data.goodsId,
      imageUrl: this.data.images[0] || '',
    };
  },
});

function skulessGuard(data) {
  if (!data.skus || !data.skus.length) {
    wx.showToast({ title: '商品信息加载中，请稍后', icon: 'none' });
    return true;
  }
  return false;
}

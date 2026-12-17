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
const util = require('../../utils/util');
const config = require('../../config/index');

Page({
  data: {
    goodsId: '',
    from: '',
    /** 内容归因（S3）：来源故事视频 id；为空表示非故事流入口 */
    sourceStoryVideoId: '',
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
    /*
     * 统一媒体列表（《商品详情处理方案》第一阶段）：视频与图片合并进同一个 Swiper，
     * 服务端 media 决定顺序（视频默认第一）。images / videoUrl / videoPoster 保留：
     * 分享卡片仍用 images[0]，视频 URL 保留供老逻辑兜底。
     */
    media: [],
    mediaIndex: 0,
    /*
     * QA 一般项：以下三个只在 setData 里写、data 未声明 ——
     * merchant 被 wxml 的 `wx:if="{{merchant && merchant.licenseDisclosed}}"` 直接读，
     * 首帧 undefined 虽不报错但会让证照区块先空一下。显式声明便于维护与调试。
     */
    shopId: 0,
    fulfillTypes: [],
    merchant: null,
    /** 视频默认静音自动播放（微信环境带声自动播放体验差且易触发平台限制）；用户切换后本页保持选择 */
    videoMuted: true,
    videoPlaying: false,
    videoWaiting: false,
    videoError: false,
    /** 用户主动暂停过：切图再回到视频不强制重新播放，直到用户再点播放 */
    userPaused: false,
    imageIndex: 0,
    /** 每张主图的加载失败标记（binderror 兜底展示占位） */
    imageErrors: [],
    name: '',
    /** 长标题前的一句卖点（与标签同源，服务端下发） */
    sellingPoint: '',
    /** 评价入口：{ count, goodRate, avgText } */
    reviewSummary: null,
    /** 评价半屏弹层 */
    reviewSheet: false,
    reviews: [],
    reviewsLoading: false,
    reviewsFailed: false,
    /** 发货地 / 发货时效 / 快递公司 */
    shippingInfo: null,
    /** 售后政策（F2）：{ generalDays, damageWindowDays, damageEnabled }，服务端按平台设置下发 */
    afterSalePolicy: null,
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
      // 内容归因（S3）：从故事流进来的来源视频 id（下单时定格到订单）
      sourceStoryVideoId: (query && query.storyVideoId) || '',
      // 2026-11-26（修复①）：记住入口链接带的推荐码，分享出去时透传。
      // 之前分享链是「小摊→详情→分享」，推荐码在第二跳就丢了，
      // 从详情页分享出去的商品无法建立推荐关系。
      _inviteCode: (query && query.inviteCode) || '',
      statusBarHeight: g.statusBarHeight || 20,
      // 导航行高度按胶囊实测，不写死 44：胶囊更高的机型上写死会让浮层压住内容
      navTotalHeight: g.navTotalHeight || 64,
      capsuleWidth: g.capsuleWidth || 96,
    });
    this.loadDetail();
  },

  onShow: function () {
  },

  onHide: function () {
    // 进后台/跳其他页强制暂停，不能回后台还在出声
    this.pauseVideo(false);
  },

  onUnload: function () {
    this.pauseVideo(false);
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
        const absVideo = function (u) {
          if (!u) return '';
          return /^https?:\/\//.test(u) ? u : config.baseUrl + u;
        };
        // 统一媒体列表：优先服务端 media（顺序由服务端定）；老接口没下发时按「视频第一」兜底拼装
        const media = (function () {
          const raw = d.media && d.media.length
            ? d.media
            : (d.videoUrl
                ? [{ type: 'video', url: d.videoUrl, posterUrl: d.videoPoster || d.images[0] || '' }]
                : []).concat((d.images || []).map(function (u) { return { type: 'image', url: u }; }));
          return raw.map(function (m, i) {
            return {
              key: m.type === 'video' ? 'video' : 'img' + i,
              type: m.type,
              // QA 严重项：图片此前原样透传，服务端 /uploads/... 被当包内路径解析而破图；
              // /uploads 需拼 baseUrl，/assets（种子图）保持包内路径
              url: m.type === 'video' ? absVideo(m.url) : util.serverAssetUrl(m.url),
              posterUrl: m.type === 'video' ? absVideo(m.posterUrl) : '',
            };
          });
        })();
        self.setData({
          loading: false,
          notFound: false,
          loadError: false,
          offline: false,
          images: d.images || [],
          // 商品视频：服务端下发相对路径，video 组件需要完整 URL
          videoUrl: absVideo(d.videoUrl),
          videoPoster: absVideo(d.videoPoster),
          media: media,
          mediaIndex: 0,
          videoMuted: true,
          videoPlaying: false,
          videoWaiting: false,
          videoError: false,
          userPaused: false,
          imageIndex: 0,
          imageErrors: [],
          name: d.name,
          sellingPoint: d.sellingPoint || '',
          reviewSummary: d.reviewSummary || { count: 0, goodRate: 0, avgText: '暂无评价' },
          shippingInfo: d.shippingInfo || null,
          afterSalePolicy: d.afterSalePolicy || null,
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
          /*
           * 商家主体信息公示（《电商法》第十五条）。
           * 服务端只回「有没有公示 / 是不是豁免户」两个布尔量，
           * 正文在公示页单独取 —— 商品详情体里不放证照全文。
           */
          merchant: (function () {
            const sp = d.shop;
            if (!sp || !sp.shopId) return null;
            return {
              shopId: sp.shopId,
              name: sp.name || '',
              licenseDisclosed: !!sp.licenseDisclosed,
              licenseExempt: !!sp.licenseExempt,
            };
          })(),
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

  /* ---------------- 商品评价（半屏弹层） ---------------- */

  onOpenReviews: function () {
    this.setData({ reviewSheet: true });
    if (this.data.reviews.length) return;
    this.loadReviews();
  },

  onCloseReviews: function () {
    this.setData({ reviewSheet: false });
  },

  onNoop: function () { },

  loadReviews: function () {
    const self = this;
    if (this.data.reviewsLoading) return;
    this.setData({ reviewsLoading: true, reviewsFailed: false });
    api.getGoodsReviews({ goodsId: this.data.goodsId, pageNum: 1, pageSize: 20 })
      .then(function (res) {
        self.setData({
          reviews: (res && res.list) || [],
          reviewSummary: (res && res.summary) || self.data.reviewSummary,
          reviewsLoading: false,
        });
      })
      .catch(function () {
        // 评价拉不到不影响购买主流程，弹层里给一个可重试的空态
        self.setData({ reviewsLoading: false, reviewsFailed: true });
      });
  },

  onReviewRetry: function () {
    this.loadReviews();
  },

  /* ---------------- 媒体混播（视频 + 图片同一个 Swiper） ---------------- */

  videoContext: function () {
    return wx.createVideoContext('productVideo', this);
  },

  /** isUser=true 表示用户主动暂停（切图回来不自动续播）；false 表示系统暂停（切页/隐藏，回来照常续播） */
  pauseVideo: function (isUser) {
    if (!this.hasVideoCurrent()) return;
    this.videoContext().pause();
    this.setData({ videoPlaying: false, videoWaiting: false, userPaused: isUser === true });
  },

  hasVideoCurrent: function () {
    const m = this.data.media[this.data.mediaIndex];
    return !!m && m.type === 'video';
  },

  /** 回到视频项时的续播判定：用户暂停过或视频报错时不强制播放 */
  playVideoWhenReady: function () {
    if (this.data.userPaused || this.data.videoError) return;
    this.videoContext().play();
  },

  /** Swiper 切换：离开视频项立即暂停（不能切到图片后声音还在），进入视频项按需续播 */
  onMediaChange: function (e) {
    const nextIndex = e.detail.current;
    const prev = this.data.media[this.data.mediaIndex];
    const next = this.data.media[nextIndex];
    if (prev && prev.type === 'video' && nextIndex !== this.data.mediaIndex) {
      this.pauseVideo(false);
    }
    this.setData({ mediaIndex: nextIndex, imageIndex: nextIndex });
    if (next && next.type === 'video') {
      this.playVideoWhenReady();
    }
  },

  /** 手势识别：横向滑动立即暂停（避免拖动时声音拖尾）；轻点不算滑动，交给手势层做播放/暂停 */
  onMediaTouchStart: function (e) {
    const t = e.touches && e.touches[0];
    this._mediaTouch = t ? { x: t.clientX, y: t.clientY, swiped: false } : null;
  },

  onMediaTouchMove: function (e) {
    if (!this._mediaTouch || this._mediaTouch.swiped) return;
    const t = e.touches && e.touches[0];
    if (!t) return;
    if (Math.abs(t.clientX - this._mediaTouch.x) > 24) {
      this._mediaTouch.swiped = true;
      if (this.hasVideoCurrent() && this.data.videoPlaying) {
        this.pauseVideo(false);
      }
    }
  },

  /** 点视频手势层：播放/暂停切换（暂停 = 用户意图，切图回来不自动播） */
  onVideoToggle: function () {
    if (this.data.videoError) return;
    if (this.data.videoPlaying) {
      this.pauseVideo(true);
    } else {
      this.setData({ userPaused: false, videoError: false });
      this.videoContext().play();
    }
  },

  /** 静音切换：用户选择在本页内保持，不随切图重置 */
  onMuteToggle: function () {
    this.setData({ videoMuted: !this.data.videoMuted });
  },

  onVideoPlay: function () {
    this.setData({ videoPlaying: true, videoWaiting: false, videoError: false, userPaused: false });
  },

  onVideoPause: function () {
    this.setData({ videoPlaying: false });
  },

  /** 播完自然结束：与用户暂停同口径，回到该项不自动重播 */
  onVideoEnded: function () {
    this.setData({ videoPlaying: false, userPaused: true });
  },

  onVideoWaiting: function () {
    this.setData({ videoWaiting: true });
  },

  /** 视频加载失败：保留封面，给「重试」入口（不整页报错，商品信息照常可用） */
  onVideoError: function () {
    this.setData({ videoError: true, videoPlaying: false, videoWaiting: false });
  },

  onVideoRetry: function () {
    this.setData({ videoError: false, userPaused: false });
    this.videoContext().play();
  },

  /** 图片加载失败：标记该张，wxml 显示浅灰占位而不是破图 */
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
        this.data.qty +
        // 内容归因（S3）：把来源视频带进下单页，下单时定格到订单
        (this.data.sourceStoryVideoId ? '&storyVideoId=' + this.data.sourceStoryVideoId : ''),
    });
  },

  onFarmerStory: function () {
    if (!this.data.farmer || !this.data.farmer.storyEntry) return;
    track.track('farmer_story_click', { farmerId: this.data.farmer.farmerId }, 'goods-detail');
    track.track('store_view', { farmerId: this.data.farmer.farmerId, from: 'goods_detail' }, 'goods-detail');
    wx.navigateTo({ url: '/pages/farmer-story/index?farmerId=' + this.data.farmer.farmerId });
  },

  /** 进店：跳店铺主页（设计稿 M44，2026-12-07）——「进店」应看到店铺而非一串商品 */
  onEnterFarmerShop: function () {
    const farmer = this.data.farmer || {};
    if (!farmer.farmerId) {
      wx.showToast({ title: '店铺信息加载中，请稍后', icon: 'none' });
      return;
    }
    track.track('store_view', { farmerId: farmer.farmerId, from: 'goods_detail' }, 'goods-detail');
    wx.navigateTo({
      url: '/pages/shop-home/index?farmerId=' + farmer.farmerId,
    });
  },

  /**
   * 打开经营主体信息公示（《电子商务法》第十五条）
   *
   * 只有服务端确认「已核验且有效」时才显示入口（licenseDisclosed），
   * 前端不做二次判断 —— 否则会出现「入口点了进去说暂未公示」的割裂。
   */
  onOpenLicense: function () {
    const m = this.data.merchant;
    if (!m || !m.licenseDisclosed || !m.shopId) return;
    wx.navigateTo({ url: '/pages/shop-license/index?shopId=' + m.shopId });
  },

  /** 底部「客服」：当前无在线客服，统一落到帮助中心（不假装有 IM 入口） */
  onCustomerService: function () {
    wx.navigateTo({ url: '/pages/help/index' });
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
    // 2026-11-26（修复①）：透传入口链接携带的推荐码，让「小摊→详情→再分享」
    // 整条链路都能建立推荐关系。之前第二跳就丢了邀请码。
    const code = this.data._inviteCode;
    const base = '/pages/goods-detail/index?goodsId=' + this.data.goodsId;
    return {
      title: this.data.name || '乡善集 · 乡里的好农货',
      path: code ? base + '&inviteCode=' + code : base,
      imageUrl: util.serverAssetUrl(this.data.images[0]),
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

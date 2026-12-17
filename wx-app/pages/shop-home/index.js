/**
 * 店铺主页（设计稿 M44）
 *
 * 2026-12-07 新建。此前设计稿有 M44 但代码没有落点 —— 设计提示词把
 * 「农户故事 / 店铺主页」都指向 farmer-story，但两者的模块差异很明显：
 *   M44 是**买货场景**：营业状态条 / 在售·累计成交·好评率三栏 / 收藏店铺 /
 *       分类 chips / 商品网格 / 店铺公告 / 经营主体公示 / 客服 + 逛货架双按钮；
 *   farmer-story 是**看人场景**：视频 / 认证 / 创收 / 故事 / 支持墙 / 关爱。
 * 所以按设计稿单建一页，farmer-story 底部的「TA 的小店」跳到这里。
 */
const api = require('../../api/mp');
const track = require('../../utils/track');
const money = require('../../utils/money');

const PAGE_SIZE = 20;

Page({
  data: {
    farmerId: '',
    /** 内容归因（S3）：从故事页带进来的来源视频 id，继续透传到商品详情 */
    storyVideoId: '',
    loading: true,
    failed: false,
    /** 聚合信息：店铺名 / 营业状态 / 三栏 KPI / 分类 */
    home: null,
    /** 当前选中的分类（'' = 全部） */
    activeCat: '',
    goods: [],
    goodsLoading: false,
    goodsFailed: false,
    hasMore: true,
    pageNum: 1,
    firstLoading: true,
    following: false,
    followBusy: false,
  },

  onLoad(query) {
    const q = query || {};
    this.setData({ farmerId: String(q.farmerId || '') });
    // 内容归因（S3）：来源视频 id 记在页面上，点商品时继续透传
    if (q.storyVideoId) this.setData({ storyVideoId: String(q.storyVideoId) });
    this.loadHome();
    this.loadGoods(true);
    track.track('page_view', {
      pageName: 'shop_home',
      farmerId: q.farmerId || '',
    }, 'shop-home');
  },

  onUnload() {
    track.flushOnUnload();
  },

  onPullDownRefresh() {
    const self = this;
    Promise.all([this.loadHome(), this.loadGoods(true)])
      .then(function () { wx.stopPullDownRefresh(); })
      .catch(function () { wx.stopPullDownRefresh(); });
    return self;
  },

  onReachBottom() {
    if (!this.data.hasMore || this.data.goodsLoading) return;
    this.loadGoods(false);
  },

  /* ---------------- 数据 ---------------- */

  loadHome() {
    const self = this;
    if (!this.data.farmerId) {
      this.setData({ loading: false, failed: true });
      return Promise.resolve();
    }
    return api.getShopHome({ farmerId: this.data.farmerId })
      .then(function (home) {
        const h = home || {};
        /*
         * 头像只显示名字首字（设计稿 M44：「左侧 44px 圆形头像（首字『李』绿底白字）」）。
         * 原来直接把整个名字塞进圆形里，「李大姐」三字溢出成一坨。
         */
        h.initial = String(h.name || '').charAt(0);
        self.setData({
          loading: false,
          failed: false,
          home: h,
          following: !!h.followed,
        });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  loadGoods(reset) {
    const self = this;
    if (!this.data.farmerId) return Promise.resolve();
    if (!reset && (!this.data.hasMore || this.data.goodsLoading)) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData(reset
      ? { goodsLoading: true, goodsFailed: false, firstLoading: true }
      : { goodsLoading: true });

    const query = {
      farmerId: this.data.farmerId,
      pageNum: pageNum,
      pageSize: PAGE_SIZE,
    };
    // 选了分类才带 categoryKey；「全部」不带
    if (this.data.activeCat) query.categoryKey = this.data.activeCat;

    return api.getGoodsList(query)
      .then(function (page) {
        const list = (page && page.list) || [];
        /*
         * priceText / soldText 前端补（与 components/goods-card 同口径）：
         * 列表接口只下发 price（分）与 soldText，网格这里自己排版。
         */
        const rows = list.map(function (g) {
          return Object.assign({}, g, {
            priceText: money.fen2yuan(g.price),
            soldOut: g.soldOut === undefined ? Number(g.stock) <= 0 : !!g.soldOut,
          });
        });
        self.setData({
          goods: reset ? rows : self.data.goods.concat(rows),
          pageNum: pageNum,
          hasMore: !!(page && page.hasMore),
          goodsLoading: false,
          goodsFailed: false,
          firstLoading: false,
        });
      })
      .catch(function () {
        self.setData({
          goodsLoading: false,
          goodsFailed: true,
          firstLoading: false,
        });
      });
  },

  /* ---------------- 交互 ---------------- */

  /** 分类 chips 切换 */
  onCatTap(e) {
    const key = String((e.currentTarget.dataset || {}).key || '');
    if (key === this.data.activeCat) return;
    this.setData({ activeCat: key, goods: [], hasMore: true, pageNum: 1 });
    this.loadGoods(true);
    track.track('shop_category_switch', {
      farmerId: this.data.farmerId,
      categoryKey: key,
    }, 'shop-home');
  },

  onGoodsTap(e) {
    const id = (e.currentTarget.dataset || {}).id;
    if (!id) return;
    wx.navigateTo({
      url: '/pages/goods-detail/index?goodsId=' + id + '&from=shop_home' +
        (this.data.storyVideoId ? '&storyVideoId=' + this.data.storyVideoId : ''),
    });
  },

  /**
   * 收藏店铺。
   *
   * 口径约束（1105 会议）：全站不做独立的「关注/收藏」接口 —— 收藏就是
   * 「关爱他一下」静默写入的 follows。所以这里复用 api.submitCare()，
   * 不新造一个 setFavorite 接口，避免出现「收藏了但没关注」两套数据。
   */
  onToggleFollow() {
    const self = this;
    if (this.data.followBusy) return;
    if (this.data.following) {
      wx.showToast({ title: '已在「我收藏的店铺」里', icon: 'none' });
      return;
    }
    this.setData({ followBusy: true });
    api.submitCare(this.data.farmerId)
      .then(function (res) {
        /*
         * 注意：重复关爱不会抛错，而是返回 {ok:false, reason:'daily_done'} ——
         * 那是「今天已经关爱过」，follows 关系其实已经建立（careValue 里
         * 重复分支也会 ensureFollow 补齐）。所以这里不看 ok，一律视为已收藏。
         */
        self.setData({ following: true, followBusy: false });
        if (self.data.home) self.setData({ 'home.followed': true });
        const already = !!(res && res.ok === false);
        wx.showToast({
          title: already ? '已收藏过了' : '已收藏，可在「我收藏的店铺」查看',
          icon: 'none',
        });
      })
      .catch(function () {
        self.setData({ followBusy: false });
        wx.showToast({ title: '操作失败，请稍后重试', icon: 'none' });
      });
  },

  /** 看 TA 的故事 → farmer-story */
  onOpenStory() {
    wx.navigateTo({
      url: '/pages/farmer-story/index?farmerId=' + this.data.farmerId,
    });
  },

  /** 逛 TA 的货架：本页已经就是货架，滚到商品区 */
  onBrowseShelf() {
    wx.pageScrollTo({ selector: '.sh-grid', duration: 260, offsetTop: -10 });
  },

  /** 经营主体信息公示 */
  onOpenLicense() {
    const shopId = this.data.home && this.data.home.shopId;
    wx.navigateTo({
      url: '/pages/shop-license/index?shopId=' + (shopId || ''),
    });
  },

  onRetry() {
    this.setData({ failed: false, loading: true });
    this.loadHome();
    this.loadGoods(true);
  },

  onRetryGoods() {
    this.loadGoods(true);
  },

  onLoadMore() {
    this.loadGoods(false);
  },
});

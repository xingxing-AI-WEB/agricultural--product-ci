/**
 * 我的卖货台：先看待办，再看商品和钱款。
 * 短视频由运营端统一上传，商家端只保留卖货、发货、售后、物流和结算能力。
 */

const api = require('../../../api/mp');
const track = require('../../../utils/track');
const money = require('../../../utils/money');

const SCRIPT_TEMPLATES = [
  '自家种的，今天摘、今天发，坏果包赔。数量不多，想吃的可以下单。',
  '今年新摘的果子，大小会有自然差异，现摘现发。收到后有问题可以联系我。',
  '自家制作，配料和制作过程都拍在视频里。收到后请按包装说明保存。',
  '每一件都是手工做的，纹理会有一点不同。喜欢可以直接下单。',
];

Page({
  data: {
    loading: true,
    failed: false,
    ctx: null,
    goods: [],
    todayViewText: '--',
    unreadBadge: '',
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'merchant_workbench' }, 'merchant');
  },

  onShow: function () {
    this.load();
  },

  onPullDownRefresh: function () {
    this.load().then(function () {
      wx.stopPullDownRefresh();
    });
  },

  load: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api.getMerchantContext()
      .then(function (ctx) {
        if (!ctx || !ctx.canSwitch) {
          if (!self._guardRedirected) {
            self._guardRedirected = true;
            wx.showModal({
              title: ctx && ctx.state === 'pending' ? '认证审核中' : '暂时不能进入商家版',
              content: (ctx && ctx.reason) || '请先完成助残农户认证并等待审核通过。',
              showCancel: false,
              success: function () {
                wx.switchTab({ url: '/pages/mine/index' });
              },
            });
          }
          self.setData({ loading: false, failed: false, ctx: ctx || null });
          return null;
        }
        /*
         * 代管人（D1「只能发货」）不能走完整工作台：下面的 getMerchantGoods 会被
         * 服务端授权层直接拒掉（40305），整个 load() 抛错、页面白屏。
         * 这里不是「藏入口」，而是确实没有可给代管人看的内容，直接换成发货专用页。
         */
        if (ctx.delegated) {
          wx.redirectTo({ url: '/pages/merchant/deliver/index' });
          self.setData({ loading: false, failed: false, ctx: ctx });
          return null;
        }
        return api.getMerchantGoods({ pageNum: 1, pageSize: 5 }).then(function (page) {
          return { ctx: ctx, goods: page };
        });
      })
      .then(function (res) {
        if (!res) return;
        const rawCtx = res.ctx || {};
        const goods = ((res.goods && res.goods.list) || []).map(function (item) {
          const stock = Number(item.stock || 0);
          return Object.assign({}, item, {
            priceText: money.fen2yuan(item.priceFen || 0),
            stockText: stock <= 0 ? '卖完了' : ('剩 ' + stock + ' 件'),
            stockTone: stock <= 0 ? 'soldout' : (stock <= 5 ? 'low' : 'normal'),
            stockTag: stock <= 0 ? '卖完了' : (stock <= 5 ? '快卖完了' : ''),
          });
        });
        const unread = Number(rawCtx.unreadMessageCount || 0);
        self.setData({
          loading: false,
          failed: false,
          ctx: Object.assign({}, rawCtx, {
            pendingAmountText: money.fen2compact(rawCtx.settleableAmountFen || 0),
            paidAmountText: money.fen2compact(rawCtx.paidAmountFen || 0),
            reversalAmountText: money.fen2compact(rawCtx.reversalAmountFen || 0),
            stockAlertCount: Number(rawCtx.stockAlertCount || rawCtx.lowStockCount || 0),
          }),
          goods: goods,
          todayViewText: rawCtx.todayViewCount === null || rawCtx.todayViewCount === undefined
            ? '--'
            : String(rawCtx.todayViewCount),
          unreadBadge: unread > 99 ? '99+' : (unread ? String(unread) : ''),
        });
        self.promptSetupOnce(rawCtx);
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  onSearch: function () {
    wx.navigateTo({ url: '/pages/merchant/search/index' });
  },

  onMessages: function () {
    // 商家工作台只进商家消息，避免把买家订单/退款消息混进经营待办
    wx.navigateTo({ url: '/pages/message/index?scope=merchant' });
  },

  /**
   * 店铺设置没确认过时先拦一下再去填商品。
   * 直接放进去的后果是：商家按默认 3 元运费把货上架了，自己都不知道。
   * 这里不硬拦 —— 「先填商品」仍然能进编辑页存草稿，只是上架会被服务端挡回。
   */
  onAddGoods: function () {
    const ctx = this.data.ctx || {};
    if (ctx.shopSetupDone) {
      wx.navigateTo({ url: '/pages/merchant/goods-edit/index' });
      return;
    }
    const fee = ctx.shopSetupFeeText || '平台默认运费';
    const minOrder = ctx.shopSetupMinOrderText ? '、起送 ' + ctx.shopSetupMinOrderText : '';
    wx.showModal({
      title: '先确认店铺设置',
      content: '店铺还在用默认设置（' + fee + minOrder + '）。先把运费和起送价确认一次，再上架才不会按默认价收买家运费。',
      confirmText: '去设置',
      cancelText: '先填商品',
      success: function (res) {
        wx.navigateTo({
          url: res.confirm ? '/pages/merchant/shop/index' : '/pages/merchant/goods-edit/index',
        });
      },
    });
  },

  onShopSetup: function () {
    wx.navigateTo({ url: '/pages/merchant/shop/index' });
  },

  /**
   * 认证刚通过时主动提示一次（同一家店只弹一次；卡片会一直留到设置完成为止）。
   * 不提示的话，商家多半直接上架，运费还是系统默认的那一档。
   */
  promptSetupOnce: function (ctx) {
    if (!ctx || ctx.shopSetupDone) return;
    const key = 'mw_setup_prompt_' + (ctx.shopId || 0);
    try {
      if (wx.getStorageSync(key)) return;
      wx.setStorageSync(key, 1);
    } catch (e) {
      return;
    }
    const self = this;
    const fee = ctx.shopSetupFeeText || '默认运费';
    const minOrder = ctx.shopSetupMinOrderText ? '、起送 ' + ctx.shopSetupMinOrderText : '';
    wx.showModal({
      title: '认证已通过',
      content: '先花一分钟确认店铺设置：现在是' + fee + minOrder + '。改好保存再上架商品，买家看到的价格才准。',
      confirmText: '去设置',
      cancelText: '稍后',
      success: function (res) {
        if (res.confirm) self.onShopSetup();
      },
    });
  },

  onAllGoods: function () {
    wx.navigateTo({ url: '/pages/merchant/goods-list/index' });
  },

  onLowStock: function () {
    /*
     * 只有确实存在库存紧张商品时才带 stock=alert。
     * 库存充足（count=0）时如果还带筛选，商品列表第一屏必然为空，
     * 刷新也不会变，只有切 tab 才「正常」—— 2026-11-16 反馈的正是这个。
     */
    const count = Number((this.data.ctx && this.data.ctx.stockAlertCount) || 0);
    wx.navigateTo({
      url: '/pages/merchant/goods-list/index' + (count > 0 ? '?stock=alert' : ''),
    });
  },

  onPendingShip: function () {
    wx.navigateTo({ url: '/pages/merchant/order-list/index?tab=1' });
  },

  onAllOrders: function () {
    wx.navigateTo({ url: '/pages/merchant/order-list/index?tab=all' });
  },

  onAfterSales: function () {
    wx.navigateTo({ url: '/pages/merchant/order-list/index?tab=5' });
  },

  onLogistics: function () {
    wx.navigateTo({ url: '/pages/merchant/order-list/index?tab=2' });
  },

  onSettlement: function () {
    wx.navigateTo({ url: '/pages/merchant/settlement/index' });
  },

  onReviews: function () {
    wx.navigateTo({ url: '/pages/merchant/reviews/index' });
  },

  onVideos: function () {
    wx.navigateTo({ url: '/pages/merchant/videos/index' });
  },

  onVideoBoost: function () {
    wx.navigateTo({ url: '/pages/exposure-buy/index' });
  },

  onShop: function () {
    wx.navigateTo({ url: '/pages/merchant/shop/index' });
  },

  /** 家人代管（plans/009）：生成邀请码、看/移除代管人 */
  onDelegate: function () {
    wx.navigateTo({ url: '/pages/merchant/delegate/index' });
  },

  onEditGoods: function (e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/merchant/goods-edit/index?id=' + id });
  },

  onBackUser: function () {
    wx.switchTab({ url: '/pages/mine/index' });
  },

  onGuide: function () {
    wx.showModal({
      title: '上架只要三步',
      content: '①拍一张清楚的照片；②写上价格和库存；③点发布商品。不会写介绍，可以先用模板。',
      showCancel: false,
      confirmText: '知道了',
    });
  },

  onCopyScript: function () {
    const self = this;
    wx.showActionSheet({
      itemList: ['蔬菜水果', '加工食品', '手工艺品', '通用介绍'],
      success: function (result) {
        const text = SCRIPT_TEMPLATES[result.tapIndex] || SCRIPT_TEMPLATES[0];
        wx.setClipboardData({
          data: text,
          success: function () {
            wx.showToast({ title: '话术已复制', icon: 'success' });
            setTimeout(function () {
              self.onAddGoods();
            }, 450);
          },
        });
      },
    });
  },

  onRetry: function () {
    this.load();
  },

  onShareAppMessage: function () {
    const ctx = this.data.ctx || {};
    return {
      title: (ctx.shopName || ctx.name || '我的小店') + '，看看今天有什么',
      path: '/pages/goods-list/index?farmerId=' + encodeURIComponent(ctx.farmerId || ''),
    };
  },
});

/**
 * 首页
 * 目标：3 秒内传达「助残公益 + 农货直供」心智，并引导进入商品流。
 * 各模块独立请求、独立降级：单模块失败不白屏。
 */

const api = require('../../api/mp');
const cart = require('../../store/cart');
const userStore = require('../../store/user');
const track = require('../../utils/track');
const money = require('../../utils/money');
const config = require('../../config/index');
const location = require('../../utils/location');

const PAGE_SIZE = 6;

Page({
  data: {
    // Banner
    banners: [],
    bannerIndex: 0,
    bannerAutoplay: false,
    // 金刚区
    navs: [],
    // 平台数据
    stat: null,
    statFailed: false,
    incomeWan: '-',
    // 助残专区
    charity: null,
    // 推荐商品
    goods: [],
    pageNum: 1,
    hasMore: true,
    listLoading: false,
    listFailed: false,
    firstLoading: true,
    // 消息未读
    unread: 0,

    // v0.4 社区电商：周边好店
    nearbyShops: [],
    nearbyTiers: { near: 0, mid: 0 },
    nearbyHint: '优先展示 1km / 1-2km 内门店',
    nearbyLoading: false,
    locText: '定位中…',
    locDenied: false,
  },

  onLoad: function () {
    this.loadBanner();
    this.loadNav();
    this.loadStat();
    this.loadCharity();
    // 先用降级值渲染骨架，拿到真坐标后自动重刷附近门店
    // （current 内部有内存缓存，不会重复发起定位）
    this.applyLocation(location.current({ silent: true }));
    this.loadNearby();
    location.current({
      silent: true,
      done: function (loc) {
        // 注意：回调里用 this（下面 .bind(this) 绑定到页面实例），
        // 本方法内没有 const self = this，写 self 会抛 undefined
        this.applyLocation(loc);
        this.loadNearby({ force: true });
        api.reportLocation(location.toParams(loc)).catch(function () {});
      }.bind(this),
    });
    this.loadGoods(true);
    track.track('home_view', {}, 'home');
  },

  onShow: function () {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 0 });
    }
    this.setData({ bannerAutoplay: true, unread: userStore.getUnread() });
    this.refreshUnread();
  },

  onHide: function () {
    // 切后台停止轮播，避免耗电
    this.setData({ bannerAutoplay: false });
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    const self = this;
    this.loadStat();
    this.loadBanner();
    // 下拉刷新同时重取定位：用户可能换了地方
    location.clearCache();
    location.current({
      force: true,
      silent: true,
      done: function (loc) {
        self.applyLocation(loc);
        self.loadNearby({ force: true });
      },
    });
    this.loadGoods(true).then(function () {
      wx.stopPullDownRefresh();
    });
  },

  onReachBottom: function () {
    if (!this.data.hasMore || this.data.listLoading) return;
    this.loadGoods(false);
  },

  /* ---------------- v0.4 社区电商：周边好店 ---------------- */

  /**
   * 定位状态落数据
   * 首页是「第一次要定位」的地方，所以这里不做静默失败提示，
   * 只在明确被拒时展示「去设置」入口（拒一次不再弹框）。
   */
  applyLocation: function (loc) {
    this.location = loc;
    const st = location.statusText(loc);
    this.setData({ locText: st.text, locDenied: st.denied });
  },

  /** 拉取周边门店（失败不阻塞首页其他模块） */
  loadNearby: function (opts) {
    const self = this;
    // 定位回调里的二次刷新要允许打断进行中的首次请求
    const force = !!(opts && opts.force);
    if (this.data.nearbyLoading && !force) return Promise.resolve();
    this.setData({ nearbyLoading: true });

    // 定位是异步的：没拿到坐标时直接不带lng/lat，服务端回落默认城市
    const params = Object.assign({}, location.toParams(this.location), {
      radius: config.LBS_RADIUS_M,
      limit: 8,
    });

    return api
      .getNearbyShops(params)
      .then(function (res) {
        const data = res || {};
        const list = data.list || [];
        const t = data.tiers || {};
        // 定位是兜底结果时，提示语换成「按默认城市」，别让用户以为拿到了真位置
        const fallback = !!(data.location && data.location.fallback);
        self.setData({
          nearbyShops: list,
          nearbyTiers: {
            near: (t.near && t.near.count) || 0,
            mid: (t.mid && t.mid.count) || 0,
          },
          nearbyHint: fallback ? '未获取到你的位置，按默认城市推荐' : '优先展示 1km / 1-2km 内门店',
          nearbyLoading: false,
        });
      })
      .catch(function () {
        // 首页其余模块照常展示，附近模块单独降级为空态
        self.setData({ nearbyShops: [], nearbyLoading: false });
      });
  },

  onShopTap: function (e) {
    const d = e.detail;
    track.track('shop_click', { shopId: d.shopId, from: d.from }, 'home');
    wx.navigateTo({ url: '/pages/shop-detail/index?shopId=' + d.shopId });
  },

  onGoShopList: function () {
    wx.navigateTo({ url: '/pages/shop-list/index' });
  },

  /**
   * 首页定位条可点：默认城市 ≠ 你的真实位置
   * 与门店列表页同款两个修正入口：重新定位 / 地图选点
   */
  onLocTap: function () {
    const self = this;
    const items = ['重新定位', '在地图上选择位置'];
    if (this.data.locDenied) items.push('去设置开启定位');
    wx.showActionSheet({
      itemList: items,
      success: function (res) {
        const choice = items[res.tapIndex];
        if (choice === '重新定位') {
          location.clearCache();
          location.current({
            force: true,
            silent: true,
            done: function (loc) {
              self.applyLocation(loc);
              self.loadNearby({ force: true });
              api.reportLocation(location.toParams(loc)).catch(function () {});
            },
          });
        } else if (choice === '在地图上选择位置') {
          location.chooseOnMap({
            done: function (loc) {
              if (loc.source !== 'manual') return; // 用户取消，保持原状
              self.applyLocation(loc);
              self.loadNearby({ force: true });
            },
          });
        } else {
          self.onOpenSetting();
        }
      },
    });
  },

  onOpenSetting: function () {
    location.openSetting(function () {
      location.clearCache();
      wx.showToast({ title: '开启定位后下拉刷新即可看到身边门店', icon: 'none' });
    });
  },

  refreshUnread: function () {
    const self = this;
    const app = getApp();
    if (app && app.refreshUnread) {
      app.refreshUnread().then(function (n) {
        self.setData({ unread: n || 0 });
      });
    }
  },

  /* ---------------- 数据加载 ---------------- */

  loadBanner: function () {
    const self = this;
    return api
      .getHomeBanner()
      .then(function (list) {
        self.setData({ banners: list || [], bannerIndex: 0 });
      })
      .catch(function () {});
  },

  loadNav: function () {
    const self = this;
    return api
      .getHomeNav()
      .then(function (list) {
        // 接口失败时回退到本地分类配置，保证金刚区可用
        self.setData({ navs: list || [] });
      })
      .catch(function () {});
  },

  loadStat: function () {
    const self = this;
    return api
      .getPlatformStat()
      .then(function (stat) {
        self.setData({
          stat: stat,
          statFailed: false,
          incomeWan: money.fen2wan(stat.incomeTotal),
        });
      })
      .catch(function () {
        // 该模块显示 "-"，不阻塞整页
        self.setData({ stat: null, statFailed: true, incomeWan: '-' });
      });
  },

  loadCharity: function () {
    const self = this;
    return api
      .getCharityZone()
      .then(function (zone) {
        self.setData({ charity: zone });
      })
      .catch(function () {});
  },

  loadGoods: function (reset) {
    const self = this;
    if (this.data.listLoading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ listLoading: true, listFailed: false });

    return api
      .getRecommend({ pageNum: pageNum, pageSize: PAGE_SIZE })
      .then(function (page) {
        self.setData({
          goods: reset ? page.list : self.data.goods.concat(page.list),
          pageNum: pageNum,
          hasMore: page.hasMore,
          listLoading: false,
          listFailed: false,
          firstLoading: false,
        });
      })
      .catch(function () {
        self.setData({ listLoading: false, listFailed: true, firstLoading: false });
      });
  },

  onRetryGoods: function () {
    this.loadGoods(true);
  },

  /* ---------------- 交互 ---------------- */

  onBannerChange: function (e) {
    this.setData({ bannerIndex: e.detail.current });
  },

  /** Banner 图加载失败兜底：标记 broken，渲染层换品牌渐变块，轮播结构不塌 */
  onBannerImgError: function (e) {
    const index = Number(e.currentTarget.dataset.index);
    if (!(index >= 0 && index < this.data.banners.length)) return;
    const key = 'banners[' + index + '].broken';
    this.setData({ [key]: true });
  },

  onBannerTap: function (e) {
    const index = e.currentTarget.dataset.index;
    const b = this.data.banners[index];
    if (!b) return;
    track.track('banner_click', { bannerId: b.id, index: index }, 'home');
    if (b.linkType === 'category' && b.linkValue) {
      this.goCategory(b.linkValue);
    } else if (b.linkType === 'goods' && b.linkValue) {
      wx.navigateTo({ url: '/pages/goods-detail/index?goodsId=' + b.linkValue + '&from=banner' });
    } else if (b.linkType === 'content') {
      wx.navigateTo({ url: '/pages/farmer-list/index' });
    } else if (b.linkType === 'link' && b.linkValue) {
      wx.showToast({ title: '外链跳转建设中', icon: 'none' });
    }
  },

  onNavTap: function (e) {
    const item = e.currentTarget.dataset.item;
    track.track('nav_cell_click', { categoryKey: item.categoryKey }, 'home');
    if (!item.categoryKey) {
      wx.navigateTo({ url: '/pages/goods-list/index' });
      return;
    }
    this.goCategory(item.categoryKey);
  },

  /** switchTab 不支持带参，用 globalData 传递后由分类页 onShow 消费 */
  goCategory: function (categoryKey) {
    const app = getApp();
    if (app) app.globalData.pendingCategory = categoryKey;
    wx.switchTab({ url: '/pages/category/index' });
  },

  onCharityTap: function () {
    track.track('charity_zone_click', { from: 'home' }, 'home');
    wx.navigateTo({ url: '/pages/farmer-list/index' });
  },

  onSearchTap: function () {
    wx.navigateTo({ url: '/pages/search/index' });
  },

  onBellTap: function () {
    wx.navigateTo({ url: '/pages/message/index' });
  },

  onGoodsTap: function (e) {
    const d = e.detail;
    track.track('goods_card_click', { goodsId: d.goodsId, from: d.from }, 'home');
    wx.navigateTo({ url: '/pages/goods-detail/index?goodsId=' + d.goodsId + '&from=home_rec' });
  },

  onGoodsAdd: function (e) {
    const g = e.detail.goods;
    if (!g || !g.defaultSku) {
      wx.showToast({ title: '该商品暂不支持快捷加购', icon: 'none' });
      return;
    }
    const sku = g.defaultSku;
    cart.add(
      {
        goodsId: g.goodsId,
        skuId: sku.skuId,
        spec: sku.spec,
        price: sku.price,
        stock: sku.stock,
        name: g.name,
        image: g.mainImage,
        farmerName: g.farmerName,
        tag: g.tag,
        shopId: g.shopId || 0,
        fulfillTypes: g.fulfillTypes || [],
      },
      1
    );
    track.track('goods_quick_add', { goodsId: g.goodsId }, 'home');
    wx.showToast({ title: '已加入购物车', icon: 'none' });
  },

  onGoAll: function () {
    wx.navigateTo({ url: '/pages/goods-list/index' });
  },

  /** 分享：仅微信原生分享（Q6） */
  onShareAppMessage: function () {
    return {
      title: '乡助优选 · 助残增收 农货直供',
      path: '/pages/home/index',
    };
  },
});

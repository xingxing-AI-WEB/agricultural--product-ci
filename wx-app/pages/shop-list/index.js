/**
 * 门店列表（M2 · LBS）
 *
 * 入口：首页「周边好店」全部 / 分类页 / 门店列表入口
 * 能力：
 *   - 距离分层筛选（1km内 / 1-2km / 全部）
 *   - 门店类型筛选
 *   - 关键字搜索（复用 nav-bar 的 search 模式不合适，这里用独立搜索条）
 *   - 定位授权被拒时降级提示 + 「去设置」入口（只弹一次，不反复打扰）
 */

const api = require('../../api/mp');
const config = require('../../config/index');
const location = require('../../utils/location');
const track = require('../../utils/track');

Page({
  data: {
    title: '周边门店',
    /** 定位状态：wx 实时 / cache 缓存 / manual 地图选点 / fallback 降级 */
    locSource: 'pending',
    locText: '',
    locDenied: false,

    /** 下单选店模式：从 order-confirm 进入，点击门店即选中返回 */
    selectMode: false,

    /** 分层筛选 */
    tiers: [],
    tier: '',
    /** 类型筛选 */
    types: [
      { shopType: '', name: '全部' },
      { shopType: 1, name: '水果店' },
      { shopType: 2, name: '便利店' },
      { shopType: 3, name: '农场直供' },
      { shopType: 4, name: '自提点' },
    ],
    shopType: '',

    keyword: '',
    radiusM: config.LBS_RADIUS_M,

    shops: [],
    loading: false,
    failed: false,
    firstLoading: true,
    total: 0,
  },

  onLoad: function (query) {
    const q = query || {};
    this.location = null;
    this.setData({ selectMode: q.select === '1' });

    // 定位是异步的：先用降级值把骨架渲染出来，拿到真坐标后自动重刷
    const initial = location.current({
      silent: true,
      done: function (loc) {
        this.applyLocation(loc);
        this.loadList();
        // 拿到真实坐标后上报一次（本期服务端只落埋点）
        api.reportLocation(location.toParams(loc)).catch(function () {});
      }.bind(this),
    });
    this.applyLocation(initial);
    this.loadList();

    track.track('page_view', { pageName: 'shop_list' }, 'shop-list');
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    const self = this;
    location.clearCache();
    location.current({
      force: true,
      silent: true,
      done: function (loc) {
        self.applyLocation(loc);
        self.loadList().then(function () {
          wx.stopPullDownRefresh();
        });
      },
    });
  },

  /** 把定位结果映射成页面状态 */
  applyLocation: function (loc) {
    this.location = loc;
    const st = location.statusText(loc);
    const tiers = [
      { key: '', name: '全部', count: 0 },
      { key: '0', name: config.LBS_NEAR_M / 1000 + 'km内', count: 0 },
      { key: '1', name: '1-2km', count: 0 },
    ];
    this.setData({
      locSource: loc.source,
      locText: st.text,
      locDenied: st.denied,
      tiers: tiers,
    });
  },

  loadList: function () {
    const self = this;
    if (this.data.loading) return Promise.resolve();
    this.setData({ loading: true, failed: false });

    const params = Object.assign({}, location.toParams(this.location), {
      tier: this.data.tier,
      shopType: this.data.shopType,
      keyword: this.data.keyword,
      radius: this.data.radiusM,
      limit: config.SHOP_LIST_LIMIT,
    });

    return api
      .getShopList(params)
      .then(function (res) {
        const data = res || {};
        const list = data.list || [];
        const t = data.tiers || {};
        // 分层计数用后端返回值回填（列表是筛选后的，不能用它算 count）
        const tiers = self.data.tiers.map(function (x, i) {
          if (i === 0) return Object.assign({}, x, { count: data.total || 0 });
          if (i === 1) return Object.assign({}, x, { count: t.near || 0 });
          return Object.assign({}, x, { count: t.mid || 0 });
        });
        self.setData({
          shops: list,
          tiers: tiers,
          total: data.total || 0,
          loading: false,
          failed: false,
          firstLoading: false,
        });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true, firstLoading: false });
      });
  },

  onTierTap: function (e) {
    const key = e.currentTarget.dataset.key;
    if (key === this.data.tier) return;
    this.setData({ tier: key, shops: [], firstLoading: true });
    this.loadList();
  },

  onTypeTap: function (e) {
    const t = e.currentTarget.dataset.type;
    const v = t === '' || t === '0' ? '' : Number(t);
    if (v === this.data.shopType) return;
    this.setData({ shopType: v, shops: [], firstLoading: true });
    this.loadList();
  },

  onSearchInput: function (e) {
    this.setData({ keyword: e.detail.value });
  },

  onSearchConfirm: function () {
    this.setData({ shops: [], firstLoading: true });
    this.loadList();
  },

  onClearSearch: function () {
    this.setData({ keyword: '', shops: [], firstLoading: true });
    this.loadList();
  },

  onShopTap: function (e) {
    const d = e.detail;
    // 下单选店模式：点击即选中返回给确认订单页，不进详情
    if (this.data.selectMode) {
      const opener = this.getOpenerEventChannel && this.getOpenerEventChannel();
      if (opener && opener.emit) opener.emit('selectShop', { shopId: d.shopId });
      wx.navigateBack();
      return;
    }
    track.track('shop_click', { shopId: d.shopId, from: d.from }, 'shop-list');
    wx.navigateTo({ url: '/pages/shop-detail/index?shopId=' + d.shopId });
  },

  /**
   * 顶栏定位入口：默认城市 ≠ 你的真实位置，这里提供两种修正方式
   *   ① 重新定位（授权后走真实坐标）
   *   ② 地图选点（拒绝授权也能用，选点结果 30 分钟内全局复用）
   */
  onLocTap: function () {
    const self = this;
    const items = ['重新定位', '在地图上选择位置'];
    // 明确被拒时把「去设置」并入同一个入口，替代单独的「去设置」链接
    if (this.data.locDenied) items.push('去设置开启定位');
    wx.showActionSheet({
      itemList: items,
      success: function (res) {
        const choice = items[res.tapIndex];
        if (choice === '重新定位') {
          self.relocate();
        } else if (choice === '在地图上选择位置') {
          location.chooseOnMap({
            done: function (loc) {
              if (loc.source !== 'manual') return; // 用户取消，保持原状
              self.applyLocation(loc);
              self.loadList();
            },
          });
        } else {
          self.onOpenSetting();
        }
      },
    });
  },

  /** 强制重新定位并刷新列表 */
  relocate: function () {
    const self = this;
    location.clearCache();
    location.current({
      force: true,
      silent: true,
      done: function (loc) {
        self.applyLocation(loc);
        self.loadList();
        api.reportLocation(location.toParams(loc)).catch(function () {});
      },
    });
  },

  /** 定位被拒：引导去设置页，而不是反复弹授权框 */
  onOpenSetting: function () {
    location.openSetting(function () {
      location.clearCache();
      wx.showToast({ title: '已打开设置，开启定位后下拉刷新即可', icon: 'none' });
    });
  },

  onRetry: function () {
    this.loadList();
  },

  onRadiusTap: function (e) {
    const r = Number(e.currentTarget.dataset.r);
    if (r === this.data.radiusM) return;
    this.setData({ radiusM: r, shops: [], firstLoading: true });
    this.loadList();
  },

  onShareAppMessage: function () {
    return { title: '乡助优选 · 身边的好店', path: '/pages/shop-list/index' };
  },
});
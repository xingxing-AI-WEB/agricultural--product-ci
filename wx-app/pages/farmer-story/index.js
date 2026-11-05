/**
 * 农户故事（运营后台录入 + 先审后发，Q11）
 * 合规：前端不展示任何证件号；故事需取得农户本人书面授权后方可发布
 *
 * v1 播放体验优化（2026-11-02）新增「谁关爱了 Ta」：
 * 头像附近展示最近关爱者的头像叠放 + 人数，点击展开完整列表。
 * 与首页故事流共用 utils/carers 的展示口径，两处不会各长一个样。
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const cart = require('../../store/cart');
const money = require('../../utils/money');
const track = require('../../utils/track');
const carersUtil = require('../../utils/carers');

Page({
  data: {
    farmerId: '',
    farmer: null,
    incomeText: '0',
    heroImage: '',
    goods: [],
    loading: true,
    failed: false,
    /* ---------- 谁关爱了 Ta ---------- */
    careTotal: 0,
    carers: [],
    carersHidden: false,
    careNote: '',
    carersSheet: false,
    carersAll: [],
    carersAllTotal: 0,
  },

  onLoad: function (query) {
    this.setData({ farmerId: (query && query.farmerId) || '' });
    this.loadFarmer();
    this.loadCarers();
    track.track('page_view', { pageName: 'farmer_story' }, 'farmer-story');
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  loadFarmer: function () {
    const self = this;
    return api
      .getFarmerDetail({ farmerId: this.data.farmerId })
      .then(function (f) {
        self.setData({
          farmer: f,
          // 接口下发的是残疾类型「级别词」本身（肢体/听力/言语/视力），
          // 直接当标签显示只剩「肢体」两个字，看不出是残疾类别；
          // 与「助残专区」筛选器同口径，补上「残疾」。
          disabilityText: f.disabilityType
            ? (f.disabilityType.indexOf('残疾') >= 0 ? f.disabilityType : f.disabilityType + '残疾')
            : '',
          // 元 + 千分位。原来走 fen2wan 是「平台大盘」口径，落到单个农户头上
          // 就是截图里那个「¥0万」—— 一分都没显示出来的零，最伤信任。
          incomeText: money.groupInt(money.fen2yuan(f.incomeTotal, 0)),
          loading: false,
          failed: false,
        });
        // 按 farmerId 取她家的货（后端支持 farmerId 过滤）；别用 farmerName 比对，同名会串
        return api.getGoodsList({ farmerId: f.farmerId, pageNum: 1, pageSize: 50 });
      })
      .then(function (page) {
        if (!page) return;
        const list = page.list || [];
        // 头图用她家在售农货的第一张主图：农户详情接口出于合规不返回生活照，
        // 有真实产地图就当拍立得，没有就留纸质占位，不拿网图冒充。
        self.setData({ goods: list, heroImage: (list[0] && list[0].mainImage) || '' });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  /**
   * 关爱者头像列表。
   * 单独一个请求、单独失败：关爱数据拉不到不能把整页拖成「加载失败」——
   * 用户是来看故事和买菜的，社交数据是附加信息。
   */
  loadCarers: function () {
    const self = this;
    const farmerId = this.data.farmerId;
    if (!farmerId) return;
    api.getCareCarers(farmerId, 5).then(function (res) {
      const list = ((res && res.list) || []).map(carersUtil.decorate);
      self.setData({
        careTotal: (res && res.total) || 0,
        carers: list,
        carersHidden: !!(res && res.hidden),
        // 口径与 utils/carers.js note() 一致：用「Ta」不用「他」—— 农户有男有女，
        // 这一行会出现在王阿姨的页面上。
        careNote: list.length
          ? '等 ' + ((res && res.total) || 0) + ' 人关爱了 Ta'
          : '已有 ' + ((res && res.total) || 0) + ' 人关爱 Ta',
      });
    }).catch(function () {});
  },

  onOpenCarers: function () {
    const self = this;
    if (!this.data.careTotal) return;
    this.setData({
      carersSheet: true,
      carersAll: this.data.carers,
      carersAllTotal: this.data.careTotal,
    });
    api.getCareCarers(this.data.farmerId, 30).then(function (res) {
      self.setData({
        carersAll: ((res && res.list) || []).map(carersUtil.decorate),
        carersAllTotal: (res && res.total) || self.data.careTotal,
      });
    }).catch(function () {});
  },

  onCloseCarers: function () {
    this.setData({ carersSheet: false });
  },

  onNoop: function () {},

  onRetry: function () {
    this.loadFarmer();
    this.loadCarers();
  },

  onGoodsTap: function (e) {
    const d = e.detail;
    if (!d || !d.goodsId) return;
    wx.navigateTo({ url: '/pages/goods-detail/index?goodsId=' + d.goodsId + '&from=farmer_story' });
  },

  /** 定向支持（二期）：带 farmerId 进捐赠页，捐赠挂到该农户名下（未登录会被 auth 拦截） */
  onSupportTap: function () {
    if (!auth.isLogin()) {
      wx.showToast({ title: '请先登录后再支持', icon: 'none' });
      return;
    }
    wx.navigateTo({ url: '/pages/love-donate/index?farmerId=' + this.data.farmerId });
  },

  /** 农货卡片的「+」：加入购物车（与分类 / 搜索页同一套落库字段） */
  onGoodsAdd: function (e) {
    const g = e.detail && e.detail.goods;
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
    track.track('goods_quick_add', { goodsId: g.goodsId, from: 'farmer_story' }, 'farmer-story');
    wx.showToast({ title: '已加入购物车', icon: 'none' });
  },

  onShareAppMessage: function () {
    return {
      title: this.data.farmer ? this.data.farmer.name + ' · 助残农户故事' : '乡善集',
      path: '/pages/farmer-story/index?farmerId=' + this.data.farmerId,
      imageUrl: this.data.heroImage || '',
    };
  },
});

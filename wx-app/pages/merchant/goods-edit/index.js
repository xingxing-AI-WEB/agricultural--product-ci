/**
 * 商家版 · 新增/编辑商品
 * 只保留最常用字段：名称、分类、商品性质、价格、库存、主图、描述、加工食品资质。
 * 多规格沿用商品原 specs（编辑时不丢），但本页统一改价/库存。
 */

const api = require('../../../api/mp');
const track = require('../../../utils/track');

const CATEGORY_TREE = {
  primary: [
    { key: 'veg', name: '时令蔬菜' }, { key: 'fruit', name: '新鲜水果' },
    { key: 'grain', name: '粮油作物' }, { key: 'egg', name: '散养禽蛋' },
    { key: 'wild_fresh', name: '山野鲜货' },
  ],
  processed_food: [
    { key: 'grain_processed', name: '米面粮油制品' }, { key: 'dry', name: '腌制与干货' },
    { key: 'honey', name: '蜂蜜及蜂产品' }, { key: 'cooked', name: '熟食与烘焙' },
    { key: 'sauce', name: '调味酱料' }, { key: 'beverage', name: '饮品' },
  ],
  craft: [
    { key: 'hand', name: '手工编织' }, { key: 'textile_craft', name: '布艺' },
    { key: 'wood_craft', name: '木作' }, { key: 'craft_accessory', name: '饰品' },
    { key: 'other_craft', name: '其他手作' },
  ],
};

const GOODS_TYPES = [
  { key: 1, name: '生鲜 / 初级农产品' },
  { key: 2, name: '加工食品（需资质）' },
  { key: 3, name: '工艺品 / 手工作品' },
];

const LICENSE_TYPES = [
  { key: 'food_production', name: '食品生产许可证' },
  { key: 'food_workshop', name: '食品小作坊登记证' },
  { key: 'food_business', name: '食品经营许可证' },
];

Page({
  data: {
    id: 0,
    resubmit: false,
    status: 0,
    statusText: '',
    offlineReason: '',
    offlineSuggestion: '',
    offlineByName: '',
    offlineTime: '',
    reviewStatus: '',
    loading: false,
    saving: false,
    categories: CATEGORY_TREE.primary,
    goodsTypes: GOODS_TYPES,
    licenseTypes: LICENSE_TYPES,
    categoryIndex: 0,
    goodsTypeIndex: 0,
    licenseTypeIndex: 0,
    name: '',
    price: '',
    stock: '',
    description: '',
    image: '',
    licenseUrl: '',
    licenseIssuer: '',
    specs: ['默认'],
    uploading: '',
    farmerId: 0,
    qualificationRequired: false,
    qualificationReusable: false,
    qualificationLoading: false,
    farmerQualificationId: 0,
    qualificationValidTo: '',
  },

  onLoad: function (options) {
    const id = Number(options && options.id) || 0;
    let initialDesc = '';
    try {
      initialDesc = options && options.desc ? decodeURIComponent(options.desc) : '';
    } catch (e) {
      initialDesc = '';
    }
    this.setData({
      id: id,
      description: initialDesc,
      resubmit: !!(options && String(options.resubmit) === '1'),
    });
    track.track('page_view', { pageName: 'merchant_goods_edit', goodsId: id }, 'merchant');
    this.loadOptions();
    if (id) this.load(id);
  },

  loadOptions: function () {
    const self = this;
    Promise.all([api.getMerchantGoodsOptions(), api.getMerchantShop()])
      .then(function (rows) {
        const options = rows[0] || {};
        const shop = rows[1] || {};
        self.setData({
          farmerId: Number(shop.farmerId || 0),
          goodsTypes: options.goodsTypes || GOODS_TYPES,
          licenseTypes: options.licenseTypes || LICENSE_TYPES,
        });
        self.refreshQualification();
      })
      .catch(function () {});
  },

  load: function (id) {
    const self = this;
    this.setData({ loading: true });
    api
      .getMerchantGoodsDetail(id)
      .then(function (g) {
        const natureCode = Number(g.goodsType || 1) === 2 ? 'processed_food'
          : Number(g.goodsType || 1) === 3 ? 'craft' : 'primary';
        const categories = CATEGORY_TREE[natureCode];
        const catIndex = Math.max(0, categories.findIndex(function (c) { return c.key === g.categoryKey; }));
        const typeIndex = Math.max(0, GOODS_TYPES.findIndex(function (t) { return t.key === Number(g.goodsType || 1); }));
        const licIndex = Math.max(0, LICENSE_TYPES.findIndex(function (t) { return t.key === g.licenseType; }));
        self.setData({
          loading: false,
          categories: categories,
          name: g.name || '',
          categoryIndex: catIndex,
          goodsTypeIndex: typeIndex,
          licenseTypeIndex: licIndex,
          price: (Number(g.priceFen || 0) / 100).toFixed(2),
          stock: String(g.stock || 0),
          description: g.description || '',
          status: Number(g.status || 0),
          statusText: g.statusText || '',
          offlineReason: g.offlineReason || '',
          offlineSuggestion: g.offlineSuggestion || '',
          offlineByName: g.offlineByName || '',
          offlineTime: g.offlineTime || '',
          reviewStatus: g.reviewStatus || '',
          image: g.mainImage || '',
          licenseUrl: g.licenseUrl || '',
          licenseIssuer: g.licenseIssuer || '',
          specs: g.specs && g.specs.length ? g.specs : ['默认'],
        });
        return g;
      })
      .catch(function () {
        self.setData({ loading: false });
      });
  },

  onName: function (e) { this.setData({ name: e.detail.value }); },
  onPrice: function (e) { this.setData({ price: e.detail.value }); },
  onStock: function (e) { this.setData({ stock: e.detail.value }); },
  onDesc: function (e) { this.setData({ description: e.detail.value }); },
  onIssuer: function (e) { this.setData({ licenseIssuer: e.detail.value }); },
  onQualificationValidTo: function (e) { this.setData({ qualificationValidTo: e.detail.value }); },
  onCategory: function (e) {
    this.setData({ categoryIndex: Number(e.detail.value) });
    this.refreshQualification();
  },
  onGoodsType: function (e) {
    const goodsTypeIndex = Number(e.detail.value);
    const type = this.data.goodsTypes[goodsTypeIndex];
    const natureCode = Number(type && type.key) === 2 ? 'processed_food'
      : Number(type && type.key) === 3 ? 'craft' : 'primary';
    this.setData({ goodsTypeIndex: goodsTypeIndex, categoryIndex: 0, categories: CATEGORY_TREE[natureCode] });
    this.refreshQualification();
  },
  onLicenseType: function (e) { this.setData({ licenseTypeIndex: Number(e.detail.value) }); },

  refreshQualification: function () {
    const d = this.data;
    const type = d.goodsTypes[d.goodsTypeIndex];
    const category = d.categories[d.categoryIndex];
    if (!type || Number(type.key) !== 2 || !category || !d.farmerId) {
      this.setData({ qualificationRequired: false, qualificationReusable: false, qualificationLoading: false });
      return;
    }
    const self = this;
    this.setData({ qualificationLoading: true });
    api.getMerchantQualificationContext({
      farmerId: d.farmerId,
      goodsType: 2,
      categoryKey: category.key,
    }).then(function (ctx) {
      self.setData({
        qualificationLoading: false,
        qualificationRequired: !!ctx.required,
        qualificationReusable: !!ctx.reusable,
        farmerQualificationId: ctx.farmerQualificationId || 0,
        qualificationValidTo: ctx.validTo || '',
      });
    }).catch(function () {
      self.setData({ qualificationLoading: false, qualificationRequired: true, qualificationReusable: false });
    });
  },

  /** 选图 → 压缩 → base64 → 上传，返回永久 URL */
  onPickImage: function (e) {
    const field = e.currentTarget.dataset.field || 'image';
    const self = this;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: function (res) {
        const file = (res.tempFiles || [])[0];
        if (!file) return;
        self.setData({ uploading: field });
        wx.compressImage({
          src: file.tempFilePath,
          quality: 70,
          success: function (c) {
            const fs = wx.getFileSystemManager();
            fs.readFile({
              filePath: c.tempFilePath,
              encoding: 'base64',
              success: function (r) {
                const ext = (String(c.tempFilePath).split('.').pop() || 'jpg').toLowerCase();
                api
                  .uploadImage({ scene: 'goods', data: r.data, ext: ext })
                  .then(function (up) {
                    self.setData({ [field]: (up && up.url) || '', uploading: '' });
                    wx.showToast({ title: '图片已上传', icon: 'none' });
                  })
                  .catch(function () { self.setData({ uploading: '' }); });
              },
              fail: function () { self.setData({ uploading: '' }); },
            });
          },
          fail: function () { self.setData({ uploading: '' }); },
        });
      },
    });
  },

  onSave: function () {
    const d = this.data;
    if (d.saving) return;
    if (!d.name.trim()) return wx.showToast({ title: '请填写商品名称', icon: 'none' });
    const priceFen = Math.round(Number(d.price || 0) * 100);
    if (!(priceFen > 0)) return wx.showToast({ title: '请填写商品价格', icon: 'none' });
    const goodsType = d.goodsTypes[d.goodsTypeIndex].key;
    if (goodsType === 2 && !d.qualificationReusable && !d.licenseUrl) {
      return wx.showToast({ title: '该农户没有可复用资质，请上传食品加工资质', icon: 'none' });
    }

    const payload = {
      id: d.id,
      name: d.name.trim(),
      categoryKey: d.categories[d.categoryIndex].key,
      priceFen: priceFen,
      stock: Math.max(0, Math.round(Number(d.stock || 0))),
      goodsType: goodsType,
      licenseType: goodsType === 2 ? d.licenseTypes[d.licenseTypeIndex].key : '',
      licenseUrl: goodsType === 2 ? d.licenseUrl : '',
      licenseIssuer: goodsType === 2 ? d.licenseIssuer.trim() : '',
      farmerQualificationId: goodsType === 2 && d.qualificationReusable ? d.farmerQualificationId : undefined,
      qualificationValidTo: goodsType === 2 && !d.qualificationReusable ? d.qualificationValidTo : '',
      image: d.image,
      images: d.image ? [d.image] : [],
      description: d.description.trim(),
      specs: d.specs && d.specs.length ? d.specs : ['默认'],
    };
    const self = this;
    this.setData({ saving: true });
    api
      .saveMerchantGoods(payload)
      .then(function () {
        wx.showToast({ title: d.id ? '已保存' : '已新增，默认下架', icon: 'none' });
        setTimeout(function () {
          wx.navigateBack({ delta: 1 });
        }, 700);
      })
      .catch(function () {})
      .then(function () {
        self.setData({ saving: false });
      });
  },
});

const api = require('../../../api/mp');
const util = require('../../../utils/util');
const money = require('../../../utils/money');

/** 元字符串 → 分；非法输入返回 NaN，交给保存前校验 */
function yuanToFen(text) {
  const raw = String(text === undefined || text === null ? '' : text).trim();
  if (!raw) return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return NaN;
  return Math.round(Number(raw) * 100);
}

Page({
  data: {
    loading: true,
    saving: false,
    failed: false,
    /** 商家是否确认过店铺设置；false 时页面顶部会提示「运费还没确认过」 */
    setupDone: false,
    /** 平台运费模板接管时，三项配送参数只读，提交时也不回传 */
    fromTemplate: false,
    templateName: '',
    templateRegional: false,
    templateDisabled: false,
    /* 营业时间：默认用两个原生时间滚轮（开始 / 结束）；
     * 历史数据若是多时段（08:00-12:00,14:00-19:00），自动切到多时段文本模式，避免把旧配置改坏 */
    businessStart: '08:00',
    businessEnd: '19:00',
    businessMulti: false,
    businessText: '',
    form: {
      name: '',
      phone: '',
      address: '',
      businessHours: '',
      intro: '',
      logo: '',
      deliveryEnabled: true,
      // 展示单位是元；提交时转回分
      deliveryFee: '0.00',
      freeDelivery: '0.00',
      minOrder: '0.00',
    },
  },

  onShow: function () {
    this.load();
  },

  load: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api.getMerchantShop()
      .then(function (shop) {
        self.setData({
          loading: false,
          setupDone: !!shop.setupDone,
          fromTemplate: !!shop.fromTemplate,
          templateName: shop.templateName || '',
          templateRegional: !!shop.templateRegional,
          templateDisabled: !!shop.templateDisabled,
          form: Object.assign({}, shop, {
            deliveryFee: money.fen2yuan(shop.deliveryFeeFen || 0),
            freeDelivery: money.fen2yuan(shop.freeDeliveryFen || 0),
            minOrder: money.fen2yuan(shop.minOrderFen || 0),
          }),
        });
        self.onHoursLoaded(shop.businessHours);
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  /** 把已有的营业时间解析成滚轮的开始/结束；多时段则保留原文 */
  onHoursLoaded: function (value) {
    const raw = String(value || '').trim();
    const parts = raw.split(/[,，;；]/).map(function (x) { return x.trim(); }).filter(Boolean);
    if (parts.length > 1) {
      this.setData({ businessMulti: true, businessText: raw });
      return;
    }
    const m = /^((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d|24:00)$/.exec(parts[0] || '');
    if (m && m[1] !== m[2]) {
      this.setData({ businessMulti: false, businessStart: m[1], businessEnd: m[2] });
      return;
    }
    this.setData({ businessMulti: false, businessStart: '08:00', businessEnd: '19:00' });
  },

  onBusinessStart: function (event) {
    this.setData({ businessStart: String(event.detail.value || '08:00') });
  },

  onBusinessEnd: function (event) {
    this.setData({ businessEnd: String(event.detail.value || '19:00') });
  },

  onBusinessTextInput: function (event) {
    this.setData({ businessText: String(event.detail.value || '') });
  },

  /** 单时段 ⇄ 多时段：切换时尽量保留当前值 */
  onBusinessMultiToggle: function () {
    const multi = !this.data.businessMulti;
    if (multi) {
      this.setData({
        businessMulti: true,
        businessText: this.data.businessStart + '-' + this.data.businessEnd,
      });
      return;
    }
    /*
     * 从多时段切回滚轮：只取第一个时段（onHoursLoaded 会把「逗号分隔」
     * 重新判成多时段，直接复用会导致按钮点了没反应）。
     */
    const first = String(this.data.businessText || '').split(/[,，;；]/)[0].trim();
    const m = /^((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d|24:00)$/.exec(first);
    this.setData({
      businessMulti: false,
      businessStart: m && m[1] !== m[2] ? m[1] : '08:00',
      businessEnd: m && m[1] !== m[2] ? m[2] : '19:00',
    });
  },

  /** 当前编辑态 → 提交值 */
  businessHoursValue: function () {
    if (this.data.businessMulti) return String(this.data.businessText || '').trim();
    return this.data.businessStart + '-' + this.data.businessEnd;
  },

  onInput: function (event) {
    const field = event.currentTarget.dataset.field;
    if (!field) return;
    this.setData({ ['form.' + field]: event.detail.value });
  },

  onDeliveryChange: function (event) {
    this.setData({ 'form.deliveryEnabled': !!event.detail.value });
  },

  onSave: function () {
    const self = this;
    if (this.data.saving) return;
    if (!String(this.data.form.name || '').trim()) {
      wx.showToast({ title: '请填写店铺名称', icon: 'none' });
      return;
    }
    if (!util.isValidPhone(this.data.form.phone)) {
      wx.showToast({ title: '请填写正确的联系电话', icon: 'none' });
      return;
    }
    const businessHours = this.businessHoursValue();
    if (!util.isValidBusinessHours(businessHours)) {
      wx.showToast({
        title: this.data.businessMulti ? '多时段格式如 08:00-12:00,14:00-19:00' : '开始和结束时间不能相同',
        icon: 'none',
      });
      return;
    }
    const form = this.data.form;
    const payload = {
      name: form.name,
      phone: form.phone,
      address: form.address,
      businessHours: businessHours,
      intro: form.intro,
      logo: form.logo,
      deliveryEnabled: form.deliveryEnabled,
    };
    if (!this.data.fromTemplate) {
      const feeFen = yuanToFen(form.deliveryFee);
      const freeFen = yuanToFen(form.freeDelivery);
      const minFen = yuanToFen(form.minOrder);
      if (isNaN(feeFen) || feeFen < 0 || feeFen > 50000) {
        wx.showToast({ title: '快递费请填 0–500 元', icon: 'none' });
        return;
      }
      if (isNaN(freeFen) || freeFen < 0 || freeFen > 100000) {
        wx.showToast({ title: '包邮门槛请填 0–1000 元', icon: 'none' });
        return;
      }
      if (isNaN(minFen) || minFen < 0 || minFen > 100000) {
        wx.showToast({ title: '起送额请填 0–1000 元', icon: 'none' });
        return;
      }
      payload.deliveryFeeFen = feeFen;
      payload.freeDeliveryFen = freeFen;
      payload.minOrderFen = minFen;
    }
    this.setData({ saving: true });
    // 第一次保存 = 商家确认过运费/起送价，提示语要说清「可以去上架了」
    const firstConfirm = !this.data.setupDone;
    api.saveMerchantShop(payload)
      .then(function () {
        wx.showToast({ title: firstConfirm ? '设置已确认' : '已保存', icon: 'success' });
        return self.load();
      })
      .catch(function () {})
      .then(function () {
        self.setData({ saving: false });
      });
  },

  onRetry: function () {
    this.load();
  },
});

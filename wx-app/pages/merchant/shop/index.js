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
    /** 平台运费模板接管时，三项配送参数只读，提交时也不回传 */
    fromTemplate: false,
    templateName: '',
    templateRegional: false,
    templateDisabled: false,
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
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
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
    if (!util.isValidBusinessHours(this.data.form.businessHours)) {
      wx.showToast({ title: '营业时间格式如 08:00-19:00', icon: 'none' });
      return;
    }
    const form = this.data.form;
    const payload = {
      name: form.name,
      phone: form.phone,
      address: form.address,
      businessHours: form.businessHours,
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
    api.saveMerchantShop(payload)
      .then(function () {
        wx.showToast({ title: '已保存', icon: 'success' });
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

const api = require('../../../api/mp');
const util = require('../../../utils/util');

Page({
  data: {
    loading: true,
    saving: false,
    failed: false,
    form: {
      name: '',
      phone: '',
      address: '',
      businessHours: '',
      intro: '',
      logo: '',
      deliveryEnabled: true,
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
        self.setData({ loading: false, form: shop });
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
    this.setData({ saving: true });
    api.saveMerchantShop(this.data.form)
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

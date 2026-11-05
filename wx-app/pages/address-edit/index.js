/**
 * 收货地址 · 新增 / 编辑
 * 手机号做基础格式校验；地区使用微信原生 region picker
 */

const api = require('../../api/mp');
const track = require('../../utils/track');

Page({
  data: {
    addressId: '',
    name: '',
    phone: '',
    region: ['湖南省', '长沙市', '岳麓区'],
    regionText: '湖南省 长沙市 岳麓区',
    detail: '',
    isDefault: false,
    submitting: false,
    isEdit: false,
  },

  onLoad: function (query) {
    const q = query || {};
    if (q.addressId) {
      this.setData({ addressId: q.addressId, isEdit: true });
      this.loadAddress(q.addressId);
    } else {
      this.loadDefaultRegion();
    }
    track.track('page_view', { pageName: 'address_edit' }, 'address-edit');
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  loadDefaultRegion: function () {
    // 无编辑对象时留空，交由用户选择
    this.setData({ regionText: '' });
  },

  loadAddress: function (id) {
    const self = this;
    api.getAddressList().then(function (list) {
      const a = (list || []).filter(function (x) { return String(x.addressId) === String(id); })[0];
      if (!a) {
        // 取不到就别留一个全空表单：提示后退出
        wx.showToast({ title: '地址不存在或已删除', icon: 'none', duration: 2000 });
        setTimeout(function () { wx.navigateBack({ delta: 1 }); }, 900);
        return;
      }
      self.setData({
        name: a.name,
        phone: a.phone,
        regionText: a.region,
        detail: a.detail,
        isDefault: !!a.isDefault,
      });
    }).catch(function () {
      wx.showToast({ title: '地址加载失败，请稍后再试', icon: 'none', duration: 2000 });
      setTimeout(function () { wx.navigateBack({ delta: 1 }); }, 900);
    });
  },

  onNameInput: function (e) {
    this.setData({ name: e.detail.value });
  },
  onPhoneInput: function (e) {
    this.setData({ phone: e.detail.value });
  },
  onDetailInput: function (e) {
    this.setData({ detail: e.detail.value });
  },
  onRegionChange: function (e) {
    const v = e.detail.value;
    this.setData({ region: v, regionText: v.join(' ') });
  },
  onDefaultChange: function (e) {
    this.setData({ isDefault: e.detail.value });
  },

  onSave: function () {
    const self = this;
    if (this.data.submitting) return;

    const name = this.data.name.trim();
    const phone = this.data.phone.trim();
    const detail = this.data.detail.trim();

    if (!name) {
      wx.showToast({ title: '请填写收货人姓名', icon: 'none' });
      return;
    }
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      wx.showToast({ title: '请填写正确的手机号', icon: 'none' });
      return;
    }
    if (!this.data.regionText) {
      wx.showToast({ title: '请选择所在地区', icon: 'none' });
      return;
    }
    if (!detail) {
      wx.showToast({ title: '请填写详细地址', icon: 'none' });
      return;
    }

    this.setData({ submitting: true });
    api
      .saveAddress({
        addressId: this.data.addressId || undefined,
        name: name,
        phone: phone,
        region: this.data.regionText,
        detail: detail,
        isDefault: this.data.isDefault ? 1 : 0,
      })
      .then(function () {
        self.setData({ submitting: false });
        wx.showToast({ title: '已保存', icon: 'success' });
        setTimeout(function () {
          wx.navigateBack({ delta: 1 });
        }, 700);
      })
      .catch(function (err) {
        self.setData({ submitting: false });
        if (err && err.message) wx.showToast({ title: err.message, icon: 'none' });
      });
  },
});

/**
 * 收货地址簿
 * - select=1 时点击地址回填到下单页（通过 globalData.selectedAddress 传递）
 * - 默认地址唯一；删除后自动补默认
 */

const api = require('../../api/mp');
const util = require('../../utils/util');
const track = require('../../utils/track');
// 地区文本去重（直辖市省名市名同名 → 压成「天津市武清区」）
const regionUtil = require('../../utils/region');

Page({
  data: {
    selectMode: false,
    list: [],
    loading: true,
    failed: false,
  },

  onLoad: function (query) {
    this.setData({ selectMode: !!(query && query.select === '1') });
    track.track('page_view', { pageName: 'address_list' }, 'address-list');
  },

  onShow: function () {
    this.loadList();
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  loadList: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api
      .getAddressList()
      .then(function (list) {
        const mapped = (list || []).map(function (a) {
          // 老地址里可能存着「天津市 天津市 武清区」这类重复省市，展示前统一去重
          a.region = regionUtil.dedupeRegionText(a.region);
          return Object.assign({}, a, { phoneMask: util.maskPhone(a.phone) });
        });
        self.setData({ list: mapped, loading: false, failed: false });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  onAddressTap: function (e) {
    if (!this.data.selectMode) return;
    const id = e.currentTarget.dataset.id;
    const addr = this.data.list.filter(function (a) { return String(a.addressId) === String(id); })[0];
    if (!addr) return;
    const app = getApp();
    app.globalData.selectedAddress = addr;
    wx.navigateBack({ delta: 1 });
  },

  onEdit: function (e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/address-edit/index?addressId=' + id });
  },

  onSetDefault: function (e) {
    const self = this;
    const id = e.currentTarget.dataset.id;
    api.setDefaultAddress({ addressId: id }).then(function () {
      wx.showToast({ title: '已设为默认', icon: 'none' });
      self.loadList();
    });
  },

  onDelete: function (e) {
    const self = this;
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '删除地址',
      content: '确定删除这个收货地址吗？',
      confirmColor: '#C44B3B',
      success: function (res) {
        if (!res.confirm) return;
        api.deleteAddress({ addressId: id }).then(function () {
          wx.showToast({ title: '已删除', icon: 'none' });
          self.loadList();
        });
      },
    });
  },

  onAdd: function () {
    wx.navigateTo({ url: '/pages/address-edit/index' });
  },

  onRetry: function () {
    this.loadList();
  },
});

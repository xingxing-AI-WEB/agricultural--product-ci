/**
 * 认证材料访问记录（合规留痕，只读）
 * - 认证材料属敏感个人信息：仅审核人员在审核期间可查看，每次查看留痕
 * - 认证通过后 24 小时内删除证件材料（主文档 Q8 / 合规 C-1）
 */

const api = require('../../api/mp');
const config = require('../../config/index');
const track = require('../../utils/track');

Page({
  data: {
    loading: true,
    failed: false,
    list: [],
    notice: '',
    retentionHours: 24,
    materialDeleted: false,
    certText: '',
    hasLog: false,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'farmer_material_log' }, 'farmer-material-log');
    this.load();
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    const self = this;
    this.load().then(function () {
      wx.stopPullDownRefresh();
    });
  },

  load: function () {
    const self = this;
    this.setData({ failed: false });
    return api
      .getFarmerMaterialLogs()
      .then(function (res) {
        const list = res.list || [];
        const meta = config.FARMER_CERT_STATUS[res.certStatus] || config.FARMER_CERT_NONE;
        self.setData({
          loading: false,
          failed: false,
          list: list,
          hasLog: list.length > 0,
          notice: res.notice || '',
          retentionHours: res.retentionHours || 24,
          materialDeleted: !!res.materialDeleted,
          certText: meta.text,
        });
        return res;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  onRetry: function () {
    this.setData({ loading: true });
    this.load();
  },

  onGoCert: function () {
    wx.navigateTo({ url: '/pages/farmer-apply/index' });
  },
});

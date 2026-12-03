/**
 * 关于我们（静态富文本页）
 * - 品牌介绍 / 社区履约模式 / 助残模式 / 版本信息
 *
 * 运营主体、备案号、客服电话、客服二维码都走运营端「平台设置」下发：
 * 这些是随时会变的信息（换主体、补备案、换客服号），
 * 写死在 WXML 里就等于每次变更都要发版。
 */

const config = require('../../config/index');
const api = require('../../api/mp');
const util = require('../../utils/util');
const track = require('../../utils/track');

Page({
  data: {
    version: config.version,
    // 兜底：拉不到配置时用空串，WXML 里整行不渲染，
    // 不出现「待配置后补充」这种一眼就是开发占位的文案
    operatorSubject: '',
    icpNo: '',
    servicePhone: '',
    serviceWechat: '',
    serviceQrUrl: '',
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'about' }, 'about');
    this.loadPlatformInfo();
  },

  /** 主体与客服信息：静默失败，页面其余静态内容照常展示 */
  loadPlatformInfo: function () {
    const self = this;
    api.getContentConfig().then(function (c) {
      if (!c) return;
      self.setData({
        operatorSubject: String(c.operatorSubject || '').trim(),
        icpNo: String(c.icpNo || '').trim(),
        servicePhone: String(c.servicePhone || '').trim(),
        serviceWechat: String(c.serviceWechat || '').trim(),
        // 上传接口返回的是 /uploads/xxx 相对路径，<image> 会当包内路径解析而 404，
        // 必须拼上 baseUrl 才能真机显示、previewImage 才能放大
        serviceQrUrl: util.absoluteUrl(String(c.serviceQrUrl || '').trim()),
      });
    }).catch(function () { /* 用空串兜底 */ });
  },

  /** 长按识别客服二维码 */
  onPreviewQr: function () {
    const url = this.data.serviceQrUrl;
    if (!url) return;
    wx.previewImage({ urls: [url], current: url });
  },

  onShareAppMessage: function () {
    return { title: '关于乡善集 · 看见一位农户，认识一件好物', path: '/pages/home/index' };
  },
});

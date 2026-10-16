/**
 * 关于我们（静态富文本页）
 * - 品牌介绍 / 社区履约模式 / 助残模式 / 版本信息
 */

const config = require('../../config/index');
const track = require('../../utils/track');

Page({
  data: {
    version: config.APP_VERSION || 'v0.4',
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'about' }, 'about');
  },

  onShareAppMessage: function () {
    return { title: '乡助优选 · 助残增收 农货直供', path: '/pages/home/index' };
  },
});

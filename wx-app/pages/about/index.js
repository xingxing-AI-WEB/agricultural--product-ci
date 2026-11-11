/**
 * 关于我们（静态富文本页）
 * - 品牌介绍 / 社区履约模式 / 助残模式 / 版本信息
 */

const config = require('../../config/index');
const track = require('../../utils/track');

Page({
  data: {
    version: config.version,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'about' }, 'about');
  },

  onShareAppMessage: function () {
    return { title: '关于乡善集 · 看见一位农户，认识一件好物', path: '/pages/home/index' };
  },
});

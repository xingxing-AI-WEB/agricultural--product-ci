const api = require('../../../api/mp');
const config = require('../../../config/index');
const track = require('../../../utils/track');

function mediaUrl(url) {
  const value = String(url || '');
  if (!value) return '';
  return /^https?:\/\//i.test(value) ? value : config.baseUrl + value;
}

function dateText(timestamp) {
  const value = Number(timestamp || 0);
  if (!value) return '';
  const date = new Date(value);
  const pad = function (n) { return String(n).padStart(2, '0'); };
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
}

Page({
  data: {
    loading: true,
    failed: false,
    list: [],
    activeVideo: null,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'merchant_videos' }, 'merchant');
  },

  onShow: function () {
    this.load();
  },

  onPullDownRefresh: function () {
    this.load().then(function () { wx.stopPullDownRefresh(); });
  },

  /**
   * 空处理器（2026-12-07 补）。
   * 只用于 catchtouchmove 拦截手势冒泡：遮罩层要拦住背景滚动，
   * 但本身不需要做任何事。与 components/cert-reveal 的 noop 同义。
   */
  onNoop: function () {},

  load: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api.getMerchantVideos()
      .then(function (res) {
        const list = ((res && res.list) || []).map(function (video) {
          const duration = Number(video.durationSec || 0);
          return Object.assign({}, video, {
            videoSrc: mediaUrl(video.videoUrl),
            posterSrc: mediaUrl(video.posterUrl),
            durationText: duration
              ? Math.floor(duration / 60) + ':' + String(duration % 60).padStart(2, '0')
              : '',
            publishDate: dateText(video.publishTime),
            goodsNames: (video.relatedGoods || []).map(function (goods) {
              return goods.name;
            }).filter(Boolean),
          });
        });
        self.setData({ loading: false, failed: false, list: list });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  onPlay: function (e) {
    const id = Number(e.currentTarget.dataset.id || 0);
    const video = this.data.list.filter(function (item) {
      return Number(item.storyVideoId) === id;
    })[0];
    if (!video) return;
    track.track('merchant_video_play', { storyVideoId: id }, 'merchant');
    this.setData({ activeVideo: video });
  },

  onCloseVideo: function () {
    this.setData({ activeVideo: null });
  },

  onRetry: function () {
    this.load();
  },
});

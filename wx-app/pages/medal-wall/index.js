/**
 * 勋章墙（批次 G）
 *
 * 三组勋章（爱心用户 / 爱心推销员 / 残友创业者），每枚展示：
 * 点亮状态、点亮时间、全平台「仅 X% 拥有」稀缺度、达成条件。
 * 第一期点亮 3 枚（初遇暖阳 / 举手之劳 / 开门迎客），其余 11 枚展示为「即将上线」。
 * 农户本人打开时残友组按 farmerId 判定（farmer-center 与本页同源）。
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const track = require('../../utils/track');

Page({
  data: {
    loading: true,
    failed: false,
    groups: [],
    activeGroup: 'user',
    grantedCount: 0,
    totalCount: 0,
    isFarmer: false,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'medal_wall' }, 'medal');
    this.load();
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    this.load().then(function () { wx.stopPullDownRefresh(); });
  },

  load: function () {
    const self = this;
    const farmerId = this.data.isFarmer && wx.getStorageSync && wx.getStorageSync('xz_farmer_id');
    this.setData({ failed: false });
    return api
      .getMedalList({ farmerId: farmerId || 0 })
      .then(function (res) {
        const groups = ((res && res.groups) || []).map(function (g) {
          return Object.assign({}, g, {
            granted: g.medals.filter(function (m) { return m.granted; }).length,
            medals: g.medals.map(function (m) {
              return Object.assign({}, m, {
                locked: !m.granted && !m.active,
                lockText: m.granted ? '' : (m.active ? '未达成' : '即将上线'),
              });
            }),
          });
        });
        const first = groups.filter(function (g) { return g.medals.length; })[0] || { group: 'user' };
        self.setData({
          loading: false,
          failed: false,
          groups: groups,
          activeGroup: self.data.activeGroup || first.group,
          grantedCount: Number((res && res.grantedCount) || 0),
          totalCount: Number((res && res.totalCount) || 0),
        });
        return res;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  onGroupTap: function (e) {
    const g = e.currentTarget.dataset.group;
    if (g && g !== this.data.activeGroup) {
      track.track('medal_group_switch', { group: g }, 'medal');
      this.setData({ activeGroup: g });
    }
  },

  onMedalTap: function (e) {
    const m = e.currentTarget.dataset.medal;
    if (!m) return;
    track.track('medal_tap', { code: m.code, granted: m.granted }, 'medal');
    wx.showModal({
      title: (m.granted ? '🏅 ' : '') + m.name,
      content: m.granted
        ? (m.desc + '\n\n点亮于 ' + m.grantedAt + (m.percentText ? '（' + m.percentText + '）' : ''))
        : ('达成条件：' + m.condition + '\n\n' + m.desc),
      showCancel: false,
      confirmText: '知道了',
      confirmColor: '#2E6B4A',
    });
  },

  onRetry: function () {
    this.setData({ loading: true });
    this.load();
  },

  /** 分享勋章墙（点亮的勋章即荣誉，分享本身被鼓励） */
  onShareAppMessage: function () {
    track.track('medal_share', { granted: this.data.grantedCount }, 'medal');
    return {
      title: '我在乡善集点亮了 ' + this.data.grantedCount + ' 枚爱心勋章，一起来做公益',
      path: '/pages/home/index',
    };
  },
});

/**
 * 助残专区 · 农户列表（Q10：首页大 Banner → 农户列表页）
 * 合规：仅展示脱敏信息（残疾类型 + 地区到村级），禁止展示身份证号、残疾证号（主文档 5.3）
 */

const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');

Page({
  data: {
    filters: [
      { key: '', name: '全部' },
      { key: '肢体', name: '肢体残疾' },
      { key: '听力', name: '听力残疾' },
      { key: '言语', name: '言语残疾' },
      { key: '视力', name: '视力残疾' },
    ],
    filter: '',
    list: [],
    pageNum: 1,
    hasMore: true,
    loading: false,
    firstLoading: true,
    failed: false,
  },

  onLoad: function (query) {
    if (query && query.disabilityType) this.setData({ filter: query.disabilityType });
    this.loadList(true);
    track.track('page_view', { pageName: 'farmer_list' }, 'farmer-list');
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onReachBottom: function () {
    if (!this.data.hasMore || this.data.loading) return;
    this.loadList(false);
  },

  loadList: function (reset) {
    const self = this;
    if (this.data.loading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ loading: true, failed: false });

    return api
      .getFarmerList({ disabilityType: this.data.filter, pageNum: pageNum, pageSize: 20 })
      .then(function (page) {
        const list = page.list.map(function (f) {
          // 元 + 千分位（与 farmer-story 口径一致）。原 fen2wan 落到单个农户
          // 头上就是「¥0万」—— 低于 1 万的增收一分都显不出来，最伤信任。
          return Object.assign({}, f, { incomeText: money.groupInt(money.fen2yuan(f.incomeTotal, 0)) });
        });
        self.setData({
          list: reset ? list : self.data.list.concat(list),
          pageNum: pageNum,
          hasMore: page.hasMore,
          loading: false,
          failed: false,
          firstLoading: false,
        });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true, firstLoading: false });
      });
  },

  onFilterTap: function (e) {
    const key = e.currentTarget.dataset.key;
    if (key === this.data.filter) return;
    this.setData({ filter: key, list: [], hasMore: true, firstLoading: true });
    this.loadList(true);
  },

  onFarmerTap: function (e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: '/pages/farmer-story/index?farmerId=' + id });
  },

  onRetry: function () {
    this.loadList(true);
  },
});

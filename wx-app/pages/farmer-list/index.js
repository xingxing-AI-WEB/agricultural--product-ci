/**
 * 助残专区 · 农户列表（Q10：首页大 Banner → 农户列表页）
 * 合规：仅展示脱敏信息（残疾类型 + 地区到村级），禁止展示身份证号、残疾证号（主文档 5.3）
 */

const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');

/** 兼容旧链接传「肢体/听力/言语/视力」的短 key，统一成库里的规范值 */
function canonicalDisability(value) {
  const raw = String(value || '').trim();
  return ({
    '肢体': '肢体残疾',
    '听力': '听力障碍',
    '言语': '言语残疾',
    '视力': '视力残疾',
  })[raw] || raw;
}

Page({
  data: {
    /*
     * 筛选 key 必须与库里 disabilityType 的规范值一致（肢体残疾 / 听力障碍 / 言语残疾 / 视力残疾）。
     * 之前写成「肢体/听力…」，而真实数据存的是全称，精确匹配全部落空 ——
     * 选了「肢体残疾」看不到任何「肢体4级」的农户（2026-11-16 反馈）。
     */
    filters: [
      { key: '', name: '全部' },
      { key: '肢体残疾', name: '肢体残疾' },
      { key: '听力障碍', name: '听力障碍' },
      { key: '言语残疾', name: '言语残疾' },
      { key: '视力残疾', name: '视力残疾' },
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
    if (query && query.disabilityType) this.setData({ filter: canonicalDisability(query.disabilityType) });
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
          // 设计稿 M14 口径：整数元 + 千分位（如 ¥12,680），不用「万」缩写。
          const yuan = Math.round((Number(f.incomeTotal) || 0) / 100);
          return Object.assign({}, f, {
            incomeText: String(yuan).replace(/\B(?=(\d{3})+(?!\d))/g, ','),
            initial: String(f.name || '').charAt(0),
          });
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

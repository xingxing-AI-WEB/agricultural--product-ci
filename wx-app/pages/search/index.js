/**
 * 搜索
 * - 仅商品名称模糊查询（Q13）
 * - 历史搜索落本地 Storage（最多 10 条，可清空）；热搜词来自服务端
 */

const api = require('../../api/mp');
const config = require('../../config/index');
const track = require('../../utils/track');

const HISTORY_KEY = 'xz_search_history';

Page({
  data: {
    keyword: '',
    history: [],
    hots: [],
    goods: [],
    pageNum: 1,
    hasMore: true,
    searched: false,
    loading: false,
    failed: false,
    /** 结果条数文案（QA：此前只在 setData 里写入、data 未声明，首帧 wxml 读到 undefined） */
    totalText: 0,
  },

  onLoad: function (query) {
    this._categoryKey = (query && query.categoryKey) || '';
    this.loadHistory();
    this.loadHots();
    const kw = (query && query.keyword) || '';
    if (kw) {
      this.setData({ keyword: kw });
      this.doSearch(kw, true);
    }
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onReachBottom: function () {
    if (!this.data.searched || !this.data.hasMore || this.data.loading) return;
    this.doSearch(this.data.keyword, false);
  },

  /* ---------------- 历史 / 热搜 ---------------- */

  loadHistory: function () {
    let list = [];
    try {
      list = wx.getStorageSync(HISTORY_KEY) || [];
    } catch (e) {
      list = [];
    }
    this.setData({ history: Array.isArray(list) ? list : [] });
  },

  saveHistory: function (kw) {
    const list = this.data.history.filter(function (x) { return x !== kw; });
    list.unshift(kw);
    const trimmed = list.slice(0, config.const.SEARCH_HISTORY_MAX);
    this.setData({ history: trimmed });
    try {
      wx.setStorageSync(HISTORY_KEY, trimmed);
    } catch (e) {}
  },

  onClearHistory: function () {
    const self = this;
    wx.showModal({
      title: '清空搜索历史',
      content: '确定清空全部搜索历史吗？',
      confirmColor: '#2F5C46',
      success: function (res) {
        if (!res.confirm) return;
        self.setData({ history: [] });
        try {
          wx.setStorageSync(HISTORY_KEY, []);
        } catch (e) {}
      },
    });
  },

  loadHots: function () {
    const self = this;
    api
      .getHotKeywords()
      .then(function (list) {
        self.setData({ hots: list || [] });
      })
      .catch(function () {});
  },

  /* ---------------- 搜索 ---------------- */

  onInput: function (e) {
    this.setData({ keyword: e.detail.value });
  },

  onClearInput: function () {
    this.setData({ keyword: '', searched: false, goods: [] });
  },

  onConfirm: function (e) {
    const kw = (e.detail && e.detail.value ? e.detail.value : this.data.keyword).trim();
    if (!kw) return;
    this.setData({ keyword: kw });
    this.doSearch(kw, true);
  },

  onKeywordTap: function (e) {
    const kw = e.currentTarget.dataset.kw;
    this.setData({ keyword: kw });
    this.doSearch(kw, true);
  },

  doSearch: function (kw, reset) {
    const self = this;
    if (this.data.loading) return;
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ loading: true, failed: false });

    return api
      .getGoodsList({
        keyword: kw,
        categoryKey: this._categoryKey,
        pageNum: pageNum,
        pageSize: 10,
      })
      .then(function (page) {
        self.setData({
          goods: reset ? page.list : self.data.goods.concat(page.list),
          totalText: Number(page.total) > 0 ? page.total : (reset ? page.list.length : self.data.totalText || 0),
          pageNum: pageNum,
          hasMore: page.hasMore,
          loading: false,
          searched: true,
          failed: false,
        });
        /*
         * QA 一般项：搜索历史此前在发请求之前就写入（line 122），
         * 网络失败或服务端报错时也把关键词记进历史 —— 用户下次点历史词仍是搜不到的东西。
         * 改为拿到结果后再记。
         */
        if (reset) self.saveHistory(kw);
        track.track('search_result', { keyword: kw, count: page.total }, 'search');
      })
      .catch(function () {
        self.setData({ loading: false, searched: true, failed: true });
      });
  },

  onRetry: function () {
    this.doSearch(this.data.keyword, true);
  },

  onLoadMore: function () {
    if (!this.data.hasMore || this.data.loading) return;
    this.doSearch(this.data.keyword, false);
  },

  /* ---------------- 商品 ---------------- */

  onGoodsTap: function (e) {
    const d = e.detail;
    if (!d || !d.goodsId) return;
    track.track('goods_card_click', { goodsId: d.goodsId, from: 'search' }, 'search');
    wx.navigateTo({ url: '/pages/goods-detail/index?goodsId=' + d.goodsId + '&from=search' });
  },

});

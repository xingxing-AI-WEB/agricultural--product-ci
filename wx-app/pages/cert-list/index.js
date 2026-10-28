/**
 * 我的荣誉证书（F 批次）
 *
 * 口径：捐赠成功自动发「捐赠荣誉」证书（幂等：一笔捐赠一张），
 * 运营端也可手动发「推广荣誉 / 农户荣誉」。本页先做纯展示列表 ——
 * 海报合成与分享卡片等真正有人要用时再做，不为演示造空壳。
 *
 * 作废的证书也展示（编号印在证书上，藏着反而可疑），带「已作废」状态。
 */

const api = require('../../api/mp');
const track = require('../../utils/track');

const PAGE_SIZE = 10;

/** 证书类型 → 图标（复用现有 icon 体系） */
const TYPE_ICON = { 1: 'gift-green', 2: 'wallet-green', 3: 'leaf-green' };

Page({
  data: {
    loading: true,
    failed: false,
    list: [],
    total: 0,
    pageNum: 1,
    hasMore: false,
    listLoading: false,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'cert_list' }, 'cert');
    this.load(true);
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    this.load(true).then(function () {
      wx.stopPullDownRefresh();
    });
  },

  onReachBottom: function () {
    if (!this.data.hasMore || this.data.listLoading) return;
    this.load(false);
  },

  load: function (reset) {
    const self = this;
    if (this.data.listLoading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ listLoading: true, failed: false });

    return api
      .getMyCerts({ pageNum: pageNum, pageSize: PAGE_SIZE })
      .then(function (res) {
        const rows = ((res && res.list) || []).map(function (x) {
          return Object.assign({}, x, { icon: TYPE_ICON[x.type] || 'star-gold' });
        });
        self.setData({
          loading: false,
          failed: false,
          listLoading: false,
          list: reset ? rows : self.data.list.concat(rows),
          total: Number((res && res.total) || 0),
          pageNum: pageNum,
          hasMore: !!(res && res.hasMore),
        });
        return res;
      })
      .catch(function () {
        self.setData({ loading: false, listLoading: false, failed: true });
        return null;
      });
  },

  onRetry: function () {
    this.setData({ loading: true });
    this.load(true);
  },
});

/**
 * 认证材料访问记录（合规留痕，只读）
 * - 认证材料属敏感个人信息：仅审核人员在审核期间可查看，每次查看留痕
 * - 认证通过后 24 小时内删除证件材料（主文档 Q8 / 合规 C-1）
 */

const api = require('../../api/mp');
const config = require('../../config/index');
const track = require('../../utils/track');

const PAGE_SIZE = 10;

Page({
  data: {
    loading: true,
    failed: false,
    list: [],
    pageNum: 1,
    hasMore: false,
    listLoading: false,
    notice: '',
    retentionHours: 24,
    materialDeleted: false,
    certText: '',
    hasLog: false,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'farmer_material_log' }, 'farmer-material-log');
    this.load(true);
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    const self = this;
    this.load(true).then(function () {
      wx.stopPullDownRefresh();
    });
  },

  onReachBottom: function () {
    if (!this.data.hasMore || this.data.listLoading) return;
    this.load(false);
  },

  /** 底部失败行「点此重试」入口（P2：翻页失败不再静默） */
  onLoadMore: function () {
    if (!this.data.hasMore || this.data.listLoading) return;
    this.load(false);
  },

  load: function (reset) {
    const self = this;
    if (this.data.listLoading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ listLoading: true, failed: false });

    return api
      .getFarmerMaterialLogs({ pageNum: pageNum, pageSize: PAGE_SIZE })
      .then(function (res) {
        const rows = res.list || [];
        const list = reset ? rows : self.data.list.concat(rows);
        const meta = config.FARMER_CERT_STATUS[res.certStatus] || config.FARMER_CERT_NONE;
        self.setData({
          loading: false,
          failed: false,
          listLoading: false,
          list: list,
          pageNum: pageNum,
          hasMore: !!res.hasMore,
          hasLog: list.length > 0,
          notice: res.notice || '',
          retentionHours: res.retentionHours || 24,
          materialDeleted: !!res.materialDeleted,
          certText: meta.text,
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

  onGoCert: function () {
    wx.navigateTo({ url: '/pages/farmer-apply/index' });
  },
});

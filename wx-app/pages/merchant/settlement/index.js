const api = require('../../../api/mp');
const money = require('../../../utils/money');

/** 分 → 千分位整数元（设计稿 M26：¥3,860.00 / ¥10,540） */
function _yuan(fen) {
  const v = Math.round((Number(fen) || 0) / 100);
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

const PAGE_SIZE = 10;

Page({
  data: {
    loading: true,
    failed: false,
    summary: null,
    rows: [],
    /** QA 严重项：此前服务端写死 pageSize:10，商家只能看到最近 10 条；现在客户端翻页 */
    pageNum: 1,
    total: 0,
    hasMore: false,
  },

  onShow: function () {
    this.load(true);
  },

  onPullDownRefresh: function () {
    this.load(true).then(function () { wx.stopPullDownRefresh(); });
  },

  onReachBottom: function () {
    if (!this.data.hasMore || this.data.loading) return;
    this.load(false);
  },

  /**
   * @param {boolean} reset true=从第 1 页重拉；false=追加下一页
   * onRetry/onPullDownRefresh/onShow 一律传 true，避免「重试反而翻页」。
   */
  load: function (reset) {
    const self = this;
    const isReset = reset === true;
    const pageNum = isReset ? 1 : this.data.pageNum + 1;
    if (this.data.loading && !isReset) return Promise.resolve();
    this.setData({ loading: true, failed: false });

    return api
      .getMerchantSettlementSummary({ pageNum: pageNum, pageSize: PAGE_SIZE })
      .then(function (data) {
        const mapped = (data.list || []).map(function (row) {
          // QA 严重项：回冲行此前显示「已到账」且无红色标记 —— 符号与色调按 sourceType 区分
          const isReversal = row.sourceType === 'refund_reverse' || Number(row.actualFen) < 0;
          return Object.assign({}, row, {
            amountText: money.fen2yuan(Math.abs(row.actualFen || 0)),
            signText: isReversal ? '-' : '+',
            tone: isReversal ? 'reversal' : (Number(row.status) === 2 ? 'paid' : 'pending'),
          });
        });
        // 只 setData 一次：分两次会把 rows 先清空再填，中间会闪一帧空列表
        self.setData({
          loading: false,
          failed: false,
          summary: Object.assign({}, data, {
            // 设计稿 M26：金额用千分位整数元，不用「万」缩写
            pendingText: _yuan(data.pendingAmountFen),
            paidText: _yuan(data.paidAmountFen),
            reversalText: _yuan(data.reversalAmountFen),
            cycleText: data.cycleText || 'T+3',
          }),
          rows: isReset ? mapped : self.data.rows.concat(mapped),
          pageNum: pageNum,
          total: Number(data.total || 0),
          hasMore: !!data.hasMore,
        });
        return data;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  /** 失败重拉：必须是第 1 页（此前写成 load() 不传参 → 会被当成「加载下一页」） */
  onRetry: function () {
    this.load(true);
  },
});

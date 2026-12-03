const api = require('../../../api/mp');
const money = require('../../../utils/money');

/** 分 → 千分位整数元（设计稿 M26：¥3,860.00 / ¥10,540） */
function _yuan(fen) {
  const v = Math.round((Number(fen) || 0) / 100);
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

Page({
  data: {
    loading: true,
    failed: false,
    summary: null,
    rows: [],
  },

  onShow: function () {
    this.load();
  },

  load: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api.getMerchantSettlementSummary()
      .then(function (data) {
        self.setData({
          loading: false,
          summary: Object.assign({}, data, {
            // 设计稿 M26：金额用千分位整数元，不用「万」缩写
            pendingText: _yuan(data.pendingAmountFen),
            paidText: _yuan(data.paidAmountFen),
            reversalText: _yuan(data.reversalAmountFen),
            cycleText: data.cycleText || 'T+3',
          }),
          rows: (data.list || []).map(function (row) {
            const isReversal = row.sourceType === 'refund_reverse' || Number(row.actualFen) < 0;
            return Object.assign({}, row, {
              amountText: money.fen2yuan(Math.abs(row.actualFen || 0)),
              signText: isReversal ? '-' : '+',
              tone: isReversal ? 'reversal' : (Number(row.status) === 2 ? 'paid' : 'pending'),
            });
          }),
        });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  onRetry: function () {
    this.load();
  },
});

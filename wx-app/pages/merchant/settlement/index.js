const api = require('../../../api/mp');
const money = require('../../../utils/money');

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
            pendingText: money.fen2compact(data.pendingAmountFen || 0),
            paidText: money.fen2compact(data.paidAmountFen || 0),
            reversalText: money.fen2compact(data.reversalAmountFen || 0),
          }),
          rows: (data.list || []).map(function (row) {
            return Object.assign({}, row, {
              amountText: money.fen2yuan(row.actualFen || 0),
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

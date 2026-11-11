/**
 * 收益账单（助残农户端）
 * - 只读：农户端不提供改价 / 自助结款 / 分账能力，打款由平台人工完成（主文档 Q12）
 * - T+1 人工结算，按「待结算 / 已结算」筛选
 * - 金额全链路以「分」传输，展示统一走 utils/money.js
 */

const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');

const PAGE_SIZE = 10;

/**
 * 同一订单的多行收益合并成一张卡：默认收起只看到「这一单赚了多少」，
 * 点开再看商品明细。订单跨分页时继续并入已存在的卡片，不重复。
 */
function groupByOrder(rows, prev) {
  const groups = (prev || []).slice();
  rows.forEach(function (r) {
    let g = groups.filter(function (x) { return x.orderNo === r.orderNo; })[0];
    if (!g) {
      g = {
        orderNo: r.orderNo,
        dateText: r.date,
        settleText: r.settleText,
        settleTone: r.settleTone,
        incomeFen: 0,
        amountFen: 0,
        items: [],
        expanded: false,
      };
      groups.push(g);
    }
    g.incomeFen += Number(r.incomeFen || 0);
    g.amountFen += Number(r.amountFen || 0);
    g.items.push(r);
  });
  return groups.map(function (g) {
    return Object.assign({}, g, {
      incomeText: money.fen2yuan(g.incomeFen),
      amountText: money.fen2yuan(g.amountFen),
      count: g.items.length,
    });
  });
}

const TABS = [
  { key: 'all', name: '全部' },
  { key: '0', name: '即将到账' },
  { key: '1', name: '已到账' },
];

Page({
  data: {
    tabs: TABS,
    tab: 'all',
    settleStatus: '',
    loading: true,
    failed: false,
    certified: false,
    summary: null,
    settleText: '',
    incomeTotalText: '0.00',
    monthText: '0.00',
    pendingText: '0.00',
    settledText: '0.00',
    orderCount: 0,
    list: [],
    pageNum: 1,
    hasMore: false,
    listLoading: false,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'farmer_income' }, 'farmer-income');
    // P2（2026-11-05）：onLoad 已请求一次，首次 onShow 跳过，避免双请求
    this._skipFirstShow = true;
    this.load(true);
  },

  onShow: function () {
    // 首次 onShow 紧跟 onLoad，接口刚打过，直接跳过
    if (this._skipFirstShow) {
      this._skipFirstShow = false;
      return;
    }
    // 认证状态可能刚被审核通过，未认证时每次进页都重试一次
    if (!this.data.certified && !this.data.loading) this.load(true);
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

  load: function (reset) {
    const self = this;
    if (this.data.listLoading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ listLoading: true, failed: false });

    return api
      .getFarmerIncome({ pageNum: pageNum, pageSize: PAGE_SIZE, settleStatus: this.data.settleStatus })
      .then(function (res) {
        const summary = res.summary || {};
        const rows = (res.list || []).map(function (r) {
          return Object.assign({}, r, {
            incomeText: money.fen2yuan(r.incomeFen),
            amountText: money.fen2yuan(r.amountFen),
            dateText: r.date + (r.settleDate ? ' · 结算于 ' + r.settleDate : ''),
          });
        });
        self.setData({
          loading: false,
          failed: false,
          listLoading: false,
          certified: !!res.certified,
          summary: summary,
          settleText: res.settleText || '',
          incomeTotalText: money.fen2yuan(summary.incomeTotalFen),
          monthText: money.fen2yuan(summary.monthIncomeFen),
          pendingText: money.fen2yuan(summary.pendingSettleFen),
          settledText: money.fen2yuan(summary.settledFen),
          orderCount: summary.orderCount || 0,
          list: reset ? groupByOrder(rows, []) : groupByOrder(rows, self.data.list),
          pageNum: pageNum,
          hasMore: !!res.hasMore,
        });
        return res;
      })
      .catch(function () {
        self.setData({ loading: false, listLoading: false, failed: true });
        return null;
      });
  },

  onTabTap: function (e) {
    const key = e.currentTarget.dataset.key;
    if (key === this.data.tab) return;
    this.setData({ tab: key, settleStatus: key === 'all' ? '' : key, list: [], pageNum: 1 });
    track.track('farmer_income_tab', { tab: key }, 'farmer-income');
    this.load(true);
  },

  onRetry: function () {
    this.setData({ loading: true });
    this.load(true);
  },

  /** 展开/收起某一张订单卡 */
  onToggle: function (e) {
    const index = Number(e.currentTarget.dataset.index);
    const item = this.data.list[index];
    if (!item) return;
    const patch = {};
    patch['list[' + index + '].expanded'] = !item.expanded;
    this.setData(patch);
    track.track('farmer_income_toggle', { orderNo: item.orderNo, expanded: !item.expanded }, 'farmer-income');
  },

  onGoCert: function () {
    wx.navigateTo({ url: '/pages/farmer-apply/index' });
  },
});

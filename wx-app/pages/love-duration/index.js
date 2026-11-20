/**
 * 公益时长（2026-11-12 新口径）
 *
 * 获得方式：
 *   - 购物自动发放：订单确认收货后，商品实付每满 ¥10 得 1 小时（运费不计）；
 *   - 平台发放：运营端直接发放，到账后有站内信通知。
 * 退款时平台会收回该订单赠送的时长（生成一条「退款收回」记录）。
 *
 * 本页只读：不再有爱心值兑换入口，档位/申请接口仅为历史数据保留。
 * 文案红线：对外一律叫「公益时长」，全站不出现「志愿」字样。
 */

const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');

const PAGE_SIZE = 10;

Page({
  data: {
    loading: true,
    failed: false,

    // 余额与规则
    balanceText: '0',
    durationYuanText: '10',

    // 明细
    list: [],
    total: 0,
    pageNum: 1,
    hasMore: false,
    listLoading: false,
    listFailed: false,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'love_duration' }, 'love');
    const self = this;
    this.loadSummary().then(function () {
      self.loadList(true);
    });
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    const self = this;
    this.loadSummary().then(function () {
      return self.loadList(true);
    }).then(function () {
      wx.stopPullDownRefresh();
    });
  },

  onReachBottom: function () {
    if (!this.data.hasMore || this.data.listLoading) return;
    this.loadList(false);
  },

  /** 拉余额与发放规则（金额换算读服务端，前端不写死） */
  loadSummary: function () {
    const self = this;
    return api
      .getLoveSummary()
      .then(function (sum) {
        const s = sum || {};
        const balance = Number(s.durationBalance) || 0;
        const fenPerHour = Number(s.durationFenPerHour) || 1000;
        self.setData({
          loading: false,
          failed: false,
          balanceText: money.groupLove(balance),
          durationYuanText: (fenPerHour / 100).toFixed(0),
        });
        return s;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  /** 拉时长明细 */
  loadList: function (reset) {
    const self = this;
    if (this.data.listLoading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ listLoading: true });

    return api
      .getMyDurations({ pageNum: pageNum, pageSize: PAGE_SIZE })
      .then(function (res) {
        const rows = ((res && res.list) || []).map(function (x) {
          const direction = Number(x.direction) === -1 ? -1 : 1;
          const hours = Number(x.hours) || 0;
          const issued = Number(x.status) === 1;
          return Object.assign({}, x, {
            direction: direction,
            // 已发放的入账绿色、出账暖色；历史待审核/已拒绝一律暖色，避免误看成已到账
            tone: issued && direction === 1 ? 'green' : 'amber',
            signedText: (direction === 1 ? '+' : '−') + hours,
            tagText: issued
              ? (direction === 1 ? '入账' : '出账')
              : (x.statusText || ''),
          });
        });
        // 明细页随页返回余额：下拉刷新一次同时更新两处
        const extra = {};
        if (res && res.balance !== undefined) {
          extra.balanceText = money.groupLove(Number(res.balance) || 0);
        }
        self.setData(Object.assign({
          listLoading: false,
          list: reset ? rows : self.data.list.concat(rows),
          total: Number((res && res.total) || 0),
          pageNum: pageNum,
          hasMore: !!(res && res.hasMore),
          listFailed: false,
        }, extra));
        return res;
      })
      .catch(function () {
        self.setData({ listLoading: false, listFailed: true });
        return null;
      });
  },

  onLoadListRetry: function () {
    this.setData({ listFailed: false });
    this.loadList(true);
  },

  onRetry: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    this.loadSummary().then(function () {
      self.loadList(true);
    });
  },
});

/**
 * 我的分销（邀请与佣金）
 *
 * 口径与后端 server/src/distribute.js 一致：
 *   - 一级分销，只此一层（结构级，不出现层级下拉）
 *   - 佣金池比例来自结算配置层（运营端配置，L1/L2/L3 就近生效），未配置时显示「未配置」不兜默认值
 *   - 计佣基数为商品金额（不含运费）；成交时定格进结算快照，事后改配置不影响历史订单
 *   - 佣金池拆分：我有上级 → 我 80% / 上级 20%（推荐奖励）；我没有上级 → 我 100%
 *   - 单轨口径：佣金份额不发现金，确认收货 + T+N 解冻时按汇率折算为爱心值
 *   - 现金出口只有兑换（换零钱），属批次 3，本页不提供任何提现入口
 */

const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');

const PAGE_SIZE = 10;

const TABS = [
  { key: 'all', name: '全部' },
  { key: '0', name: '冻结中' },
  { key: '1', name: '已解冻' },
  { key: '3', name: '已失效' },
];

/** 记录上的定格比例（小数）→ 百分比文案：0.2 → '20%'，0.2555 → '25.55%' */
function ratePct(rate) {
  const bp = Math.round(Number(rate || 0) * 10000);
  if (!bp) return '—';
  return String(bp / 100) + '%';
}

Page({
  data: {
    tabs: TABS,
    tab: 'all',
    loading: true,
    failed: false,
    submitting: false,

    // 分销身份
    inviteCode: '',
    bound: false,
    inviterNickname: '',
    inviterBindTimeText: '',
    inviteCount: 0,
    nextFreezeText: '',
    // 比例由结算配置层决定；未配置时后端下发「未配置」，前端不兜 5%
    rateText: '未配置',
    rateConfigured: false,
    loveRate: 10,
    levelText: '一级',
    freezeDaysText: '7',
    rulesNote: '',

    // 佣金汇总
    totalText: '0.00',
    frozenText: '0.00',
    frozenCount: 0,
    withdrawableText: '0.00',
    invalidText: '0.00',
    // 单轨：佣金永不发现金，服务端恒下发 false。此处只记录口径，页面不渲染任何提现入口
    withdrawEnabled: false,

    // 邀请码输入
    inputCode: '',
    showBind: false,

    // 我邀请的人
    invites: [],

    // 佣金流水
    list: [],
    pageNum: 1,
    hasMore: false,
    listLoading: false,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'distribute' }, 'distribute');
    this.loadMe();
    this.loadRecords(true);
  },

  onShow: function () {
    // 从「我的」返回时刷新汇总（可能刚绑定了邀请码）
    if (!this.data.loading) this.loadMe();
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    const self = this;
    Promise.all([this.loadMe(), this.loadRecords(true)]).then(function () {
      wx.stopPullDownRefresh();
    });
  },

  onReachBottom: function () {
    if (!this.data.hasMore || this.data.listLoading) return;
    this.loadRecords(false);
  },

  /** 拉分销身份 + 汇总 + 邀请列表 */
  loadMe: function () {
    const self = this;
    this.setData({ failed: false });

    return Promise.all([api.getDistributeMe(), api.getDistributeInvites()])
      .then(function (res) {
        const me = res[0] || {};
        const inv = res[1] || {};
        const sum = me.summary || {};
        const rules = me.rules || {};
        self.setData({
          loading: false,
          failed: false,
          inviteCode: me.inviteCode || '',
          bound: !!me.bound,
          inviterNickname: (me.inviter && me.inviter.nickname) || '',
          inviterBindTimeText: (me.inviter && me.inviter.bindTimeText) || '',
          inviteCount: me.inviteCount || 0,
          nextFreezeText: me.nextFreezeText || '',
          rateText: rules.rateText || '未配置',
          rateConfigured: !!rules.rateConfigured,
          loveRate: rules.loveRate || 10,
          levelText: (rules.level || 1) === 1 ? '一级' : String(rules.level) + '级',
          freezeDaysText: String(rules.freezeDays || 7),
          rulesNote: rules.note || '',
          totalText: money.fen2yuan(sum.totalFen),
          frozenText: money.fen2yuan(sum.frozenFen),
          frozenCount: sum.frozenCount || 0,
          withdrawableText: money.fen2yuan(sum.withdrawableFen),
          invalidText: money.fen2yuan(sum.invalidFen),
          withdrawEnabled: !!sum.withdrawEnabled,
          invites: inv.list || [],
        });
        return me;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  /** 佣金流水 */
  loadRecords: function (reset) {
    const self = this;
    if (this.data.listLoading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ listLoading: true });

    return api
      .getDistributeRecords({
        pageNum: pageNum,
        pageSize: PAGE_SIZE,
        status: this.data.tab === 'all' ? '' : this.data.tab,
      })
      .then(function (res) {
        const rows = (res.list || []).map(function (r) {
          return Object.assign({}, r, {
            amountText: money.fen2yuan(r.amountFen),
            baseText: money.fen2yuan(r.baseFen),
            rateText: ratePct(r.rate),
            statusClass: r.status === 0 ? 'dp-tag-amber' : r.status === 1 ? 'dp-tag-green' : 'dp-tag-gray',
          });
        });
        self.setData({
          listLoading: false,
          list: reset ? rows : self.data.list.concat(rows),
          pageNum: pageNum,
          hasMore: !!res.hasMore,
        });
        return res;
      })
      .catch(function () {
        self.setData({ listLoading: false });
        return null;
      });
  },

  /** 弹层内容区阻止冒泡（catchtap 需要一个空处理器） */
  noop: function () {},

  /** 跳转爱心值账户（单轨：佣金解冻后折算入账，唯一变现资产） */
  onOpenLove: function () {
    track.track('distribute_to_love', {}, 'distribute');
    wx.navigateTo({ url: '/pages/love/index' });
  },

  onRetry: function () {
    this.setData({ loading: true });
    this.loadMe();
    this.loadRecords(true);
  },

  onTabTap: function (e) {
    const key = e.currentTarget.dataset.key;
    if (key === this.data.tab) return;
    this.setData({ tab: key, list: [], pageNum: 1 });
    track.track('distribute_tab', { tab: key }, 'distribute');
    this.loadRecords(true);
  },

  // ---------- 邀请码 ----------
  onCopyCode: function () {
    const code = this.data.inviteCode;
    if (!code) return;
    wx.setClipboardData({
      data: code,
      success: function () {
        wx.showToast({ title: '邀请码已复制', icon: 'none' });
      },
    });
  },

  onOpenBind: function () {
    if (this.data.bound) {
      wx.showToast({ title: '已绑定邀请人，不可更改', icon: 'none' });
      return;
    }
    this.setData({ showBind: true });
  },

  onCloseBind: function () {
    this.setData({ showBind: false, inputCode: '' });
  },

  onInputCode: function (e) {
    // 邀请码统一大写，去掉空格，避免用户截图误输
    const v = String(e.detail.value || '').toUpperCase().replace(/\s/g, '').slice(0, 6);
    this.setData({ inputCode: v });
  },

  onSubmitBind: function () {
    const self = this;
    const code = this.data.inputCode;
    if (this.data.submitting) return;
    if (!code) {
      wx.showToast({ title: '请输入邀请码', icon: 'none' });
      return Promise.resolve();
    }
    this.setData({ submitting: true });
    return api
      .bindDistributeInvite({ inviteCode: code })
      .then(function () {
        track.track('distribute_bind', {}, 'distribute');
        wx.showToast({ title: '绑定成功', icon: 'success' });
        self.setData({ showBind: false, inputCode: '' });
        return self.loadMe();
      })
      .catch(function (err) {
        wx.showToast({ title: (err && err.message) || '绑定失败', icon: 'none' });
      })
      .then(function () {
        self.setData({ submitting: false });
      });
  },
});

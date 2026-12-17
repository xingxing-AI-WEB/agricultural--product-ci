/**
 * 我的爱心值
 *
 * 口径与 server/src/loveValue.js 一致：
 *   - 爱心值 = round2(金额分 × 汇率 ÷ 100)，保留两位小数；汇率读结算配置（默认 1 元 = 10 爱心值）
 *   - 计入时机 = 确认收货 + T+N 解冻，与佣金同步，避免入账后再回冲
 *   - 单轨：佣金份额不发现金，爱心值是推广员唯一可变现资产
 *   - 现金出口只有「换零钱」（批次 3 已接真实接口，点按钮进 pages/love-exchange）
 *   - 退款回收：已发放的爱心值在订单退款时按原路收回（客户 2026-10-26 拍板，取代旧「已发放不回冲」）；
 *     回收记一条 direction=−1 的 refund_reverse 支出流水，不改写原入账记录；未解冻的佣金永不产生爱心值，无可回收
 *   - 余额 = 累计获得 − 累计消耗，逐笔流水 balanceAfter 与之衔接
 *   - 三账户（2026-11-30 P1）：暖心值 giftBalance（每日签到获得）/ 公益积分 welfareBalance（只用于公益）/
 *     公益余额 cashBalance（可换零钱 · 可抵扣 · 可捐赠）；summary 缺三桶字段（老服务端）时退回旧的单一余额展示
 *
 * 文案约定：不出现「提现」，现金出口只说「换零钱」。
 */

const api = require('../../api/mp');
const config = require('../../config/index');
const money = require('../../utils/money');
const track = require('../../utils/track');

const PAGE_SIZE = config.LOVE.PAGE_SIZE || 10;
const LOVE = config.LOVE;

const TABS = [
  { key: 'all', name: '全部' },
  { key: 'commission', name: '卖货回馈' },
  { key: 'referral', name: '推荐奖励' },
  { key: 'daily_stay', name: '每日暖心' },
  { key: 'self_deduct', name: '历史自购抵扣' },
  // 支出不是一个 type，而是 direction=-1（捐赠/公益时长/换零钱/退款回收）
  { key: 'expense', name: '支出' },
  // 首单奖励 2026-11-03 下线：不再出现在筛选与文案映射里（后端同步停发）
];

/** 爱心值最多两位小数，展示加千分位（不走 money.fen2yuan，那个是「分 → 元」） */
const fmt = money.groupLove;

/** 毫秒时间戳 → YYYY-MM-DD（L8 到期日展示，不引入额外工具） */
function formatDate(ms) {
  const t = Number(ms) || 0;
  if (!t) return '';
  const dt = new Date(t);
  const p = function (n) { return (n < 10 ? '0' : '') + n; };
  return dt.getFullYear() + '-' + p(dt.getMonth() + 1) + '-' + p(dt.getDate());
}

/**
 * summary 字段统一映射。
 * 爱心页是常驻 tab：从公益时长明细等子页返回时也要刷新，
 * 否则后台刚发放的时长会停留在旧余额（详情页 2、爱心页仍显示 0）。
 */
function loveSummaryPatch(summary) {
  const sum = summary || {};
  const loveRate = Number(sum.loveRate) || 10;
  const giftBalance = Number(sum.giftBalance) || 0;
  const welfareBalance = Number(sum.welfareBalance) || 0;
  const cashBalance = Number(sum.cashBalance) || 0;
  const fenPerHour = Number(sum.durationFenPerHour) || 1000;
  /*
   * 三桶字段是否齐备（P1 三账户卡片的开关）：
   * 必须用 undefined 判存在性而不是 || 0 —— 0 是合法余额，不能当成「缺字段」；
   * 老服务端只下发 balance 时 hasThreeAccounts=false，页面退回旧的单一余额展示，不白屏。
   */
  const hasThreeAccounts = sum.cashBalance !== undefined &&
    sum.giftBalance !== undefined && sum.welfareBalance !== undefined;
  /*
   * 待入账个数：P1 服务端（summaryOf）新追加的可选字段，
   * undefined/null 时不渲染「待入账」行 —— 这是与老服务端的兼容契约，前端不能写死。
   */
  const hasPendingLove = sum.pendingLove !== undefined && sum.pendingLove !== null;
  /*
   * L8：快到期提示。由服务端 summary 下发 expiringLove（数量）与 nextExpireAt（最近到期毫秒）。
   * 老服务端没有这两字段时 hasExpiring=false，页面不渲染提示条（向后兼容）。
   */
  const expiringLove = Number(sum.expiringLove) || 0;
  const nextExpireAt = Number(sum.nextExpireAt) || 0;
  const hasExpiring = expiringLove > 0 && nextExpireAt > 0;
  return {
    balanceText: fmt(sum.balance),
    hasThreeAccounts: hasThreeAccounts,
    giftBalance: giftBalance,
    giftText: fmt(giftBalance),
    welfareBalance: welfareBalance,
    welfareText: fmt(welfareBalance),
    cashBalance: cashBalance,
    cashText: fmt(cashBalance),
    hasPendingLove: hasPendingLove,
    pendingLoveText: hasPendingLove ? fmt(Number(sum.pendingLove) || 0) : '',
    // L8：快到期提示（缺省不渲染）
    hasExpiring: hasExpiring,
    expiringLoveText: hasExpiring ? fmt(expiringLove) : '',
    expireDateText: hasExpiring ? formatDate(nextExpireAt) : '',
    loveExpireDays: Number(sum.loveExpireDays) || 0,
    totalInText: fmt(sum.totalIn),
    totalOutText: fmt(sum.totalOut),
    monthInText: fmt(sum.monthIn),
    recordCount: Number(sum.records || 0),
    loveRate: loveRate,
    rateText: '1 元 = ' + loveRate + ' 爱心值',
    exchangeEnabled: !!sum.exchangeEnabled,
    exchangeMinText: sum.exchangeMinText || '1.00',
    donateEnabled: !!sum.donateEnabled,
    donateMinLove: Number(sum.donateMinLove) || 10,
    dailyStayLove: Number(sum.dailyStayLove) || 0,
    stayStreak7Love: Number(sum.stayStreak7Love) || 0,
    durationEnabled: !!sum.durationEnabled,
    durationVisible: sum.durationVisible !== false,
    durationBalance: Number(sum.durationBalance) || 0,
    durationBalanceText: fmt(Number(sum.durationBalance) || 0),
    durationFenPerHour: fenPerHour,
    durationYuanText: (fenPerHour / 100).toFixed(0),
    durationTiers: Array.isArray(sum.durationTiers) ? sum.durationTiers : [],
  };
}

/** 来源类型 → 图标（复用现有 icon 体系，无 heart 图标时用 star 兜底） */
const TYPE_ICON = {
  commission: 'wallet-green',
  referral: 'gift-green',
  // 自捐拦截本质是一笔资金扣减，用钱包图标；
  // 原先写的 cart-amber 是购物车时期的残留命名，与业务语义无关
  self_deduct: 'wallet-amber',
  buy_bonus: 'star-gold',
  first_order: 'gift-green',
  daily_stay: 'star-gold',
  exchange: 'wallet-ink3',
  exchange_refund: 'refresh-ink3',
  refund_reverse: 'refresh-ink3',
  donate: 'gift-green',
  duration: 'star-gold',
};

Page({
  data: {
    loading: true,
    failed: false,

    // 账户汇总
    balanceText: '0',
    /** 暖心值 = 每日签到获得的爱心值，只能捐赠，不可换零钱（P1 三账户之一） */
    giftBalance: 0,
    giftText: '0',
    /** 公益积分 = 农户收到的暖心值捐赠，只用于公益（买曝光/公益），不可换零钱（P1 三账户之一） */
    welfareBalance: 0,
    welfareText: '0',
    /** 公益余额 = 可换零钱 · 可抵扣 · 可捐赠的部分（P1 三账户之一） */
    cashBalance: 0,
    cashText: '0',
    /** 老服务端缺三桶字段时为 false：退回旧的单一余额展示（不白屏） */
    hasThreeAccounts: false,
    /** 待入账（服务端可选下发 pendingLove）：缺省时不渲染该行 */
    hasPendingLove: false,
    pendingLoveText: '',
    /** L8：即将到期提示（服务端 expiringLove / nextExpireAt 下发，缺省不渲染） */
    hasExpiring: false,
    expiringLoveText: '',
    expireDateText: '',
    loveExpireDays: 0,
    totalInText: '0',
    totalOutText: '0',
    monthInText: '0',
    recordCount: 0,
    loveRate: 10,
    exchangeEnabled: false,
    exchangeTip: LOVE.EXCHANGE_TIP,
    /** 捐赠开关与最小额：服务端 summary 下发，前端不写死 */
    donateEnabled: false,
    donateMinLove: 10,
    /** 签到/连签金额：后台可配，文案不再写死 +10/+50 */
    dailyStayLove: 2,
    stayStreak7Love: 10,
    /** 提现门槛（元） */
    exchangeMinText: '1.00',
    /** 公益时长（2026-11-12）：购物自动发放 + 运营发放，余额随 summary 下发 */
    durationEnabled: false,
    durationVisible: false,
    durationBalance: 0,
    durationBalanceText: '0',
    durationFenPerHour: 1000,
    durationYuanText: '10',
    /** 历史爱心值兑换档位：仅用于兼容旧接口，不再展示选择入口 */
    durationTiers: [],
    // 汇率文案：1 元 → N 爱心值（配置可改，不能写死 10）
    rateText: '1 元 = 10 爱心值',

    // 流水
    tabs: TABS,
    tab: 'all',
    list: [],
    pageNum: 1,
    hasMore: false,
    listLoading: false,
    /** scroll-view 的 refresher 状态：onRefresh 开始时置 true，拉完置 false */
    refreshing: false,
    /** scroll-view 的滚动位置：只在「回到顶部」时改动，用户手动滚动不回写 */
    scrollTop: 0,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'love' }, 'love');
    const self = this;
    this._initialLoad = this.load(true).then(function (res) {
      self._initialLoad = null;
      return res;
    });
  },

  /** v2 起爱心值是 TabBar 第二页：同步选中态（不设的话切回来高亮会停在上一个 tab） */
  onShow: function () {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 1 });
    }
    // 首次显示等流水加载完成后再刷新汇总，避免两个请求乱序覆盖新余额。
    const self = this;
    const refresh = function () { self.refreshSummary(); };
    if (this._initialLoad) this._initialLoad.then(refresh, refresh);
    else refresh();
    // 2026-11-03 客户反馈：tab 页实例常驻，上次滑到下面后从「我的」切回来直接停在页底。
    // 跳子页（兑换/捐赠/时长/小摊）返回时要保留浏览位置，用 _goingSub 区分两种离开。
    if (this._goingSub) {
      this._goingSub = false;
      return;
    }
    // 页面已交给 scroll-view 滚动，wx.pageScrollTo 对 scroll-view 无效，
    // 改成改 scroll-top。scroll-top 只有值变化才生效，所以 0 / 0.01 来回切（都等于在顶部）。
    this.setData({ scrollTop: this.data.scrollTop === 0 ? 0.01 : 0 });
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  /** scroll-view 的下拉刷新（bindrefresherrefresh）。页面级 onPullDownRefresh 已关闭 */
  onRefresh: function () {
    const self = this;
    this.setData({ refreshing: true });
    this.load(true).then(function () {
      self.setData({ refreshing: false });
    });
  },

  /** 仅刷新汇总（余额 / 公益时长），不重载流水，也不打断当前浏览位置 */
  refreshSummary: function () {
    const self = this;
    return api.getLoveSummary()
      .then(function (sum) {
        self.setData(loveSummaryPatch(sum));
        return sum;
      })
      .catch(function () {
        return null;
      });
  },

  /** scroll-view 的触底加载（bindscrolltolower） */
  onReachBottom: function () {
    if (!this.data.hasMore || this.data.listLoading) return;
    this.load(false);
  },

  /**
   * 拉流水（响应体随页带 summary，翻页时余额不必再打一次接口）
   * @param {boolean} reset 是否从第一页开始
   */
  load: function (reset) {
    const self = this;
    if (this.data.listLoading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ listLoading: true, failed: false });

    return api
      .getLoveRecords({ pageNum: pageNum, pageSize: PAGE_SIZE, type: this.data.tab })
      .then(function (res) {
        const sum = (res && res.summary) || {};
        const rows = ((res && res.list) || []).map(function (t) {
          /*
           * 正负号只由 direction 决定（问题8）：
           * 「每日暖心」是收入（direction=1），必须显示 +2，不能算成消耗。
           * 优先用服务端下发的 sign（txView 已带），缺失时按 Number(direction) 兜底 ——
           * 老数据 direction 可能是字符串 '1'，用 === 1 会恒为 false 把收入显示成减号。
           */
          var isIn = Number(t.direction) === 1;
          return Object.assign({}, t, {
            icon: TYPE_ICON[t.type] || 'star-gold',
            sign: t.sign || (isIn ? '+' : '-'),
            amountText: t.amountText || (isIn ? '+' : '-') + fmt(t.amount),
            balanceAfterText: fmt(t.balanceAfter),
            // 流水里只有收入带换算基数；消耗（兑换）不展示基数
            hasBase: isIn && Number(t.baseFen) > 0,
            rateText: '1 元 = ' + (t.loveRate || 10) + ' 爱心值',
            /*
             * 2026-12-14（问题7-2）：wxml 里的折算说明要写
             * 「消费金额 ¥0.98，按 1 元 = 10 爱心值折算」——
             * 需要单独一个纯数字的汇率，不能直接用 rateText（那是整句文案）。
             * 原来 wxml 写 `¥{{baseText}} × {{rateText}}` 会拼成
             * 「¥0.98 × 1 元 = 10 爱心值」这种自相矛盾的句子。
             */
            rateValue: Number(t.loveRate || 10),
            orderNoText: String(t.refNo || '').indexOf(':') > -1
              ? String(t.refNo).split(':')[0]
              : '',
            // 暖心值专属：只能捐赠，不可换零钱（设计稿 M31 标「仅可捐赠」）
            giftOnly: t.type === 'daily_stay',
            /*
             * L8：有效期。服务端流水带 expireAt（0/缺省 = 永久有效）。
             * 只给「还没过期且确实带有效期」的收入行显示「有效期至」。
             */
            expireText: Number(t.expireAt) > 0 ? formatDate(t.expireAt) : '',
            expireExpired: Number(t.expireAt) > 0 && Number(t.expireAt) <= Date.now(),
          });
        });

        self.setData(Object.assign({
          loading: false,
          failed: false,
          listLoading: false,
          list: reset ? rows : self.data.list.concat(rows),
          pageNum: pageNum,
          hasMore: !!(res && res.hasMore),
        }, loveSummaryPatch(sum)));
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
    this.setData({ tab: key, list: [], pageNum: 1 });
    track.track('love_tab', { tab: key }, 'love');
    this.load(true);
  },

  onRetry: function () {
    this.setData({ loading: true });
    this.load(true);
  },

  /**
   * 兑换入口：接口可用就真跳兑换页，不可用才出「即将开放」提示。
   *
   * 开关读服务端下发的 exchangeEnabled（运营端可临时停兑），
   * 不用 config.LOVE.EXCHANGE_PLACEHOLDER —— 那是开发期的常量，
   * 拿它当运行开关会导致「后端关了、前端还能点进去提交」。
   */
  onExchange: function () {
    track.track('love_exchange_tap', { enabled: this.data.exchangeEnabled }, 'love');
    if (this.data.exchangeEnabled) {
      this._goingSub = true;
      wx.navigateTo({ url: '/pages/love-exchange/index' });
      return;
    }
    wx.showModal({
      title: '兑换即将开放',
      content: this.data.exchangeTip,
      showCancel: false,
      confirmText: '知道了',
    });
  },

  /**
   * 捐赠入口：开放就进捐赠页，未开放给说明。
   * 开关同样读服务端下发（summary.donateEnabled），不写死。
   */
  onGoDonate: function () {
    track.track('love_donate_tap', { enabled: this.data.donateEnabled }, 'love');
    if (this.data.donateEnabled) {
      this._goingSub = true;
      wx.navigateTo({ url: '/pages/love-donate-entry/index' });
      return;
    }
    wx.showModal({
      title: '捐赠即将开放',
      content: '爱心捐赠功能正在准备中，开放后可以把爱心值捐给助残项目。',
      showCancel: false,
      confirmText: '知道了',
    });
  },

  /**
   * 公益时长入口：开放就进时长页，未开放给说明。
   * 对外一律叫「公益时长」，不出现「志愿」等关联词。
   */
  onGoDuration: function () {
    track.track('love_duration_tap', { enabled: this.data.durationVisible }, 'love');
    if (this.data.durationVisible) {
      this._goingSub = true;
      wx.navigateTo({ url: '/pages/love-duration/index' });
      return;
    }
    wx.showModal({
      title: '公益时长即将开放',
      content: '购物确认收货后会自动发放公益时长，运营也会不定期发放，开放后可以在这里查看。',
      showCancel: false,
      confirmText: '知道了',
    });
  },

  /** 去分销页看佣金来源 */
  onGoDistribute: function () {
    this._goingSub = true;
    wx.navigateTo({ url: '/pages/distribute/index' });
  },
});

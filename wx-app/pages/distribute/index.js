/**
 * 我的小摊（卖货人视角，原型 v2 第一屏 + 第二屏合并）
 *
 * 与旧「我的分销」的区别，全部来自客户那句话：
 *   「客户卖的从来不是萝卜干，是『我帮到了一个人』。」
 * 所以这一页不摆账本，摆的是「我这个月帮成了几单、攒了多少爱心值、还有什么可以分享」。
 *
 * 口径：
 *   - 全页只谈爱心值，不谈钱。金额（分）留在服务端，接口只给已折算好的爱心值整数
 *   - 待入账 = 已赚到但还没写进余额的部分（冻结中 + 到点未跑批），由服务端 pendingOf 判定
 *   - 比例未配置时，分享位的「成交约赚 X」显示「比例待配置」，绝不猜一个数
 *   - 现金出口只有「换零钱」（批次 3），本页任何位置不出现提现入口
 *   - 每款商品的入口是「生成海报」（原型第三屏），不是直接转发卡片
 *
 * 文案红线（原型 v2）：卖货人端不出现「佣金 / 返利 / 代理 / 上级 / 下级 / 团队 / 层级 / 下线」。
 * 这不只是措辞偏好——这些词出现在页面里就是将来被认定传销的书面证据。
 *
 * 注：本页不是 tab 页（tabBar 仍是 故事 / 我的爱心 / 我的），从「我的」进入。
 */

const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');

/** 最近流水取几条：一屏能看到，又不至于把页面拉太长 */
const RECENT_SIZE = 5;

/** 选品货架每页条数：两列卡片正好 5~6 屏滚动余量，也和后端契约默认一致 */
const SHELF_PAGE_SIZE = 20;
/** 布局记忆的 storage key：用户选了列表模式，下次进来还是列表 */
const VIEW_KEY = 'xz_stall_view';

/** 快捷榜单 chips：与后端 shareGoodsPage 的 sort 枚举一一对应 */
const QUICK_TABS = [
  { key: 'love_desc', name: '为你推荐' },
  { key: 'sales', name: '卖得最好' },
  { key: 'price_asc', name: '价格最低' },
  { key: 'new', name: '最新上架' },
];

/** 价格快捷档（元；max 0 = 不设上限），与筛选抽屉的自定义输入共用一份筛选条件 */
const PRICE_STEPS = [
  { min: 0, max: 20, label: '20 元以下' },
  { min: 20, max: 50, label: '20 ~ 50 元' },
  { min: 50, max: 100, label: '50 ~ 100 元' },
  { min: 100, max: 0, label: '100 元以上' },
];

Page({
  data: {
    loading: true,
    failed: false,
    submitting: false,

    /** 吸顶工具条的 top = 自定义导航总高，随机型变，onLoad 里算 */
    navTopPx: 64,

    // 爱心值卡
    monthInText: '0',
    balanceText: '0',
    /** 可换零钱部分（签到积分不计入） */
    exchangeableText: '0',
    yuanText: '0.00',
    loveRate: 10,

    // 三个数
    monthOrderCount: 0,
    pendingLoveText: '0',
    pendingCount: 0,
    nextFreezeText: '',
    inviteeCount: 0,
    /** 已绑定我推荐码的好友（脱敏昵称 + 绑定时间 + 贡献） */
    invitees: [],

    // 收益构成（近 30 天）
    earnTotalText: '0',
    earnSelfText: '0',
    earnSelfCount: 0,
    earnReferralText: '0',
    earnReferralCount: 0,

    // 去分享（精选位已由选品货架接管，/me 的 shareGoods 不再往页面上摆）
    shareGoods: [],

    // ---------- 选品货架 ----------
    quickTabs: QUICK_TABS,
    priceSteps: PRICE_STEPS,
    shelf: {
      inited: false,        // 首次加载是否已完成（骨架屏用）
      keywordInput: '',     // 搜索框实时值（未应用）
      keyword: '',          // 已应用的关键词
      quick: 'love_desc',
      farmerId: 0,
      categoryKey: '',
      priceMin: 0,
      priceMax: 0,
      view: 'grid',
      list: [],
      total: 0,
      pageNum: 1,
      hasMore: false,
      loading: false,       // 首屏 / 筛选变更中的加载
      loadingMore: false,   // 触底追加载
      failed: false,        // 货架请求失败；不能伪装成“暂时没有商品”
      fallback: false,      // 货架失败时回落到 /me 精选商品（页面会有明确提示，不冒充全量）
      farmers: [],
      categories: [],
    },
    /** 当前是否有生效中的筛选（价格/分类/关键词），决定「筛选」按钮的高亮 */
    hasFilter: false,

    // 筛选抽屉（草稿态：只有点「确定」才写回 shelf，取消不改变当前列表）
    showFilter: false,
    filterPriceIdx: -1,     // 快捷档选中下标（自定义输入时置 -1）
    inputPriceMin: '',
    inputPriceMax: '',
    filterCategoryKey: '',

    // 推荐码 / 推荐人
    inviteCode: '',
    bound: false,
    inviterNickname: '',
    inviterBindTimeText: '',
    inputCode: '',
    showBind: false,

    // 最近流水
    recent: [],

    // 规则
    rateText: '未配置',
    rateConfigured: false,
    freezeDaysText: '7',
    rulesNote: '',
  },

  onLoad: function () {
    // 吸顶工具条的 top 要贴着自定义导航底部（导航高度随机型变）
    let navTopPx = 64;
    try {
      const g = (getApp() && getApp().globalData) || {};
      navTopPx = (g.navTotalHeight || 64) + 2;
    } catch (e) {}

    // 布局记忆：上次选了列表模式就还是列表
    let view = 'grid';
    try {
      const saved = wx.getStorageSync(VIEW_KEY);
      if (saved === 'list' || saved === 'grid') view = saved;
    } catch (e) {}

    this.setData({
      navTopPx: navTopPx,
      'shelf.view': view,
    });

    track.track('page_view', { pageName: 'stall' }, 'distribute');
    this.loadAll();
    this.loadShelf(true);
  },

  onShow: function () {
    // 从爱心值页返回时刷新：刚解冻到账的会变
    if (!this.data.loading) this.loadAll();
    // 页面可能留在页面栈中；后台刚上架商品或上次恰逢部署时，重新拉一次货架。
    // fallback 也视为未加载完整：下次进入要尝试恢复真实货架，不能一直停在精选 4 件。
    if (!this.data.shelf.loading &&
        (!this.data.shelf.inited || this.data.shelf.total === 0 || this.data.shelf.fallback)) {
      this.loadShelf(true);
    }
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    Promise.all([this.loadAll(), this.loadShelf(true)]).then(function () {
      wx.stopPullDownRefresh();
    });
  },

  /** 触底追加载：货架是页面上唯一可能很长的列表 */
  onReachBottom: function () {
    const shelf = this.data.shelf;
    if (this.data.showFilter || !shelf.hasMore || shelf.loadingMore || shelf.loading) return;
    this.loadShelf(false);
  },

  /** 拉小摊数据 + 最近流水（两个请求，互不阻塞渲染） */
  loadAll: function () {
    const self = this;
    this.setData({ failed: false });

    return Promise.all([
      api.getDistributeMe(),
      api.getLoveRecords({ pageNum: 1, pageSize: RECENT_SIZE }),
      api.getDistributeInvites(),
    ])
      .then(function (res) {
        const me = res[0] || {};
        const rec = res[1] || {};
        const inv = res[2] || {};
        const love = me.love || {};
        const stall = me.stall || {};
        const earn = me.earn30 || {};
        const rules = me.rules || {};
        const mappedShareGoods = (me.shareGoods || []).map(function (g) {
          return Object.assign({}, g, {
            loveLabel: g.love === null || g.love === undefined
              ? '配置后可见'
              : '预计可得 ' + money.groupLove(g.love) + ' 爱心值',
          });
        });
        const updates = {

          loading: false,
          failed: false,

          monthInText: money.groupLove(love.monthIn),
          balanceText: money.groupLove(love.balance),
          exchangeableText: money.groupLove(
            love.exchangeableBalance === undefined ? love.balance : love.exchangeableBalance
          ),
          yuanText: love.yuanText || '0.00',
          loveRate: love.loveRate || rules.loveRate || 10,

          monthOrderCount: stall.monthOrderCount || 0,
          pendingLoveText: money.groupLove(stall.pendingLove),
          pendingCount: stall.pendingCount || 0,
          nextFreezeText: stall.nextFreezeText || '',
          inviteeCount: stall.inviteeCount || 0,
          invitees: (inv.list || []).map(function (it) {
            return Object.assign({}, it, {
              initial: String(it.nickname || '爱').slice(-1),
              loveText: money.groupLove(it.amountLove),
            });
          }),

          earnTotalText: money.groupLove(earn.total),
          earnSelfText: money.groupLove(earn.selfLove),
          earnSelfCount: earn.selfCount || 0,
          earnReferralText: money.groupLove(earn.referralLove),
          earnReferralCount: earn.referralCount || 0,

          // 精选位已被选品货架接管；shareGoods 仍在响应里但不再上屏
          shareGoods: mappedShareGoods,

          inviteCode: me.inviteCode || '',
          bound: !!me.bound,
          inviterNickname: (me.inviter && me.inviter.nickname) || '',
          inviterBindTimeText: (me.inviter && me.inviter.bindTimeText) || '',

          recent: (rec.list || []).map(function (t) {
            return Object.assign({}, t, {
              amountText: money.groupLove(t.amount),
              out: t.direction === -1,
            });
          }),

          rateText: rules.rateText || '未配置',
          rateConfigured: !!rules.rateConfigured,
          freezeDaysText: String(rules.freezeDays || 7),
          rulesNote: rules.note || '',
        };
        self.setData(updates);
        /*
         * 货架可能先于 /me 返回失败（此时还没有精选商品可兜底）。
         * /me 到了以后重试一次：成功就展示完整货架，失败则由 loadShelf
         * 用带明确标记的精选兜底，不能在这里静默塞 4 件商品冒充货架。
         */
        if (self.data.shelf.failed && !self.data.shelf.list.length) {
          self.loadShelf(true);
        }
        return me;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  onRetry: function () {
    this.setData({ loading: true });
    this.loadAll();
  },

  /** 弹层内容区阻止冒泡 */
  noop: function () {},

  // ---------- 爱心值出口 ----------
  /** 换零钱：走真实爱心值兑换页（门槛/开关由服务端 summary 下发） */
  onExchange: function () {
    track.track('stall_exchange_click', {}, 'distribute');
    wx.navigateTo({ url: '/pages/love-exchange/index' });
  },

  /** 捐赠：走真实捐赠页；可兑桶捐赠后农户可提现，签到桶只能进公益积分 */
  onDonate: function () {
    track.track('stall_donate_click', {}, 'distribute');
    wx.navigateTo({ url: '/pages/love-donate/index?from=distribute' });
  },

  onOpenLove: function () {
    // 爱心值页是 tabBar 页：navigateTo 会静默失败，必须 switchTab
    wx.switchTab({ url: '/pages/love/index' });
  },

  // ---------- 分享 ----------
  /**
   * 分享给好友（转发卡片）：链接带推荐码，好友点进来就能建立推荐关系。
   *
   * 2026-11-26（修复①）：商品来源优先取「分享按钮的 data-id」。
   * 原来只从 e.target.dataset 取 goodsId，但卡片上没有分享按钮（只有「生成海报」），
   * 用户只能走右上角菜单 —— 那时 dataset 为空 → goodsId=0 → 回落首页，
   * 于是「去分享」永远看不到商品。
   * 现在卡片上有 open-type="share" 按钮，e.target.dataset.id 会带上具体商品；
   * 右上角菜单分享仍回落到首页（无具体商品时不应生成 goodsId=0 的死链）。
   */
  onShareAppMessage: function (e) {
    const ds = (e && e.target && e.target.dataset) || {};
    const goodsId = Number(ds.id || 0);
    const code = this.data.inviteCode;
    // 从右上角菜单分享时没有具体商品，回落到故事流，不要生成 goodsId=0 的死链接
    const base = goodsId ? '/pages/goods-detail/index?goodsId=' + goodsId : '/pages/home/index';
    const sep = base.indexOf('?') > -1 ? '&' : '?';
    const url = code ? base + sep + 'inviteCode=' + code : base;
    const good = (this.data.shelf.list || []).filter(function (g) {
      return Number(g.goodsId) === goodsId;
    })[0] || (this.data.shareGoods || []).filter(function (g) {
      return Number(g.goodsId) === goodsId;
    })[0];

    track.track('stall_share', { goodsId: goodsId }, 'distribute');
    return {
      title: good ? good.name + '　我在小摊上帮卖这个' : '乡善集 · 一件农产品背后是一户人家',
      path: url,
      imageUrl: (good && good.mainImage) || '',
    };
  },

  /**
   * 生成海报（原型第三屏）
   * 原型的小摊里每款商品就一个「生成海报」按钮：海报才是能带走、能二次传播的东西，
   * 直接转发卡片只能在当前会话里活着。
   */
  onPoster: function (e) {
    const goodsId = Number(e.currentTarget.dataset.id || 0);
    if (!goodsId) return;
    track.track('stall_poster_click', { goodsId: goodsId }, 'distribute');
    wx.navigateTo({ url: '/pages/poster/index?goodsId=' + goodsId });
  },

  // ---------- 选品货架 ----------
  /** 当前筛选是否为空（决定筛选按钮高亮与「重置」可用性） */
  shelfHasFilter: function (s) {
    return !!(s.keyword || s.categoryKey || Number(s.priceMin) > 0 || Number(s.priceMax) > 0 || Number(s.farmerId) > 0);
  },

  /** 把货架状态映射成接口参数（priceMin/priceMax 单位是元，0 = 不限） */
  shelfQuery: function (pageNum) {
    const s = this.data.shelf;
    return {
      pageNum: pageNum,
      pageSize: SHELF_PAGE_SIZE,
      keyword: s.keyword || undefined,
      farmerId: s.farmerId || undefined,
      categoryKey: s.categoryKey || undefined,
      priceMin: Number(s.priceMin) > 0 ? s.priceMin : undefined,
      priceMax: Number(s.priceMax) > 0 ? s.priceMax : undefined,
      sort: s.quick,
    };
  },

  /**
   * 拉货架数据。reset=true 时回第 1 页并整表刷新（筛选变更）；
   * 否则追加下一页（触底）。首屏与 /me 主数据并行，互不阻塞。
   */
  loadShelf: function (reset) {
    const self = this;
    const shelf = this.data.shelf;
    const pageNum = reset ? 1 : shelf.pageNum + 1;
    /*
     * 请求序号：用户快速切换农户/全部时，先发的筛选请求可能后到。
     * 没有序号时慢请求会把「全部」的新结果覆盖成空列表 —— 点了别人店铺为 0、
     * 再点全部也空了（2026-11-16 反馈）。只认最后一次请求的结果。
     */
    const seq = (this._shelfSeq || 0) + 1;
    this._shelfSeq = seq;

    this.setData(reset
      ? { 'shelf.loading': true, 'shelf.pageNum': 1 }
      : { 'shelf.loadingMore': true });

    return api.getShareGoods(this.shelfQuery(pageNum))
      .then(function (r) {
        if (seq !== self._shelfSeq) return null;
        let items = (r.list || []).map(function (g) {
          return Object.assign({}, g, {
            loveLabel: g.love === null || g.love === undefined
              ? '配置后可见'
              : '预计可得 ' + money.groupLove(g.love) + ' 爱心值',
          });
        });
        const total = Number(r.total || 0);
        /*
         * 这里以前会把接口返回的空列表替换成「我的小摊」顶部那 4 个精选商品，
         * 让人误以为货架只有 4 件；接口真失败时也一样。空就是空，
         * 失败就显示失败态 + 重试，不能拿另一份数据糊过去（2026-11-13 客户反馈）。
         */
        const next = {
          'shelf.inited': true,
          'shelf.loading': false,
          'shelf.loadingMore': false,
          'shelf.failed': false,
          'shelf.fallback': false,
          'shelf.pageNum': r.pageNum || pageNum,
          'shelf.total': total,
          'shelf.hasMore': total > items.length ? !!r.hasMore : false,
          'shelf.list': reset ? items : shelf.list.concat(items),
          'shelf.farmers': r.farmers && r.farmers.length ? r.farmers : shelf.farmers,
          'shelf.categories': r.categories && r.categories.length ? r.categories : shelf.categories,
        };
        self.setData(next);
        return r;
      })
      .catch(function () {
        if (seq !== self._shelfSeq) return null;
        const current = self.data.shelf;
        const hasList = current.list.length > 0;
        // 追加失败不打断已有内容；首屏失败显示可重试的失败态。
        // 首屏失败时不要把 inited 置 true，否则 onShow / 下次进入都不会自动重试。
        if (!hasList && !self.shelfHasFilter(self.data.shelf) && (self.data.shareGoods || []).length) {
          // 货架接口异常时仍要给用户能分享的商品：回落到 /me 的精选，
          // 但必须明确标注「精选」，并在页面上提供重新加载入口，不能冒充全量货架。
          const fallback = self.data.shareGoods.map(function (g) {
            return Object.assign({}, g, {
              loveLabel: g.love === null || g.love === undefined
                ? '配置后可见'
                : '预计可得 ' + money.groupLove(g.love) + ' 爱心值',
            });
          });
          self.setData({
            'shelf.inited': true,
            'shelf.failed': false,
            'shelf.fallback': true,
            'shelf.list': fallback,
            'shelf.total': fallback.length,
            'shelf.hasMore': false,
            'shelf.loading': false,
            'shelf.loadingMore': false,
          });
          return null;
        }
        self.setData({
          'shelf.inited': hasList ? true : false,
          'shelf.loading': false,
          'shelf.loadingMore': false,
          'shelf.failed': !hasList,
          // 追加/筛选失败时保留原有列表；如果原来就是精选兜底，提示也不能消失
          'shelf.fallback': hasList ? !!current.fallback : false,
        });
        return null;
      });
  },

  onRetryShelf: function () {
    this.loadShelf(true);
  },

  /** 搜索框输入（只存实时值，确认时才请求 —— 打字每敲一键都请求是流量灾难） */
  onShelfSearchInput: function (e) {
    this.setData({ 'shelf.keywordInput': e.detail.value });
  },

  /** 键盘「搜索」确认 */
  onShelfSearchConfirm: function () {
    this.applyShelfKeyword(this.data.shelf.keywordInput);
  },

  onShelfSearchClear: function () {
    this.setData({ 'shelf.keywordInput': '' });
    this.applyShelfKeyword('');
  },

  applyShelfKeyword: function (kw) {
    const v = String(kw || '').trim();
    this.setData({ 'shelf.keyword': v, 'shelf.keywordInput': v });
    // 搜索也是筛选条件：漏了这一步，筛选按钮的高亮/「重置」状态会与列表不一致
    this.syncHasFilter();
    track.track('stall_search', { keyword: v }, 'distribute');
    this.loadShelf(true);
  },

  /** 快捷榜单 chips */
  onQuickTap: function (e) {
    const key = e.currentTarget.dataset.key;
    if (!key || key === this.data.shelf.quick) return;
    this.setData({ 'shelf.quick': key });
    track.track('stall_quick', { sort: key }, 'distribute');
    this.loadShelf(true);
  },

  /** 农户横滑：再点同一个 = 取消回到全部 */
  onFarmerTap: function (e) {
    const id = Number(e.currentTarget.dataset.id || 0);
    const next = id === this.data.shelf.farmerId ? 0 : id;
    this.setData({ 'shelf.farmerId': next });
    this.syncHasFilter();
    if (next) track.track('stall_farmer_filter', { farmerId: next }, 'distribute');
    this.loadShelf(true);
  },

  /** 网格 ⇄ 列表，选择记在本地 */
  onToggleView: function () {
    const next = this.data.shelf.view === 'grid' ? 'list' : 'grid';
    this.setData({ 'shelf.view': next });
    try { wx.setStorageSync(VIEW_KEY, next); } catch (e) {}
    track.track('stall_view_switch', { view: next }, 'distribute');
  },

  /** 整卡点击进商品详情（海报按钮单独 catchtap，不冒泡） */
  onGoodsTap: function (e) {
    const goodsId = Number(e.currentTarget.dataset.id || 0);
    if (!goodsId) return;
    track.track('stall_goods_open', { goodsId: goodsId }, 'distribute');
    wx.navigateTo({ url: '/pages/goods-detail/index?goodsId=' + goodsId });
  },

  // ---------- 筛选抽屉 ----------
  onOpenFilter: function () {
    const s = this.data.shelf;
    // 打开时把已生效的条件回填进抽屉，所见即所筛
    const idx = PRICE_STEPS.findIndex(function (p) {
      return Number(s.priceMin) === p.min && Number(s.priceMax) === p.max && (p.min || p.max);
    });
    this.setData({
      showFilter: true,
      filterPriceIdx: idx,
      inputPriceMin: Number(s.priceMin) > 0 ? String(s.priceMin) : '',
      inputPriceMax: Number(s.priceMax) > 0 ? String(s.priceMax) : '',
      filterCategoryKey: s.categoryKey || '',
    });
  },

  onCloseFilter: function () {
    this.setData({ showFilter: false });
  },

  onPickPriceIdx: function (e) {
    const idx = Number(e.currentTarget.dataset.idx);
    // 再点一次取消该档；选了快捷档就清掉自定义输入，避免两套条件打架
    const next = idx === this.data.filterPriceIdx ? -1 : idx;
    this.setData({ filterPriceIdx: next, inputPriceMin: '', inputPriceMax: '' });
  },

  onInputPriceMin: function (e) {
    this.setData({ inputPriceMin: e.detail.value, filterPriceIdx: -1 });
  },

  onInputPriceMax: function (e) {
    this.setData({ inputPriceMax: e.detail.value, filterPriceIdx: -1 });
  },

  onPickCategory: function (e) {
    const key = e.currentTarget.dataset.key || '';
    const next = key === this.data.filterCategoryKey ? '' : key;
    this.setData({ filterCategoryKey: next });
  },

  onResetFilter: function () {
    // 只重置草稿，点「确定」才真正清掉当前筛选；取消不会改变列表
    this.setData({
      filterPriceIdx: -1,
      inputPriceMin: '',
      inputPriceMax: '',
      filterCategoryKey: '',
    });
  },

  onApplyFilter: function () {
    // 快捷档与自定义输入二选一：有快捷档用快捷档，否则用输入
    const idx = this.data.filterPriceIdx;
    let priceMin = 0;
    let priceMax = 0;
    if (idx > -1 && PRICE_STEPS[idx]) {
      priceMin = PRICE_STEPS[idx].min;
      priceMax = PRICE_STEPS[idx].max;
    } else {
      const min = Math.max(0, Number(this.data.inputPriceMin) || 0);
      const max = Math.max(0, Number(this.data.inputPriceMax) || 0);
      // 输反了自动对调：用户意图明显是「区间」，别报错打断
      priceMin = Math.min(min, max);
      priceMax = Math.max(min, max);
    }
    this.setData({
      showFilter: false,
      'shelf.priceMin': priceMin,
      'shelf.priceMax': priceMax,
      'shelf.categoryKey': this.data.filterCategoryKey || '',
      inputPriceMin: priceMin ? String(priceMin) : '',
      inputPriceMax: priceMax ? String(priceMax) : '',
    });
    this.syncHasFilter();
    track.track('stall_filter_apply', {
      priceMin: priceMin || 0, priceMax: priceMax || 0,
      categoryKey: this.data.filterCategoryKey || '',
    }, 'distribute');
    this.loadShelf(true);
  },

  syncHasFilter: function () {
    this.setData({ hasFilter: this.shelfHasFilter(this.data.shelf) });
  },

  // ---------- 推荐码 ----------
  onCopyCode: function () {
    const code = this.data.inviteCode;
    if (!code) return;
    wx.setClipboardData({
      data: code,
      success: function () {
        wx.showToast({ title: '推荐码已复制', icon: 'none' });
      },
    });
  },

  onOpenBind: function () {
    if (this.data.bound) {
      wx.showToast({ title: '已绑定推荐人，不可更改', icon: 'none' });
      return;
    }
    this.setData({ showBind: true });
  },

  onCloseBind: function () {
    this.setData({ showBind: false, inputCode: '' });
  },

  onInputCode: function (e) {
    // 统一大写、去空格：用户多是看着截图手敲，容易带空格
    const v = String(e.detail.value || '').toUpperCase().replace(/\s/g, '').slice(0, 6);
    this.setData({ inputCode: v });
  },

  onSubmitBind: function () {
    const self = this;
    const code = this.data.inputCode;
    if (this.data.submitting) return Promise.resolve();
    if (!code) {
      wx.showToast({ title: '请输入推荐码', icon: 'none' });
      return Promise.resolve();
    }
    this.setData({ submitting: true });
    return api
      .bindDistributeInvite({ inviteCode: code })
      .then(function () {
        track.track('stall_bind', {}, 'distribute');
        wx.showToast({ title: '绑定成功', icon: 'success' });
        self.setData({ showBind: false, inputCode: '' });
        return self.loadAll();
      })
      .catch(function (err) {
        wx.showToast({ title: (err && err.message) || '绑定失败', icon: 'none' });
      })
      .then(function () {
        self.setData({ submitting: false });
      });
  },
});

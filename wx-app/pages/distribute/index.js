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

Page({
  data: {
    loading: true,
    failed: false,
    submitting: false,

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
    earnDeductText: '0',
    earnDeductCount: 0,

    // 去分享
    shareGoods: [],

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
    track.track('page_view', { pageName: 'stall' }, 'distribute');
    this.loadAll();
  },

  onShow: function () {
    // 从爱心值页返回时刷新：刚解冻到账的会变
    if (!this.data.loading) this.loadAll();
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    this.loadAll().then(function () {
      wx.stopPullDownRefresh();
    });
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

        self.setData({
          loading: false,
          failed: false,

          monthInText: money.groupInt(love.monthIn),
          balanceText: money.groupInt(love.balance),
          exchangeableText: money.groupInt(
            love.exchangeableBalance === undefined ? love.balance : love.exchangeableBalance
          ),
          yuanText: love.yuanText || '0.00',
          loveRate: love.loveRate || rules.loveRate || 10,

          monthOrderCount: stall.monthOrderCount || 0,
          pendingLoveText: money.groupInt(stall.pendingLove),
          pendingCount: stall.pendingCount || 0,
          nextFreezeText: stall.nextFreezeText || '',
          inviteeCount: stall.inviteeCount || 0,
          invitees: (inv.list || []).map(function (it) {
            return Object.assign({}, it, {
              initial: String(it.nickname || '爱').slice(-1),
              loveText: money.groupInt(it.amountLove),
            });
          }),

          earnTotalText: money.groupInt(earn.total),
          earnSelfText: money.groupInt(earn.selfLove),
          earnSelfCount: earn.selfCount || 0,
          earnReferralText: money.groupInt(earn.referralLove),
          earnReferralCount: earn.referralCount || 0,
          earnDeductText: money.groupInt(earn.selfDeductLove),
          earnDeductCount: earn.selfDeductCount || 0,

          shareGoods: (me.shareGoods || []).map(function (g) {
            return Object.assign({}, g, {
              // 比例未配置时 love 是 null：不编数字，明确告诉用户为什么看不到
              loveLabel: g.love === null || g.love === undefined
                ? '配置后可见'
                : '成交约 ' + money.groupInt(g.love) + ' 爱心值',
            });
          }),

          inviteCode: me.inviteCode || '',
          bound: !!me.bound,
          inviterNickname: (me.inviter && me.inviter.nickname) || '',
          inviterBindTimeText: (me.inviter && me.inviter.bindTimeText) || '',

          recent: (rec.list || []).map(function (t) {
            return Object.assign({}, t, {
              amountText: money.groupInt(t.amount),
              out: t.direction === -1,
            });
          }),

          rateText: rules.rateText || '未配置',
          rateConfigured: !!rules.rateConfigured,
          freezeDaysText: String(rules.freezeDays || 7),
          rulesNote: rules.note || '',
        });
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
  /** 换零钱：接口属批次 3，这里只给明确预期，不做假按钮 */
  onExchange: function () {
    track.track('stall_exchange_click', {}, 'distribute');
    wx.showToast({ title: '换零钱即将开放', icon: 'none' });
  },

  /** 捐赠：同样等批次 3 的接口 */
  onDonate: function () {
    track.track('stall_donate_click', {}, 'distribute');
    wx.showToast({ title: '捐赠即将开放', icon: 'none' });
  },

  onOpenLove: function () {
    // 爱心值页是 tabBar 页：navigateTo 会静默失败，必须 switchTab
    wx.switchTab({ url: '/pages/love/index' });
  },

  // ---------- 分享 ----------
  /**
   * 分享给好友（不做海报：海报要正式 AppID 才能出小程序码，见待办）
   * 链接带上推荐码，好友点进来就能建立推荐关系。
   */
  onShareAppMessage: function (e) {
    const ds = (e && e.target && e.target.dataset) || {};
    const goodsId = Number(ds.id || 0);
    const code = this.data.inviteCode;
    const base = '/pages/goods-detail/index?goodsId=' + goodsId;
    const url = code ? base + '&inviteCode=' + code : base;
    const good = (this.data.shareGoods || []).filter(function (g) {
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

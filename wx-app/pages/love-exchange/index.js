/**
 * 换零钱（爱心值 → 现金）
 *
 * 口径（客户 2026-10-27 拍板）：
 *   - 1 元 = 10 爱心值，与入账汇率同向（读 summary.loveRate，配置可改，不写死 10）
 *   - 最低起兑 1 元（summary.exchangeMinFen），单笔上限默认不限（exchangeMaxFen = 0）
 *   - **只兑整数元**：爱心值是整数个，允许角分就会出现「1.23 元 = 12.3 个爱心值」，
 *     四舍五入等于平台暗补或暗扣，账永远对不平。余数留在账户里，下次再兑
 *
 * 分工：
 *   - 页面上的校验只负责「别让用户白点一次」；
 *   - 真正的校验（整数元 / 起兑额 / 上限 / 余额）全在服务端，报错文案直接透传
 *
 * 单轨：这是爱心值唯一的现金出口，不出现「提现」二字。
 */

const api = require('../../api/mp');
const config = require('../../config/index');
const money = require('../../utils/money');
const track = require('../../utils/track');

const LOVE = config.LOVE;
const PAGE_SIZE = LOVE.PAGE_SIZE || 10;

/** 兑换单状态：0 待打款 / 1 已打款 / 2 已拒绝（与后端 EXCHANGE_STATUS 同值） */
const STATUS_TONE = { 0: 'amber', 1: 'green', 2: 'ink' };

Page({
  data: {
    loading: true,
    failed: false,

    // 账户
    balance: 0,
    balanceText: '0',
    /** 可换零钱部分（不含签到积分） */
    exchangeable: 0,
    exchangeableText: '0',
    /** 仅可捐赠的签到积分 */
    giftBalance: 0,
    giftText: '0',
    loveRate: 10,
    rateText: '1 元 = 10 爱心值',
    /** 起兑额（元，整数）：minFen 是 100 的倍数，除下来一定是整数 */
    minYuan: 1,
    minText: '1.00',
    /** 单笔上限（分），0 = 不限 */
    maxFen: 0,
    maxYuanText: '',
    /** 当前余额最多能兑几元（整除，余数留账户） */
    maxYuan: 0,
    canExchange: false,
    /** 余额不够起兑额时的说明 */
    shortTip: '',

    // 输入
    amount: '',
    amountText: '',
    /** 本次预计扣减的爱心值 */
    loveAmount: 0,
    loveAmountText: '0',
    inputTip: '',

    /*
     * 收款账户（2026-11-13 补）
     *
     * 平台是人工转账：只知道「用户兑了多少钱」不够，还必须知道「打给谁、打到哪」。
     * 此处采集后随申请落库，运营端兑换单与打款弹窗会展示并核对。
     */
    payeeType: 'wechat',
    payeeName: '',
    payeeAccount: '',
    payeePhone: '',
    /** 收款账户的校验提示；空串 = 通过 */
    payeeTip: '',
    /** 收款信息是否已填齐（决定提交按钮是否可点） */
    payeeReady: false,

    // 提交
    submitting: false,
    /** 提交幂等键：成功前重试复用，成功后清空，避免重复生成兑换单 */
    requestId: '',
    /** 提交成功后的结果卡：null 时不展示 */
    result: null,

    // 兑换记录
    list: [],
    total: 0,
    pageNum: 1,
    hasMore: false,
    listLoading: false,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'love_exchange' }, 'love');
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

  /**
   * 拉账户与兑换参数
   *
   * 起兑额、上限、汇率一律以服务端下发为准：运营端改配置后页面立刻跟着变，
   * 前端另存一份「默认值」迟早会和后端对不上（用户按页面算的数兑不了）。
   */
  loadSummary: function () {
    const self = this;
    return api
      .getLoveSummary()
      .then(function (sum) {
        const s = sum || {};
        const loveRate = Number(s.loveRate) || 10;
        const minFen = Number(s.exchangeMinFen) >= 0 ? Number(s.exchangeMinFen) : LOVE.EXCHANGE_MIN_FEN;
        const maxFen = Number(s.exchangeMaxFen) >= 0 ? Number(s.exchangeMaxFen) : LOVE.EXCHANGE_MAX_FEN;
        const balance = Number(s.balance) || 0;
        // 2026-11-02：签到积分不可换零钱，可兑部分 = balance − giftBalance
        const gift = Number(s.giftBalance) || 0;
        const exchangeable = s.exchangeableBalance !== undefined && s.exchangeableBalance !== null
          ? Number(s.exchangeableBalance) : Math.max(0, balance - gift);
        // 只能兑整数元：可兑部分除不尽的部分留在账户，不四舍五入
        const maxYuan = loveRate > 0 ? Math.floor(exchangeable / loveRate) : 0;
        const minYuan = Math.ceil(minFen / 100);
        const canExchange = !!s.exchangeEnabled && maxYuan >= minYuan;

        self.setData({
          loading: false,
          failed: false,
          balance: balance,
          balanceText: money.groupLove(balance),
          exchangeable: exchangeable,
          exchangeableText: money.groupLove(exchangeable),
          giftBalance: gift,
          giftText: money.groupLove(gift),
          loveRate: loveRate,
          rateText: '1 元 = ' + loveRate + ' 爱心值',
          minYuan: minYuan,
          minText: money.fen2yuan(minFen),
          maxFen: maxFen,
          maxYuanText: maxFen > 0 ? money.fen2yuan(maxFen) : '',
          maxYuan: maxYuan,
          canExchange: canExchange,
          shortTip: s.exchangeEnabled
            ? (maxYuan < minYuan
              ? (gift > 0
                ? '可换零钱 ' + exchangeable + ' 个，' + gift + ' 个来自每日暖心，只能捐赠'
                : '当前爱心值不足 ' + minYuan * loveRate + ' 个，攒够就能换零钱啦')
              : '')
            : '换零钱暂未开放',
        });
        return s;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  /** 拉兑换记录 */
  loadList: function (reset) {
    const self = this;
    if (this.data.listLoading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ listLoading: true });

    return api
      .getLoveExchanges({ pageNum: pageNum, pageSize: PAGE_SIZE })
      .then(function (res) {
        const rows = ((res && res.list) || []).map(function (x) {
          return Object.assign({}, x, {
            tone: STATUS_TONE[x.status] || 'ink',
            loveAmountText: money.groupLove(x.loveAmount),
            rateText: '1 元 = ' + (x.loveRate || 10) + ' 爱心值',
            // 让用户自己也能核对「这笔是打到哪个账户的」
            payeeText: x.payeeTypeText
              ? x.payeeTypeText + (x.payeeAccountTail ? ' 尾号 ' + x.payeeAccountTail : '')
              : '',
          });
        });
        self.setData({
          listLoading: false,
          list: reset ? rows : self.data.list.concat(rows),
          total: Number((res && res.total) || 0),
          pageNum: pageNum,
          hasMore: !!(res && res.hasMore),
          listFailed: false,
        });
        return res;
      })
      .catch(function () {
        // P1 修复（2026-11-05）：失败不再伪装成「还没有兑换记录」空态
        self.setData({ listLoading: false, listFailed: true });
        return null;
      });
  },

  /** 兑换记录失败重试（P1） */
  onLoadListRetry: function () {
    this.setData({ listFailed: false });
    this.loadList(true);
  },

  /**
   * 金额输入：只留数字
   *
   * 不用 type="digit"（那个允许小数点），直接在输入层把非数字剔掉 ——
   * 用户按不出「.」，就不会提交后再被服务端退回来说「须为整数元」。
   */
  onAmountInput: function (e) {
    let v = String(e.detail.value || '').replace(/\D/g, '');
    // 去掉前导 0（"05" → "5"），但保留单个 "0" 以便用户继续输入
    v = v.replace(/^0+(?=\d)/, '');
    if (v.length > 7) v = v.slice(0, 7); // 上限 999 万元，防手抖
    this.applyAmount(v);
  },

  /** 全部兑出：按余额整除到元 */
  onAllTap: function () {
    if (!this.data.canExchange) return;
    let yuan = this.data.maxYuan;
    if (this.data.maxFen > 0) {
      const cap = Math.floor(this.data.maxFen / 100);
      if (cap < yuan) yuan = cap;
    }
    track.track('love_exchange_all', { yuan: yuan }, 'love');
    this.applyAmount(String(yuan));
  },

  /* ---------------- 收款账户 ---------------- */

  /**
   * 校验收款账户，返回提示文案（空串 = 通过）。
   * 口径与服务端 loveValue.normalizePayee 保持一致：前端只负责让用户少点一次提交，
   * 真正的防线在服务端，两边规则分叉时以服务端报错为准。
   */
  payeeError: function () {
    const d = this.data;
    if (String(d.payeeName || '').trim().length < 2) return '请填写收款人真实姓名';
    const acc = String(d.payeeAccount || '').replace(/\s/g, '');
    if (d.payeeType === 'bank') {
      if (!/^\d{12,19}$/.test(acc)) return '请填写 12–19 位银行卡号';
    } else if (acc.length < 5) {
      return '请填写微信号或绑定微信的手机号';
    }
    const phone = String(d.payeePhone || '').replace(/[\s-]/g, '');
    if (phone && !/^1[3-9]\d{9}$/.test(phone)) return '预留手机号请填 11 位手机号';
    return '';
  },

  /**
   * 重算收款账户状态。
   * 提示文案只在用户动过这一步之后才显示 —— 一进页面就满屏红字，用户会以为自己做错了什么。
   */
  refreshPayee: function (extra) {
    const err = this.payeeError();
    const touched = !!(this.data.payeeName || this.data.payeeAccount || this.data.payeePhone);
    const patch = {
      payeeTip: touched ? err : '',
      payeeReady: !err,
    };
    if (extra) Object.assign(patch, extra);
    this.setData(patch);
  },

  /** 切换微信 / 银行卡：两种账号格式不同，切换时清空已填账号避免串格式 */
  onPayeeType: function (e) {
    const type = e.currentTarget.dataset.type === 'bank' ? 'bank' : 'wechat';
    if (type === this.data.payeeType) return;
    this.setData({ payeeType: type, payeeAccount: '' });
    this.refreshPayee();
  },

  onPayeeName: function (e) {
    this.setData({ payeeName: e.detail.value });
    this.refreshPayee();
  },

  onPayeeAccount: function (e) {
    // 银行卡只留数字；微信账号允许字母数字与常见符号
    let v = String(e.detail.value || '');
    if (this.data.payeeType === 'bank') v = v.replace(/\D/g, '').slice(0, 19);
    else v = v.replace(/\s/g, '').slice(0, 30);
    this.setData({ payeeAccount: v });
    this.refreshPayee();
  },

  onPayeePhone: function (e) {
    const v = String(e.detail.value || '').replace(/\D/g, '').slice(0, 11);
    this.setData({ payeePhone: v });
    this.refreshPayee();
  },

  /** 统一从「元字符串」推出金额、爱心值与提示，避免多处各算一遍 */
  applyAmount: function (v) {
    const yuan = v ? parseInt(v, 10) : 0;
    const loveRate = this.data.loveRate || 10;
    const amountFen = (Number.isFinite(yuan) ? yuan : 0) * 100;
    const loveAmount = Math.round(amountFen * loveRate / 100);
    const minFen = this.data.minYuan * 100;

    let tip = '';
    if (amountFen > 0 && amountFen < minFen) tip = '最少兑 ' + this.data.minText + ' 元';
    else if (this.data.maxFen > 0 && amountFen > this.data.maxFen) {
      tip = '单笔最多兑 ' + this.data.maxYuanText + ' 元';
    } else if (loveAmount > this.data.exchangeable) {
      tip = this.data.giftBalance > 0
        ? '可换零钱只有 ' + this.data.exchangeableText + ' 个，每日暖心的部分只能捐赠'
        : '爱心值不够，当前 ' + this.data.balanceText;
    }

    this.setData({
      amount: v,
      amountText: v,
      loveAmount: loveAmount,
      loveAmountText: money.groupLove(loveAmount),
      inputTip: tip,
    });
  },

  /**
   * 提交兑换
   *
   * 成功后不做整页跳转：留在本页展示结果卡（单号 + 待打款说明），
   * 同时刷新余额与记录 —— 用户最想确认的是「扣了多少、单号是多少、钱什么时候到」。
   */
  onSubmit: function () {
    const self = this;
    if (this.data.submitting) return;
    // 锁定态（余额不足 / 未开放）按钮是灰的，但仍可点：这里给回真正的原因，
    // 否则用户会看到「请输入兑换金额」——明明他连输入框都没有
    if (!this.data.canExchange) {
      wx.showToast({ title: this.data.shortTip || '换零钱暂未开放', icon: 'none' });
      return;
    }
    const amountFen = (parseInt(this.data.amount, 10) || 0) * 100;
    if (!(amountFen > 0)) {
      wx.showToast({ title: '请输入兑换金额', icon: 'none' });
      return;
    }
    if (this.data.inputTip) {
      wx.showToast({ title: this.data.inputTip, icon: 'none' });
      return;
    }
    // 收款账户没填对就不提交：服务端会拒，但让用户白跑一趟没意义
    const payeeErr = this.payeeError();
    if (payeeErr) {
      this.setData({ payeeTip: payeeErr, payeeReady: false });
      wx.showToast({ title: payeeErr, icon: 'none' });
      return;
    }

    const requestId = this.data.requestId || ('wxex-' + Date.now() + '-' + Math.floor(Math.random() * 1000000));
    this.setData({ submitting: true, requestId: requestId });
    track.track('love_exchange_submit', { amountFen: amountFen, payeeType: this.data.payeeType }, 'love');

    api
      .exchangeLove({
        amountFen: amountFen,
        requestId: requestId,
        payeeType: this.data.payeeType,
        payeeName: String(this.data.payeeName).trim(),
        payeeAccount: String(this.data.payeeAccount).replace(/\s/g, ''),
        payeePhone: String(this.data.payeePhone).replace(/\s/g, ''),
      })
      .then(function (res) {
        self.setData({
          submitting: false,
          requestId: '',
          amount: '',
          amountText: '',
          loveAmount: 0,
          loveAmountText: '0',
          inputTip: '',
          // 收款账户保留在页面上：同一用户再兑一笔多半还是同一个账户，不必重填
          result: Object.assign({}, res, {
            tone: STATUS_TONE[res.status] || 'amber',
            loveAmountText: money.groupLove(res.loveAmount),
            payeeText: (res.payeeTypeText || '') +
              (res.payeeAccountTail ? ' 尾号 ' + res.payeeAccountTail : '') +
              (res.payeeName ? ' · ' + res.payeeName : ''),
          }),
        });
        wx.showToast({ title: '已提交，等待打款', icon: 'success' });
        // 用提交结果里带回的 summary 立即更新余额，再拉一次记录
        const sum = (res && res.summary) || null;
        if (sum) {
          const loveRate = Number(sum.loveRate) || self.data.loveRate;
          const balance = Number(sum.balance) || 0;
          const gift = Number(sum.giftBalance) || 0;
          const exchangeable = sum.exchangeableBalance !== undefined && sum.exchangeableBalance !== null
            ? Number(sum.exchangeableBalance) : Math.max(0, balance - gift);
          const maxYuan = loveRate > 0 ? Math.floor(exchangeable / loveRate) : 0;
          self.setData({
            balance: balance,
            balanceText: money.groupLove(balance),
            exchangeable: exchangeable,
            exchangeableText: money.groupLove(exchangeable),
            giftBalance: gift,
            giftText: money.groupLove(gift),
            maxYuan: maxYuan,
            canExchange: !!sum.exchangeEnabled && maxYuan >= self.data.minYuan,
            shortTip: maxYuan < self.data.minYuan
              ? (gift > 0
                ? '可换零钱 ' + exchangeable + ' 个，' + gift + ' 个来自每日暖心，只能捐赠'
                : '当前爱心值不足 ' + self.data.minYuan * loveRate + ' 个，攒够就能换零钱啦')
              : '',
          });
        } else {
          self.loadSummary();
        }
        self.loadList(true);
      })
      .catch(function () {
        // 错误提示由 utils/request 统一弹（服务端文案直接透传：
        // 余额不足 / 须为整数元 / 未开放 都是后端判定的），这里只恢复按钮
        self.setData({ submitting: false });
      });
  },

  /** 结果卡关闭：「再兑一笔」回到输入态 */
  onResultClose: function () {
    this.setData({ result: null });
  },

  /** 去爱心值明细，看看这一笔扣在哪 */
  onGoRecords: function () {
    // 爱心值页是 tabBar 页：navigateTo 会静默失败，必须 switchTab
    wx.switchTab({ url: '/pages/love/index' });
  },

  onRetry: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    this.loadSummary().then(function () {
      self.loadList(true);
    });
  },
});

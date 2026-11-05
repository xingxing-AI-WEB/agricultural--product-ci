/**
 * 公益时长（爱心值兑换）
 *
 * 口径（与 server/src/loveValue.js durationApply 一致）：
 *   - 只能按档位换（档位读 summary.durationTiers，服务端下发，前端不写死）；
 *   - **申请不扣钱**：人工审核通过时才扣爱心值 + 发编号，拒绝不扣 ——
 *     与捐赠「即时扣减不可撤回」相反，与兑换单「先扣后审可拒退回」也不同；
 *   - 文案红线：对外一律叫「公益时长」，全站不出现「志愿」字样。
 *
 * 分工：页面只做档位选择与体验校验，
 * 开关（40085）/ 档位（40086）/ 余额（40072）全在服务端，报错文案直接透传。
 */

const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');

const PAGE_SIZE = 10;

/** 申请单状态：0 待审核 / 1 已发放 / 2 已拒绝（与后端 DURATION_STATUS 同值） */
const STATUS_TONE = { 0: 'amber', 1: 'green', 2: 'ink' };

Page({
  data: {
    loading: true,
    failed: false,

    // 账户
    balance: 0,
    balanceText: '0',
    durationEnabled: false,
    /** 档位（服务端下发）：[{ love, hours }] */
    tiers: [],
    /** 选中的档位下标，-1 未选 */
    tierIndex: -1,

    // 提交
    submitting: false,
    /** 提交成功后的结果卡：null 时不展示 */
    result: null,

    // 申请记录
    list: [],
    total: 0,
    pageNum: 1,
    hasMore: false,
    listLoading: false,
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

  /** 拉账户与档位（档位以服务端下发为准，运营调整后页面跟着变） */
  loadSummary: function () {
    const self = this;
    return api
      .getLoveSummary()
      .then(function (sum) {
        const s = sum || {};
        const balance = Number(s.balance) || 0;
        // P2（2026-11-05）：过滤脏数据，love 非正数的档位不可选（防止 0/负数档被点击兑换）
        const tiers = (Array.isArray(s.durationTiers) ? s.durationTiers : [])
          .filter(function (t) { return Number(t.love) > 0; })
          .map(function (t) {
            return Object.assign({}, t, { loveText: money.groupInt(t.love) });
          });
        const durationEnabled = !!s.durationEnabled && tiers.length > 0;
        self.setData({
          loading: false,
          failed: false,
          balance: balance,
          balanceText: money.groupInt(balance),
          durationEnabled: durationEnabled,
          tiers: tiers,
          // 余额够的默认选中第一档，省一次点击
          tierIndex: durationEnabled && tiers.length && balance >= tiers[0].love ? 0 : -1,
        });
        return s;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  /** 拉申请记录 */
  loadList: function (reset) {
    const self = this;
    if (this.data.listLoading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ listLoading: true });

    return api
      .getMyDurations({ pageNum: pageNum, pageSize: PAGE_SIZE })
      .then(function (res) {
        const rows = ((res && res.list) || []).map(function (x) {
          return Object.assign({}, x, { tone: STATUS_TONE[x.status] || 'ink' });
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
        // P1 修复（2026-11-05）：失败不再伪装成「还没有申请记录」空态
        self.setData({ listLoading: false, listFailed: true });
        return null;
      });
  },

  /** 申请记录失败重试（P1） */
  onLoadListRetry: function () {
    this.setData({ listFailed: false });
    this.loadList(true);
  },

  onTierTap: function (e) {
    const idx = Number(e.currentTarget.dataset.index);
    if (!(idx >= 0 && idx < this.data.tiers.length)) return;
    const tier = this.data.tiers[idx];
    if (this.data.balance < tier.love) {
      wx.showToast({ title: '爱心值不够，当前 ' + this.data.balanceText, icon: 'none' });
      return;
    }
    this.setData({ tierIndex: idx });
  },

  /**
   * 提交申请。
   * 与捐赠不同：这里是「挂单待审核」，通过才扣 —— 确认弹窗要说清楚这一点，
   * 别让用户以为点了就扣（那是捐赠的交互）。
   */
  onSubmit: function () {
    const self = this;
    if (this.data.submitting) return;
    if (!this.data.durationEnabled) {
      wx.showToast({ title: '公益时长暂未开放', icon: 'none' });
      return;
    }
    if (this.data.tierIndex < 0) {
      wx.showToast({ title: '请选择兑换档位', icon: 'none' });
      return;
    }
    const tier = this.data.tiers[this.data.tierIndex];

    wx.showModal({
      title: '确认申请',
      content: '将用 ' + tier.love + ' 爱心值申请兑换 ' + tier.hours +
        ' 小时公益时长。申请提交后由平台人工审核，审核通过时才扣减爱心值，未通过不扣。',
      confirmText: '提交申请',
      cancelText: '再想想',
      success: function (r) {
        if (!r.confirm) return;
        self.doApply(tier.love);
      },
    });
  },

  doApply: function (amount) {
    const self = this;
    this.setData({ submitting: true });
    track.track('love_duration_submit', { amount: amount }, 'love');

    api
      .applyDuration({ amount: amount })
      .then(function (res) {
        self.setData({
          submitting: false,
          tierIndex: -1,
          result: Object.assign({}, res),
        });
        // 挂单不扣钱，余额不变；但档位选择要重置，防止重复提交同一单
        self.loadList(true);
      })
      .catch(function () {
        // 错误提示由 utils/request 统一弹（服务端文案直接透传），这里只恢复按钮
        self.setData({ submitting: false });
      });
  },

  /** 结果卡关闭：「再申请一单」回到选择态 */
  onResultClose: function () {
    this.setData({ result: null });
  },

  /** 去爱心值明细（发放后这一笔扣在哪） */
  onGoRecords: function () {
    wx.navigateTo({ url: '/pages/love/index' });
  },

  onRetry: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    this.loadSummary().then(function () {
      self.loadList(true);
    });
  },
});

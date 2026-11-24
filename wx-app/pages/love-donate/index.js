/**
 * 爱心捐赠（F 批次）
 *
 * 口径（与 server/src/loveValue.js donateApply 一致）：
 *   - 只捐整数个，最低 donateMinLove 个（服务端下发，默认 10 = 1 元）
 *   - 折算金额平台 20% / 商家 80% 自动拆分 —— 那是平台与商家的核算口径，
 *     C 端只展示「捐了多少个、约多少钱」，不摊给用户
 *   - **不可撤回**：捐赠即时扣减出账，没有「拒绝退回」的状态机
 *     （与兑换单的本质区别：兑换是先扣钱后给钱、需要可拒；捐赠是即时入慈善账的消耗）
 *
 * 分工：页面校验只负责「别让用户白点一次」，
 * 开关（40083）/ 个数（40084）/ 余额（40072）全在服务端，报错文案直接透传。
 *
 * 文案约定：不出现「提现 / 志愿」等禁词；对外叫「爱心捐赠」。
 */

const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');

const PAGE_SIZE = 10;

Page({
  data: {
    loading: true,
    failed: false,

    // 账户
    balance: 0,
    balanceText: '0',
    loveRate: 10,
    rateText: '1 元 = 10 爱心值',
    donateEnabled: false,
    minLove: 10,
    /** 余额够不够最低捐赠额 */
    canDonate: false,
    shortTip: '',

    // 输入
    amount: '',
    amountText: '',
    /** 本次折算金额（分） */
    amountFen: 0,
    fenText: '0.00',
    inputTip: '',

    // 提交
    submitting: false,
    /** 提交幂等键：成功前重试复用，成功后清空，避免重复捐赠 */
    requestId: '',
    /** 提交成功后的结果卡：null 时不展示 */
    result: null,
    /** 证书发放动效（1105 反馈 item 6）：捐成功当场展开这张证书 */
    revealShow: false,
    revealCert: null,

    // 定向捐赠（二期）：0 = 助残公共池；>0 = 指定农户（店铺主页进入）
    targetFarmerId: 0,
    targetName: '',
    farmerOptions: [],
    farmerNames: [],
    farmerIndex: -1,

    // 公益项目透明化（2026-11-03 客户反馈「不知道钱帮到了什么」）：
    // 项目卡 / 实时进度 / 帮扶成果 / 项目动态，抖音公益的公示口径
    project: null,

    // 捐赠记录
    list: [],
    total: 0,
    pageNum: 1,
    hasMore: false,
    listLoading: false,
  },

  onLoad: function (options) {
    // 定向捐赠（二期）：从店铺主页带 farmerId 进入时，捐赠挂到该农户名下；
    // 无参数 = 助残公共池（与现有口径完全兼容，不互斥）
    const targetFarmerId = Number(options && options.farmerId) || 0;
    if (targetFarmerId) {
      const self = this;
      api.getFarmerDetail({ farmerId: targetFarmerId }).then(function (f) {
        if (f && f.name) self.setData({ targetName: f.name });
      }).catch(function () {});
    }
    track.track('page_view', { pageName: 'love_donate', targetFarmerId: targetFarmerId || 0 }, 'love');
    const self = this;
    // 公益项目公示独立请求、独立失败，不阻塞捐赠主流程
    this.loadProject();
    this.loadFarmers(targetFarmerId)
      .then(function () { return self.loadSummary(); })
      .then(function () { self.loadList(true); });
    // 项目公示与账户数据独立加载：拉不到项目信息不能把捐赠表单也拖死
  },

  /** 捐赠必须落到具体农户店铺；从店铺主页进入时优先选中对应农户。 */
  loadFarmers: function (preferredFarmerId) {
    const self = this;
    return api
      .getFarmerList({ pageNum: 1, pageSize: 50 })
      .then(function (res) {
        const options = ((res && res.list) || []).map(function (f) {
          return { farmerId: Number(f.farmerId), name: f.name || '未命名农户' };
        });
        if (!options.length) {
          self.setData({
            farmerOptions: [],
            farmerNames: [],
            farmerIndex: -1,
            targetFarmerId: 0,
            targetName: '',
            canDonate: false,
            shortTip: '暂无已认证农户，暂时无法定向捐赠',
          });
          return [];
        }
        const wanted = Number(preferredFarmerId || self.data.targetFarmerId || 0);
        let index = options.findIndex(function (f) { return f.farmerId === wanted; });
        if (index < 0) index = 0;
        const picked = options[index];
        self.setData({
          farmerOptions: options,
          farmerNames: options.map(function (f) { return f.name; }),
          farmerIndex: index,
          targetFarmerId: picked.farmerId,
          targetName: picked.name,
        });
        return options;
      })
      .catch(function () {
        self.setData({ shortTip: '农户列表加载失败，请稍后重试', canDonate: false });
        return [];
      });
  },

  onTargetFarmerChange: function (e) {
    const index = Number(e.detail.value);
    const picked = this.data.farmerOptions[index];
    if (!picked) return;
    this.setData({
      farmerIndex: index,
      targetFarmerId: picked.farmerId,
      targetName: picked.name,
      canDonate: this.data.donateEnabled && this.data.balance >= this.data.minLove,
      shortTip: this.data.balance < this.data.minLove
        ? '当前爱心值不足 ' + this.data.minLove + ' 个，攒够就能捐啦'
        : '',
    });
    track.track('love_donate_target', { farmerId: picked.farmerId }, 'love');
  },

  /**
   * 拉公益项目公示（目标/进度/成果/动态）。
   * 独立请求、独立失败：公示区是「看得懂钱去哪了」的关键，但捐赠主流程不能被它阻塞。
   */
  loadProject: function () {
    const self = this;
    api.getLoveProject().then(function (p) {
      if (p && p.projectId) self.setData({ project: p });
    }).catch(function () {});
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
   * 拉账户与捐赠参数。
   * 最低捐赠额读服务端下发（summary.donateMinLove），前端不写死：
   * 服务端将来调到 50，页面提示还写「至少 10」就是骗用户。
   */
  loadSummary: function () {
    const self = this;
    return api
      .getLoveSummary()
      .then(function (sum) {
        const s = sum || {};
        const loveRate = Number(s.loveRate) || 10;
        const balance = Number(s.balance) || 0;
        const minLove = Number(s.donateMinLove) || 10;
        const donateEnabled = !!s.donateEnabled;
        const canDonate = donateEnabled && balance >= minLove && Number(self.data.targetFarmerId) > 0;

        self.setData({
          loading: false,
          failed: false,
          balance: balance,
          balanceText: money.groupLove(balance),
          loveRate: loveRate,
          rateText: '1 元 = ' + loveRate + ' 爱心值',
          donateEnabled: donateEnabled,
          minLove: minLove,
          canDonate: canDonate,
          shortTip: donateEnabled
            ? (!self.data.targetFarmerId
              ? '请选择要支持的农户店铺'
              : balance < minLove
              ? '当前爱心值不足 ' + minLove + ' 个，攒够就能捐啦'
              : '')
            : '爱心捐赠暂未开放',
        });
        return s;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  /** 拉捐赠记录 */
  loadList: function (reset) {
    const self = this;
    if (this.data.listLoading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ listLoading: true });

    return api
      .getMyDonations({ pageNum: pageNum, pageSize: PAGE_SIZE })
      .then(function (res) {
        const rows = ((res && res.list) || []).map(function (x) {
          return Object.assign({}, x, {
            loveAmountText: money.groupLove(x.loveAmount),
          });
        });
        self.setData({
          listLoading: false,
          listFailed: false,
          list: reset ? rows : self.data.list.concat(rows),
          total: Number((res && res.total) || 0),
          pageNum: pageNum,
          hasMore: !!(res && res.hasMore),
        });
        return res;
      })
      .catch(function () {
        // P1 修复（2026-11-05）：失败不再伪装成「还没有捐赠记录」空态
        self.setData({ listLoading: false, listFailed: true });
        return null;
      });
  },

  /**
   * 个数输入：只留数字。
   * 爱心值是整数个，不允许小数 —— 允许小数就会出现「10.5 个 = 1.05 元」，
   * 四舍五入等于平台暗补或暗扣，账对不平。
   */
  onAmountInput: function (e) {
    let v = String(e.detail.value || '').replace(/\D/g, '');
    v = v.replace(/^0+(?=\d)/, '');
    if (v.length > 7) v = v.slice(0, 7);
    this.applyAmount(v);
  },

  /** 全部捐出 */
  onAllTap: function () {
    if (!this.data.canDonate) return;
    track.track('love_donate_all', { love: this.data.balance }, 'love');
    this.applyAmount(String(this.data.balance));
  },

  /** 统一从「个数字符串」推出个数、折算金额与提示 */
  applyAmount: function (v) {
    const amount = v ? parseInt(v, 10) : 0;
    const loveRate = this.data.loveRate || 10;
    const amountFen = (Number.isFinite(amount) ? amount : 0) > 0
      ? Math.round(amount * 100 / loveRate)
      : 0;

    let tip = '';
    if (amount > 0 && amount < this.data.minLove) {
      tip = '每次至少捐赠 ' + this.data.minLove + ' 爱心值';
    } else if (amount > this.data.balance) {
      tip = '爱心值不够，当前 ' + this.data.balanceText;
    }

    this.setData({
      amount: v,
      amountText: v,
      amountFen: amountFen,
      fenText: (amountFen / 100).toFixed(2),
      inputTip: tip,
    });
  },

  /**
   * 提交捐赠。
   * 捐赠不可撤回 —— 这是与兑换单最关键的交互差异：
   * 兑换提交后还有「待打款 / 可拒绝」的缓冲，捐赠提交即生效，必须二次确认。
   */
  onSubmit: function () {
    const self = this;
    if (this.data.submitting) return;
    if (!this.data.canDonate) {
      wx.showToast({ title: this.data.shortTip || '爱心捐赠暂未开放', icon: 'none' });
      return;
    }
    const amount = parseInt(this.data.amount, 10) || 0;
    if (!(amount > 0)) {
      wx.showToast({ title: '请输入捐赠的爱心值个数', icon: 'none' });
      return;
    }
    if (this.data.inputTip) {
      wx.showToast({ title: this.data.inputTip, icon: 'none' });
      return;
    }

    wx.showModal({
      title: '确认捐赠',
      content: '将捐出 ' + amount + ' 爱心值（约 ¥' + this.data.fenText +
        '）给「' + (this.data.targetName || '该农户') +
        '」的店铺。捐赠即时生效、不可撤回。',
      confirmText: '确认捐赠',
      cancelText: '再想想',
      success: function (r) {
        if (!r.confirm) return;
        self.doDonate(amount);
      },
    });
  },

  doDonate: function (amount) {
    const self = this;
    const requestId = this.data.requestId || ('wxdn-' + Date.now() + '-' + Math.floor(Math.random() * 1000000));
    this.setData({ submitting: true, requestId: requestId });
    track.track('love_donate_submit', { amount: amount }, 'love');

    const payload = { amount: amount, requestId: requestId };
    // 定向捐赠：带农户参数（onLoad 存的 targetFarmerId），公共池为 0 后端按无定向处理
    if (this.data.targetFarmerId) payload.targetFarmerId = this.data.targetFarmerId;
    api
      .donateLove(payload)
      .then(function (res) {
        const cert = (res && res.cert) || null;
        self.setData({
          submitting: false,
          requestId: '',
          amount: '',
          amountText: '',
          amountFen: 0,
          fenText: '0.00',
          inputTip: '',
          result: Object.assign({}, res, {
            loveAmountText: money.groupLove(res.loveAmount),
          }),
          // 证书发放动效代替「捐赠成功」toast：展开的证书本身就是成功反馈，
          // 两个一起弹会互相打断；没配到证书（老数据）时才退回 toast
          revealShow: !!cert,
          revealCert: cert,
        });
        if (!cert) wx.showToast({ title: '捐赠成功', icon: 'success' });
        // 用提交结果里带回的 summary 立即更新余额，再拉一次记录
        const sum = (res && res.summary) || null;
        if (sum) {
          const balance = Number(sum.balance) || 0;
          self.setData({
            balance: balance,
            balanceText: money.groupLove(balance),
            canDonate: !!sum.donateEnabled && balance >= self.data.minLove,
            shortTip: balance < self.data.minLove
              ? '当前爱心值不足 ' + self.data.minLove + ' 个，攒够就能捐啦'
              : '',
          });
        } else {
          self.loadSummary();
        }
        self.loadList(true);
      })
      .catch(function () {
        // 错误提示由 utils/request 统一弹（服务端文案直接透传），这里只恢复按钮
        self.setData({ submitting: false });
      });
  },

  /** 结果卡关闭：「再捐一笔」回到输入态 */
  onResultClose: function () {
    this.setData({ result: null });
  },

  /** 证书发放动效关闭 */
  onRevealClose: function () {
    this.setData({ revealShow: false });
  },

  /** 再看一次：先关再开，组件重建才会重播 CSS 动画 */
  onRevealReplay: function () {
    const self = this;
    if (!this.data.revealCert) return;
    this.setData({ revealShow: false });
    setTimeout(function () { self.setData({ revealShow: true }); }, 60);
  },

  /** 去爱心值明细，看看这一笔扣在哪 */
  onGoRecords: function () {
    // 爱心值页是 tabBar 页：navigateTo 会静默失败，必须 switchTab
    wx.switchTab({ url: '/pages/love/index' });
  },

  /** 捐赠记录失败重试（P1） */
  onLoadListRetry: function () {
    this.setData({ listFailed: false });
    this.loadList(true);
  },

  onRetry: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    this.loadProject();
    this.loadSummary().then(function () {
      self.loadList(true);
    });
  },
});

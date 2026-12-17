/**
 * 爱心捐赠（F 批次）
 *
 * 口径（与 server/src/loveValue.js donateApply 一致）：
 *   - 只捐整数个，最低 donateMinLove 个 —— 默认 1（服务端下发），持有少量爱心值也能捐出
 *   - 折算金额平台 20% / 商家 80% 自动拆分 —— 那是平台与商家的核算口径，
 *     C 端只展示「捐了多少个、约多少钱」，不摊给用户
 *   - **不可撤回**：捐赠即时扣减出账，没有「拒绝退回」的状态机
 *     （与兑换单的本质区别：兑换是先扣钱后给钱、需要可拒；捐赠是即时入慈善账的消耗）
 *
 * 商家防呆（2026-11-30 P0，自捐拦截）：
 *   - 服务端 40310 是最后防线（风控事件落库 + 文案透传）；前端负责「别让用户走到那一步」：
 *     自家店不进可选列表（原生 picker 无法单行置灰，剔除是兜底）、
 *     商家进页展示可关闭的横幅告知（S1）、定向进入自家店时不预选并给明确提示（S2）。
 *   - selfRelated / viewerIsMerchant 由服务端登录态下发（farmer/list），
 *     匿名或老版本服务端没有这些字段时按 false 处理，页面自动退回旧行为。
 *
 * 混合可用口径（2026-11-30 P1 R2/R4/R5/R6）：
 *   - 可用爱心资产 = 暖心值 + 公益积分 + 公益余额（即 summary.balance），服务端按目标类型
 *     自动拆桶（农户 gift→welfare→cash），前端不感知桶，只展示总数 + 分桶明细；
 *   - R4 差额引导：输入超过可用时提示「还差 N 个即可捐出」并给出两条出路；
 *   - R5 快捷档 1/5/20/50/全部（全部 = 可用合计）；R6 ≥500 个大额确认追加核对提醒。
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

    // 账户（2026-11-30 P1 混合口径）：可用爱心资产 = 暖心值 + 公益积分 + 公益余额，
    // 服务端按目标类型自动拆桶，前端只展示总数与分桶明细（老服务端缺桶时不渲染明细行）
    assets: 0,
    assetsText: '0',
    giftBalance: 0,
    giftText: '0',
    welfareBalance: 0,
    welfareText: '0',
    cashBalance: 0,
    cashText: '0',
    /** 三桶字段是否齐备：false = 老服务端，只展示总数 */
    hasBuckets: false,
    /** 差额引导（R4）：输入超过可用合计时置 true，显示两条出路 */
    showGuide: false,
    /** 快捷档 1/5/20/50/全部（全部 = 可用合计），随余额刷新重建 */
    tiers: [],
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
    /**
     * 农户全量列表（含 selfRelated 行，P0 防呆）：
     * 用来识别定向进入的是不是自家店；不直接绑定视图（可选项才是 picker 数据源）
     */
    allFarmerOptions: [],
    /** 可选项 = 全量列表剔除自家店后的行；与 farmerNames/farmerIndex 严格同序 */
    farmerOptions: [],
    farmerNames: [],
    farmerIndex: -1,
    /** 服务端登录态下发：当前登录人是否商家（匿名恒为 false）；驱动顶部横幅 */
    viewerIsMerchant: false,
    /** 商家横幅展示开关（S1）：viewerIsMerchant=true 时置 true，可关闭 */
    merchantBanner: false,

    // 公益项目透明化（2026-11-03 客户反馈「不知道钱帮到了什么」）：
    // 项目卡 / 实时进度 / 帮扶成果 / 项目动态，抖音公益的公示口径
    project: null,

    // 捐赠记录
    list: [],
    total: 0,
    pageNum: 1,
    hasMore: false,
    listLoading: false,
    /** 爱心榜/流水列表加载失败（QA：此前只在 setData 写、data 未声明） */
    listFailed: false,

    /* ---------------- 捐赠协议（L4，2026-12-15） ---------------- */
    /**
     * 协议签署状态。未签署时点「确认捐赠」会先弹协议，签署成功后才继续提交 ——
     * 服务端 40313 是最后防线（未签署一笔都不会扣），前端负责让用户不撞到那句报错。
     */
    agreementSigned: false,
    agreementVersion: '',
    agreementTitle: '爱心捐赠协议',
    agreementSections: [],
    /** 协议弹层 */
    agreementShow: false,
    /** 签署中（防双击重复提交） */
    agreementBusy: false,
    /** 签署成功后待继续提交的个数：非 0 时签完自动接着捐 */
    pendingAmount: 0,
  },

  onLoad: function (options) {
    // 定向捐赠（二期）：从店铺主页带 farmerId 进入时，捐赠挂到该农户名下；
    // 无参数 = 助残公共池（与现有口径完全兼容，不互斥）
    const targetFarmerId = Number(options && options.farmerId) || 0;
    if (targetFarmerId) {
      const self = this;
      api.getFarmerDetail({ farmerId: targetFarmerId }).then(function (f) {
        // loadFarmers 若判定这是自家店（selfRelated=true）会把 targetFarmerId 清回 0（防呆）；
        // 此时不能再拿详情回填 targetName，否则选人胶囊会挂着自家店名、
        // 实际定向却是 0（公共池），界面和数据打架
        if (f && f.name && self.data.targetFarmerId === targetFarmerId) {
          self.setData({ targetName: f.name });
        }
      }).catch(function () {});
    }
    track.track('page_view', { pageName: 'love_donate', targetFarmerId: targetFarmerId || 0 }, 'love');
    const self = this;
    // 公益项目公示独立请求、独立失败，不阻塞捐赠主流程
    this.loadProject();
    // 捐赠协议：独立请求、独立失败（拉不到状态时按「未签署」保守处理，提交时服务端兜底）
    this.loadAgreement();
    this.loadFarmers(targetFarmerId)
      .then(function () { return self.loadSummary(); })
      .then(function () { self.loadList(true); });
    // 项目公示与账户数据独立加载：拉不到项目信息不能把捐赠表单也拖死
  },

  /**
   * 捐赠必须落到具体农户店铺；从店铺主页进入时优先选中对应农户。
   *
   * P0 防呆（2026-11-30）：服务端登录态在列表行下发 selfRelated、顶层下发 viewerIsMerchant。
   * 自家店不能出现在可选项里 —— 原生 picker 做不了单行置灰，直接剔除是防呆兜底；
   * 全量列表仍记录在 allFarmerOptions，供定向进入时识别自家店。
   */
  loadFarmers: function (preferredFarmerId) {
    const self = this;
    return api
      .getFarmerList({ pageNum: 1, pageSize: 50 })
      .then(function (res) {
        const rows = (res && res.list) || [];
        // 全量列表：selfRelated 缺失（匿名/老版本服务端）按 false 处理，不误伤普通用户
        const all = rows.map(function (f) {
          return {
            farmerId: Number(f.farmerId),
            name: f.name || '未命名农户',
            selfRelated: !!f.selfRelated,
          };
        });
        // 可选项剔除自家店行：这是防呆兜底，真正的拦截在服务端（40310）
        const options = all.filter(function (f) { return !f.selfRelated; });
        const viewerIsMerchant = !!(res && res.viewerIsMerchant);

        const wanted = Number(preferredFarmerId || self.data.targetFarmerId || 0);
        const wantedIndex = wanted > 0
          ? all.findIndex(function (f) { return f.farmerId === wanted; })
          : -1;
        const wantedIsSelf = wantedIndex >= 0 && all[wantedIndex].selfRelated;

        // 公共 patch：每个分支补齐各自的选项字段后一次性 setData，
        // 保证 allFarmerOptions/farmerOptions/farmerNames/farmerIndex 永远同步落库
        const patch = {
          allFarmerOptions: all,
          viewerIsMerchant: viewerIsMerchant,
        };
        // 商家横幅（S1）：进页展示一次；用户手动关过就不再弹。
        // _merchantBannerClosed 存实例态而非 data：它只影响「要不要再弹」，wxml 不需要绑定
        if (viewerIsMerchant && !self._merchantBannerClosed) {
          patch.merchantBanner = true;
        }

        if (!options.length) {
          // 剔除后可选项为空：
          //   - 商家（无论列表里有没有自家店行）→ 兜底文案同时说清「不能捐自家 + 没有别人可选」；
          //   - 非商家 → 列表本身为空，沿用现有文案。
          // _guardTip 让这条提示不被随后的 loadSummary 默认提示冲掉（见 loadSummary）
          const tip = viewerIsMerchant
            ? '不能向本店捐赠，且当前没有其他可支持的农户'
            : '暂无已认证农户，暂时无法定向捐赠';
          self._guardTip = tip;
          patch.farmerOptions = [];
          patch.farmerNames = [];
          patch.farmerIndex = -1;
          patch.targetFarmerId = 0;
          patch.targetName = '';
          patch.canDonate = false;
          patch.shortTip = tip;
          self.setData(patch);
          return [];
        }

        if (wantedIsSelf) {
          // S2：定向参数指向自家店 —— 不预选、清空定向，用定稿文案明确告知。
          // 不悄悄替换成第一位农户：那会让商家误以为捐赠对象还是自家店
          const tip = '这是你自己的店铺，平台不允许自捐；选一位其他农户继续吧';
          self._guardTip = tip;
          patch.farmerOptions = options;
          patch.farmerNames = options.map(function (f) { return f.name; });
          patch.farmerIndex = -1;
          patch.targetFarmerId = 0;
          patch.targetName = '';
          patch.shortTip = tip;
          self.setData(patch);
          return options;
        }

        // 常规路径：预选定向农户；定向行不在可选项里（被剔除/不存在/匿名）时回退第一位
        let index = options.findIndex(function (f) { return f.farmerId === wanted; });
        if (index < 0) index = 0;
        const picked = options[index];
        // 正常预选后清掉防呆提示：用户情境已回到「已选中农户」，提示不应再粘到 loadSummary
        self._guardTip = '';
        patch.farmerOptions = options;
        patch.farmerNames = options.map(function (f) { return f.name; });
        patch.farmerIndex = index;
        patch.targetFarmerId = picked.farmerId;
        patch.targetName = picked.name;
        self.setData(patch);
        return options;
      })
      .catch(function () {
        self.setData({ shortTip: '农户列表加载失败，请稍后重试', canDonate: false });
        return [];
      });
  },

  /**
   * 关闭商家横幅（S1）：规则告知一次就够，用户明确关掉后本次进页不再打扰。
   */
  onBannerClose: function () {
    // 关闭标记存实例态：wxml 不绑定它，只影响 loadFarmers 下次是否再弹
    this._merchantBannerClosed = true;
    this.setData({ merchantBanner: false });
  },

  onTargetFarmerChange: function (e) {
    const index = Number(e.detail.value);
    const picked = this.data.farmerOptions[index];
    if (!picked) return;
    this.setData({
      farmerIndex: index,
      targetFarmerId: picked.farmerId,
      targetName: picked.name,
      // 校验口径 = 可用爱心资产合计（暖心值 + 公益积分 + 公益余额），服务端自动拆桶
      canDonate: this.data.donateEnabled && this.data.assets >= this.data.minLove,
      shortTip: this.data.assets < this.data.minLove
        ? '可用爱心资产不足 ' + this.data.minLove + ' 个，攒够就能捐啦'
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

  /**
   * 拉捐赠协议正文与我的签署状态（L4）。
   *
   * 独立失败不阻塞捐赠页：拉不到就当「未签署」，用户点提交时再弹协议并重新拉一次。
   * 这样网络抖动不会让整个捐赠页白屏，而合规前置仍然成立（服务端 40313 兜底）。
   */
  loadAgreement: function () {
    const self = this;
    return api.getDonationAgreement().then(function (a) {
      if (!a) return null;
      self.setData({
        agreementSigned: !!a.signed,
        agreementVersion: a.version || '',
        agreementTitle: a.title || '爱心捐赠协议',
        agreementSections: a.sections || [],
      });
      return a;
    }).catch(function () { return null; });
  },

  /** 打开协议正文（勾选框/「查看协议」都走这里） */
  onOpenAgreement: function () {
    track.track('love_donation_agreement_open', { signed: this.data.agreementSigned }, 'love');
    this.setData({ agreementShow: true });
  },

  onCloseAgreement: function () {
    // 关闭不清 pendingAmount：用户可能是想看清楚再决定，重新点提交时还能接着走
    this.setData({ agreementShow: false });
  },

  /**
   * 同意并签署（或「已同意，继续捐赠」）。
   *
   * 签署成功后如果有 pendingAmount（用户是先点提交被拦下来的），自动接着提交 ——
   * 让用户签完还要再点一次「确认捐赠」是多余的一步，且容易以为没生效。
   */
  onAgreeAndContinue: function () {
    const self = this;
    if (this.data.agreementBusy) return;
    const pending = Number(this.data.pendingAmount) || 0;
    if (this.data.agreementSigned) {
      // 已签署过：这一步只是关弹层，直接继续
      this.setData({ agreementShow: false, pendingAmount: 0 });
      if (pending > 0) this.doDonate(pending);
      return;
    }
    this.setData({ agreementBusy: true });
    api.signDonationAgreement({ scene: 'donate' })
      .then(function (a) {
        self.setData({
          agreementBusy: false,
          agreementShow: false,
          pendingAmount: 0,
          agreementSigned: !!(a && a.signed),
          agreementVersion: (a && a.version) || self.data.agreementVersion,
        });
        track.track('love_donation_agreement_sign', {}, 'love');
        if (pending > 0) self.doDonate(pending);
      })
      .catch(function () {
        // 失败保持弹层打开：用户能重试；错误文案由 utils/request 统一弹
        self.setData({ agreementBusy: false });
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
   * 可用爱心资产口径（2026-11-30 P1）：
   * 总数 = summary.balance（暖心值 + 公益积分 + 公益余额 之和，服务端逐笔记账保证）；
   * 分桶明细读三桶字段，老服务端缺失（undefined 判存在性，0 是合法余额）时只展示总数。
   * 顺带重建快捷档（全部 = 可用合计）、收起已失效的差额引导 —— 写进同一个 patch 一次 setData。
   */
  buildAssets: function (patch, s) {
    const assets = Number(s.balance) || 0;
    patch.assets = assets;
    patch.assetsText = money.groupLove(assets);
    patch.hasBuckets = s.giftBalance !== undefined &&
      s.welfareBalance !== undefined && s.cashBalance !== undefined;
    patch.giftBalance = Number(s.giftBalance) || 0;
    patch.giftText = money.groupLove(patch.giftBalance);
    patch.welfareBalance = Number(s.welfareBalance) || 0;
    patch.welfareText = money.groupLove(patch.welfareBalance);
    patch.cashBalance = Number(s.cashBalance) || 0;
    patch.cashText = money.groupLove(patch.cashBalance);
    patch.tiers = [1, 5, 20, 50].map(function (n) {
      return { love: n, label: String(n) };
    }).concat([{ love: assets, label: '全部' }]);
    // 余额变了，之前算的「还差 N 个」不再成立：引导区先收起，输入提示由 applyAmount 重算
    patch.showGuide = false;
    return patch;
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
        const minLove = Number(s.donateMinLove) || 10;
        const donateEnabled = !!s.donateEnabled;

        // donateMinLove 以服务端下发为准（P0 起默认 1）；|| 10 只是字段缺失时的兜底，
        // 正常路径不会走到 —— 不在这里写死业务默认值，避免服务端调整后前端文案失真。

        // 防呆提示的粘性（S2/空列表兜底）：loadFarmers 判定出的商家提示存在 _guardTip，
        // 用户还没选农户（targetFarmerId=0）时优先展示它，
        // 否则下面的默认分支会把 S2 文案冲成「请选择要支持的农户店铺」；
        // 用户一旦选了其他农户（targetFarmerId>0），防呆情境已解除，回到常规提示。
        const guardTip = Number(self.data.targetFarmerId) > 0 ? '' : (self._guardTip || '');

        const patch = {
          loveRate: loveRate,
          rateText: '1 元 = ' + loveRate + ' 爱心值',
          donateEnabled: donateEnabled,
          minLove: minLove,
        };
        // 先把可用合计写进 patch，再据此算 canDonate / shortTip（buildAssets 只补字段不动业务开关）
        self.buildAssets(patch, s);
        patch.canDonate = donateEnabled && patch.assets >= minLove && Number(self.data.targetFarmerId) > 0;
        patch.shortTip = !donateEnabled
          ? '爱心捐赠暂未开放'
          : guardTip
          ? guardTip
          : !self.data.targetFarmerId
          ? '请选择要支持的农户店铺'
          : patch.assets < minLove
          ? '可用爱心资产不足 ' + minLove + ' 个，攒够就能捐啦'
          : '';
        patch.loading = false;
        patch.failed = false;
        self.setData(patch);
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

  /** 快捷档（R5）：1/5/20/50/全部，「全部」= 可用合计（buildAssets 生成） */
  onTierTap: function (e) {
    const love = Number(e.currentTarget.dataset.love) || 0;
    if (love <= 0) return;
    track.track('love_donate_tier', { love: love }, 'love');
    this.applyAmount(String(love));
  },

  /** 统一从「个数字符串」推出个数、折算金额与提示 */
  applyAmount: function (v) {
    const amount = v ? parseInt(v, 10) : 0;
    const loveRate = this.data.loveRate || 10;
    const amountFen = (Number.isFinite(amount) ? amount : 0) > 0
      ? Math.round(amount * 100 / loveRate)
      : 0;

    let tip = '';
    let over = false;
    if (amount > 0 && amount < this.data.minLove) {
      tip = '每次至少捐赠 ' + this.data.minLove + ' 爱心值';
    } else if (amount > this.data.assets) {
      // 差额引导（R4）：超过可用合计时不再只报「不够」，给出还差多少 + 引导区两条出路
      tip = '还差 ' + (amount - this.data.assets) + ' 个即可捐出';
      over = true;
    }

    this.setData({
      amount: v,
      amountText: v,
      amountFen: amountFen,
      fenText: (amountFen / 100).toFixed(2),
      inputTip: tip,
      showGuide: over,
    });
  },

  /** 差额引导（R4）：去赚暖心值 —— 我的爱心是 tabBar 页，只能 switchTab */
  onGoEarn: function () {
    track.track('love_donate_go_earn', {}, 'love');
    wx.switchTab({ url: '/pages/love/index' });
  },

  /** 差额引导（R4）：改输「全部可用」，仍走正常确认流程，不静默直接捐 */
  onDonateAll: function () {
    if (this.data.assets <= 0) return;
    this.applyAmount(String(this.data.assets));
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
    /*
     * 捐赠协议（L4）：未签署先弹协议，签完自动接着提交（见 onAgreeAndContinue）。
     * 把 amount 暂存 pendingAmount —— 关掉协议再点提交还能接上，不用重输。
     */
    if (!this.data.agreementSigned) {
      this.setData({ agreementShow: true, pendingAmount: amount });
      return;
    }

    wx.showModal({
      title: '确认捐赠',
      content: '将捐出 ' + amount + ' 爱心值（约 ¥' + this.data.fenText +
        '）给「' + (this.data.targetName || '该农户') +
        '」的店铺。捐赠即时生效、不可撤回。' +
        // R6 大额强化确认：≥500 个时追加一行核对提醒
        (amount >= 500 ? '本笔为大额捐赠，请再次核对目标与金额。' : ''),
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
    /*
     * 协议标记随单一起提交（L4）：服务端据此决定「要不要现场留档」。
     * 已签署过的用户也会带上，无害 —— 服务端只对「未签署」的请求做这个判断。
     */
    payload.agreementAccepted = true;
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
        // 用提交结果里带回的 summary 立即更新可用爱心资产（总数+分桶+快捷档），再拉一次记录
        const sum = (res && res.summary) || null;
        if (sum) {
          const patch = {};
          self.buildAssets(patch, sum);
          patch.canDonate = !!sum.donateEnabled && patch.assets >= self.data.minLove;
          patch.shortTip = patch.assets < self.data.minLove
            ? '可用爱心资产不足 ' + self.data.minLove + ' 个，攒够就能捐啦'
            : '';
          self.setData(patch);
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

  /** 协议弹层内的空处理器：阻止 catchtap 冒泡到遮罩导致误关闭 */
  noop: function () {},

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

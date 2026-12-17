/**
 * 协议与隐私（设计稿 M53）
 *
 * 2026-12-07 新建。此前全仓库搜「用户协议 / 隐私政策」0 命中 ——
 * 而代码在用 wx.chooseMedia / chooseAvatar 等微信隐私强校验接口，
 * 没有协议页与隐私配置会被拒审。这一页是合规硬门槛。
 *
 * 实现取舍：5 份文档**内联展开**（手风琴），不新建 5 个详情页。
 * 理由：条款总量不大（每份 3-5 条），跳转反而让用户来回翻；
 * 面板内「收集什么 / 怎么用 / 怎么撤回」三段结构与设计稿副标一致。
 */
const DOCS = [
  {
    key: 'service',
    title: '用户服务协议',
    desc: '下单、退款与责任边界',
    version: 'v1.2',
    points: [
      '收集什么：下单所需的收货人、手机号、收货地址，以及支付流水号。',
      '怎么用：仅用于履约发货、售后处理与订单查询，不用于营销推送。',
      '怎么撤回：订单完成前可申请取消；完成后可申请售后，30 天后可要求删除订单记录。',
    ],
  },
  {
    key: 'privacy',
    title: '隐私政策',
    desc: '头像、地址与认证材料',
    version: 'v1.3',
    points: [
      '收集什么：微信头像昵称（可拒绝）、收货地址、农户认证材料。',
      '怎么用：头像用于评价与关爱墙展示（可关闭）；认证材料仅审核人员在审核期查看并留痕。',
      '怎么撤回：可在「我的 → 隐私」关闭头像展示；认证材料审核通过后 24 小时内删除或匿名化。',
    ],
  },
  {
    key: 'love',
    title: '爱心值规则',
    desc: '获得、抵扣、捐赠与兑换',
    version: 'v1.1',
    points: [
      '收集什么：爱心值账户余额、获得与消耗流水，不采集额外个人信息。',
      '怎么用：用于下单抵扣、定向捐赠与换零钱；三账户（公益余额 / 公益积分 / 暖心值）互不转账。',
      '怎么撤回：爱心值不可兑现金，换零钱只动用公益余额；退款会按单原路回收对应爱心值。',
    ],
  },
  {
    key: 'farmer',
    title: '农户认证与授权说明',
    desc: '材料留存 24 小时与删除',
    version: 'v1.0',
    points: [
      '收集什么：身份证正反面、残疾证、手写授权书。',
      '怎么用：仅用于身份与资质核验，审核人员在受控范围内查看且每次访问留痕。',
      '怎么撤回：审核通过后 24 小时内删除或匿名化；可随时申请撤回并注销认证。',
    ],
  },
  {
    key: 'trade',
    title: '平台交易与售后标准',
    desc: '坏果包赔与发货时效',
    version: 'v1.0',
    points: [
      '收集什么：订单商品、金额、物流单号与售后申请原因。',
      '怎么用：用于判定履约与售后责任，金额全链路以「分」记录，可随时核对。',
      '怎么撤回：售后申请可在审核前撤回；退款按原支付渠道退回。',
    ],
  },
];

Page({
  data: {
    docs: DOCS,
    /** 当前展开的文档 key（同时只展开一份，减少滚动） */
    openKey: '',
    updateDate: '2026-11-20',
    /**
     * QA 严重项：运营主体此前硬编码在 wxml（「会泽县瓦窑农产品有限公司」），
     * 而「关于我们」读平台设置下发值 —— 换主体时两页会显示不同公司。
     * 协议是合规文书，主体必须单一来源：与 about 页同走 /api/mp/config。
     */
    operatorSubject: '',
    plainPoints: [
      '我们只收集下单和认证必需的信息',
      '你的认证材料审核通过后 24 小时内删除或匿名化',
      '爱心值不能兑现金，换零钱只动用公益余额',
    ],
    /*
     * 协议同意状态（2026-12-10 新增，合规留痕）。
     * consented=true 表示「当前这一整套版本」已同意过；needsReconsent=true 时
     * 页面底部展示「同意并继续」按钮。
     * 状态以后端为准（版本号由服务端 agreementDocs 定义，前端不自证）。
     */
    statusLoading: true,
    consented: false,
    needsReconsent: true,
    revoked: false,
    consentTimeText: '',
    consentedVersion: '',
    agreeing: false,
  },

  onLoad() {
    const track = require('../../utils/track');
    track.track('page_view', { pageName: 'agreement' }, 'mine');
    this.loadOperator();
    this.loadStatus();
  },

  /** 主体信息静默失败：拿不到就显示中性表述，不影响条款阅读 */
  loadOperator() {
    const self = this;
    const api = require('../../api/mp');
    api
      .getContentConfig()
      .then(function (c) {
        if (!c) return;
        self.setData({ operatorSubject: String(c.operatorSubject || '').trim() });
      })
      .catch(function () {});
  },

  /**
   * 读同意状态。拿不到就按「未同意」处理（保守）：
   * 宁可多让用户点一次同意，也不能把未同意的用户当成已同意。
   */
  loadStatus() {
    const self = this;
    const api = require('../../api/mp');
    const util = require('../../utils/util');
    return api
      .getAgreementStatus()
      .then(function (st) {
        if (!st) {
          self.setData({ statusLoading: false, consented: false, needsReconsent: true });
          return;
        }
        self.setData({
          statusLoading: false,
          consented: !!st.consented,
          needsReconsent: st.needsReconsent !== false,
          revoked: !!st.revoked,
          consentedVersion: String(st.consentedVersion || ''),
          consentTimeText: st.consentTime ? util.formatTime(st.consentTime, 'YYYY-MM-DD HH:mm') : '',
          // 文档清单与版本以服务端为准（前端 DOCS 只保底展示，版本号不自己说了算）
          docs: Array.isArray(st.docs) && st.docs.length
            ? self.data.docs.map(function (d) {
              const hit = st.docs.filter(function (x) { return x.key === d.key; })[0];
              return hit ? Object.assign({}, d, { version: hit.version, title: hit.title || d.title }) : d;
            })
            : self.data.docs,
        });
      })
      .catch(function () {
        self.setData({ statusLoading: false, consented: false, needsReconsent: true });
      });
  },

  /** 同意并继续：记录留痕后返回上一页（或回首页） */
  onAgree() {
    const self = this;
    if (this.data.agreeing) return;
    this.setData({ agreeing: true });
    const api = require('../../api/mp');
    const track = require('../../utils/track');
    api
      .acceptAgreement({ scene: this.data.revoked ? 'reconsent' : 'first_launch' })
      .then(function (st) {
        self.setData({ agreeing: false });
        if (st) {
          self.setData({
            consented: !!st.consented,
            needsReconsent: st.needsReconsent !== false,
            revoked: !!st.revoked,
            consentedVersion: String(st.consentedVersion || ''),
          });
        }
        track.track('agreement_accept', { scene: 'agreement_page' }, 'mine');
        wx.showToast({ title: '已记录你的同意', icon: 'success', duration: 1200 });
        /*
         * 停留在本页不强制返回：用户可能是从设置里点进来看条款的，
         * 强行 navigateBack 会把「我只是想读一下」变成「被弹走了」。
         */
      })
      .catch(function (err) {
        self.setData({ agreeing: false });
        wx.showToast({
          title: (err && err.message) || '记录失败，请稍后重试',
          icon: 'none',
          duration: 2200,
        });
      });
  },

  /** 撤回同意（合规要求可撤回；撤回后需重新同意才能继续用隐私相关能力） */
  onRevoke() {
    const self = this;
    wx.showModal({
      title: '撤回同意',
      content: '撤回后，上传图片、头像等需要授权的功能将不可用，直到你重新同意。继续吗？',
      confirmText: '撤回',
      confirmColor: '#C44B3B',
      success: function (r) {
        if (!r.confirm) return;
        const api = require('../../api/mp');
        api
          .revokeAgreement()
          .then(function (st) {
            self.setData({
              consented: false,
              needsReconsent: true,
              revoked: st ? !!st.revoked : true,
            });
            wx.showToast({ title: '已撤回同意', icon: 'none' });
          })
          .catch(function (err) {
            wx.showToast({
              title: (err && err.message) || '撤回失败，请稍后重试',
              icon: 'none',
              duration: 2200,
            });
          });
      },
    });
  },

  /** 点开/收起一份文档 */
  onToggle(e) {
    const key = String((e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.key) || '');
    this.setData({ openKey: this.data.openKey === key ? '' : key });
  },

  /** 「看更新说明」：没有独立公告页，就地提示版本变化 */
  onUpdateNote() {
    wx.showModal({
      title: '最近更新',
      content: '2026-11-20：隐私政策更新认证材料留存口径（通过后 24 小时内删除或匿名化）；'
        + '爱心值规则补充三账户互不转账说明。',
      showCancel: false,
      confirmText: '我知道了',
    });
  },

  /** 页脚「关于我们」（主体与备案信息在这里） */
  onAbout() {
    wx.navigateTo({ url: '/pages/about/index' });
  },

  /** 打开微信官方隐私指引（用户可在此撤回授权，微信审核要求入口可达） */
  onOpenPrivacyContract() {
    const privacy = require('../../utils/privacy');
    privacy.openContract();
  },
});

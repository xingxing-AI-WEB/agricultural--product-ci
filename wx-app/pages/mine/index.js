/**
 * 我的
 * - 爱心值口径（v0.5 单轨）：佣金池份额不发现金，确认收货 + T+N 解冻时按汇率
 *   （默认 1 元 = 10 爱心值）折算入账；数字以 /api/mp/love/summary 为准，
 *   接口失败时回退到 profile.lovePoint（服务端同源的账户余额）。
 *   旧口径「每完成 1 单 +1」已废止，勿再按订单数推算。
 * - 爱心订单数 = 已完成订单数（只统计，不代表爱心值）
 * - 订单入口角标：待付款/待收货/售后显示实时待办数量；
 *   待发货/已完成是信息型提示，进入对应订单页后清除，有新单再按增量出现
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const userStore = require('../../store/user');
const config = require('../../config/index');
const money = require('../../utils/money');
const track = require('../../utils/track');
const util = require('../../utils/util');
const orderBadges = require('../../utils/orderBadges');
const recentViews = require('../../utils/recentViews');

const TAB_PAGES = ['/pages/home/index', '/pages/love/index', '/pages/mine/index'];

function merchantCopy(state, reason, ctx) {
  const c = ctx || {};
  /*
   * 代管人（plans/009）优先判断：他既不是店主、也可能压根没有农户档案，
   * 走下面的 state 分支会得到「尚未入驻」这种完全错误的引导。
   */
  if (c.delegated) {
    const owner = c.ownerName || c.shopName || '家人';
    return { title: '代管中：' + owner + ' 的店铺', desc: '只能处理发货 · 点击进入发货台' };
  }
  if (state === 'approved') {
    return { title: '切换商家版', desc: '上架商品 · 订单发货 · 看经营数据' };
  }
  if (state === 'pending') {
    return { title: '商家认证审核中', desc: reason || '审核通过后即可切换商家版' };
  }
  if (state === 'rejected') {
    return { title: '商家认证未通过', desc: reason || '点击补充资料后重新提交' };
  }
  if (state === 'shop_missing') {
    return { title: '商家资料待确认', desc: reason || '入驻信息尚未完成开店，请联系平台确认' };
  }
  return { title: '商家入驻', desc: '尚未提交入驻申请，完成助残农户认证后即可使用' };
}

Page({
  data: {
    /** scroll-view 的 refresher 状态：onRefresh 开始时置 true，拉完置 false */
    refreshing: false,
    statusBarHeight: 20,
    navBarHeight: 44,
    profile: null,
    badges: { pay: 0, ship: 0, receive: 0, done: 0, refund: 0, total: 0 },
    entries: config.MINE_ORDER_ENTRIES,
    /** 我的评价摘要：待评价订单数 / 待评价商品数 / 已评价条数 */
    reviewPendingCount: 0,
    reviewPendingItemCount: 0,
    reviewedTotal: 0,
    reviewLoaded: false,
    /** 我收藏的店铺（关爱即自动收藏，数据源 follows） */
    followedStores: [],
    followedTotal: 0,
    followedLoaded: false,
    followedFailed: false,
    recentViewCount: 0,
    merchantAvailable: false,
    merchantState: 'not_applied',
    merchantReason: '',
    merchantLoaded: false,
    merchantTitle: '商家入驻',
    merchantDesc: '尚未提交入驻申请，完成助残农户认证后即可使用',
    functions: [
      /*
       * 图标配色：浅底 + 深色图标（对比度 ≥ 4.5:1）
       * 原设计稿为「浅底 + stroke:#fff」，实测对比度约 1.1:1，肉眼几乎不可见；
       * 见《小程序端-待确认项与评审说明》事项 1（方案 B），此处按方案 B 落地。
       */
      { key: 'distribute', name: '我的小摊', icon: 'gift', bg: '#DDE9DA', color: 'green', url: '/pages/distribute/index' },
      /*
       * 消息中心：设计稿只给了首页铃铛一个入口，但「我的」是用户最常停留的页面，
       * 爱心值到账提醒（fund 类站内信）如果只能从首页进，等于没有入口。
       * 这里复用同一份未读数（store/user 的 unreadMessage），不额外打接口。
       */
      { key: 'message', name: '消息中心', icon: 'bell', bg: '#EFE7D3', color: 'green', url: '/pages/message/index' },
      { key: 'recent_views', name: '最近浏览', icon: 'clock', bg: '#F8EBCB', color: 'amber', url: '/pages/farmer-views/index' },
      { key: 'address', name: '收货地址', icon: 'location', bg: '#DDE9DA', color: 'green', url: '/pages/address-list/index' },
      { key: 'charity', name: '助残帮扶', icon: 'shield', bg: '#FAE6D2', color: 'green', url: '/pages/farmer-list/index' },
      // 我的证书（2026-11-02 起只保留捐赠证书：捐出爱心值自动发证）
      { key: 'cert', name: '我的证书', icon: 'star', bg: '#FBF3E2', color: 'amber', url: '/pages/cert-list/index' },
      // 我的勋章（批次 G）：首单 / 分享 / 残友首单点亮破冰勋章，勋章墙三组展示
      { key: 'medal', name: '我的勋章', icon: 'award', bg: '#FBF3E2', color: 'gold', url: '/pages/medal-wall/index' },
      { key: 'help', name: '帮助与客服', icon: 'headset', bg: '#EFE7D3', color: 'green', url: '/pages/help/index' },
      /*
       * 加入商家（代管，plans/009）：家人帮忙发货的入口。
       * 不能塞进「商家入驻」那张卡 —— 家人往往自己不是农户、没有认证，
       * 走那条路会被引导去「提交农户认证」，然后卡在那里。
       */
      { key: 'delegate_join', name: '加入商家（代管）', icon: 'shield-check', bg: '#DDE9DA', color: 'green', url: '/pages/mine/delegate-join/index' },
      { key: 'about', name: '关于我们', icon: 'info', bg: '#EFE9DC', color: 'green', url: '' },
      /*
       * 协议与隐私（设计稿 M53，2026-12-07 补）。
       * 此前全仓库没有这一页、也没有入口；而代码在用 wx.chooseMedia /
       * chooseAvatar 这些微信隐私强校验接口，缺协议页会被拒审。
       */
      { key: 'agreement', name: '协议与隐私', icon: 'file-text', bg: '#EFE7D3', color: 'green', url: '/pages/agreement/index' },
    ],
    // 消息中心未读数（与首页铃铛同源：store 缓存 + app.refreshUnread）
    msgUnread: 0,
    // 农户中心入口（认证状态摘要）
    farmerTag: '农户入驻',
    farmerDesc: '完成助残农户认证后，可经营店铺、上架商品并处理订单售后',
    showFarmerCenterEntry: false,
    loading: true,
    /* 微信登录与资料 */
    profileDone: false,
    avatarUrl: '',
    /** 头像勋章角标：已点亮数量 + 最近一枚 */
    medalCount: 0,
    medalTop: null,
    /** 头像角标用哪枚图标（只有这些图标有金色版本；其余用奖章兜底） */
    medalIcon: '',
    profileVisible: false,
    draftAvatarUrl: '',
    draftNickname: '',
    draftAvatarPath: '',
    saving: false,
  },

  onLoad: function () {
    const g = getApp().globalData || {};
    /*
     * 2026-12-14（问题6-1）：右上角「看见一位农户 / 认识一件好物」被微信胶囊按钮遮挡。
     *
     * 那个半透明黑色浮层是**微信原生胶囊**（··· 与 ⊙），属于平台控件，
     * 小程序无法移除、也不能改它的位置。唯一正确做法是让自绘文字避开它。
     *
     * 原布局：.mine-head-note 用 top: 60rpx（=30px）绝对定位，
     * 而胶囊占据的纵向区间大约是 [statusBar+4, statusBar+36]px ——
     * 30px 正好落在胶囊里，所以文字被压住。
     *
     * 修法：把文字下移到「状态栏 + 导航栏」之下（即胶囊完全让开），
     * 用页面已算好的 statusBarHeight / navBarHeight 换算，不写死像素。
     */
    const statusBar = Number(g.statusBarHeight || 20);
    const navBar = Number(g.navBarHeight || 44);
    this.setData({
      statusBarHeight: statusBar,
      navBarHeight: navBar,
      // 文字顶部 = 状态栏 + 导航栏高度 + 8px 呼吸位（单位 px，样式里直接用）
      noteTopPx: statusBar + navBar + 8,
      // 先用缓存值上屏，避免未读数从 0 闪成 N
      msgUnread: userStore.getUnread(),
    });
    const cached = userStore.getProfile();
    if (cached) this.setData({ profile: cached });
    track.track('mine_view', {}, 'mine');
  },

  onShow: function () {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 2 });
    }
    this.loadProfile();
    this.loadBadges();
    this.loadUnread();
    this.loadFollowing();
    this.loadRecentViews();
    this.loadMerchant();
    this.loadReviewSummary();
    /*
     * QA 一般项：loadFarmer 此前只在认证流程回调里调（line 612），
     * 从「农户中心」返回本页时认证状态变了但入口摘要仍是旧的。
     * 每次 onShow 拉一次，静默失败不影响其他模块。
     */
    this.loadFarmer();
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  /** scroll-view 的下拉刷新（bindrefresherrefresh）。页面级 onPullDownRefresh 已关闭 */
  onRefresh: function () {
    const self = this;
    this.setData({ refreshing: true });
    Promise.all([
      this.loadProfile(),
      this.loadBadges(),
      this.loadUnread(),
      this.loadFollowing(),
      this.loadRecentViews(),
      this.loadMerchant(),
      this.loadReviewSummary(),
      this.loadFarmer(),
    ]).then(function () {
      self.setData({ refreshing: false });
    });
  },

  /**
   * 消息未读数：复用 app.refreshUnread（内部打 message/list 并回写 store），
   * 首页铃铛与这里读的是同一个 store 字段，不会出现两处数字不一致。
   */
  loadUnread: function () {
    const self = this;
    const app = getApp();
    if (!app || !app.refreshUnread) return Promise.resolve(0);
    return app
      .refreshUnread()
      .then(function (n) {
        self.setData({ msgUnread: n || 0 });
        return n;
      })
      .catch(function () {
        return 0;
      });
  },

  /**
   * 我收藏的店铺：关爱他一下会自动写入 follows，这里直接读。
   * 失败不打断「我的」页其他数据，只在收藏区显示重试。
   */
  loadFollowing: function () {
    const self = this;
    return api
      .getFollowing({ pageNum: 1, pageSize: 4 })
      .then(function (res) {
        const list = ((res && res.list) || []).map(function (s) {
          return Object.assign({}, s, {
            // QA 严重项：coverImage 是 /uploads/... 相对路径，不拼 baseUrl 会破图
            cover: util.serverAssetUrl(s.coverImage || ''),
            priceText: s.minPriceFen ? money.fen2yuan(s.minPriceFen) : '',
          });
        });
        self.setData({
          followedStores: list,
          followedTotal: Number(res && res.total || list.length),
          followedLoaded: true,
          followedFailed: false,
        });
        return list;
      })
      .catch(function () {
        self.setData({ followedLoaded: true, followedFailed: true });
        return [];
      });
  },

  /**
   * 最近浏览红点：看过的店铺不再提示，有新浏览（viewedAt 更新）才重新出现。
   * 拉 50 条是为了在「打开过最近浏览页」后，用 viewedAt 与服务端逐条比对；
   * 只拉 1 条时 total 仍是历史总数，红点永远清不掉。
   */
  loadRecentViews: function () {
    const self = this;
    return api.getRecentStoreViews({ pageNum: 1, pageSize: 50 })
      .then(function (res) {
        self.setData({ recentViewCount: recentViews.unseenCount(res) });
        return res;
      })
      .catch(function () {
        self.setData({ recentViewCount: 0 });
        return null;
      });
  },

  /** 商家版入口：认证通过且已建店才显示 */
  loadMerchant: function () {
    const self = this;
    return api
      .getMerchantContext()
      .then(function (c) {
        const copy = merchantCopy((c && c.state) || 'not_applied', (c && c.reason) || '', c);
        self.setData({
          merchantAvailable: !!(c && c.canSwitch),
          merchantState: (c && c.state) || 'not_applied',
          merchantReason: (c && c.reason) || '',
          merchantLoaded: true,
          merchantTitle: copy.title,
          merchantDesc: copy.desc,
        });
        return c;
      })
      .catch(function () {
        self.setData({
          merchantAvailable: false,
          merchantState: 'not_applied',
          merchantReason: '商家状态加载失败，请稍后重试',
          merchantLoaded: true,
          merchantTitle: '商家入驻',
          merchantDesc: '商家状态加载失败，请点击重试',
        });
        return null;
      });
  },

  onMerchantTap: function () {
    const self = this;
    track.track('mine_merchant_enter', {}, 'mine');
    auth.ensureLogin().then(function () {
      return api.getMerchantContext();
    }).then(function (c) {
      const state = (c && c.state) || 'not_applied';
      const copy = merchantCopy(state, (c && c.reason) || '', c);
      self.setData({
        merchantAvailable: !!(c && c.canSwitch),
        merchantState: state,
        merchantReason: (c && c.reason) || '',
        merchantLoaded: true,
        merchantTitle: copy.title,
        merchantDesc: copy.desc,
      });
      // 代管人只有发货台，不进完整工作台（那边首批接口就会被授权层拒掉）
      if (c && c.canSwitch && c.delegated) {
        wx.navigateTo({ url: '/pages/merchant/deliver/index' });
        return;
      }
      if (state === 'approved' && c.canSwitch) {
        wx.navigateTo({ url: '/pages/merchant/workbench/index' });
        return;
      }
      if (state === 'not_applied') {
        wx.showModal({
          title: '尚未入驻商家',
          content: '需要先完成助残农户认证，审核通过后即可切换商家版。',
          confirmText: '去了解',
          success: function (r) {
            /*
             * 2026-12-07：未入驻先跳「入驻介绍页」（M56），讲清平台帮什么、要准备什么材料、
             * 费用怎么算，再由介绍页底部「开始认证」进表单。
             * 原来直接弹表单，用户没有任何心理准备就面对一屏证件上传。
             */
            if (r.confirm) wx.navigateTo({ url: '/pages/farmer-apply-intro/index' });
          },
        });
        return;
      }
      if (state === 'pending') {
        wx.showModal({
          title: '认证审核中',
          content: (c && c.reason) || '资料正在审核中，通过后即可切换商家版。',
          confirmText: '查看进度',
          success: function (r) {
            if (r.confirm) wx.navigateTo({ url: '/pages/farmer-apply/index' });
          },
        });
        return;
      }
      if (state === 'rejected') {
        wx.showModal({
          title: '认证未通过',
          content: (c && c.reason) || '请根据审核原因补充资料后重新提交。',
          confirmText: '重新提交',
          success: function (r) {
            if (r.confirm) wx.navigateTo({ url: '/pages/farmer-apply/index' });
          },
        });
        return;
      }
      wx.showModal({
        title: '店铺开通中',
        content: (c && c.reason) || '认证已通过，店铺正在开通，请联系平台。',
        showCancel: false,
      });
    }).catch(function () {});
  },

  /** 收藏店铺卡片：进「TA 的摊」 */
  onFollowedTap: function (e) {
    const item = e.currentTarget.dataset.item;
    if (!item || !item.farmerId) return;
    track.track('mine_followed_store_tap', { farmerId: item.farmerId }, 'mine');
    wx.navigateTo({
      url: '/pages/goods-list/index?farmerId=' + item.farmerId +
        '&farmerName=' + encodeURIComponent(item.name || ''),
    });
  },

  onAllFollowed: function () {
    wx.navigateTo({ url: '/pages/my-following/index' });
  },

  /** 收藏区空态：回故事流关爱 */
  onGoStory: function () {
    wx.switchTab({ url: '/pages/home/index' });
  },

  /** 农户中心入口摘要：未认证也照常展示，作为入驻入口 */
  loadFarmer: function () {
    const self = this;
    return api
      .getFarmerCenter()
      .then(function (c) {
        const map = {
          '-1': { tag: '农户入驻', desc: '完成助残农户认证后，可经营店铺、上架商品并处理订单售后' },
          '0': { tag: '待审核', desc: '认证材料审核中，1 个工作日内出结果' },
          '1': { tag: '已认证', desc: '查看收益账单与材料访问记录' },
          '2': { tag: '已驳回', desc: '请根据驳回原因补充材料后重新提交' },
        };
        const hit = map[String(c.certStatus)] || map['-1'];
        self.setData({ farmerTag: hit.tag, farmerDesc: hit.desc });
        return c;
      })
      .catch(function () {
        return null;
      });
  },

  loadProfile: function () {
    const self = this;
    return auth
      .refreshProfile()
      .then(function (p) {
        if (p) userStore.setProfile(p);
        self.applyProfile(p);
      })
      .catch(function () {
        self.setData({ loading: false });
      });
  },

  /** 资料 → 视图状态（头像走绝对地址，服务端只存相对路径） */
  applyProfile: function (p) {
    const profile = p || null;
    const medal = (profile && profile.medal) || null;
    const patch = {
      profile: profile,
      profileDone: auth.profileCompleted(profile),
      avatarUrl: profile ? util.absoluteUrl(profile.avatar) : '',
      // 头像勋章角标：只展示最近点亮的一枚 + 总数（抖音式小角标）
      medalCount: medal ? Number(medal.count) || 0 : 0,
      medalTop: (medal && medal.top) || null,
      medalIcon: (function () {
        const icon = medal && medal.top ? String(medal.top.icon || '') : '';
        // 图标表里只有这几枚有 -gold 版本，其余用奖章兜底，避免头像上出现空圆
        const goldOk = ['sun', 'heart', 'award', 'star', 'shield'];
        return icon ? 'ic-' + (goldOk.indexOf(icon) > -1 ? icon : 'award') + '-gold' : '';
      })(),
      loading: false,
    };
    this.setData(patch);
  },

  loadBadges: function () {
    const self = this;
    const app = getApp();
    return api
      .getOrderCount()
      .then(function (b) {
        userStore.setOrderBadges(b);
        /*
         * 待付款 / 待收货 / 售后是买家需要动作的待办，显示实时数量；
         * 待发货（等商家发货，买家无事可做）与已完成是信息型提示，
         * 进入对应订单页后清掉，有新订单时再出现（2026-11-13 客户反馈）。
         */
        const shown = Object.assign({}, b);
        shown.ship = orderBadges.unseen('ship', b.ship, b.latest && b.latest.ship);
        // 「已完成」角标 = 已完成但还没评价的订单；评价后由服务端 reviewPending 归零。
        shown.done = Number(b.reviewPending || 0);
        self.setData({ badges: shown });
      })
      .catch(function () {});
  },

  /**
   * 我的评价摘要：待评价订单 + 已评价数。
   * 只取 1 条已评价列表用于计数，避免「我的」页被评价正文拖慢。
   */
  loadReviewSummary: function () {
    const self = this;
    return api.getMyReviews({ pageNum: 1, pageSize: 1, pendingPageNum: 1, pendingPageSize: 1 })
      .then(function (res) {
        self.setData({
          reviewPendingCount: Number((res && res.pendingCount) || 0),
          reviewPendingItemCount: Number((res && res.pendingItemCount) || 0),
          reviewedTotal: Number((res && res.reviewedTotal) || 0),
          reviewLoaded: true,
        });
        return res;
      })
      .catch(function () {
        self.setData({ reviewLoaded: true });
        return null;
      });
  },

  /** 我的评价入口：有待评价先看待评价，否则看已评价 */
  onMyReviews: function () {
    const self = this;
    const tab = this.data.reviewPendingCount > 0 ? 'pending' : 'reviewed';
    track.track('mine_reviews_enter', { tab: tab }, 'mine');
    auth.ensureLogin().then(function () {
      self.loadReviewSummary();
      wx.navigateTo({ url: '/pages/my-reviews/index?tab=' + tab });
    }).catch(function () {});
  },

  /** 未完善资料时点头像 = 微信登录入口；已完善则进入修改 */
  onLoginTap: function () {
    const p = this.data.profile || {};
    this.setData({
      profileVisible: true,
      draftAvatarUrl: p.avatar ? util.absoluteUrl(p.avatar) : '',
      draftAvatarPath: '',
      draftNickname: this.data.profileDone ? p.nickname || '' : '',
    });
    track.track('login_entry_click', { done: this.data.profileDone }, 'mine');
  },

  noop: function () {},

  /** 点头像上的勋章角标 → 勋章墙（不触发头像编辑） */
  onMedalTap: function () {
    track.track('mine_medal_badge_tap', { count: this.data.medalCount }, 'mine');
    wx.navigateTo({ url: '/pages/medal-wall/index' });
  },

  closeProfileDlg: function () {
    if (this.data.saving) return;
    this.setData({ profileVisible: false });
  },

  /** 头像昵称填写能力：选择微信头像（返回临时文件路径） */
  onChooseAvatar: function (e) {
    const path = (e && e.detail && e.detail.avatarUrl) || '';
    if (!path) return;
    this.setData({ draftAvatarPath: path, draftAvatarUrl: path });
  },

  onNickInput: function (e) {
    this.setData({ draftNickname: (e && e.detail && e.detail.value) || '' });
  },

  onSaveProfile: function () {
    const self = this;
    if (this.data.saving) return;

    const nickname = String(this.data.draftNickname || '').trim();
    const hasAvatar = !!this.data.draftAvatarPath;
    if (!nickname && !hasAvatar) {
      wx.showToast({ title: '请选择头像或填写昵称', icon: 'none' });
      return;
    }

    this.setData({ saving: true });
    auth
      .saveProfile({ nickname: nickname, avatarFilePath: this.data.draftAvatarPath })
      .then(function (user) {
        self.setData({ saving: false, profileVisible: false });
        if (user) self.applyProfile(user);
        // 头像受限（机型/基础库）时昵称其实已经存好了，不能一律报「已保存」
        if (user && user.__avatarFailed) {
          wx.showToast({ title: '昵称已保存，头像上传失败', icon: 'none' });
        } else {
          wx.showToast({ title: '已保存', icon: 'success' });
        }
        track.track('login_profile_saved', { avatar: hasAvatar }, 'mine');
        self.loadBadges();
      })
      .catch(function (err) {
        self.setData({ saving: false });
        wx.showToast({ title: (err && err.message) || '保存失败，请重试', icon: 'none' });
      });
  },

  onOrderEntry: function (e) {
    const key = e.currentTarget.dataset.key;
    track.track('order_entry_click', { status: key }, 'mine');
    wx.navigateTo({ url: '/pages/order-list/index?status=' + key });
  },

  /** 头像加载失败（域名未配 / 图片被删 / 网络异常）→ 回退到默认头像，不留白块 */
  onAvatarError: function () {
    this.setData({ avatarUrl: '' });
  },

  onFunctionTap: function (e) {
    const item = e.currentTarget.dataset.item;
    track.track('mine_function_click', { function: item.key }, 'mine');
    if (!item.url) {
      if (item.key === 'help') {
        wx.showToast({ title: '请点击微信客服按钮', icon: 'none' });
        return;
      }
      wx.navigateTo({ url: '/pages/about/index' });
      return;
    }
    // TabBar 页只能用 switchTab，用 navigateTo 会静默失败
    if (TAB_PAGES.indexOf(item.url) > -1) {
      wx.switchTab({ url: item.url });
      return;
    }
    wx.navigateTo({ url: item.url });
  },

  onFarmerTap: function () {
    track.track('farmer_entry_click', { from: 'mine' }, 'mine');
    wx.navigateTo({ url: '/pages/farmer-center/index' });
  },

  /**
   * 复制我的用户 ID
   *
   * 客服补偿、后台发放爱心值/公益时长都要这个 ID，而用户此前在端上看不到它 ——
   * 只能靠昵称对上人，重名就会发错。这里露出并可一键复制。
   */
  onCopyUid: function () {
    const profile = this.data.profile;
    const uid = profile && profile.userId;
    if (!uid) {
      wx.showToast({ title: '登录后可查看', icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: String(uid),
      success: function () {
        // setClipboardData 自带「内容已复制」提示，这里不重复弹
        track.track('mine_copy_uid', {}, 'mine');
      },
    });
  },

  onSettingTap: function () {
    const self = this;
    if (!auth.isLogin()) {
      // 未登录不冷拒绝：引导走微信登录，成功后回来刷新资料
      auth
        .ensureLogin()
        .then(function () {
          wx.showToast({ title: '登录成功', icon: 'success' });
          self.loadProfile();
          self.loadBadges();
          self.loadFarmer();
          self.loadUnread();
        })
        .catch(function () {});
      return;
    }
    wx.showModal({
      title: '退出登录',
      content: '退出后需要重新微信登录，购物车等本地数据会保留。',
      confirmText: '退出登录',
      confirmColor: '#C44B3B',
      success: function (res) {
        if (!res.confirm) return;
        auth.logout();
        userStore.setProfile(null);
        userStore.setOrderBadges({ pay: 0, ship: 0, receive: 0, done: 0, total: 0 });
        userStore.setUnread(0);
        orderBadges.reset();
        self.setData({
          profile: null,
          profileDone: false,
          avatarUrl: '',
          msgUnread: 0,
          badges: { pay: 0, ship: 0, receive: 0, done: 0, total: 0 },
          reviewPendingCount: 0,
          reviewPendingItemCount: 0,
          reviewedTotal: 0,
        });
        wx.showToast({ title: '已退出登录', icon: 'none' });
      },
    });
  },

  onShareAppMessage: function () {
    return { title: '乡善集 · 助残增收 农货直供', path: '/pages/home/index' };
  },
});

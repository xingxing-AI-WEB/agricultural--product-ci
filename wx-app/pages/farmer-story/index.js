/**
 * 农户故事 / 店铺主页
 *
 * 结构（2026-11-16 改版）：
 *   顶部视频/主图 → 农户名 + 认证/残疾等级 + 关注/进店 → 创收卡 →
 *   TA 的故事 → TA 家的农货 → 爱心支持墙 → 吸底操作栏
 *
 * 数据口径：
 *   - 创收 / 支持记录 / 商品销量好评率全部来自服务端，前端不自行估算；
 *   - 捐赠走现有 /api/mp/love/donate，祝福语随捐赠留档；
 *   - 关注复用「关爱即关注」：第一次点击关爱并静默关注，之后显示已关注。
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const money = require('../../utils/money');
const track = require('../../utils/track');
const carersUtil = require('../../utils/carers');
const config = require('../../config/index');

const DEFAULT_STORY = 'TA 正在整理自己的故事，稍后再来看看。';

/*
 * QA 严重项：本页此前既不读 config.STORY_VIDEO.enabled（运营关闭故事流后仍可进），
 * 也不读 muted（videoMuted 硬编码 true，与配置 false 分叉），还没有 onHide ——
 * 切走页面后视频继续播放/出声。统一与首页同一份配置口径。
 */
const STORY_VIDEO = config.STORY_VIDEO || { enabled: true, muted: false };

/** 服务端相对路径转完整 URL（视频/封面需要，商品图沿用包内路径） */
function absUrl(u) {
  if (!u) return '';
  return /^https?:\/\//.test(u) ? u : config.baseUrl + u;
}

/**
 * 故事正文清洗：历史上出现过运营误把「1」或「测试」当正文提交。
 * 这类占位内容不能直接渲染到情感区，回退到一句温和的提示。
 */
function cleanStory(raw) {
  // 保留换行（运营录入的长图文靠换行分段），只压缩行内空白
  const text = String(raw == null ? '' : raw)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) return '';
  if (/^[1\s]+$/.test(text)) return '';
  if (/^(测试|test|暂无|待补充|待完善|占位)$/i.test(text)) return '';
  return text;
}

/** 爱心档位：至少包含服务端最小额，且不超过当前余额 */
function supportPresets(minLove, balance) {
  const min = Math.max(1, Number(minLove) || 10);
  const bal = Math.max(0, Number(balance) || 0);
  const list = [];
  [min, 50, 100, 200].forEach(function (v) {
    if (v <= bal && list.indexOf(v) < 0) list.push(v);
  });
  if (!list.length) list.push(min);
  return list;
}

Page({
  data: {
    farmerId: '',
    /** 首页故事流带过来的入口视频（为空则服务端回退到该农户最新一条） */
    storyVideoId: '',
    farmer: null,
    /**
     * 服务端登录态下发：查看者与该店铺是否相关（自家店，P0 防呆）。
     * true 时隐藏吸底「支持 TA」入口（S6）—— 商家看自家店不允许也不需要自捐；
     * 匿名或老版本服务端没有该字段时按 false 处理，入口照常展示。
     */
    viewerSelfRelated: false,
    incomeText: '0',
    heroImage: '',
    /** 顶部视频（有可发布故事视频时优先于主图） */
    videoUrl: '',
    videoPoster: '',
    /* ---------- 顶部视频播放状态（自绘控制层，见 onVideoToggle） ---------- */
    autoplayVideo: true,
    videoPlaying: false,
    /** 与首页同一份配置口径（此前硬编码 true，与 config.muted=false 分叉） */
    videoMuted: STORY_VIDEO.muted !== false,
    videoWaiting: false,
    videoError: false,
    displayStory: '',
    hasStory: false,
    goods: [],
    goodsLoading: true,
    goodsFailed: false,
    loading: true,
    failed: false,
    disabilityText: '',
    followed: false,
    followBusy: false,

    /* ---------- 导航（悬浮返回/更多） ---------- */
    statusBarHeight: 20,
    navBarHeight: 44,
    capsuleWidth: 96,

    /* ---------- 谁关爱了 Ta ---------- */
    careTotal: 0,
    carers: [],
    carersHidden: false,
    careNote: '',
    carersSheet: false,
    carersAll: [],
    /*
     * QA 一般项：supporterTotal/supporterLove/supporterList 此前只在 setData 里写、
     * data 未声明，wxml 首帧读到 undefined（关爱数字先空一下再跳出）。
     */
    supporterTotal: 0,
    supporterLove: 0,
    supporterList: [],
    carersAllTotal: 0,
    /* 支持者全量弹层（2026-12-07）：wxml「查看全部 ›」用 */
    supportersSheet: false,
    supportersAll: [],
    supportersTotal: 0,

    /* ---------- 爱心支持弹层 ---------- */
    supportSheet: false,
    supportBalance: 0,
    supportMinLove: 10,
    supportAmount: 10,
    supportPresets: [],
    supportBlessing: '',
    supportSubmitting: false,
    supportRequestId: '',
    supportRate: 10,
    /** 余额不足时弹层内的提示（弹层仍然打开，避免「点了没反应」） */
    supportShortTip: '',
  },

  onLoad: function (query) {
    const farmerId = (query && query.farmerId) || '';
    /*
     * 入口锁定视频：首页故事流是加权轮播，同一农户有多条视频时，
     * 首屏露出的往往不是最新那条。跳转时把当前卡片的 storyVideoId 带过来，
     * 服务端就用这一条 —— 否则会出现「首页看到 A、点我来帮变成 B」。
     * 非首页入口（扫码 / 分享 / 农户主页）没有这个参数，服务端回退到最新一条。
     */
    const storyVideoId = (query && query.storyVideoId) || '';
    const g = (getApp().globalData || {});
    this.setData({
      farmerId: farmerId,
      storyVideoId: storyVideoId,
      statusBarHeight: g.statusBarHeight || 20,
      navBarHeight: g.navBarHeight || 44,
      capsuleWidth: g.capsuleWidth || 96,
    });
    this.loadFarmer();
    this.loadCarers();
    track.track('page_view', { pageName: 'farmer_story', farmerId: farmerId }, 'farmer-story');
    if (farmerId) {
      track.track('store_view', { farmerId: farmerId, from: 'farmer_story' }, 'farmer-story');
    }
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  /*
   * QA 严重项：此前没有 onHide —— 切到别的页面/后台后视频继续播放（出声）。
   * 切走暂停；回来时按「切走前是否在播」恢复（用户手动暂停过的 videoPlaying 本就为 false，不会误恢复）。
   */
  onHide: function () {
    if (this.data.videoUrl && this.data.videoPlaying) {
      this._wasPlayingBeforeHide = true;
      this._videoCtx() && this._videoCtx().pause();
      this.setData({ videoPlaying: false });
    } else {
      this._wasPlayingBeforeHide = false;
    }
  },

  onShow: function () {
    if (this._wasPlayingBeforeHide && this.data.videoUrl && !this.data.videoError) {
      this._wasPlayingBeforeHide = false;
      this._videoCtx() && this._videoCtx().play();
    }
  },

  loadFarmer: function (retried) {
    const self = this;
    /*
     * 首次进入故事页时偶发请求失败（弱网 / 微信静默重登）会先闪一下「故事加载失败」，
     * 0.5 秒后数据到了又变成故事。这里对非 404 的失败自动重试一次：
     * 重试期间保持 loading，不展示失败态；两次都失败才让用户看到「重新加载」。
     */
    this.setData({ loading: true, failed: false });
    return api
      .getFarmerDetail({
        farmerId: this.data.farmerId,
        // 带上入口视频 id，服务端优先播这一条（见 onLoad 注释）
        storyVideoId: this.data.storyVideoId || undefined,
      })
      .then(function (f) {
        const incomeFen = Number(f.incomeTotal || 0);
        const story = cleanStory(f.story);
        const video = f.video || null;
        const heroImage = f.coverImage || f.avatar || '';
        self.setData({
          farmer: f,
          // S6：自家店隐藏「支持 TA」入口（单按钮显隐，见 data.viewerSelfRelated 注释）
          viewerSelfRelated: !!f.viewerSelfRelated,
          disabilityText: f.disabilityText || (f.disabilityType
            ? (f.disabilityType.indexOf('残疾') >= 0 ? f.disabilityType : f.disabilityType + '残疾')
            : ''),
          incomeText: incomeFen > 0 ? money.groupInt(money.fen2yuan(incomeFen, 0)) : '0',
          // 「谁在支持 TA」（设计稿 M40）：人次 + 爱心值合计 + 明细列表
          supporterTotal: Number((f.supporters && f.supporters.total) || 0),
          supporterLove: money.groupInt(Number((f.supporters && f.supporters.totalLove) || 0)),
          supporterList: ((f.supporters && f.supporters.list) || []).map(function (s, i) {
            return Object.assign({}, s, {
              initial: String(s.nickname || '友').charAt(0),
              // 昵称已脱敏、同一人可能多次捐赠，没有天然主键：
              // 用「序号 + 昵称 + 时间」拼一个稳定键给 wx:key 用
              supKey: 's' + i + '_' + String(s.nickname || '') + '_' + String(s.time || ''),
            });
          }),
          heroImage: heroImage,
          videoUrl: video ? absUrl(video.videoUrl) : '',
          videoPoster: video ? (absUrl(video.posterUrl) || heroImage) : '',
          // 换视频源时重置播放态，避免沿用上一条视频的「已暂停/加载失败」
          autoplayVideo: true,
          videoPlaying: false,
          videoWaiting: false,
          videoError: false,
          /** QA 修复：换视频源时静音态也回到配置默认值 */
          videoMuted: STORY_VIDEO.muted !== false,
          displayStory: story || DEFAULT_STORY,
          hasStory: !!story,
          followed: !!f.followed,
          careTotal: Number(f.careTotal || 0) || self.data.careTotal,
          loading: false,
          failed: false,
        });
        // 按 farmerId 取她家的货（后端支持 farmerId 过滤）；别用 farmerName 比对，同名会串
        return self.loadGoods();
      })
      .catch(function (err) {
        const code = Number((err && err.code) || 0);
        // 404 / 403 是确定的业务结果，重试没有意义；网络抖动、5xx 才重试一次
        if (!retried && code !== 40402 && code !== 40405 && code !== 40307) {
          setTimeout(function () { self.loadFarmer(true); }, 500);
          return;
        }
        self.setData({ loading: false, failed: true });
      });
  },

  /** 农货列表：独立请求、独立失败 —— 故事看得到、货没拉到时只降级商品区 */
  loadGoods: function () {
    const self = this;
    this.setData({ goodsLoading: true, goodsFailed: false });
    return api.getGoodsList({ farmerId: this.data.farmerId, pageNum: 1, pageSize: 50 })
      .then(function (page) {
        const list = (page && page.list) || [];
        /*
         * priceText / soldText 在前端补（2026-12-07 修）。
         *
         * wxml 第 144 行写的是 `¥{{item.priceText}}`，但服务端 briefGoods()
         * 与 mock 都只下发 `price`（分）。这里以前直接 setData({goods: list})，
         * priceText 恒为 undefined → 4 个商品全部只显示一个孤零零的 `¥`。
         * 与 components/goods-card 同口径（那边是组件自己 money.fen2yuan）。
         */
        const rows = list.map(function (g) {
          const fen = Number(g.price) || 0;
          return Object.assign({}, g, {
            priceText: g.priceText || money.fen2yuan(fen),
            // 售罄遮罩用（设计稿 M40 第 4 格「已售完」）
            soldOut: g.soldOut === undefined
              ? (Number(g.stock) <= 0)
              : !!g.soldOut,
          });
        });
        self.setData({
          goods: rows,
          goodsLoading: false,
          // 头图用她家在售农货的第一张主图：农户详情接口出于合规不返回生活照
          heroImage: self.data.heroImage ||
            (rows[0] ? (rows[0].mainImage || '/assets/images/cat-veg.jpg') : ''),
        });
      })
      .catch(function () {
        self.setData({ goodsLoading: false, goodsFailed: true, goods: [] });
      });
  },

  onReloadGoods: function () {
    this.loadGoods();
  },

  /**
   * 关爱者头像列表。
   * 单独一个请求、单独失败：关爱数据拉不到不能把整页拖成「加载失败」——
   * 用户是来看故事和买菜的，社交数据是附加信息。
   */
  loadCarers: function () {
    const self = this;
    const farmerId = this.data.farmerId;
    if (!farmerId) return;
    api.getCareCarers(farmerId, 5).then(function (res) {
      const list = ((res && res.list) || []).map(carersUtil.decorate);
      self.setData({
        careTotal: (res && res.total) || self.data.careTotal || 0,
        carers: list,
        carersHidden: !!(res && res.hidden),
        // 口径与 utils/carers.js note() 一致：用「Ta」不用「他」—— 农户有男有女
        careNote: list.length
          ? '等 ' + ((res && res.total) || 0) + ' 人关爱了 Ta'
          : '已有 ' + ((res && res.total) || 0) + ' 人关爱 Ta',
      });
    }).catch(function () {});
  },

  onOpenCarers: function () {
    const self = this;
    if (!this.data.careTotal) return;
    this.setData({
      carersSheet: true,
      carersAll: this.data.carers,
      carersAllTotal: this.data.careTotal,
    });
    api.getCareCarers(this.data.farmerId, 30).then(function (res) {
      self.setData({
        carersAll: ((res && res.list) || []).map(carersUtil.decorate),
        carersAllTotal: (res && res.total) || self.data.careTotal,
      });
    }).catch(function () {});
  },

  onCloseCarers: function () {
    this.setData({ carersSheet: false });
  },

  /**
   * 「查看全部 ›」支持者弹层（2026-12-07 补）。
   *
   * 原来 wxml 第 166 行 bindtap="onOpenSupporters"，但 JS 里**没有这个方法**
   * （只有 onOpenCarers，打开的是「关爱过 TA 的人」，语义不同）——
   * 用户点「查看全部」没有任何反应，属典型「画了但点了没作用」。
   *
   * 数据边界：服务端 farmers 详情里 supporters.list 固定只给 10 条
   * （rules.js: farmerSupportersOf(d, id, 10)），且没有支持者分页接口。
   * 所以这里如实展示「已拿到的全部 + 总人数」，不假装分页；
   * 若 list 长度小于总数，弹层底部写明「仅展示最近 N 位」。
   */
  onOpenSupporters: function () {
    const list = this.data.supporterList || [];
    if (!list.length) return;
    this.setData({
      supportersSheet: true,
      supportersAll: list,
      supportersTotal: this.data.supporterTotal || list.length,
    });
  },

  onCloseSupporters: function () {
    this.setData({ supportersSheet: false });
  },

  onNoop: function () {},

  onRetry: function () {
    this.loadFarmer();
    this.loadCarers();
  },

  /* ---------------- 顶部视频（自绘控制层，不再用原生 controls） ---------------- */

  _videoCtx: function () {
    if (!this._vctx) this._vctx = wx.createVideoContext('storyVideo', this);
    return this._vctx;
  },

  /**
   * 点击画面任意位置切换播放/暂停（抖音式）
   * 用自绘手势层而不是原生 controls，原因是原生控制条固定贴底，
   * 会被顶部渐变遮罩与「助残农户」印章压住，出现看得到点不到。
   */
  onVideoToggle: function () {
    if (this.data.videoError) return;
    const ctx = this._videoCtx();
    if (this.data.videoPlaying) {
      ctx.pause();
    } else {
      ctx.play();
    }
  },

  onVideoPlay: function () {
    this.setData({ videoPlaying: true, videoWaiting: false, videoError: false });
  },

  onVideoPause: function () {
    this.setData({ videoPlaying: false });
  },

  onVideoEnded: function () {
    // loop 模式下正常不会触发；留兜底，避免按钮状态卡在「播放中」
    this.setData({ videoPlaying: false });
  },

  onVideoWaiting: function () {
    this.setData({ videoWaiting: true });
  },

  onVideoError: function () {
    this.setData({ videoError: true, videoWaiting: false, videoPlaying: false });
  },

  onVideoRetry: function () {
    this.setData({ videoError: false, videoWaiting: true });
    this._videoCtx().play();
  },

  onMuteToggle: function () {
    this.setData({ videoMuted: !this.data.videoMuted });
  },

  /* ---------------- 顶部操作 ---------------- */

  onBack: function () {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack({ delta: 1 });
    } else {
      wx.switchTab({ url: '/pages/home/index' });
    }
  },

  onMore: function () {
    wx.showActionSheet({
      itemList: ['返回首页', '帮助与客服'],
      success: function (res) {
        if (res.tapIndex === 0) {
          wx.switchTab({ url: '/pages/home/index' });
        } else {
          wx.navigateTo({ url: '/pages/help/index' });
        }
      },
      fail: function () {},
    });
  },

  /** 关注：复用「关爱即关注」，第一次点击会同时完成一次关爱（每日一次） */
  onFollow: function () {
    const self = this;
    if (this.data.followed) {
      wx.showToast({ title: '已关注，感谢你的支持', icon: 'none' });
      return;
    }
    if (this.data.followBusy) return;
    this.setData({ followBusy: true });
    auth.ensureLogin()
      .then(function () { return api.submitCare(self.data.farmerId); })
      .then(function (res) {
        self.setData({
          followed: true,
          followBusy: false,
          careTotal: (res && res.careTotal) || self.data.careTotal,
        });
        self.loadCarers();
        wx.showToast({
          title: (res && res.first) ? '你是第一个关心 TA 的人' : '已关注，感谢你的关爱',
          icon: 'none',
        });
      })
      .catch(function (err) {
        self.setData({ followBusy: false });
        wx.showToast({ title: (err && err.message) || '关注失败，请稍后重试', icon: 'none' });
      });
  },

  /** 进店：列出该农户全部在售农货 */
  /**
   * 「TA 的小店」→ 店铺主页（设计稿 M44）。
   *
   * 2026-12-07 改：原来跳 goods-list（只有一串商品，没有营业状态/KPI/公告/客服）。
   * 设计稿把「看人」和「买货」拆成两页 —— farmer-story 是看故事，
   * shop-home 才是买货场景，所以这里改跳新页。
   */
  onEnterShop: function () {
    const farmer = this.data.farmer || {};
    if (!farmer.farmerId) return;
    // 内容归因（S3）：把入口锁定的 storyVideoId 带到店铺页，再带进详情与下单
    wx.navigateTo({
      url: '/pages/shop-home/index?farmerId=' + farmer.farmerId +
        (this.data.storyVideoId ? '&storyVideoId=' + this.data.storyVideoId : ''),
    });
  },

  onGoodsTap: function (e) {
    const d = e.detail;
    if (!d || !d.goodsId) return;
    // 内容归因（S3）：带上本页入口锁定的那条 storyVideoId，进店下单才能归因
    wx.navigateTo({
      url: '/pages/goods-detail/index?goodsId=' + d.goodsId + '&from=farmer_story' +
        (this.data.storyVideoId ? '&storyVideoId=' + this.data.storyVideoId : ''),
    });
  },

  /* ---------------- 爱心支持（半屏弹层） ---------------- */

  onOpenSupport: function () {
    const self = this;
    auth.ensureLogin()
      .then(function () { return api.getLoveSummary(); })
      .then(function (sum) {
        const s = sum || {};
        const balance = Number(s.balance) || 0;
        const minLove = Number(s.donateMinLove) || 10;
        if (!s.donateEnabled) {
          wx.showToast({ title: '爱心捐赠暂未开放，请稍后再试', icon: 'none' });
          return;
        }
        self.setData({
          supportSheet: true,
          supportBalance: balance,
          supportMinLove: minLove,
          supportAmount: minLove,
          supportPresets: supportPresets(minLove, balance),
          supportBlessing: '',
          supportRate: Number(s.loveRate) || 10,
          supportRequestId: '',
          supportShortTip: balance < minLove
            ? '当前爱心值不足 ' + minLove + ' 个，攒够就能支持 TA 啦'
            : '',
        });
      })
      .catch(function (err) {
        wx.showToast({ title: (err && err.message) || '请先登录后再支持', icon: 'none' });
      });
  },

  onCloseSupport: function () {
    if (this.data.supportSubmitting) return;
    this.setData({ supportSheet: false });
  },

  onPickSupportAmount: function (e) {
    const amount = Number(e.currentTarget.dataset.amount);
    if (!amount) return;
    this.setData({ supportAmount: amount });
  },

  onSupportAmountInput: function (e) {
    const raw = String(e.detail.value || '').replace(/[^\d]/g, '');
    this.setData({ supportAmount: raw ? Number(raw) : 0 });
  },

  onBlessingInput: function (e) {
    this.setData({ supportBlessing: e.detail.value || '' });
  },

  onSubmitSupport: function () {
    const self = this;
    if (this.data.supportSubmitting) return;
    const amount = Number(this.data.supportAmount);
    const min = Number(this.data.supportMinLove) || 10;
    if (!Number.isInteger(amount) || amount <= 0) {
      wx.showToast({ title: '请输入要送出的爱心值个数', icon: 'none' });
      return;
    }
    if (amount < min) {
      wx.showToast({ title: '每次至少送出 ' + min + ' 个爱心值', icon: 'none' });
      return;
    }
    if (amount > this.data.supportBalance) {
      wx.showToast({ title: '爱心值余额不足', icon: 'none' });
      return;
    }
    this.setData({ supportSubmitting: true });
    const requestId = this.data.supportRequestId || ('fd-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10));
    this.setData({ supportRequestId: requestId });
    auth.ensureLogin()
      .then(function () {
        return api.donateLove({
          amount: amount,
          targetFarmerId: Number(self.data.farmerId) || 0,
          blessing: self.data.supportBlessing || '',
          requestId: requestId,
        });
      })
      .then(function (res) {
        self.setData({
          supportSheet: false,
          supportSubmitting: false,
          supportRequestId: '',
          supportBlessing: '',
        });
        wx.showToast({
          title: '已送出 ' + ((res && res.loveAmount) || amount) + ' 个爱心值',
          icon: 'none',
        });
        // 支持墙 / 关爱数就地刷新，不整页重新 loading
        api.getFarmerDetail({ farmerId: self.data.farmerId }).then(function (f) {
          self.setData({
            'farmer.supporters': (f && f.supporters) || self.data.farmer.supporters,
            careTotal: Number((f && f.careTotal) || 0) || self.data.careTotal,
          });
        }).catch(function () {});
      })
      .catch(function (err) {
        self.setData({ supportSubmitting: false });
        wx.showToast({ title: (err && err.message) || '支持失败，请稍后重试', icon: 'none' });
      });
  },

  onShareAppMessage: function () {
    /*
     * 故事详情页也要上报分享事件：
     * 之前只有首页 onShareAppMessage 上报 story_share，用户读完故事在详情页点分享
     * 不会触发「举手之劳」勋章（2026-11-16 反馈）。
     */
    track.track('story_share', { farmerId: this.data.farmerId, from: 'farmer_story' }, 'farmer-story');
    /*
     * 分享链接要带上当前播的这一条 storyVideoId：
     * 好友点开看到的是「我分享的那一集」，而不是这位农户的最新一集。
     * 没有入口参数（扫码/农户列表进来的）时保持原样，服务端回退最新。
     */
    const sharePath = '/pages/farmer-story/index?farmerId=' + this.data.farmerId +
      (this.data.storyVideoId ? '&storyVideoId=' + this.data.storyVideoId : '');
    return {
      title: this.data.farmer ? this.data.farmer.name + ' · 助残农户故事' : '乡善集',
      path: sharePath,
      imageUrl: this.data.heroImage || '',
    };
  },
});

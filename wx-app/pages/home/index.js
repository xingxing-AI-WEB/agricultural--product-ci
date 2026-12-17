/**
 * 首页 · 故事流（原型 v2）
 *
 * 设计红线（客户原话「怎么简单怎么来」）：
 *   - 首屏不要分类导航、不要搜索框、不要活动 banner
 *   - 打开就是一条故事，故事下面两个按钮：「我来帮」「分享爱」
 *   - 不做主动找货的路径，流量只走「故事 → 我来帮(她的店) → 下单」和「分享爱」裂变
 *
 * 素材现状：农户视频已上传，config.STORY_VIDEO.enabled 已打开，
 * 「有视频」的故事走 video 分支，其余仍用商品主图 + 字幕。
 *
 * 播放控件（2026-11-02 播放体验优化 v1，见 docs/specs/小程序-故事流播放体验优化-v1.md）：
 *   - 清屏：单击进、单击出（不做抖音「长按再点」的两步），清屏只在当前这条保持
 *   - 进度条：可拖动定位，拖动即暂停、松手续播；热区 88rpx（≥44px）
 *   - 暂停：点击画面中央切换，暂停时中央出暂停图标
 *   三个控件都只作用于**当前这条有视频的故事**，图片分支一律不显示。
 */

const api = require('../../api/mp');
const config = require('../../config/index');
const userStore = require('../../store/user');
const auth = require('../../utils/auth');
const track = require('../../utils/track');
const carersUtil = require('../../utils/carers');
const money = require('../../utils/money');

const STORY_VIDEO = config.STORY_VIDEO || { enabled: false, muted: false, autoNext: true };

/** 控件（进度条）自动淡出：播放中 3s 无操作就收起，别让一条白线常驻挡画面 */
const CHROME_IDLE_MS = 3000;
/**
 * 下一条故事预取的防抖窗口：连滑时用户一口气刷好几条，
 * 300ms 内的排单合并成一次，只预取「最终落点的下一条」，不做滑过即弃的无用功。
 */
const PREFETCH_DELAY_MS = 300;
/**
 * 预取去重表容量上限（LRU）：故事流无限翻页时表长恒定，
 * 40 条 ≈ 40×(封面+视频) 的 URL，足够覆盖「最近翻过的十几条」不重复预取。
 */
const PREFETCH_CACHE_MAX = 40;
/** 爱心动画时长，必须与 wxss 里 .care-fly 的 animation 一致（改一处要改两处） */
const HEART_MS = 1200;
/**
 * 关爱列表轮询间隔。
 * 现有后端是 JSON 驱动 / 无 WebSocket，做不了真推送；15s 是「别人关爱后我能感觉到」
 * 与「不把服务端打穿」之间的折中。页面不可见时停表（onHide 里 stop）。
 */
const CARE_POLL_MS = 15000;
/** 掉落爱心最多同时几颗：再多就变成刷屏，反而看不清是谁在关爱 */
const HEART_MAX = 4;

/** 秒 → mm:ss（故事都是几分钟内的短视频，不需要小时位） */
function fmtSec(sec) {
  const total = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(total / 60);
  const r = total % 60;
  return (m < 10 ? '0' + m : String(m)) + ':' + (r < 10 ? '0' + r : String(r));
}

function prepareStoryCards(list, offset) {
  return (list || []).filter(function (c) {
    return !!(c && c.videoUrl);
  }).map(function (c, i) {
    const card = Object.assign({}, c);
    card.feedKey = 'v' + card.storyVideoId + '-' + (Number(offset || 0) + i);
    if (card.videoUrl && !/^https?:\/\//.test(card.videoUrl)) {
      card.videoUrl = config.baseUrl + card.videoUrl;
    }
    if (card.videoPoster && !/^https?:\/\//.test(card.videoPoster)) {
      card.videoPoster = config.baseUrl + card.videoPoster;
    }
    card.minPriceText = card.minPriceFen ? money.fen2yuan(card.minPriceFen) : '';
    card.whoInitial = (card.displayName || card.name || '').charAt(0);
    /*
     * 名字下方的副标（设计稿 M30）：「地区 · 经营类型 · 发货时效」。
     * 只拼有的字段 —— 缺哪项就跳过，不留「· ·」这种空占位。
     */
    const subParts = [];
    if (card.region) subParts.push(String(card.region));
    if (card.goodsName) {
      // 用商品名兜底表示经营类型（如「手作蜂蜜」），避免主副标题完全重复
      const kind = String(card.goodsName).replace(/\d+\s*(g|kg|斤|装|枚|袋|瓶|罐|盒|件)/gi, '').trim();
      if (kind) subParts.push(kind);
    }
    if (card.deliverText) subParts.push(String(card.deliverText));
    card.whoSub = subParts.filter(Boolean).join(' · ');
    return card;
  });
}

/** 无限流窗口：超过上限后裁掉最前面一段，避免 stories 无限增长 */
const FEED_MAX = 80;
const FEED_TRIM = 20;

Page({
  data: {
    loading: true,
    failed: false,
    /** 每日暖心到账横幅文案（空串即不展示） */
    stayTip: '',
    /** 每日暖心提示后缀（运营端「内容运营」下发，加载失败用默认值） */
    stayTipSuffix: '（仅可捐赠，不可换零钱）',
    stories: [],
    total: 0,
    feedLoading: false,
    index: 0,
    current: null,
    // 全屏故事没有 nav-bar：进度条/跳过按钮要避开状态栏和右上角胶囊
    statusBarHeight: 20,
    storyTopPad: 30,
    // 署名比字幕晚一步出现，跟着「先看完一句话」的节奏
    showWho: false,
    /*
     * 上滑引导（2026-12-14）：只在首条展示 3 秒后淡出。
     * showSwipeHint  控制是否渲染
     * swipeHintLeaving 控制淡出动画类（先加 class 过渡，再从 DOM 移除）
     */
    showSwipeHint: false,
    swipeHintLeaving: false,
    unread: 0,
    /* ---------- 关爱他一下（完整版） ---------- */
    care: {
      loaded: false,
      careTotal: 0,
      myTotal: 0,
      caredToday: false,
      followed: false,
      animating: false,
      // 最近关爱者头像（最多 5 个，叠放展示）
      carers: [],
      carersTotal: 0,
      carersHidden: false,
      // 正在飘的爱心（连击叠加），每颗一个 id，飘完即移除
      bursts: [],
      note: '',
    },
    // 展开的「关爱过 TA 的人」完整列表
    carersSheet: false,
    carersAll: [],
    carersAllTotal: 0,
    /* ---------- 视频通道 ---------- */
    // 当前这条是否走视频分支：开关开着 **且** 这条真的有 videoUrl
    videoOn: false,
    // 视频起播前显示加载占位（不用商品图冒充封面 —— 客户反馈「先图后视频内容对不上」）
    videoLoading: false,
    videoError: false,
    videoMuted: STORY_VIDEO.muted !== false,
    // 当前分段进度填充百分比：图片模式恒 100（进这一段就算看完），视频模式跟播放进度走
    videoRatio: 100,
    /* ---------- 播放控件（清屏 / 进度条 / 暂停） ---------- */
    // 清屏中：隐藏所有文字层，只留画面 + 细进度线 + 退出提示
    clearMode: false,
    // 进度条是否展示（播放中 3s 自动收起，点击画面唤出）
    chromeOn: true,
    paused: false,
    // 底部进度条填充百分比（拖动时跟手指走，否则跟播放进度）
    pbarFill: 0,
    dragOn: false,
    dragRatio: 0,
    timeCurText: '00:00',
    timeDurText: '00:00',
  },

  onLoad: function () {
    this._videoCache = Object.create(null);
    this._videoCacheOrder = [];
    this._videoPrefetching = '';
    const app = getApp();
    const statusBarHeight = (app && app.globalData && app.globalData.statusBarHeight) || 20;
    // 胶囊在右上角（分享/关闭），跳过按钮必须落在它下面；
    // 只按状态栏高度排会让「1/8 · 可跳过」正好被胶囊盖住。
    let storyTopPad = statusBarHeight + 10;
    try {
      const rect = wx.getMenuButtonBoundingClientRect();
      if (rect && rect.bottom) storyTopPad = Math.max(storyTopPad, rect.bottom + 8);
    } catch (e) {}
    this.setData({ statusBarHeight: statusBarHeight, storyTopPad: storyTopPad });

    /*
     * 进度条几何在进页面时算死，不在拖动时异步量节点。
     * 拖动要跟着手指实时刷新，SelectorQuery 是异步的，量完手指已经走远了。
     * 进度条现在是 story-body 的流内第一个子元素，左右内边距跟着 story-body
     * 的 40rpx 走（改 wxss 时这里要同步）。
     */
    let winW = 375;
    try {
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      winW = (info && info.windowWidth) || 375;
    } catch (e) {}
    const padPx = (winW * 40) / 750;
    this._pbar = { left: padPx, width: Math.max(1, winW - padPx * 2) };

    track.track('page_view', { pageName: 'home_story', videoEnabled: !!STORY_VIDEO.enabled }, 'home');
    this.loadContentConfig();
    this.loadFeed();
  },

  onShow: function () {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 0 });
    }
    this.setData({ unread: userStore.getUnread() });
    // 从别的页面切回来：接着播，别让用户回来看到一张静止的首帧
    if (this._resumeVideo) {
      this._resumeVideo = false;
      this.playVideo();
      this.setData({ paused: false });
    }
    this.startCarePoll();
    this.refreshCare(false);
    /*
     * 上滑引导：只在「首条已就绪」且本次会话还没展示过时启动一次。
     * 放在 onShow 而不是 onLoad：onLoad 时 stories 还没拉到，
     * 提示会浮在空屏/骨架上面，看起来像卡住了。
     */
    if (Number(this.data.index) === 0 && (this.data.stories || []).length > 0) {
      this.scheduleSwipeHint();
    }
  },

  onHide: function () {
    // 离开页面必须暂停：video 是原生组件，不暂停会一直在后台出声
    this._resumeVideo = !!this.data.videoOn;
    this.pauseVideo();
    // 内容效果（S3）：离开页面 = 结束本条停留（避免把后台时间算进 dwellMs）
    this.trackStoryLeave();
    this.stopCarePoll();
    this.stopChromeTimer();
    // 上滑引导的定时器也要清：否则页面已隐藏还在 setData
    this.stopSwipeHint();
  },

  /*
   * 上滑引导：只在首条显示 3 秒后淡出。
   *
   * 取舍（2026-12-14 与产品确认）：
   *   · 常驻提示会长期压住视频画面，且老用户不需要 —— 所以不能常驻；
   *   · 完全去掉又让新用户不知道怎么翻页 —— 所以留一次。
   * 折中：首条出现时展示 3 秒（淡出动画 0.4s 在 wxss 里），之后无论
   * 用户是否翻过页都不再出现（this._swipeHintDone 记忆）。
   */
  scheduleSwipeHint: function () {
    if (this._swipeHintDone) return;
    this._swipeHintDone = true;
    this.setData({ showSwipeHint: true, swipeHintLeaving: false });
    const self = this;
    // 3 秒后进入淡出态（wxss 里 opacity 过渡 0.4s），再 0.4s 后从 DOM 移除
    this._swipeHintTimer = setTimeout(function () {
      self.setData({ swipeHintLeaving: true });
      self._swipeHintTimer = setTimeout(function () {
        self.setData({ showSwipeHint: false, swipeHintLeaving: false });
      }, 400);
    }, 3000);
  },

  /** 清掉上滑引导的定时器（onHide / onUnload 调用） */
  stopSwipeHint: function () {
    if (this._swipeHintTimer) {
      clearTimeout(this._swipeHintTimer);
      this._swipeHintTimer = null;
    }
  },

  onUnload: function () {
    if (this._whoTimer) clearTimeout(this._whoTimer);
    if (this._careTimer) clearTimeout(this._careTimer);
    if (this._stayTimer) clearTimeout(this._stayTimer);
    if (this._pfTimer) clearTimeout(this._pfTimer);
    this.stopSwipeHint();
    this.stopCarePoll();
    this.stopChromeTimer();
    this.trackStoryLeave();
    this.stopVideo();
    this.clearVideoLoadGuard();
    track.flushOnUnload();
  },

  /*
   * 首页下拉刷新：本页是 100vh 全屏故事，没有可滚动的内容层。
   * 页面级 enablePullDownRefresh 在 Android 上是客户端拖整个 WebView 表面（原生手势），
   * fixed 的自定义 tabBar 会跟着一起下移（iOS 由 WebKit 单独接管，所以正常），CSS 拦不住。
   * 所以关掉原生下拉，改成「已经在第一条还继续往下拉」触发刷新 ——
   * 这个手势原本没有对应动作（onPrev 在 index 0 直接 return），不会和翻页抢手势。
   */
  onRefresh: function () {
    if (this.data.loading) return;
    this.loadFeed();
  },

  /* ---------------- 数据 ---------------- */

  loadFeed: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api
      .getStoryFeed({ pageSize: 10 })
      .then(function (res) {
        // 首页是纯视频流。服务端分页下发，前端只保留一个滚动窗口。
        const list = prepareStoryCards(res && res.list, 0);
        self._nextCursor = String((res && res.nextCursor) || '');
        self._feedLoading = false;
        const first = list[0] || null;
        const videoOn = self.videoPlayable(first);
        // 每日暖心（批次 G）：服务端每天首次打开发 +10，连签奖励每 7 天一次 +50。
        // 该积分不可换零钱、不可换公益时长，只能捐赠，提示里要说清楚。
        const stay = res && res.stay;
        if (stay && stay.granted && auth.isLogin()) {
          // 金额由后台配置下发，不在前端写死 +10
          const daily = Number(stay.amount || 0) || 2;
          // 文案短一点：横幅宽度有限，「仅可捐赠」这句才是用户最容易误解的点
          const tip = stay.streakBonus > 0
            ? '每日暖心 +' + daily + '，连签 7 天再 +' + stay.streakBonus
            : '每日暖心 +' + daily + ' 爱心值';
          // 保留 1 分钟供阅读，之后自动消失；用户也可以立即手动关闭。
          // 后缀由运营端「内容运营」配置下发，拉不到就用内置默认值
          self.setData({ stayTip: tip + (self.data.stayTipSuffix || '（仅可捐赠，不可换零钱）') });
          self.scheduleStayHide();
        }
        self.setData(
          Object.assign(self.resetPlayer(), {
            loading: false,
            feedLoading: false,
            stories: list,
            total: list.length,
            index: 0,
            current: self.storyWithPlayUrl(first),
            showWho: false,
            videoOn: videoOn,
            videoLoading: videoOn,
            videoError: false,
            videoRatio: videoOn ? 0 : 100,
          }),
          function () {
            /*
             * 上滑引导（2026-12-14）：首条数据就绪后再启动。
             * 这里才是「真正能上滑」的时机 —— onShow 那次可能 stories 还是空数组。
             * scheduleSwipeHint 内部有 _swipeHintDone 记忆，重复调用不会重放。
             */
            if (list.length > 0) self.scheduleSwipeHint();
            // 必须等 setData 落地（video 组件真正挂载）再取 context，否则 play() 静默无效
            if (videoOn) { self.playVideo(); self.startVideoLoadGuard(); }
            self.scheduleChromeHide();
            // 内容效果（S3）：首条进入视口 = 曝光
            if (first) self.trackStoryExposure(first);
            // 两层预取并存，各管一段：
            //   1) prefetchNextVideo：把下一条视频下载到本机临时文件，playUrl 直接用它（翻页零等待）
            //   2) schedulePrefetch：给封面图进图片缓存 + 系统层预热视频（覆盖无 onPlay 的场景）
            setTimeout(function () { self.prefetchNextVideo(); }, 260);
            self.schedulePrefetch();
          }
        );
        if (first) self.fadeWho();
        self.refreshCare(true);
        return res;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  loadMoreStories: function () {
    const self = this;
    if (this._feedLoading || !this._nextCursor) return Promise.resolve(false);
    this._feedLoading = true;
    this.setData({ feedLoading: true });
    return api.getStoryFeed({ cursor: this._nextCursor, pageSize: 10 })
      .then(function (res) {
        const current = self.data.stories || [];
        const incoming = prepareStoryCards(res && res.list, current.length);
        self._nextCursor = String((res && res.nextCursor) || '');
        self._feedLoading = false;
        if (!incoming.length) {
          self.setData({ feedLoading: false });
          return false;
        }
        const list = current.concat(incoming);
        self.setData({
          stories: list,
          total: list.length,
          feedLoading: false,
        });
        return true;
      })
      .catch(function () {
        self._feedLoading = false;
        self.setData({ feedLoading: false });
        return false;
      });
  },

  /** 署名比字幕晚 600ms 出现，跟着「看完一句话」的节奏走 */
  fadeWho: function () {
    const self = this;
    if (this._whoTimer) clearTimeout(this._whoTimer);
    this._whoTimer = setTimeout(function () {
      self.setData({ showWho: true });
    }, 600);
  },

  /* ---------------- 视频通道 ---------------- */

  /**
   * 这条故事能不能走视频：开关 + 真的配了地址，缺一不可。
   * 只判断 videoUrl，不看 videoPoster / 时长 —— 后两者都是可缺省的装饰，
   * 用它们当准入条件会让「有视频但没配封面」的故事悄悄退回图片分支。
   */
  videoPlayable: function (story) {
    return !!(STORY_VIDEO.enabled && story && story.videoUrl);
  },

  /** 优先使用预下载到本机临时目录的视频，减少上下条切换时的首帧等待。 */
  storyWithPlayUrl: function (story) {
    if (!story) return null;
    const cached = this._videoCache && story.feedKey ? this._videoCache[story.feedKey] : '';
    return Object.assign({}, story, { playUrl: cached || story.videoUrl });
  },

  /** 当前视频起播后预取池中下一条，只保留最近两条临时文件引用。 */
  prefetchNextVideo: function () {
    const list = this.data.stories || [];
    if (!list.length || !this._videoCache) return;
    const story = list[Number(this.data.index) + 1];
    if (!story || !story.videoUrl || !/^https?:\/\//.test(story.videoUrl)) return;
    const key = story.feedKey || ('v' + story.storyVideoId);
    if (this._videoCache[key] || this._videoPrefetching === key) return;
    this._videoPrefetching = key;
    const self = this;
    wx.downloadFile({
      url: story.videoUrl,
      timeout: 30000,
      success: function (res) {
        if (res.statusCode !== 200 || !res.tempFilePath) return;
        self._videoCache[key] = res.tempFilePath;
        self._videoCacheOrder.push(key);
        while (self._videoCacheOrder.length > 2) {
          const stale = self._videoCacheOrder.shift();
          if (stale !== key) {
            const stalePath = self._videoCache[stale];
            delete self._videoCache[stale];
            if (stalePath) {
              try { wx.getFileSystemManager().unlink({ filePath: stalePath }); } catch (e) {}
            }
          }
        }
      },
      complete: function () {
        if (self._videoPrefetching === key) self._videoPrefetching = '';
      },
    });
  },

  /**
   * video 是原生组件，只能通过 VideoContext 控制，拿不到 DOM。
   *
   * 懒缓存实例（2026-11-27 性能优化）：`wx.createVideoContext` 并不便宜，
   * play/pause/stop/seek 每次现建纯属浪费。注意缓存的是 **context 对象**、
   * 不是 `videoOn` 状态 —— 真正要防的是「组件销毁后旧 context 失效」：
   * `videoOn` 翻 false（视频出错降级 / 切到没视频的那条）时组件即销毁，
   * 所以在 resetPlayer()（换条/降级的统一入口）里清掉缓存，下次调用再懒建，
   * 旧行为里「只有第一次能播」的坑就不存在了。
   * 调用方必须保证此时组件已挂载（放在 setData 回调里），否则同样拿不到东西。
   */
  videoContext: function () {
    if (!this._videoCtx) {
      this._videoCtx = wx.createVideoContext('storyVideo', this);
    }
    return this._videoCtx;
  },

  /** 视频组件即将销毁（换条 / 降级 videoOn→false）时丢掉 context 缓存，别指向不存在的组件 */
  clearVideoContext: function () {
    this._videoCtx = null;
  },

  /* ---------------- 内容效果埋点（S3：曝光 / 起播 / 完播 / 停留） ----------------
   * 这几个事件是运营端「内容数据看板」的唯一数据源，口径见 server/src/contentStats.js：
   *   story_exposure  —— 这条进入视口（loadFeed 首条 / 翻页 / 切到）
   *   story_play      —— video 真正起播（bindplay）
   *   story_complete  —— 播完（bindended）
   *   story_leave     —— 离开这条时上报停留时长 dwellMs
   * 曝光必须带 storyVideoId + farmerId（看板按视频/农户/商品三维归因）。
   * 无视频（图片分支）也照常算曝光与停留：它同样是内容流的一条。
   */
  trackStoryExposure: function (story) {
    if (!story || !story.storyVideoId) return;
    this._storyShownAt = Date.now();
    this._storyShownId = Number(story.storyVideoId);
    track.track('story_exposure', {
      storyVideoId: Number(story.storyVideoId),
      farmerId: Number(story.farmerId || 0),
      goodsId: Number(story.goodsId || 0),
    }, 'home');
  },

  /** 离开当前条时上报停留（不重复上报：同一段停留只算一次） */
  trackStoryLeave: function () {
    if (!this._storyShownId || !this._storyShownAt) return;
    const dwellMs = Math.max(0, Date.now() - this._storyShownAt);
    track.track('story_leave', {
      storyVideoId: this._storyShownId,
      dwellMs: dwellMs,
    }, 'home');
    this._storyShownAt = 0;
    this._storyShownId = 0;
  },

  playVideo: function () {
    if (!this.data.videoOn) return;
    try {
      this.videoContext().play();
    } catch (e) {
      console.warn('[story] play 失败', e);
    }
  },

  /**
   * 起播占位兜底：弱网或首帧慢时 play 事件可能迟迟不来，
   * 占位层会一直转圈，用户以为卡死。8 秒还没起播就收起占位露出视频画面，
   * 并记一条埋点 —— 慢成这样的视频在真机上基本等于事故，运营要能看到。
   */
  startVideoLoadGuard: function () {
    const self = this;
    this.clearVideoLoadGuard();
    this._videoGuard = setTimeout(function () {
      self._videoGuard = null;
      if (!self.data.videoOn || !self.data.videoLoading) return;
      self.setData({ videoLoading: false });
      track.track('story_video_slow', { farmerId: (self.data.current || {}).farmerId }, 'home');
    }, 8000);
  },

  clearVideoLoadGuard: function () {
    if (this._videoGuard) {
      clearTimeout(this._videoGuard);
      this._videoGuard = null;
    }
  },

  pauseVideo: function () {
    if (!this.data.videoOn) return;
    try {
      this.videoContext().pause();
    } catch (e) {}
  },

  stopVideo: function () {
    if (!this.data.videoOn) return;
    try {
      this.videoContext().stop();
    } catch (e) {}
  },

  /** 播放进度 → 当前分段填充 + 底部进度条（timeupdate 一秒好几次，按需 setData） */
  onVideoTime: function (e) {
    const d = (e && e.detail) || {};
    const dur = Number(d.duration) || 0;
    if (!dur) return;
    this._dur = dur;
    const cur = Number(d.currentTime) || 0;
    const pct = Math.max(0, Math.min(100, (cur / dur) * 100));
    const rounded = Math.round(pct);
    /*
     * 拖动中不能用播放进度覆盖进度条：手指刚按住、seek 还没生效的那几百毫秒里，
     * timeupdate 会把 fill 拽回原位，看起来像「拖不动」。
     */
    if (this.data.dragOn) {
      if (this.data.timeDurText === '00:00') this.setData({ timeDurText: fmtSec(dur) });
      return;
    }
    const patch = {};
    if (rounded !== this.data.videoRatio) patch.videoRatio = rounded;
    if (Math.abs(pct - this.data.pbarFill) >= 0.4) patch.pbarFill = pct;
    const sec = Math.floor(cur);
    // 时间文字一秒变一次就够：每帧都刷会让 setData 变成高频写入
    if (sec !== this._lastSec) {
      this._lastSec = sec;
      patch.timeCurText = fmtSec(sec);
      patch.timeDurText = fmtSec(dur);
    }
    if (Object.keys(patch).length) this.setData(patch);
  },

  /** 起播成功：收掉「加载中」占位（商品图不再当封面用），并停掉慢加载兜底计时 */
  onVideoPlay: function () {
    // 起播成功：收掉「加载中」占位（商品图不再当封面用），并停掉慢加载兜底计时
    this.clearVideoLoadGuard();
    if (this.data.videoLoading) this.setData({ videoLoading: false });
    if (this.data.paused) this.setData({ paused: false });
    this.scheduleChromeHide();
    // 起播即预取：本地落盘（prefetchNextVideo）+ 封面/系统预热（schedulePrefetch），两者互补
    this.prefetchNextVideo();
    this.schedulePrefetch();
    // 内容效果（S3）：起播事件，按视频归因
    const cur = this.data.current || {};
    if (cur.storyVideoId) {
      track.track('story_play', {
        storyVideoId: Number(cur.storyVideoId),
        farmerId: Number(cur.farmerId || 0),
        goodsId: Number(cur.goodsId || 0),
      }, 'home');
    }
  },

  onVideoPause: function () {
    /*
     * 切条时 stopVideo() 也会抛 pause 事件。不挡的话会在**新的一条**上
     * 留一个暂停图标（画面明明在播），用户会以为坏了。
     */
    if (this._pauseGuardUntil && Date.now() < this._pauseGuardUntil) return;
    if (!this.data.paused) this.setData({ paused: true });
    this.stopChromeTimer();
  },

  /** 播完 → 自动切下一条（短视频的节奏）；配置关掉 autoNext 就停在最后一句 */
  onVideoEnded: function () {
    // 内容效果（S3）：完播事件（客户端判定 ≥90% 进度 / bindended 触发即算）
    const cur = this.data.current || {};
    if (cur.storyVideoId) {
      track.track('story_complete', {
        storyVideoId: Number(cur.storyVideoId),
        farmerId: Number(cur.farmerId || 0),
      }, 'home');
    }
    if (!STORY_VIDEO.autoNext) return;
    this.onNext();
  },

  onVideoError: function (e) {
    console.warn('[story] 视频加载失败', e && e.detail);
    this.clearVideoLoadGuard();
    // 埋点带上真实请求地址与错误码：模拟器的 Format error 只有 errMsg 时无法判断
    // 是「地址被拼错 / 服务端 404」还是「解码不支持」，url 一贴出来就能定位。
    const cur = this.data.current || {};
    track.track('story_video_fail', {
      farmerId: cur.farmerId,
      storyVideoId: cur.storyVideoId,
      errMsg: (e && e.detail && e.detail.errMsg) || '',
      errCode: (e && e.detail && (e.detail.errCode || e.detail.code)) || '',
      url: cur.videoUrl || '',
    }, 'home');
    this.setData(Object.assign(this.resetPlayer(), {
      videoOn: false,
      videoLoading: false,
      videoError: true,
    }));
  },

  retryVideo: function () {
    const self = this;
    if (!this.data.current || !this.data.current.videoUrl) return;
    this.setData(Object.assign(this.resetPlayer(), {
      videoOn: true,
      videoLoading: true,
      videoError: false,
    }), function () {
      self.playVideo();
      self.startVideoLoadGuard();
    });
  },

  onToggleMute: function () {
    this.setData({ videoMuted: !this.data.videoMuted });
  },

  /* ---------------- 下一条预取（滚动预取） ---------------- */

  /**
   * 预取去抖：翻页瞬间不跟手排队，300ms 内的连滑合并成一次 ——
   * 只预取用户最终落点的「下一条」，不做滑过即弃的无用功。
   */
  schedulePrefetch: function () {
    const self = this;
    if (this._pfTimer) clearTimeout(this._pfTimer);
    this._pfTimer = setTimeout(function () {
      self._pfTimer = null;
      self.prefetchNext();
    }, PREFETCH_DELAY_MS);
  },

  /** 服务端媒体是相对路径（/uploads/…），预取前补全域名；包内本地资源（/assets/…）原样返回 */
  prefetchSrc: function (u) {
    if (!u) return '';
    if (/^https?:\/\//.test(u)) return u;
    if (u.indexOf('/assets/') === 0) return u;
    return config.baseUrl + u;
  },

  /**
   * 预取去重表（LRU，容量上限 PREFETCH_CACHE_MAX）。
   *
   * 只增不减的 Set/Object 在长会话里会慢慢攒内存：用户一直翻故事流，
   * 每条都往表里塞 2~3 个 URL。改成「命中即提到队尾、超限挤掉队头」，
   * 表长恒定，且刚预取过的链接不会被误清（清了就会重复预取）。
   */
  markPrefetched: function (url) {
    if (!url) return false;
    if (!this._pfOrder) this._pfOrder = [];
    const at = this._pfOrder.indexOf(url);
    if (at > -1) {
      // 命中：提到队尾，保持「最近用过的最后被淘汰」
      this._pfOrder.splice(at, 1);
      this._pfOrder.push(url);
      return false;
    }
    this._pfOrder.push(url);
    while (this._pfOrder.length > PREFETCH_CACHE_MAX) {
      this._pfOrder.shift();
    }
    return true;
  },

  /**
   * 把「下一条」的封面图拉进图片缓存、把视频喂给系统预热（2026-11-27 性能优化）。
   * 翻页才开始加载下一条是故事流感知延迟的最大来源 —— 弱网下用户先看几秒转圈；
   * 当前条起播后就预取，翻页时基本零等待。全程不阻塞主流程、失败一律静默：
   * 预取只是加分项，绝不能反过来打断播放。
   */
  prefetchNext: function () {
    const total = this.data.total;
    if (!total) return;
    const next = this.data.stories[(this.data.index + 1) % total] || null;
    if (!next) return;
    const self = this;
    // 封面图：视频卡有 videoPoster；coverImage 是图片兜底分支的字段（主线已不渲染，
    // 但服务端仍可能下发，预取它没有副作用，保留 D 的这层覆盖）
    [next.videoPoster, next.coverImage].forEach(function (raw) {
      const url = self.prefetchSrc(raw);
      if (!self.markPrefetched(url)) return;
      // getImageInfo 会把网络图下载进本地缓存；失败静默，翻页时再现拉就是
      new Promise(function (resolve, reject) {
        wx.getImageInfo({ src: url, success: resolve, fail: reject });
      }).catch(function () {});
    });
    // 下一条有视频就预热视频本体：wx.preloadVideoAssets 是基础库 2.25.0+ 新 API，
    // 低版本不存在就静默跳过（回退为翻页时现加载），不能因此报错或降级
    const vurl = this.prefetchSrc(next.videoUrl);
    if (vurl && /^https?:\/\//.test(vurl) && this.markPrefetched(vurl) && typeof wx.preloadVideoAssets === 'function') {
      try {
        wx.preloadVideoAssets({ sources: [vurl], success: function () {}, fail: function () {} });
      } catch (e) {}
    }
  },

  /* ---------------- 内容运营配置 ---------------- */
  /**
   * 拉运营配置（每日暖心后缀等）。
   * 静默失败：首页是主场景，配置拉不到不能影响故事流加载。
   */
  loadContentConfig: function () {
    const self = this;
    api.getContentConfig().then(function (c) {
      if (!c) return;
      const suffix = String(c.stayTipSuffix || '').trim();
      if (suffix) self.setData({ stayTipSuffix: suffix });
    }).catch(function () { /* 用默认后缀 */ });
  },

  /* ---------------- 每日暖心横幅 ---------------- */

  /** 到账提示保留 1 分钟，既能看清内容，也不会长期遮挡视频。 */
  scheduleStayHide: function () {
    const self = this;
    if (this._stayTimer) clearTimeout(this._stayTimer);
    this._stayTimer = setTimeout(function () {
      self._stayTimer = null;
      if (self.data.stayTip) self.setData({ stayTip: '' });
    }, 60 * 1000);
  },

  /** 手动关掉「每日暖心」横幅 */
  onCloseStayTip: function () {
    if (this._stayTimer) {
      clearTimeout(this._stayTimer);
      this._stayTimer = null;
    }
    this.setData({ stayTip: '' });
  },

  /* ---------------- 播放控件：清屏 / 暂停 / 进度条 ---------------- */

  /** 换条/降级时把播放态整体归零，避免上一条的进度与清屏态漏到下一条 */
  resetPlayer: function () {
    this.stopChromeTimer();
    // 切条 / 降级时旧条目的慢加载计时器必须一起清掉，否则它会在新条目上误判
    this.clearVideoLoadGuard();
    // 换条/降级后 video 组件可能已销毁：VideoContext 缓存一并作废，下次调用再懒建
    this.clearVideoContext();
    // 换条后 400ms 内忽略 pause 事件（stopVideo 的余波）
    this._pauseGuardUntil = Date.now() + 400;
    this._dragging = false;
    this._dur = 0;
    this._lastSec = -1;
    return {
      clearMode: false, // 清屏只服务当前这条：切条恢复文字（需求拍板「不记忆」）
      chromeOn: true,
      paused: false,
      videoError: false,
      pbarFill: 0,
      dragOn: false,
      dragRatio: 0,
      timeCurText: '00:00',
      timeDurText: '00:00',
    };
  },

  /**
   * 整屏单击：
   *   清屏态 → 退出清屏（需求要求「点击任意处退出」，与暂停二选一，取退出）
   *   正常态 → 暂停/继续，并唤出进度条
   */
  onStageTap: function () {
    // 拖完进度条松手，同一指头可能再补一个 tap；这时不能当成「点画面暂停」
    if (this._dragging || this.data.dragOn) return;
    if (this.data.clearMode) {
      this.exitClear();
      return;
    }
    // 图片分支没有播放器：点一下什么都不该发生（否则像点了没反应）
    if (!this.data.videoOn) return;
    this.togglePlay();
  },

  togglePlay: function () {
    if (!this.data.videoOn) return;
    const next = !this.data.paused;
    // 先改 UI 再调组件：pause()/play() 是异步的，等事件回来再刷会「点了没反应」，
    // 验收要求暂停/继续反馈 ≤100ms，靠的就是这一行。
    this.setData({ paused: next, chromeOn: true });
    if (next) this.pauseVideo();
    else this.playVideo();
    if (!next) this.scheduleChromeHide();
    track.track(next ? 'story_pause' : 'story_resume', {
      farmerId: (this.data.current || {}).farmerId,
    }, 'home');
  },

  stopChromeTimer: function () {
    if (this._chromeTimer) {
      clearTimeout(this._chromeTimer);
      this._chromeTimer = null;
    }
  },

  /** 播放中 3s 无操作收起进度条；暂停 / 拖动 / 清屏时永不自动收（正在操作控件） */
  scheduleChromeHide: function () {
    const self = this;
    this.stopChromeTimer();
    if (!this.data.videoOn) return;
    if (this.data.paused || this.data.dragOn || this.data.clearMode) return;
    this._chromeTimer = setTimeout(function () {
      self._chromeTimer = null;
      if (self.data.paused || self.data.dragOn || self.data.clearMode) return;
      self.setData({ chromeOn: false });
    }, CHROME_IDLE_MS);
  },

  /**
   * 清屏：单击直达，不做抖音「长按界面再点清屏」的两步操作（需求里写死的差异点）。
   * 清屏只改可见性，不动播放状态 —— 用户是进来「看画面」的，不是进来暂停的。
   */
  enterClear: function () {
    if (!this.data.videoOn) return;
    this.stopChromeTimer();
    this.setData({ clearMode: true, chromeOn: false });
    track.track('story_clear_on', { farmerId: (this.data.current || {}).farmerId }, 'home');
  },

  exitClear: function () {
    if (!this.data.clearMode) return;
    this.setData({ clearMode: false, chromeOn: true });
    this.scheduleChromeHide();
    track.track('story_clear_off', { farmerId: (this.data.current || {}).farmerId }, 'home');
  },

  onToggleClear: function () {
    if (this.data.clearMode) this.exitClear();
    else this.enterClear();
  },

  /** 手指横坐标 → 0~1 的进度比例（几何在 onLoad 算好，这里只做换算） */
  ratioAtX: function (x) {
    const box = this._pbar || { left: 0, width: 1 };
    const r = (Number(x) - box.left) / (box.width || 1);
    return Math.max(0, Math.min(1, r));
  },

  onProgressStart: function (e) {
    if (!this.data.videoOn) return;
    const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
    if (!t) return;
    const r = this.ratioAtX(t.clientX);
    this._dragging = true;
    this.stopChromeTimer();
    // 按住即暂停：不暂停的话，seek 落点会被「这几百毫秒里又播过去的一段」吃掉
    this.pauseVideo();
    this.setData({
      dragOn: true,
      dragRatio: r,
      pbarFill: r * 100,
      paused: true,
      chromeOn: true,
      timeDurText: fmtSec(this._dur),
      timeCurText: fmtSec(r * (this._dur || 0)),
    });
  },

  onProgressMove: function (e) {
    if (!this.data.dragOn) return;
    const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
    if (!t) return;
    const r = this.ratioAtX(t.clientX);
    // 拖动中只刷「条的位置 + 时间数字」，不 seek：
    // 每次 move 都 seek 会让解码器不停重启，手感变成幻灯片
    this.setData({
      dragRatio: r,
      pbarFill: r * 100,
      timeCurText: fmtSec(r * (this._dur || 0)),
    });
  },

  onProgressEnd: function (e) {
    if (!this.data.dragOn) return;
    const t = (e.changedTouches && e.changedTouches[0]) || (e.touches && e.touches[0]);
    const ratio = t ? this.ratioAtX(t.clientX) : this.data.dragRatio;
    const dur = this._dur || 0;
    const self = this;

    this.setData({ dragOn: false, dragRatio: ratio, pbarFill: ratio * 100, chromeOn: true });
    // 松手后放一小段缓冲：iOS 偶尔会在 touchend 后再补一个 tap，
    // 不挡的话「拖完就切条/就退出清屏」，用户完全不知道发生了什么
    setTimeout(function () {
      self._dragging = false;
    }, 280);

    // 拖到末尾 = 这条看完了，直接走故事流既有切条逻辑。
    // 不 seek 到 duration：那样会先触发一次 ended、再被这里切一次，连跳两条。
    if (ratio >= 0.995) {
      track.track('story_seek', { farmerId: (this.data.current || {}).farmerId, toEnd: true }, 'home');
      this.onNext();
      return;
    }

    try {
      this.videoContext().seek(ratio * dur);
    } catch (err) {
      console.warn('[story] seek 失败', err);
    }
    this.setData({ timeCurText: fmtSec(ratio * dur) });
    track.track('story_seek', {
      farmerId: (this.data.current || {}).farmerId,
      ratio: Math.round(ratio * 100),
    }, 'home');

    // 松手续播（需求拍板项）：拖动只是「往后看一点」，不是「我要停下」
    this.playVideo();
    this.setData({ paused: false });
    this.scheduleChromeHide();
  },

  /* ---------------- 交互 ---------------- */

  /** 下一条：当前窗口用尽时向服务端要下一页，不在本地造重复池。 */
  onNext: function () {
    const stories = this.data.stories || [];
    if (!stories.length) return;
    let list = stories;
    let next = Number(this.data.index) + 1;

    if (next >= list.length) {
      if (this._nextCursor) {
        const self = this;
        this.loadMoreStories().then(function (loaded) {
          if (loaded) self.onNext();
        });
      }
      return;
    }

    // 窗口裁剪：只保留最近一段，避免无限流把内存撑爆
    if (list.length > FEED_MAX && next > FEED_TRIM) {
      list = list.slice(FEED_TRIM);
      next -= FEED_TRIM;
    }

    const cur = list[next];
    if (!cur) return;
    const videoOn = this.videoPlayable(cur);
    const self = this;
    // 内容效果（S3）：离开上一条 → 上报停留；新条进入视口 → 曝光
    this.trackStoryLeave();
    // 先停上一条：不清的话它会继续在后台播，两条声音叠在一起
    this.stopVideo();
    this.setData(
      Object.assign(this.resetPlayer(), {
        stories: list,
        total: list.length,
        index: next,
        current: this.storyWithPlayUrl(cur),
        showWho: false,
        videoOn: videoOn,
        videoLoading: videoOn,
        videoError: false,
        videoRatio: videoOn ? 0 : 100,
      }),
      function () {
        if (videoOn) { self.playVideo(); self.startVideoLoadGuard(); }
        self.scheduleChromeHide();
        // 内容效果（S3）：新条进入视口 = 曝光
        self.trackStoryExposure(cur);
        if (next >= list.length - 3) self.loadMoreStories();
      }
    );
    this.fadeWho();
    this.refreshCare(true);
    // 切条后马上给「再下一条」排一次预取，形成滚动预取
    this.schedulePrefetch();
    track.track('story_skip', {
      farmerId: cur.farmerId,
      storyVideoId: cur.storyVideoId,
      index: next,
    }, 'home');
  },

  /** 上一条：无限流不回到池底；已经在第 0 条时保持不动 */
  onPrev: function () {
    const prev = Number(this.data.index) - 1;
    if (prev < 0) return;
    const cur = this.data.stories[prev];
    if (!cur) return;
    const videoOn = this.videoPlayable(cur);
    const self = this;
    // 内容效果（S3）：离开上一条上报停留，新条进入视口 = 曝光
    this.trackStoryLeave();
    this.stopVideo();
    this.setData(
      Object.assign(this.resetPlayer(), {
        index: prev,
        current: this.storyWithPlayUrl(cur),
        showWho: false,
        videoOn: videoOn,
        videoLoading: videoOn,
        videoError: false,
        videoRatio: videoOn ? 0 : 100,
      }),
      function () {
        if (videoOn) { self.playVideo(); self.startVideoLoadGuard(); }
        self.scheduleChromeHide();
        self.trackStoryExposure(cur);
      }
    );
    this.fadeWho();
    this.refreshCare(true);
    // 与 onNext 对称：翻页后给「下一条」再排一次预取
    this.schedulePrefetch();
  },

  /* ---------------- 手势 ---------------- */
  /*
   * 故事流是「一条一条刷」的，不能只靠右上角跳过：
   * 上滑/左滑 = 下一条，下滑/右滑 = 上一条。
   * 阈值 50px + 主轴判断，避免点按钮时的轻微抖动被当成翻页。
   */
  onTouchStart: function (e) {
    if (this.data.carersSheet) {
      this._touch = null
      return
    }
    const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
    if (!t) return;
    this._touch = { x: t.clientX, y: t.clientY, time: Date.now() };
  },

  onTouchEnd: function (e) {
    if (this.data.carersSheet) {
      this._touch = null
      return
    }
    const start = this._touch;
    this._touch = null;
    if (!start || !this.data.total) return;
    // 正在拖进度条：手指是横向移动，绝不能被判成「左滑下一条」
    if (this._dragging || this.data.dragOn) return;
    const t = (e.changedTouches && e.changedTouches[0]) || (e.touches && e.touches[0]);
    if (!t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    const adx = Math.abs(dx);
    const ady = Math.abs(dy);
    // 竖滑优先：故事是全屏竖向内容，纵向手势更容易误触
    if (ady >= 50 && ady > adx) {
      if (dy < 0) this.onNext();
      // 第一条再往下拉没有上一条可翻，这个动作改作下拉刷新（见 onRefresh）
      else if (Number(this.data.index) > 0) this.onPrev();
      else this.onRefresh();
      return;
    }
    if (adx >= 50 && adx > ady) {
      if (dx < 0) this.onNext();
      else this.onPrev();
    }
  },

  /**
   * 看故事（1104 会议）：进二级页 —— 完整介绍 + 分享 + 我来帮都在那边。
   * 一级页只留店铺名 + 关心，这是从一级页进二级页的统一入口。
   */
  onOpenStory: function () {
    const cur = this.data.current;
    if (!cur || !cur.farmerId) return;
    track.track('story_to_detail', { farmerId: cur.farmerId }, 'home');
    wx.navigateTo({ url: this.storyUrlOf(cur) });
  },

  /**
   * 进农户故事页的 URL（统一出口）
   *
   * storyVideoId 必须带上：首页故事流是加权轮播，同一农户有多条可发布视频时，
   * 首屏露出的往往不是最新那条。故事页如果只按「取最新」兜底，
   * 用户从 A 点进去会看到 B —— 观感像点错了人。
   * 带上 id 后服务端就播这一条，入口与落地严格一致。
   */
  storyUrlOf: function (cur) {
    let url = '/pages/farmer-story/index?farmerId=' + cur.farmerId;
    if (cur.storyVideoId) url += '&storyVideoId=' + cur.storyVideoId;
    return url;
  },

  /**
   * 农户入驻（1105 会议）：线索池/「我有货要卖」已舍弃，
   * 故事页入口直接进农户认证，避免用户先填线索表再填一遍认证资料。
   */
  onSellTap: function () {
    track.track('home_farmer_entry', {}, 'home');
    wx.navigateTo({ url: '/pages/farmer-center/index' });
  },

  /** 轻商城入口：进这位农户的货架（故事流里唯一的「买」路径） */
  onFarmerGoodsTap: function () {
    const cur = this.data.current;
    if (!cur || !cur.farmerId) return;
    track.track('home_farmer_goods', {
      farmerId: cur.farmerId,
      storyVideoId: cur.storyVideoId,
      goodsId: cur.goodsId || 0,
    }, 'home');
    // 内容效果（S3）：故事流 → 进店，用于「进店率」归因
    track.track('story_to_store', {
      storyVideoId: Number(cur.storyVideoId || 0),
      farmerId: Number(cur.farmerId || 0),
      goodsId: Number(cur.goodsId || 0),
    }, 'home');
    api.reportStoryClick(cur.storyVideoId);
    if (Number(cur.goodsCount || 0) === 1 && cur.goodsId) {
      // 单商品店直接进详情：把来源视频带下去，下单时才能归因
      wx.navigateTo({
        url: '/pages/goods-detail/index?goodsId=' + cur.goodsId +
          '&from=home_story&storyVideoId=' + (cur.storyVideoId || 0),
      });
      return;
    }
    wx.navigateTo({ url: this.storyUrlOf(cur) });
  },

  /** 逛集市：首页仍然讲故事为主，这里是主动找货的侧门 */
  onMarketTap: function () {
    track.track('home_market_entry', {}, 'home');
    wx.navigateTo({ url: '/pages/category/index' });
  },

  /** 进度条热区吞掉点击，别冒泡到 story-body 的「进二级页」 */
  noop: function () {},

  /**
   * 分享爱（一级页顶部胶囊，open-type="share" 走原生面板）。
   * 分享卡指向**当前这条故事**的二级页而不是首页：
   * 好友点开要直接看到「TA 是谁、怎么帮」，落回故事流等于从零刷起。
   * 曝光卡没有农户，回落首页。
   */
  onShareAppMessage: function () {
    const cur = this.data.current;
    if (!cur || !cur.farmerId) {
      return { title: '乡善集 · 汇聚乡村善意', path: '/pages/home/index' };
    }
    track.track('story_share', { farmerId: cur.farmerId }, 'home');
    return {
      title: (cur.displayName || cur.name || '这位农户') + ' · 好物故事',
      // 分享出去也要落到「我刚才看的这一集」，不是这位农户的最新一集
      path: this.storyUrlOf(cur),
      imageUrl: cur.videoPoster || '',
    };
  },

  /* ---------------- 关爱他一下（完整版） ---------------- */

  /** 换到一条新故事后拉关爱汇总；曝光卡无农户，直接置空 */
  refreshCare: function (isSwitch) {
    const self = this;
    const cur = this.data.current;
    if (!cur || !cur.farmerId) {
      this.setData({
        'care.loaded': false,
        'care.carers': [],
        'care.carersTotal': 0,
        'care.note': '',
      });
      return;
    }
    // 换人先清态，避免上一条的「已关爱」和别人的头像闪到下一条上
    this.setData({
      'care.loaded': false,
      'care.caredToday': false,
      'care.myTotal': 0,
      'care.careTotal': 0,
      'care.carers': [],
      'care.carersTotal': 0,
      'care.bursts': [],
      'care.note': '',
    });
    // 切条拉取是「首次」：不拿它跟旧数字比较，否则一换人就会误播一次「有人关爱」动画
    if (isSwitch) this._careBaseline = null;
    api.getCareSummary(cur.farmerId).then(function (res) {
      // 用户可能在请求返回前已滑到下一条：只认当前这条的答案
      const now = self.data.current;
      if (!now || now.farmerId !== cur.farmerId) return;
      self.applyCare(res, false);
    }).catch(function () {
      // 拉不到就隐藏关爱区，不打断看故事
      self.setData({ 'care.loaded': false });
    });
  },

  /** 把接口结果铺进 data；isPoll 时若人数上涨 → 播一次「他人关爱」的爱心 */
  applyCare: function (res, isPoll) {
    const r = res || {};
    const prevTotal = this._careBaseline === null || this._careBaseline === undefined
      ? null
      : this._careBaseline;
    const carers = ((r.carers && r.carers.list) || []).map(carersUtil.decorate);
    const total = r.carers && r.carers.total !== undefined ? r.carers.total : (r.careTotal || 0);
    const care = {
      loaded: true,
      careTotal: r.careTotal || 0,
      myTotal: r.myTotal || 0,
      caredToday: !!r.caredToday,
      followed: !!r.followed,
      carers: carers,
      carersTotal: total,
      carersHidden: !!(r.carers && r.carers.hidden),
      note: carersUtil.note({
        careTotal: r.careTotal || 0,
        myTotal: r.myTotal || 0,
        myRank: r.myRank || 0,
        caredToday: !!r.caredToday,
      }),
    };
    this.setData({
      'care.loaded': care.loaded,
      'care.careTotal': care.careTotal,
      'care.myTotal': care.myTotal,
      'care.caredToday': care.caredToday,
      'care.followed': care.followed,
      'care.carers': care.carers,
      'care.carersTotal': care.carersTotal,
      'care.carersHidden': care.carersHidden,
      'care.note': care.note,
    });
    // 别人刚关爱过：人数涨了就补一波动画，让「关爱是活的」能被看见
    if (isPoll && prevTotal !== null && care.careTotal > prevTotal) {
      this.burstHearts(true);
    }
    // 记录基线：下一次轮询拿它做比较；自己关爱成功后由 onCare 同步抬高
    this._careBaseline = care.careTotal;
  },

  startCarePoll: function () {
    const self = this;
    this.stopCarePoll();
    this._carePoll = setInterval(function () {
      self.pollCare();
    }, CARE_POLL_MS);
  },

  stopCarePoll: function () {
    if (this._carePoll) {
      clearInterval(this._carePoll);
      this._carePoll = null;
    }
  },

  /**
   * 轮询当前农户的关爱汇总。
   * 只读、silent：失败一律不提示，故事流不该因为关爱数据断了就弹错。
   */
  pollCare: function () {
    const self = this;
    const cur = this.data.current;
    if (!cur || !cur.farmerId) return;
    if (!this.data.care.loaded) return;
    api.getCareSummary(cur.farmerId).then(function (res) {
      const now = self.data.current;
      if (!now || now.farmerId !== cur.farmerId) return;
      self.applyCare(res, true);
    }).catch(function () {});
  },

  /** 爱心飘升：连击时叠加，最多同时 4 颗（再多就看不清是几颗了） */
  burstHearts: function (isRemote) {
    const self = this;
    const id = (this._burstId = (this._burstId || 0) + 1);
    const list = this.data.care.bursts.slice(-(HEART_MAX - 1));
    list.push({
      id: id,
      // 横向随机一点，连击时不会一条直线叠在一起
      left: 18 + ((id * 29) % 48),
      delay: 0,
      remote: !!isRemote,
    });
    this.setData({ 'care.bursts': list, 'care.animating': true });
    if (this._careTimer) clearTimeout(this._careTimer);
    this._careTimer = setTimeout(function () {
      const left = self.data.care.bursts.filter(function (x) { return x.id !== id; });
      self.setData({ 'care.bursts': left, 'care.animating': left.length > 0 });
    }, HEART_MS + 150);
  },

  /** 关爱他一下：每日一次；关爱即静默关注（2026-11-02 起不再发证书） */
  onCare: function () {
    const self = this;
    const cur = this.data.current;
    if (!cur || !cur.farmerId) return;
    if (this.data.care.caredToday) {
      wx.showToast({ title: '今天已关爱过 TA，明天再来', icon: 'none', duration: 2000 });
      return;
    }
    track.track('story_care', { farmerId: cur.farmerId }, 'home');
    api.submitCare(cur.farmerId).then(function (res) {
      if (!res.ok) {
        // 服务端防刷兜底（连点/多端）
        self.setData({
          'care.caredToday': true,
          'care.followed': true,
          'care.myTotal': res.myTotal || self.data.care.myTotal,
          'care.careTotal': res.careTotal || self.data.care.careTotal,
        });
        wx.showToast({ title: '今天已关爱过 TA，明天再来', icon: 'none', duration: 2000 });
        return;
      }
      self.setData({
        'care.caredToday': true,
        'care.followed': true,
        'care.careTotal': res.careTotal,
        'care.myTotal': res.myTotal,
      });
      // 自己的关爱也走同一套动画：爱心从 TA 的头像处升起
      self.burstHearts(false);
      // 基线同步抬高，否则下一次轮询会把「自己这一次」当成别人关爱再播一次
      self._careBaseline = res.careTotal;
      // 关爱后列表需要带上自己，拉一次最新的（比本地拼更可靠：脱敏/时间都由服务端算）
      self.pollCare();
    }).catch(function () {
      // P1 修复（2026-11-05）：完全静默会让用户分不清「没点中」还是「失败了」，
      // 轻提示一次（不打断看故事，无遮罩）
      wx.showToast({ title: '没送出去，再点一次试试', icon: 'none', duration: 1500 });
    });
  },

  /** 展开「关爱过 TA 的人」完整列表 */
  onOpenCarers: function () {
    const self = this;
    const cur = this.data.current;
    if (!cur || !cur.farmerId) return;
    if (!this.data.care.carersTotal) return;
    track.track('care_sheet_open', { farmerId: cur.farmerId }, 'home');
    // 先用手上的 5 个把弹层撑起来（点了立刻有反应），再补全量
    this.setData({
      carersSheet: true,
      carersAll: this.data.care.carers,
      carersAllTotal: this.data.care.carersTotal,
    });
    api.getCareCarers(cur.farmerId, 30).then(function (res) {
      const now = self.data.current;
      if (!now || now.farmerId !== cur.farmerId) return;
      self.setData({
        carersAll: ((res && res.list) || []).map(carersUtil.decorate),
        carersAllTotal: (res && res.total) || self.data.care.carersTotal,
      });
    }).catch(function () {});
  },

  onCloseCarers: function () {
    this.setData({ carersSheet: false });
  },

  /** 弹层内部点击：吃掉事件，别让点到内容就关掉 */
  onNoop: function () {},

  onRetry: function () {
    this.loadFeed();
  },
});

/**
 * 首页 · 故事流（原型 v2）
 *
 * 设计红线（客户原话「怎么简单怎么来」）：
 *   - 首屏不要分类导航、不要搜索框、不要活动 banner
 *   - 打开就是一条故事，故事下面两个按钮：「我来帮」「分享爱」
 *   - 不做主动找货的路径，流量只走「故事 → 我来帮(她的店) → 下单」和「分享爱」裂变
 *
 * 素材现状：农户没有视频，先用「商品主图 + 字幕 + 分段进度」做出分镜感。
 * 视频通道已经埋好（见 config.STORY_VIDEO 的注释），开关默认关闭：
 *   - 数据：GET /api/mp/story/feed 的 videoUrl / videoPoster / videoDurationSec
 *   - 视图：本页 WXML 里 video / image 两条分支，videoOn 决定走哪条
 *   - 上线：客户给视频后把 config.STORY_VIDEO.enabled 改 true 重新发版即可
 * 所以「换素材」不是改代码，是改一个开关 + 运营端填地址。
 */

const api = require('../../api/mp');
const config = require('../../config/index');
const userStore = require('../../store/user');
const auth = require('../../utils/auth');
const track = require('../../utils/track');

const STORY_VIDEO = config.STORY_VIDEO || { enabled: false, muted: true, autoNext: true };

Page({
  data: {
    loading: true,
    failed: false,
    stories: [],
    total: 0,
    index: 0,
    current: null,
    // 全屏故事没有 nav-bar：进度条/跳过按钮要避开状态栏和右上角胶囊
    statusBarHeight: 20,
    storyTopPad: 30,
    // 署名比字幕晚一步出现，跟着「先看完一句话」的节奏
    showWho: false,
    unread: 0,
    /* ---------- 关爱他一下（完整版） ---------- */
    care: {
      loaded: false,
      careTotal: 0,
      myTotal: 0,
      caredToday: false,
      followed: false,
      animating: false,
    },
    /* ---------- 视频通道 ---------- */
    // 当前这条是否走视频分支：开关开着 **且** 这条真的有 videoUrl
    videoOn: false,
    videoMuted: STORY_VIDEO.muted !== false,
    // 当前分段进度填充百分比：图片模式恒 100（进这一段就算看完），视频模式跟播放进度走
    videoRatio: 100,
  },

  onLoad: function () {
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
    track.track('page_view', { pageName: 'home_story', videoEnabled: !!STORY_VIDEO.enabled }, 'home');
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
    }
  },

  onHide: function () {
    // 离开页面必须暂停：video 是原生组件，不暂停会一直在后台出声
    this._resumeVideo = !!this.data.videoOn;
    this.pauseVideo();
  },

  onUnload: function () {
    if (this._whoTimer) clearTimeout(this._whoTimer);
    if (this._careTimer) clearTimeout(this._careTimer);
    this.stopVideo();
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    this.loadFeed().then(function () {
      wx.stopPullDownRefresh();
    });
  },

  /* ---------------- 数据 ---------------- */

  loadFeed: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api
      .getStoryFeed()
      .then(function (res) {
        // 故事卡与曝光卡混排（E 批次）：故事卡没有 farmerId 之外的稳定 key，
        // 曝光卡根本没有 farmerId —— wx:key 用这里补的 feedKey，别用 farmerId
        const list = ((res && res.list) || []).map(function (c, i) {
          c.cardType = c.cardType || 'story';
          c.feedKey = c.cardType === 'exposure' ? 'e' + c.exposureId : 's' + c.farmerId + '-' + i;
          // video 组件的 src 必须是完整 URL：服务端下发相对路径 /uploads/...，
          // 开发者工具能解析、真机加载失败触发 onError 降级回图片（用户看到「没有视频」）
          if (c.videoUrl && !/^https?:\/\//.test(c.videoUrl)) {
            c.videoUrl = config.baseUrl + c.videoUrl;
          }
          if (c.videoPoster && !/^https?:\/\//.test(c.videoPoster)) {
            c.videoPoster = config.baseUrl + c.videoPoster;
          }
          return c;
        });
        const first = list[0] || null;
        const videoOn = self.videoPlayable(first);
        // 每日暖心（批次 G）：服务端每天首次打开发 +10，连签 7 天额外 +50。
        // 奖励在 feed 响应里带回（stay），有就轻提示 —— 打开首页的即时正反馈。
        const stay = res && res.stay;
        if (stay && stay.granted && auth.isLogin()) {
          const extra = stay.streakBonus > 0 ? '，连续 7 天再 +' + stay.streakBonus : '';
          wx.showToast({ title: '每日暖心 +10 爱心值' + extra, icon: 'none', duration: 2200 });
        }
        self.setData({
          loading: false,
          stories: list,
          total: list.length,
          index: 0,
          current: first,
          showWho: false,
          videoOn: videoOn,
          videoRatio: videoOn ? 0 : 100,
        }, function () {
          // 必须等 setData 落地（video 组件真正挂载）再取 context，否则 play() 静默无效
          if (videoOn) self.playVideo();
        });
        if (first) self.fadeWho();
        self.refreshCare();
        return res;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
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

  /**
   * video 是原生组件，只能通过 VideoContext 控制，拿不到 DOM。
   *
   * 每次现取、不缓存：`videoOn` 在「视频出错降级 / 切到没有视频的那条」时会翻成 false，
   * 组件随即被销毁；缓存下来的旧 context 指向一个已经不存在的组件，
   * 后面再切回有视频的故事时 play() 就是静默无效 —— 表现为「只有第一次能播」。
   * 调用方必须保证此时组件已挂载（放在 setData 回调里），否则同样拿不到东西。
   */
  videoContext: function () {
    return wx.createVideoContext('storyVideo', this);
  },

  playVideo: function () {
    if (!this.data.videoOn) return;
    try {
      this.videoContext().play();
    } catch (e) {
      console.warn('[story] play 失败', e);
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

  /** 播放进度 → 当前分段填充（timeupdate 一秒好几次，只在整百分比变化时 setData） */
  onVideoTime: function (e) {
    const d = (e && e.detail) || {};
    const dur = Number(d.duration) || 0;
    if (!dur) return;
    const pct = Math.max(0, Math.min(100, Math.round((Number(d.currentTime) || 0) / dur * 100)));
    if (pct === this.data.videoRatio) return;
    this.setData({ videoRatio: pct });
  },

  /** 播完 → 自动切下一条（短视频的节奏）；配置关掉 autoNext 就停在最后一句 */
  onVideoEnded: function () {
    if (!STORY_VIDEO.autoNext) return;
    this.onNext();
  },

  /**
   * 视频挂了（地址失效 / 格式不支持 / 被 CDN 拦）不能白屏，也不能一直转圈：
   * 就地退回这条故事的主图，用户仍然看得到画面和字幕。
   * 同时上报埋点 —— 一条视频坏掉如果没人知道，就等于这条故事从没上线过。
   */
  onVideoError: function (e) {
    console.warn('[story] 视频加载失败，回退商品主图', e && e.detail);
    track.track('story_video_fail', {
      farmerId: (this.data.current || {}).farmerId,
      errMsg: (e && e.detail && e.detail.errMsg) || '',
    }, 'home');
    this.setData({ videoOn: false, videoRatio: 100 });
  },

  onToggleMute: function () {
    this.setData({ videoMuted: !this.data.videoMuted });
  },

  /* ---------------- 交互 ---------------- */

  /** 跳过 / 下一条：到头回到第一条。故事流是循环的，不做「没有更多」的死胡同 */
  onNext: function () {
    const total = this.data.total;
    if (!total) return;
    const next = (this.data.index + 1) % total;
    const cur = this.data.stories[next];
    const videoOn = this.videoPlayable(cur);
    const self = this;
    // 先停上一条：不清的话它会继续在后台播，两条声音叠在一起
    this.stopVideo();
    this.setData({
      index: next,
      current: cur,
      showWho: false,
      videoOn: videoOn,
      videoRatio: videoOn ? 0 : 100,
    }, function () {
      if (videoOn) self.playVideo();
    });
    this.fadeWho();
    this.refreshCare();
    // 曝光卡没有 farmerId，埋点分开记，运营端才能区分「看了故事」和「看了广告位」
    if (cur.cardType === 'exposure') {
      track.track('story_skip', { exposureId: cur.exposureId, index: next }, 'home');
    } else {
      track.track('story_skip', { farmerId: cur.farmerId, index: next }, 'home');
    }
  },

  /** 上一条：与 onNext 对称，支持下滑 / 右滑 */
  onPrev: function () {
    const total = this.data.total;
    if (!total) return;
    const prev = (this.data.index - 1 + total) % total;
    const cur = this.data.stories[prev];
    const videoOn = this.videoPlayable(cur);
    const self = this;
    this.stopVideo();
    this.setData({
      index: prev,
      current: cur,
      showWho: false,
      videoOn: videoOn,
      videoRatio: videoOn ? 0 : 100,
    }, function () {
      if (videoOn) self.playVideo();
    });
    this.fadeWho();
    this.refreshCare();
  },

  /* ---------------- 手势 ---------------- */
  /*
   * 故事流是「一条一条刷」的，不能只靠右上角跳过：
   * 上滑/左滑 = 下一条，下滑/右滑 = 上一条。
   * 阈值 50px + 主轴判断，避免点按钮时的轻微抖动被当成翻页。
   */
  onTouchStart: function (e) {
    const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
    if (!t) return;
    this._touch = { x: t.clientX, y: t.clientY, time: Date.now() };
  },

  onTouchEnd: function (e) {
    const start = this._touch;
    this._touch = null;
    if (!start || !this.data.total) return;
    const t = (e.changedTouches && e.changedTouches[0]) || (e.touches && e.touches[0]);
    if (!t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    const adx = Math.abs(dx);
    const ady = Math.abs(dy);
    // 竖滑优先：故事是全屏竖向内容，纵向手势更容易误触
    if (ady >= 50 && ady > adx) {
      if (dy < 0) this.onNext();
      else this.onPrev();
      return;
    }
    if (adx >= 50 && adx > ady) {
      if (dx < 0) this.onNext();
      else this.onPrev();
    }
  },

  /** 曝光卡点击：先打点再跳转（打点失败不拦跳转，reportExposureClick 本身就是 silent） */
  onExposureTap: function () {
    const cur = this.data.current;
    if (!cur || cur.cardType !== 'exposure') return;
    track.track('exposure_click', { exposureId: cur.exposureId, linkType: cur.linkType }, 'home');
    api.reportExposureClick(cur.exposureId);
    if (cur.linkType === 'goods') {
      wx.navigateTo({ url: '/pages/goods-detail/index?goodsId=' + cur.linkValue });
    } else if (cur.linkType === 'form') {
      // form 卡的 linkValue 就是供货表单页路径（运营端可改），留空回落默认页
      wx.navigateTo({ url: cur.linkValue || '/pages/lead-form/lead-form' });
    }
    // linkType none：纯品牌曝光，只打点不跳转
  },

  /** 我来帮：去 TA 的店，用一份下单 / 支持表达关爱 */
  onHelp: function () {
    const cur = this.data.current;
    if (!cur) return;
    track.track('story_to_help', { farmerId: cur.farmerId }, 'home');
    wx.navigateTo({ url: '/pages/farmer-story/index?farmerId=' + cur.farmerId });
  },

  /** 分享爱：生成「一起做公益」海报，把这份爱分享给更多人 */
  onShare: function () {
    const cur = this.data.current;
    track.track('story_to_share', { farmerId: cur ? cur.farmerId : 0 }, 'home');
    wx.navigateTo({ url: '/pages/poster/index' });
  },

  /* ---------------- 关爱他一下（完整版） ---------------- */

  /** 换到一条新故事后拉关爱汇总；曝光卡无农户，直接置空 */
  refreshCare: function () {
    const self = this;
    const cur = this.data.current;
    if (!cur || cur.cardType === 'exposure' || !cur.farmerId) {
      this.setData({ 'care.loaded': false });
      return;
    }
    // 换人先清态，避免上一条的「已关爱」闪到下一条上
    this.setData({ 'care.loaded': false, 'care.caredToday': false, 'care.myTotal': 0, 'care.careTotal': 0 });
    api.getCareSummary(cur.farmerId).then(function (res) {
      // 用户可能在请求返回前已滑到下一条：只认当前这条的答案
      const now = self.data.current;
      if (!now || now.farmerId !== cur.farmerId) return;
      self.setData({
        'care.loaded': true,
        'care.careTotal': res.careTotal || 0,
        'care.myTotal': res.myTotal || 0,
        'care.caredToday': !!res.caredToday,
        'care.followed': !!res.followed,
      });
    }).catch(function () {
      // 拉不到就隐藏按钮，不打断看故事
      self.setData({ 'care.loaded': false });
    });
  },

  /** 关爱他一下：每日一次；首次关爱自动发爱心关爱证书；关爱即静默关注 */
  onCare: function () {
    const self = this;
    const cur = this.data.current;
    if (!cur || !cur.farmerId || this.data.care.animating) return;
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
        'care.animating': true,
      });
      // 爱心飘散约 0.9s，结束后撤掉动画节点
      if (self._careTimer) clearTimeout(self._careTimer);
      self._careTimer = setTimeout(function () {
        self.setData({ 'care.animating': false });
      }, 950);
      if (res.first && res.certNo) {
        wx.showToast({ title: '已生成爱心关爱证书，可在「我的证书」查看', icon: 'none', duration: 2400 });
      }
    }).catch(function () {
      // 失败静默：不打断看故事
    });
  },

  onRetry: function () {
    this.loadFeed();
  },
});

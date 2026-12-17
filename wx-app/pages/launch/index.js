/**
 * 乡善集 · 启动页
 * 用户点击进入小程序（冷启动）时：播放 0.9s“叮咚”音效，
 * 标题“乡善集”→ 圆形 logo → 副标题“一起做公益”自上而下依次淡入；
 * 点击「一起做公益」胶囊（或任意位置）进入故事流，自动播放第一位残疾人农户的故事，
 * 动画结束后也自动进入，点击可跳过。
 */

Page({
  data: {
    _chime: null,
    _leaving: false,
    stackTopPx: 76,
    tapeTopPx: 70,
    // 内容运营配置（运营端 A45 下发）；先用本地兜底，onLoad 拉到再覆盖
    content: {
      sloganLines: [{ k: 's0_小小善意', t: '小小善意' }, { k: 's1_也能长出大大的希望', t: '也能长出大大的希望' }],
      heroChars: [
        { k: 'c0_一', t: '一' }, { k: 'c1_起', t: '起' }, { k: 'c2_做', t: '做' },
        { k: 'c3_公', t: '公' }, { k: 'c4_益', t: '益' },
      ],
      heroTitle: '一起做公益',
      heroSide: '一个人的善意很小，一群人的善意能改一块田',
      notes: [
        { k: '看', t: '一个真实故事' },
        { k: '买', t: '一份农户好物' },
        { k: '享', t: '一次顺手转发' },
      ],
      goText: '推开集市门',
      footTip: '汇聚乡村善意 · 轻点屏幕即可进入',
      appSubtitle: '助残增收 · 产地直供 · 乡村振兴',
    },
    /**
     * 开屏活动位（设计稿 M52 / 运营端 A45）。
     *
     * 2026-12-04 补：运营端早就能配 splashCampaignUrl / splashCampaignEnabled，
     * 后端 /api/mp/content/config 也一直下发，但小程序**零处消费** ——
     * 典型的「后台能配、前台不生效」假开关。这里补上真正的落点：
     * enabled=1 且 url 非空时，启动页底部出现活动入口，点击跳到配置的页面。
     *
     * 默认 false：没配过就什么都不显示，不影响既有启动流程。
     */
    campaign: { show: false, url: '' },
  },

  onLoad() {
    const g = (getApp() && getApp().globalData) || {};
    const top = Math.max(Number(g.navTotalHeight || 64), Number(g.capsuleBottom || 64)) + 12;
    this.setData({ stackTopPx: top, tapeTopPx: top - 6 });
    this.loadContent();
    this.playChime();
    // 1105 会议：启动页停留 7 秒，7 秒内点击任意位置立即进入；7 秒到自动进首页
    // P2：定时器句柄挂 this，不进 data（避免触发无意义的 setData 序列化开销）
    this._timer = setTimeout(() => this.goHome(), 7000);
  },

  /**
   * 拉运营配置并转成渲染结构。
   * 失败 / 超时都用本地兜底，绝不让启动页因为配置接口挂掉而白屏——
   * 启动页是冷启动第一屏，宁可显示默认文案也不能空着。
   */
  loadContent() {
    const api = require('../../api/mp');
    api.getContentConfig().then((c) => {
      if (!c) return;
      // 「字|说明」拆成两段；没有竖线就把整段当说明，大字留空。
      // 用 i >= 0：运营误删左侧那个大字时 raw 变成「|说明」，
      // 若判 i > 0 就不拆分，结果是说明区显示前导竖线、大字区空白。
      const splitNote = function (raw, fallback) {
        const s = String(raw || '').trim() || fallback;
        const i = s.indexOf('|');
        if (i < 0) return { k: '', t: s };
        return { k: s.slice(0, i).trim().slice(0, 1), t: s.slice(i + 1).trim() };
      };
      const sloganTop = String(c.launchSloganTop || '').trim();
      const heroTitle = String(c.launchHeroTitle || '').trim();
      // \r?\n：运营从 Windows 粘过来的换行是 \r\n，只按 \n 拆会留下尾随 \r，
      // 在 wxss 里不可见但参与宽度计算，还会污染 wx:key
      const sloganLines = sloganTop
        ? sloganTop.split(/\r?\n+/).map(function (t) { return t.trim(); }).filter(Boolean)
        : [];
      // 逐字拆开的文本用「下标_字」做 wx:key：
      // 只用心写字时，「人人公益」这种重复字会撞 key。
      // Array.from 而不是 split('')：后者按 UTF-16 码元拆，
      // emoji（如 🌾）会被拆成两个半个代理项渲染成方块。
      const toKeyed = function (arr, prefix) {
        return arr.map(function (t, i) { return { k: prefix + i + '_' + t, t: t }; });
      };
      this.setData({
        content: {
          sloganLines: sloganLines.length
            ? toKeyed(sloganLines, 's')
            : this.data.content.sloganLines,
          heroChars: heroTitle
            ? toKeyed(Array.from(heroTitle), 'c')
            : this.data.content.heroChars,
          heroTitle: heroTitle || this.data.content.heroTitle,
          heroSide: String(c.launchHeroSide || '').trim() || this.data.content.heroSide,
          notes: [
            splitNote(c.launchNote1, '看|一个真实故事'),
            splitNote(c.launchNote2, '买|一份农户好物'),
            splitNote(c.launchNote3, '享|一次顺手转发'),
          ],
          goText: String(c.launchGoText || '').trim() || this.data.content.goText,
          footTip: String(c.launchFootTip || '').trim() || this.data.content.footTip,
          appSubtitle: String(c.appSubtitle || '').trim() || this.data.content.appSubtitle,
        },
        /* 开屏活动位：仅在「开关打开 + URL 非空」时显示（见 data.campaign 注释） */
        campaign: {
          show: Number(c.splashCampaignEnabled || 0) === 1 &&
            !!String(c.splashCampaignUrl || '').trim(),
          url: String(c.splashCampaignUrl || '').trim(),
        },
      });
    }).catch(() => { /* 用本地兜底 */ });
  },

  onUnload() {
    this.cleanup();
  },

  /** 播放“叮咚”启动音效，音量适中不突兀 */
  playChime() {
    try {
      const chime = wx.createInnerAudioContext();
      chime.src = '/assets/audio/launch-chime.wav';
      chime.volume = 0.6;
      chime.obeyMuteSwitch = true; // P2：跟随系统静音开关，静音时不打扰用户
      chime.play();
      this.data._chime = chime;
    } catch (e) {
      // 音效失败不阻断启动流程
    }
  },

  /** 点击任意位置跳过（含「一起做公益」胶囊）→ 进入故事流 */
  skip() {
    const track = require('../../utils/track');
    track.track('launch_to_story', {}, 'launch');
    this.goHome();
  },

  /**
   * 点击开屏活动入口（运营端 A45 配置）。
   *
   * 用 catchtap 阻断冒泡：活动卡片在启动页上，如果走 bindtap 会先触发页面 skip()
   * 直接进首页，用户根本点不到活动。这里必须阻止默认的「点哪都进首页」行为。
   *
   * 跳转能力边界：运营只能填**小程序内页面路径**（如 /pages/love-project-detail/index?projectId=1）。
   * 非 tabBar 页用 navigateTo，tabBar 页必须用 switchTab，否则会静默失败。
   */
  openCampaign() {
    const url = String(this.data.campaign.url || '').trim();
    if (!url) return;
    const track = require('../../utils/track');
    track.track('launch_campaign_click', { url: url }, 'launch');
    const TAB_BAR = ['/pages/home/index', '/pages/love/index', '/pages/mine/index'];
    const path = url.split('?')[0];
    const go = TAB_BAR.indexOf(path) > -1
      ? wx.switchTab({ url: path })
      : wx.navigateTo({ url: url, fail: () => { wx.switchTab({ url: '/pages/home/index' }); } });
    // 无论跳转成功与否都要清理定时器，避免 7 秒后又被 switchTab 抢走
    this.cleanup();
    return go;
  },

  goHome() {
    if (this.data._leaving) return;
    this.data._leaving = true;
    this.cleanup();
    // 首页即故事流：进入即自动播放第一位残疾人农户的故事
    wx.switchTab({
      url: '/pages/home/index',
    });
  },

  cleanup() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (this.data._chime) {
      try {
        this.data._chime.stop();
        this.data._chime.destroy();
      } catch (e) { /* ignore */ }
      this.data._chime = null;
    }
  },
});

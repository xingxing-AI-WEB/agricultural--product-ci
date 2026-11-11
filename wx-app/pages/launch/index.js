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
  },

  onLoad() {
    const g = (getApp() && getApp().globalData) || {};
    const top = Math.max(Number(g.navTotalHeight || 64), Number(g.capsuleBottom || 64)) + 12;
    this.setData({ stackTopPx: top, tapeTopPx: top - 6 });
    this.playChime();
    // 1105 会议：启动页停留 7 秒，7 秒内点击任意位置立即进入；7 秒到自动进首页
    // P2：定时器句柄挂 this，不进 data（避免触发无意义的 setData 序列化开销）
    this._timer = setTimeout(() => this.goHome(), 7000);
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

/**
 * 勋章墙（批次 G）
 *
 * 三组勋章（爱心用户 / 爱心推销员 / 残友创业者），每枚展示：
 * 点亮状态、点亮时间、全平台「仅 X% 拥有」稀缺度、达成条件。
 * 第一期点亮 3 枚（初遇暖阳 / 举手之劳 / 开门迎客），其余 11 枚展示为「即将上线」。
 * 农户本人打开时残友组按 farmerId 判定（farmer-center 与本页同源）。
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const track = require('../../utils/track');

Page({
  data: {
    loading: true,
    failed: false,
    groups: [],
    activeGroup: 'user',
    grantedCount: 0,
    totalCount: 0,
    litPercent: 0,
    isFarmer: false,
    savingCard: false,
  },

  /** 分享卡临时路径：首次生成后复用，重复保存不重画 */
  _cardPath: '',
  _drawing: false,

  onLoad: function (query) {
    const stored = wx.getStorageSync && wx.getStorageSync('xz_farmer_id');
    const farmerId = Number((query && query.farmerId) || stored || 0);
    this._farmerId = farmerId;
    this.setData({
      isFarmer: farmerId > 0,
      activeGroup: farmerId > 0 ? 'farmer' : 'user',
    });
    track.track('page_view', { pageName: 'medal_wall' }, 'medal');
  },

  /*
   * 从故事页分享后返回勋章墙时要能看到刚点亮的状态；
   * 只在 onLoad 加载会让用户以为分享没生效。
   */
  onShow: function () {
    this.load();
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  onPullDownRefresh: function () {
    this.load().then(function () { wx.stopPullDownRefresh(); });
  },

  load: function () {
    const self = this;
    const farmerId = Number(this._farmerId || (wx.getStorageSync && wx.getStorageSync('xz_farmer_id')) || 0);
    this.setData({ failed: false });
    return api
      .getMedalList({ farmerId: farmerId || 0 })
      .then(function (res) {
        const groups = ((res && res.groups) || []).map(function (g) {
          return Object.assign({}, g, {
            granted: g.medals.filter(function (m) { return m.granted; }).length,
            medals: g.medals.map(function (m) {
              return Object.assign({}, m, {
                locked: !m.granted && !m.active,
                lockText: m.granted ? '' : (m.active ? '未点亮' : '即将上线'),
                // 图标表里只有部分勋章有 -gold 版本，缺的用奖章兜底，避免点亮的勋章是空圆
                iconClass: 'ic-' + ({
                  calendar: 'award', share: 'award', users: 'award',
                  leaf: 'award', 'trending-up': 'award', gift: 'award',
                }[m.icon] || m.icon) + (m.granted ? '-gold' : '-ink3'),
              });
            }),
          });
        });
        const first = groups.filter(function (g) { return g.medals.length; })[0] || { group: 'user' };
        const grantedCount = Number((res && res.grantedCount) || 0);
        const totalCount = Number((res && res.totalCount) || 0);
        self.setData({
          loading: false,
          failed: false,
          groups: groups,
          activeGroup: self.data.activeGroup || first.group,
          grantedCount: grantedCount,
          totalCount: totalCount,
          litPercent: totalCount > 0 ? Math.round((grantedCount / totalCount) * 100) : 0,
        });
        return res;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  onGroupTap: function (e) {
    const g = e.currentTarget.dataset.group;
    if (g && g !== this.data.activeGroup) {
      track.track('medal_group_switch', { group: g }, 'medal');
      this.setData({ activeGroup: g });
    }
  },

  onMedalTap: function (e) {
    const m = e.currentTarget.dataset.medal;
    if (!m) return;
    track.track('medal_tap', { code: m.code, granted: m.granted }, 'medal');
    wx.showModal({
      // P2：去掉 emoji 前缀，纯文字标题（modal 不支持图标类，点亮状态在内容里说明）
      title: m.name,
      content: m.granted
        ? (m.desc + '\n\n点亮于 ' + m.grantedAt + (m.percentText ? '（' + m.percentText + '）' : ''))
        : ('点亮条件：' + m.condition + '\n\n' + m.desc),
      showCancel: false,
      confirmText: '知道了',
      confirmColor: '#2F5C46',
    });
  },

  onRetry: function () {
    this.setData({ loading: true });
    this.load();
  },

  /* ---------------- 勋章分享卡（二期）：canvas 纯矢量绘制，无图片依赖 ---------------- */

  /** 打开保存：生成（或复用）卡片图 → 存相册 */
  onShareCard: function () {
    const self = this;
    if (this.data.savingCard) return;
    track.track('medal_card_save', { granted: this.data.grantedCount }, 'medal');
    this.setData({ savingCard: true });
    this.ensureCard()
      .then(function (path) {
        return new Promise(function (resolve, reject) {
          wx.saveImageToPhotosAlbum({
            filePath: path,
            success: resolve,
            fail: reject,
          });
        });
      })
      .then(function () {
        wx.showToast({ title: '已保存到相册', icon: 'success' });
      })
      .catch(function (err) {
        const msg = String((err && err.errMsg) || '');
        if (msg.indexOf('auth deny') > -1 || msg.indexOf('authorize') > -1) {
          wx.showModal({
            title: '需要相册权限',
            content: '请在设置中允许保存图片到相册',
            confirmText: '去设置',
            confirmColor: '#2F5C46',
            success: function (r) { if (r.confirm) wx.openSetting(); },
          });
          return;
        }
        wx.showToast({ title: '保存失败，请重试', icon: 'none' });
      })
      .then(function () {
        self.setData({ savingCard: false });
      });
  },

  /** 拿到卡片临时路径（首次绘制，之后复用；连点防重入） */
  ensureCard: function () {
    const self = this;
    if (this._cardPath) return Promise.resolve(this._cardPath);
    if (this._drawing) {
      return new Promise(function (resolve, reject) {
        let n = 0;
        const timer = setInterval(function () {
          n += 1;
          if (self._cardPath) {
            clearInterval(timer);
            resolve(self._cardPath);
          } else if (n > 100) {
            clearInterval(timer);
            reject(new Error('勋章卡生成超时'));
          }
        }, 100);
      });
    }
    this._drawing = true;
    return this.drawOnCanvas()
      .then(function (canvas) {
        return new Promise(function (resolve, reject) {
          wx.canvasToTempFilePath({
            canvas: canvas,
            fileType: 'png',
            success: function (r) {
              self._cardPath = r.tempFilePath;
              resolve(r.tempFilePath);
            },
            fail: reject,
          });
        });
      })
      .then(function (path) {
        self._drawing = false;
        return path;
      })
      .catch(function (err) {
        self._drawing = false;
        throw err;
      });
  },

  drawOnCanvas: function () {
    const self = this;
    return new Promise(function (resolve, reject) {
      wx.createSelectorQuery()
        .in(self)
        .select('#medal-card')
        .fields({ node: true, size: false })
        .exec(function (res) {
          const canvas = res && res[0] && res[0].node;
          if (!canvas) return reject(new Error('画布未就绪'));
          resolve(canvas);
        });
    }).then(function (canvas) {
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const dpr = Math.min(2, Number(info.pixelRatio) || 2);
      canvas.width = 750 * dpr;
      canvas.height = 1000 * dpr;
      const ctx = canvas.getContext('2d');
      ctx.scale(dpr, dpr);
      self.paintCard(ctx);
      return canvas;
    });
  },

  /** 绘制：绿色品牌调，只画文字与形状（不拉网络图，生成必成功） */
  paintCard: function (ctx) {
    const d = this.data;
    const W = 750;
    const H = 1000;
    const PAD = 60;
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#234535');
    g.addColorStop(1, '#22332B');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // 标题与点亮进度
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#D8C893';
    ctx.font = '30px sans-serif';
    ctx.fillText('乡善集 · 爱心勋章', W / 2, 96);
    ctx.fillStyle = '#FFFDF6';
    ctx.font = 'bold 96px serif';
    ctx.fillText(d.grantedCount + ' / ' + d.totalCount, W / 2, 160);
    ctx.fillStyle = '#BFCFC2';
    ctx.font = '26px sans-serif';
    ctx.fillText('枚勋章已被点亮', W / 2, 286);

    // 用户名
    const user = auth.getUser() || {};
    ctx.fillStyle = '#E8F0E9';
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText(String(user.nickname || '爱心伙伴').slice(0, 12), W / 2, 344);

    // 已点亮勋章（最多 5 行，金色圆徽 + 名称 + 稀缺度）
    const mine = [];
    d.groups.forEach(function (grp) {
      (grp.medals || []).forEach(function (m) {
        if (m.granted) mine.push(m);
      });
    });
    const rows = mine.slice(0, 5);
    const rowY0 = 430;
    const rowH = 74;
    rows.forEach(function (m, i) {
      const y = rowY0 + i * rowH;
      // 金色圆徽
      ctx.beginPath();
      ctx.arc(PAD + 26, y + 26, 22, 0, Math.PI * 2);
      ctx.fillStyle = '#D8C893';
      ctx.fill();
      ctx.fillStyle = '#22332B';
      ctx.font = 'bold 22px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(m.name.slice(0, 1), PAD + 26, y + 27);
      // 名称与稀缺度
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#FFFDF6';
      ctx.font = 'bold 28px sans-serif';
      ctx.fillText(m.name, PAD + 70, y + 2);
      ctx.fillStyle = '#9DB3A2';
      ctx.font = '22px sans-serif';
      ctx.fillText(m.percentText || '全平台限量荣誉', PAD + 70, y + 38);
    });
    if (!rows.length) {
      ctx.fillStyle = '#9DB3A2';
      ctx.font = '26px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('完成第一笔助残订单，点亮「初遇暖阳」', W / 2, rowY0 + 40);
      ctx.textAlign = 'left';
    }
    if (mine.length > 5) {
      ctx.fillStyle = '#9DB3A2';
      ctx.font = '22px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('… 还有 ' + (mine.length - 5) + ' 枚', W / 2, rowY0 + 5 * rowH + 10);
      ctx.textAlign = 'left';
    }

    // 底部：行动引导（不画码：平台没配码时不画扫不出的方框）
    ctx.textAlign = 'center';
    ctx.fillStyle = '#FFFDF6';
    ctx.font = 'bold 30px sans-serif';
    ctx.fillText('微信搜索「乡善集」', W / 2, H - 150);
    ctx.fillStyle = '#BFCFC2';
    ctx.font = '24px sans-serif';
    ctx.fillText('每一单都帮到一个具体的人', W / 2, H - 104);
    ctx.textAlign = 'left';
  },

  /** 分享勋章墙（点亮的勋章即荣誉；卡片图生成过就带上它） */
  onShareAppMessage: function () {
    track.track('medal_share', { granted: this.data.grantedCount }, 'medal');
    return {
      title: '我在乡善集点亮了 ' + this.data.grantedCount + ' 枚爱心勋章，一起来做公益',
      path: '/pages/home/index',
      imageUrl: this._cardPath || '',
    };
  },
});

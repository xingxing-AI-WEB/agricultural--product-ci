/**
 * 我的捐赠证书（2026-11-02 改版：只保留捐赠证书，样式对齐抖音公益）
 *
 * 卡片结构（屏幕与导出共用同一套坐标/文案）：
 *   照片（受捐农户故事图/商品图）→ 蒙层 → 「Hi 昵称」+ 你是第 N 位爱心伙伴…
 *   → 落款带（乡善集 logo + 品牌/口号 + 编号/颁发日期）
 *
 * 两个取舍，与 poster 页保持一致：
 *   ① 屏幕上用 WXML 排版、导出时用 canvas 重画：WXML 受 dpr 影响小、排版可控，
 *      canvas 只负责「生成一张能存进相册的图」，两份代码共用同一组常量。
 *   ② 号码只印编号、不画小程序码：没有 AppSecret 时画出来的码扫不出东西，
 *      用户只会以为是自己的网络问题 —— 发证页面不制造这种误解。
 *
 * 文案全部由服务端下发（cert.copy），前端不自行拼接，避免两端口径漂移。
 */

const api = require('../../api/mp');
const track = require('../../utils/track');

const PAGE_SIZE = 10;

/** 导出尺寸（px）：750 宽 = 2 倍图，发朋友圈不糊 */
const W = 750;
const H = 1240;
const DPR_CAP = 2;

/** 卡片几何（与 WXSS 里的 rpx 数值一一对应：750rpx = 屏宽） */
const CARD = { x: 40, y: 40, w: 670, h: 1160, r: 36 };
const PHOTO_H = 900;
const FOOT_H = 260;
const PAD = 40;

const C = {
  bg1: '#F7F0E2',
  bg2: '#E6D6BA',
  card: '#FFFDF8',
  band1: '#F1D9AC',
  band2: '#E2B44E',
  bandInk: '#4A3B22',
  white: '#FFFDF6',
  ink: '#3B3226',
};

Page({
  data: {
    loading: true,
    failed: false,
    list: [],
    total: 0,
    pageNum: 1,
    hasMore: false,
    listLoading: false,
    savingId: 0,

    // 证书发放/查看动效（1105 反馈 item 6）：点卡片当场展开这张证书
    revealShow: false,
    revealCert: null,

    // P2：图片加载失败记录，key 为「下标.字段」（photo/ava/logo），挂掉换浅灰占位
    imgFail: {},
  },

  /** 每张证书导出后的临时文件，重复点保存不再重画 */
  _imgs: {},
  _drawing: false,

  onLoad: function () {
    track.track('page_view', { pageName: 'cert_list' }, 'cert');
    this.load(true);
  },

  onUnload: function () {
    track.flushOnUnload();
    this._imgs = {};
  },

  onPullDownRefresh: function () {
    this.load(true).then(function () {
      wx.stopPullDownRefresh();
    });
  },

  onReachBottom: function () {
    if (!this.data.hasMore || this.data.listLoading) return;
    this.load(false);
  },

  /** 点开证书：把列表里这一份原样交给动效组件（字段同一套，不再拼一遍） */
  onCardTap: function (e) {
    const cert = e.currentTarget.dataset.cert;
    if (!cert) return;
    track.track('cert_reveal', { certNo: cert.certNo }, 'cert');
    this.setData({ revealCert: cert, revealShow: true });
  },

  onRevealClose: function () {
    this.setData({ revealShow: false });
  },

  /** P2：证书上的图挂掉时换浅灰占位（按 下标+字段 精确记录，不整卡重渲染） */
  onImgError: function (e) {
    const d = e.currentTarget.dataset;
    const patch = {};
    patch['imgFail[' + d.idx + '].' + d.field] = true;
    this.setData(patch);
  },

  load: function (reset) {
    const self = this;
    if (this.data.listLoading) return Promise.resolve();
    const pageNum = reset ? 1 : this.data.pageNum + 1;
    this.setData({ listLoading: true, failed: false });

    return api
      .getMyCerts({ pageNum: pageNum, pageSize: PAGE_SIZE })
      .then(function (res) {
        const rows = ((res && res.list) || []).map(function (x) {
          const name = String(x.holderName || '').trim();
          return Object.assign({}, x, {
            initial: name ? name.slice(0, 1) : '爱',
            revoked: Number(x.status) !== 1,
          });
        });
        self.setData({
          loading: false,
          failed: false,
          listLoading: false,
          list: reset ? rows : self.data.list.concat(rows),
          total: Number((res && res.total) || 0),
          pageNum: pageNum,
          hasMore: !!(res && res.hasMore),
        });
        return res;
      })
      .catch(function () {
        self.setData({ loading: false, listLoading: false, failed: true });
        return null;
      });
  },

  onRetry: function () {
    this.setData({ loading: true });
    this.load(true);
  },

  /* ---------------- 保存到相册 ---------------- */

  onSave: function (e) {
    const self = this;
    const id = Number(e.currentTarget.dataset.id || 0);
    const cert = (this.data.list || []).filter(function (x) { return Number(x.id) === id; })[0];
    if (!cert || this.data.savingId) return;

    this.setData({ savingId: id });
    track.track('cert_save', { certNo: cert.certNo }, 'cert');

    this.ensureImage(cert)
      .then(function (path) {
        return new Promise(function (resolve, reject) {
          wx.saveImageToPhotosAlbum({ filePath: path, success: resolve, fail: reject });
        });
      })
      .then(function () {
        wx.showToast({ title: '已保存到相册', icon: 'success' });
      })
      .catch(function (err) {
        const msg = String((err && err.errMsg) || (err && err.message) || '');
        // P2：连点两张时上一张还在生成，这不是失败，别用「保存失败」误导用户
        if (msg.indexOf('正在生成上一张') > -1) {
          wx.showToast({ title: '上一张还在生成，稍等一下', icon: 'none' });
          return;
        }
        // 用户拒过相册权限后 SDK 不再弹窗，只能引导去设置页打开
        if (msg.indexOf('auth deny') > -1 || msg.indexOf('authorize') > -1) {
          wx.showModal({
            title: '需要相册权限',
            content: '保存证书需要访问相册，请在设置里打开「保存到相册」',
            confirmText: '去设置',
            success: function (r) {
              if (r.confirm) wx.openSetting();
            },
          });
          return;
        }
        wx.showToast({ title: '保存失败，请重试', icon: 'none' });
      })
      .then(function () {
        self.setData({ savingId: 0 });
      });
  },

  /** 拿到证书图片临时路径（首次绘制，之后复用） */
  ensureImage: function (cert) {
    const self = this;
    if (this._imgs[cert.id]) return Promise.resolve(this._imgs[cert.id]);
    if (this._drawing) return Promise.reject(new Error('正在生成上一张'));
    this._drawing = true;

    return this.drawOnCanvas(cert)
      .then(function (canvas) {
        return new Promise(function (resolve, reject) {
          wx.canvasToTempFilePath({
            canvas: canvas,
            fileType: 'png',
            quality: 1,
            success: function (r) {
              self._imgs[cert.id] = r.tempFilePath;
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

  /* ---------------- canvas 绘制 ---------------- */

  drawOnCanvas: function (cert) {
    const self = this;
    return new Promise(function (resolve, reject) {
      wx.createSelectorQuery()
        .in(self)
        .select('#certCanvas')
        .fields({ node: true, size: false })
        .exec(function (res) {
          const canvas = res && res[0] && res[0].node;
          if (!canvas) return reject(new Error('画布未就绪'));
          resolve(canvas);
        });
    }).then(function (canvas) {
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const dpr = Math.min(DPR_CAP, Number(info.pixelRatio) || 2);
      canvas.width = W * dpr;
      canvas.height = H * dpr;
      const ctx = canvas.getContext('2d');
      ctx.scale(dpr, dpr);
      return self.paint(ctx, canvas, cert).then(function () {
        return canvas;
      });
    });
  },

  paint: function (ctx, canvas, cert) {
    const self = this;

    // 底：暖米色渐变
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, C.bg1);
    bg.addColorStop(1, C.bg2);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const logo = (cert.brand && cert.brand.logo) || '';

    // 三张图全部就绪后再落笔：头像/落款晚到会被 canvasToTempFilePath 截在导出之后
    return Promise.all([
      self.loadImage(canvas, cert.photo),
      self.loadImage(canvas, cert.avatar),
      self.loadImage(canvas, logo),
    ]).then(function (imgs) {
      const photo = imgs[0];
      const avatar = imgs[1];
      const logoImg = imgs[2];

      ctx.save();
      self.roundRect(ctx, CARD.x, CARD.y, CARD.w, CARD.h, CARD.r);
      ctx.clip();

      ctx.fillStyle = C.card;
      ctx.fillRect(CARD.x, CARD.y, CARD.w, CARD.h);

      // 照片（cover 裁剪，宁裁边不压扁）
      if (photo) {
        const scale = Math.max(CARD.w / photo.width, PHOTO_H / photo.height);
        const dw = photo.width * scale;
        const dh = photo.height * scale;
        ctx.drawImage(photo, CARD.x + (CARD.w - dw) / 2, CARD.y + (PHOTO_H - dh) / 2, dw, dh);
      } else {
        ctx.fillStyle = '#D9CFBC';
        ctx.fillRect(CARD.x, CARD.y, CARD.w, PHOTO_H);
      }

      // 照片下部蒙层：保证白字可读
      const shadeTop = CARD.y + PHOTO_H - 420;
      const shade = ctx.createLinearGradient(0, shadeTop, 0, CARD.y + PHOTO_H);
      shade.addColorStop(0, 'rgba(20, 16, 10, 0)');
      shade.addColorStop(0.55, 'rgba(20, 16, 10, 0.45)');
      shade.addColorStop(1, 'rgba(20, 16, 10, 0.82)');
      ctx.fillStyle = shade;
      ctx.fillRect(CARD.x, shadeTop, CARD.w, CARD.y + PHOTO_H - shadeTop);

      // 已作废：叠一层灰 + 右上角标
      if (Number(cert.status) !== 1) {
        ctx.fillStyle = 'rgba(247, 244, 237, 0.55)';
        ctx.fillRect(CARD.x, CARD.y, CARD.w, PHOTO_H);
        ctx.fillStyle = 'rgba(58, 54, 46, 0.72)';
        self.roundRect(ctx, CARD.x + CARD.w - 150, CARD.y + 34, 110, 46, 23);
        ctx.fill();
        ctx.fillStyle = '#FFFDF6';
        ctx.font = '22px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('已作废', CARD.x + CARD.w - 95, CARD.y + 58);
      }

      // 头像 + 「Hi 昵称」
      const avaR = 32;
      const avaX = CARD.x + PAD + avaR;
      const avaY = CARD.y + PHOTO_H - 300;
      if (avatar) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(avaX, avaY, avaR, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        const s = Math.max((avaR * 2) / avatar.width, (avaR * 2) / avatar.height);
        ctx.drawImage(avatar, avaX - (avatar.width * s) / 2, avaY - (avatar.height * s) / 2,
          avatar.width * s, avatar.height * s);
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(avaX, avaY, avaR, 0, Math.PI * 2);
        ctx.closePath();
        ctx.fillStyle = 'rgba(255,255,255,0.3)';
        ctx.fill();
        ctx.fillStyle = '#FFFDF6';
        ctx.font = 'bold 28px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(cert.initial || '爱'), avaX, avaY + 1);
      }
      self.paintText(ctx, cert, avaX + avaR + 16, avaY);

      // 落款带（金色渐变）：logo + 品牌/口号 + 编号/日期
      const bandY = CARD.y + CARD.h - FOOT_H;
      const band = ctx.createLinearGradient(CARD.x, bandY, CARD.x + CARD.w, CARD.y + CARD.h);
      band.addColorStop(0, C.band1);
      band.addColorStop(1, C.band2);
      ctx.fillStyle = band;
      ctx.fillRect(CARD.x, bandY, CARD.w, FOOT_H);

      const logoSize = 56;
      const logoY = bandY + 62;
      if (logoImg) ctx.drawImage(logoImg, CARD.x + PAD + 4, logoY, logoSize, logoSize);
      const textX = CARD.x + PAD + (logoImg ? logoSize + 16 : 4);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = C.bandInk;
      ctx.font = 'bold 34px sans-serif';
      ctx.fillText((cert.brand && cert.brand.name) || '乡善集', textX, logoY + 2);
      ctx.fillStyle = 'rgba(74, 59, 34, 0.78)';
      ctx.font = '20px sans-serif';
      // 兜底文案必须与服务端 certificate.js 的 CERT_BRAND.slogan 一致：
      // 否则接口没下发 brand 时，导出图片与页面显示会出现两种落款（增收 / 公益）。
      ctx.fillText((cert.brand && cert.brand.slogan) || '助残公益 · 乡村振兴', textX, logoY + 42);

      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(74, 59, 34, 0.9)';
      ctx.font = '20px Menlo, Consolas, monospace';
      ctx.fillText(cert.certNo || '', CARD.x + CARD.w - PAD, bandY + 76);
      ctx.fillStyle = 'rgba(74, 59, 34, 0.7)';
      ctx.font = '20px sans-serif';
      ctx.fillText('颁发日期 ' + (cert.issueDate || ''), CARD.x + CARD.w - PAD, bandY + 112);

      ctx.restore();
      return null;
    });
  },

  /** 照片上的 Hi + 第 N 位文案 */
  paintText: function (ctx, cert, x, y) {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#FFFDF6';
    ctx.font = 'bold 30px sans-serif';
    ctx.fillText('Hi ' + (cert.holderName || '爱心伙伴'), x, y);

    ctx.textBaseline = 'top';
    ctx.font = '27px sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.94)';
    this.wrapText(ctx, cert.copy || '感谢你与乡善集携手，为助残公益捐出一份爱心', x, y + 36, CARD.w - PAD * 2 - 40, 42, 3);
  },

  /** 圆角矩形路径（canvas 2d 没有原生 roundRect 的兼容写法） */
  roundRect: function (ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.arcTo(x + w, y, x + w, y + rr, rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
    ctx.lineTo(x + rr, y + h);
    ctx.arcTo(x, y + h, x, y + h - rr, rr);
    ctx.lineTo(x, y + rr);
    ctx.arcTo(x, y, x + rr, y, rr);
    ctx.closePath();
  },

  /** 按行折字（最多 maxLines 行，超出补省略号） */
  wrapText: function (ctx, text, x, y, maxWidth, lineHeight, maxLines) {
    const chars = String(text || '').split('');
    let line = '';
    let ly = y;
    let used = 0;
    for (let i = 0; i < chars.length; i++) {
      const test = line + chars[i];
      if (ctx.measureText(test).width > maxWidth && line) {
        ctx.fillText(line, x, ly);
        used += 1;
        if (used >= maxLines) {
          ctx.fillText('…', x + ctx.measureText(line).width, ly);
          return ly + lineHeight;
        }
        ly += lineHeight;
        line = chars[i];
      } else {
        line = test;
      }
    }
    if (line) {
      ctx.fillText(line, x, ly);
      ly += lineHeight;
    }
    return ly;
  },

  /** 取图：本地包内图与网络图都先转成 canvas 能读的路径 */
  loadImage: function (canvas, src) {
    return new Promise(function (resolve) {
      if (!src) return resolve(null);
      const draw = function (path) {
        const img = canvas.createImage();
        img.onload = function () { resolve(img); };
        img.onerror = function () { resolve(null); };
        img.src = path;
      };
      wx.getImageInfo({
        src: src,
        success: function (r) { draw(r.path); },
        fail: function () { draw(src); },
      });
    });
  },
});

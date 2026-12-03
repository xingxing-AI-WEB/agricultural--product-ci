/**
 * 生成海报（原型 v2 第三屏）
 *
 * 一张图 = 一张农户的图 + 一句她自己的话 + 一个能找到她的码。
 * 卖货人把它发到群里，朋友扫进来 → 推荐关系建立 → 成交才算数。
 *
 * 两个关键取舍：
 *   ① 屏幕上用 WXML 排版，导出时用 canvas 重画一遍。
 *      直接把 canvas 摆在页面上，会受机型 dpr 影响出现模糊/错位；WXML 排版可控，
 *      canvas 只负责「生成一张图」，两份代码共用同一套文案与坐标常量。
 *   ② 码没有就**不画码**：平台没配 AppSecret 时，改画推荐码 + 「微信搜索」。
 *      画一个扫不出东西的方框，用户只会以为是自己的网络问题。
 *
 * 海报上不出现「佣金 / 返利 / 代理」—— 这张图是要发到朋友圈的，
 * 措辞一旦像招代理，转发的人自己就会先删掉。
 */

const api = require('../../api/mp');
const track = require('../../utils/track');

/** 海报逻辑尺寸（px）。导出 2 倍图，发到群里不糊 */
const W = 750;
const H = 1180;
const PAD = 60;
const DPR_CAP = 2;

/**
 * 故事摘要最多 3 行（40rpx 字号、630rpx 宽，实测约 13–14 字/行，
 * 40 字就会在第三行被硬切）。提前按 38 字截断并补省略号，
 * 保证省略号本身落在第 3 行内。
 */
const QUOTE_MAX = 38;
function clipQuote(text) {
  const s = String(text || '').trim();
  return s.length > QUOTE_MAX ? s.slice(0, QUOTE_MAX - 1) + '…' : s;
}

const C = {
  bgFrom: '#EFE8D8',
  bgTo: '#CFC3AA',
  ink: '#3B352B',
  ink2: '#5C5449',
  ink3: '#7A6C58',
  brand: '#2F5C46',
  white: '#FFFDF6',
};

Page({
  data: {
    loading: true,
    failed: false,
    saving: false,

    goodsId: 0,
    mainImage: '',
    name: '',
    quote: '',
    sign: '',
    region: '',

    // 码：有码画码，没码画推荐码
    hasCode: false,
    codeSrc: '',
    codeBase64: '',
    inviteCode: '',
    codeTip: '',
    tip: '',
  },

  /** canvas 只画一次，导出后缓存临时路径，重复点保存不再重画 */
  _tempPath: '',
  _drawing: false,

  onLoad: function (query) {
    const goodsId = Number((query && query.goodsId) || 0);
    this.setData({ goodsId: goodsId });
    track.track('page_view', { pageName: 'poster', goodsId: goodsId }, 'poster');
    this.loadAll(goodsId);
  },

  onUnload: function () {
    track.flushOnUnload();
    this._tempPath = '';
  },

  loadAll: function (goodsId) {
    const self = this;
    this.setData({ failed: false });

    return Promise.all([
      api.getGoodsDetail({ goodsId: goodsId }),
      api.getPosterCode({ page: 'pages/goods-detail/index' }),
    ])
      .then(function (res) {
        const g = res[0] || {};
        const code = res[1] || {};
        const farmer = g.farmer || {};

        // 一句话优先用农户自己说的话（故事开头），没有才退回商品名
        const quote = clipQuote(String(farmer.storyBrief || '').trim() || (g.name || ''));
        const inviteCode = code.scene || '';

        self.setData({
          loading: false,
          failed: false,
          mainImage: (g.images && g.images[0]) || g.mainImage || '',
          name: g.name || '',
          quote: quote,
          sign: (farmer.name || '助残农户') + ' · 助残农户',
          region: farmer.region || '',
          hasCode: !!code.configured,
          codeBase64: code.imageBase64 || '',
          inviteCode: inviteCode,
          // 上一行已经是「微信搜索小程序」，这里不能再重复动词，只给要搜的名字；
          // 口径与 canvas 那版（drawPoster 里的第二行）保持一致
          codeTip: '「乡善集」\n填推荐码 ' + inviteCode + ' 找到我',
          tip: code.tip || '',
        });

        // 有码就先落成本地文件，canvas 画图时才能被 createImage 读到
        if (code.configured && code.imageBase64) {
          return self.writeCodeFile(code.imageBase64, inviteCode);
        }
        return null;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  /** base64 → 本地临时文件（canvas 只能画本地路径或已下载的图） */
  writeCodeFile: function (base64, inviteCode) {
    const self = this;
    return new Promise(function (resolve) {
      try {
        const fs = wx.getFileSystemManager();
        const file = wx.env.USER_DATA_PATH + '/poster-code-' + (inviteCode || 'code') + '.png';
        fs.writeFileSync(file, base64, 'base64');
        self.setData({ codeSrc: file });
        resolve(file);
      } catch (e) {
        // 写不了文件就当没码：宁可少一个码，也不要画一个空框
        self.setData({ hasCode: false, codeSrc: '' });
        resolve(null);
      }
    });
  },

  onRetry: function () {
    this.setData({ loading: true });
    this.loadAll(this.data.goodsId);
  },

  /* ---------------- 导出 ---------------- */

  onSave: function () {
    const self = this;
    if (this.data.saving) return Promise.resolve();
    this.setData({ saving: true });
    track.track('poster_save', { goodsId: this.data.goodsId }, 'poster');

    return this.ensurePoster()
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
        // 用户拒过相册权限后 SDK 不再弹窗，只能引导去设置页打开
        if (msg.indexOf('auth deny') > -1 || msg.indexOf('authorize') > -1) {
          wx.showModal({
            title: '需要相册权限',
            content: '保存海报需要访问相册，请在设置里打开「保存到相册」',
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
        self.setData({ saving: false });
      });
  },

  /** 拿到海报临时文件路径（首次绘制，之后复用） */
  ensurePoster: function () {
    const self = this;
    if (this._tempPath) return Promise.resolve(this._tempPath);
    if (this._drawing) {
      // 连点两下「保存」时不要同时画两张图
      return new Promise(function (resolve, reject) {
        let n = 0;
        const timer = setInterval(function () {
          n += 1;
          if (self._tempPath) {
            clearInterval(timer);
            resolve(self._tempPath);
          } else if (n > 100) {
            clearInterval(timer);
            reject(new Error('海报生成超时'));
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
              self._tempPath = r.tempFilePath;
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

  drawOnCanvas: function () {
    const self = this;

    return new Promise(function (resolve, reject) {
      wx.createSelectorQuery()
        .in(self)
        .select('#poster')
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

      return self.paint(ctx, canvas).then(function () {
        return canvas;
      });
    });
  },

  /** 真正的绘制：坐标与屏幕上那张卡一一对应 */
  paint: function (ctx, canvas) {
    const self = this;
    const d = this.data;

    // 底：暖色渐变，跟商品图里那种晒场、土墙的调子接近
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, C.bgFrom);
    g.addColorStop(1, C.bgTo);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    const imgX = PAD;
    const imgY = 70;
    const imgW = W - PAD * 2;
    const imgH = 460;

    return self
      .loadImage(canvas, d.mainImage)
      .then(function (img) {
        if (img) {
          self.roundRect(ctx, imgX, imgY, imgW, imgH, 24);
          ctx.save();
          ctx.clip();
          // cover 裁剪：宁愿切掉两边，也不要把人像压扁
          const scale = Math.max(imgW / img.width, imgH / img.height);
          const dw = img.width * scale;
          const dh = img.height * scale;
          ctx.drawImage(img, imgX + (imgW - dw) / 2, imgY + (imgH - dh) / 2, dw, dh);
          ctx.restore();
        } else {
          self.roundRect(ctx, imgX, imgY, imgW, imgH, 24);
          ctx.fillStyle = '#DCD3BE';
          ctx.fill();
        }
        return self.loadImage(canvas, d.hasCode ? d.codeSrc : '');
      })
      .then(function (codeImg) {
        // 一句话（右侧留出印章位置，与屏幕卡片 padding-right: 92rpx 对齐）
        let y = imgY + imgH + 66;
        ctx.fillStyle = C.ink;
        ctx.font = 'bold 40px serif';
        ctx.textBaseline = 'top';
        y = self.wrapText(ctx, d.quote, PAD, y, W - PAD * 2 - 92, 58, 3);

        // 红色印章（设计稿 M03）：压在引言右上角，竖排两行字
        (function drawSeal() {
          const sealW = 62;
          const sealH = 108;
          const sealX = W - PAD - sealW;
          const sealY = imgY + imgH + 58;
          ctx.save();
          ctx.strokeStyle = 'rgba(196, 75, 59, 0.65)';
          ctx.lineWidth = 2;
          self.roundRect(ctx, sealX, sealY, sealW, sealH, 6);
          ctx.stroke();
          ctx.fillStyle = '#C44B3B';
          ctx.font = '20px serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          '乡善集'.split('').forEach(function (ch, idx) {
            ctx.fillText(ch, sealX + sealW / 2, sealY + 12 + idx * 22);
          });
          ctx.restore();
        })();

        // 署名靠右（设计稿 M03 的「—— 李大姐 · 云南曲靖」）
        y += 18;
        ctx.fillStyle = C.ink2;
        ctx.font = '26px sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText('—— ' + d.sign, W - PAD, y);
        ctx.textAlign = 'left';
        if (d.region) {
          y += 38;
          ctx.fillStyle = C.ink3;
          ctx.font = '22px sans-serif';
          ctx.fillText(d.region, PAD, y);
        }

        // 码位：有码画码，没码画推荐码
        const boxY = H - 320;
        const boxSize = 200;
        self.roundRect(ctx, PAD, boxY, boxSize, boxSize, 20);
        ctx.fillStyle = C.white;
        ctx.fill();

        if (codeImg) {
          ctx.drawImage(codeImg, PAD + 16, boxY + 16, boxSize - 32, boxSize - 32);
        } else {
          ctx.fillStyle = C.brand;
          ctx.font = 'bold 44px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(d.inviteCode || '----', PAD + boxSize / 2, boxY + boxSize / 2 - 8);
          ctx.fillStyle = C.ink3;
          ctx.font = '20px sans-serif';
          ctx.fillText('推荐码', PAD + boxSize / 2, boxY + boxSize / 2 + 36);
          ctx.textAlign = 'left';
        }

        // 码右边的两行说明
        const tx = PAD + boxSize + 28;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = C.ink;
        ctx.font = 'bold 26px sans-serif';
        ctx.fillText(codeImg ? '长按识别小程序码' : '微信搜索小程序', tx, boxY + 44);
        ctx.fillStyle = C.ink2;
        ctx.font = '22px sans-serif';
        self.wrapText(
          ctx,
          codeImg ? '扫码看TA的故事，也能直接下单' : '「乡善集」 填推荐码 ' + (d.inviteCode || '') + ' 找到我',
          tx,
          boxY + 88,
          W - tx - PAD,
          36,
          2
        );

        // 页脚
        ctx.fillStyle = C.ink3;
        ctx.font = '22px sans-serif';
        ctx.fillText('乡善集 · 每一单都帮到一个具体的人', PAD, H - 70);
        return null;
      });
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

  /**
   * 按行折字
   * @returns {number} 折完之后下一行的 y
   */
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
          // 截断时补省略号，别让最后一个字看起来像打错了
          ctx.fillText('…', x + ctx.measureText(line).width, ly - 0);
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

  /** 取图：网络图先下载成本地文件，canvas 才画得出来 */
  loadImage: function (canvas, src) {
    return new Promise(function (resolve) {
      if (!src) return resolve(null);
      const draw = function (path) {
        const img = canvas.createImage();
        img.onload = function () { resolve(img); };
        img.onerror = function () { resolve(null); };
        img.src = path;
      };
      if (/^https?:\/\//.test(src)) {
        wx.getImageInfo({
          src: src,
          success: function (r) { draw(r.path); },
          fail: function () { resolve(null); },
        });
      } else {
        draw(src);
      }
    });
  },

  /* ---------------- 分享 ---------------- */

  /**
   * 发好友：优先用刚生成的海报做卡片图（朋友圈里一眼看到的是农户的脸，不是默认截图）
   */
  onShareAppMessage: function () {
    const d = this.data;
    const base = '/pages/goods-detail/index?goodsId=' + d.goodsId;
    track.track('poster_share', { goodsId: d.goodsId }, 'poster');
    return {
      title: '一起做公益｜' + (d.quote ? d.quote.slice(0, 18) : d.name),
      path: d.inviteCode ? base + '&inviteCode=' + d.inviteCode : base,
      imageUrl: this._tempPath || d.mainImage || '',
    };
  },
});

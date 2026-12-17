/**
 * 商家版 · 新增/编辑商品
 * 与运营端商品编辑保持一致的多媒体能力：最多 6 张图片（第一张为封面）+ 1 个视频。
 * 视频上传后异步转码（720×720 + 自动封面），转码完成前买家端不展示。
 * 加工食品开关未开放时，选项置灰且不能选择；服务端仍会二次拦截。
 */

const api = require('../../../api/mp');
const track = require('../../../utils/track');
const goodsValidation = require('../../../utils/goodsValidation');
// 隐私合规：chooseMedia 前必须先确认隐私授权（图片 3 处 + 视频 1 处）
const privacy = require('../../../utils/privacy');

const MAX_IMAGES = 6;
const MAX_VIDEO_MB = 96;
const MAX_VIDEO_BYTES = MAX_VIDEO_MB * 1024 * 1024;

const CATEGORY_TREE = {
  primary: [
    { key: 'veg', name: '时令蔬菜' }, { key: 'fruit', name: '新鲜水果' },
    { key: 'grain', name: '粮油作物' }, { key: 'egg', name: '散养禽蛋' },
    { key: 'wild_fresh', name: '山野鲜货' },
  ],
  processed_food: [
    { key: 'grain_processed', name: '米面粮油制品' }, { key: 'dry', name: '腌制与干货' },
    { key: 'honey', name: '蜂蜜及蜂产品' }, { key: 'cooked', name: '熟食与烘焙' },
    { key: 'sauce', name: '调味酱料' }, { key: 'beverage', name: '饮品' },
  ],
  craft: [
    { key: 'hand', name: '手工编织' }, { key: 'textile_craft', name: '布艺' },
    { key: 'wood_craft', name: '木作' }, { key: 'craft_accessory', name: '饰品' },
    { key: 'other_craft', name: '其他手作' },
  ],
};

const GOODS_TYPES = [
  { key: 1, code: 'primary', name: '生鲜 / 初级农产品' },
  { key: 2, code: 'processed_food', name: '加工食品' },
  { key: 3, code: 'craft', name: '工艺品 / 手工作品' },
];

const LICENSE_TYPES = [
  { key: 'food_production', name: '食品生产许可证' },
  { key: 'food_workshop', name: '食品小作坊登记证' },
  { key: 'food_business', name: '食品经营许可证' },
];

function natureCodeOf(key) {
  return Number(key) === 2 ? 'processed_food' : Number(key) === 3 ? 'craft' : 'primary';
}

Page({
  data: {
    id: 0,
    resubmit: false,
    status: 0,
    statusText: '',
    offlineReason: '',
    offlineSuggestion: '',
    offlineByName: '',
    offlineTime: '',
    reviewStatus: '',
    loading: false,
    /** 编辑既有商品时拉取详情失败（2026-12-07）：此时表单是空的，绝不能保存 */
    loadFailed: false,
    saving: false,
    categories: CATEGORY_TREE.primary,
    goodsTypes: GOODS_TYPES,
    licenseTypes: LICENSE_TYPES,
    categoryIndex: 0,
    goodsTypeIndex: 0,
    currentGoodsType: 1,
    allowProcessedFood: true,
    processedFoodBlocked: false,
    licenseTypeIndex: 0,
    name: '',
    nameBannedHits: [],
    nameWarnHits: [],
    bannedWordList: [],
    warnWordList: [],
    bannedWordsLoaded: false,
    // 逐 SKU 独立定价：规格名只读展示，价格/库存逐行编辑
    skus: [{ skuId: 0, spec: '默认', price: '', stock: '' }],
    description: '',
    // 商品图片：顺序 = 买家详情页顺序；第一张同时作为列表/分享封面
    images: [],
    image: '',
    licenseUrl: '',
    licenseIssuer: '',
    specs: ['默认'],
    uploading: '',
    farmerId: 0,
    qualificationRequired: false,
    qualificationReusable: false,
    qualificationLoading: false,
    farmerQualificationId: 0,
    qualificationValidTo: '',
    // 商品视频（与运营端一致：最多 1 个，转码完成后才展示）
    videoUrl: '',
    videoPoster: '',
    videoMediaId: 0,
    videoStatus: '',
    videoStatusText: '',
    videoError: '',
    videoUploading: false,
    videoIsDraft: false,
    // 删除已保存商品上的视频：保存时显式告诉服务端清理媒体行
    videoRemoved: false,
  },

  onLoad: function (options) {
    const id = Number(options && options.id) || 0;
    let initialDesc = '';
    try {
      initialDesc = options && options.desc ? decodeURIComponent(options.desc) : '';
    } catch (e) {
      initialDesc = '';
    }
    this.setData({
      id: id,
      description: initialDesc,
      resubmit: !!(options && String(options.resubmit) === '1'),
    });
    track.track('page_view', { pageName: 'merchant_goods_edit', goodsId: id }, 'merchant');
    this.loadOptions();
    if (id) this.load(id);
  },

  onUnload: function () {
    this._videoUploadToken = (this._videoUploadToken || 0) + 1;
    this.stopVideoPolling();
  },

  /** 加载失败后重试（2026-12-07） */
  onRetry: function () {
    if (!this.data.id) return;
    this.setData({ loadFailed: false });
    this.load(this.data.id);
  },

  /** 根据平台开关与当前商品性质生成可选列表（加工食品关闭时置灰） */
  buildGoodsTypes: function (currentKey) {
    const all = this._allGoodsTypes || GOODS_TYPES;
    const allow = this._allowProcessedFood !== false;
    const current = Number(currentKey || 1);
    // 编辑已有的加工食品商品时保留该选项，方便看到“暂未开放”的提示，但不可选择
    const list = all
      .filter(function (t) { return Number(t.key) !== 2 || allow || Number(t.key) === current; })
      .map(function (t) {
        if (Number(t.key) !== 2 || allow) return Object.assign({}, t);
        return Object.assign({}, t, { name: t.name + '（暂未开放）', disabled: true });
      });
    let index = list.findIndex(function (t) { return Number(t.key) === current; });
    if (index < 0 && list.length) index = 0;
    return {
      goodsTypes: list,
      goodsTypeIndex: Math.max(0, index),
      currentGoodsType: list.length ? Number(list[Math.max(0, index)].key) : current,
      allowProcessedFood: allow,
      processedFoodBlocked: current === 2 && !allow,
    };
  },

  loadOptions: function () {
    const self = this;
    Promise.all([api.getMerchantGoodsOptions(), api.getMerchantShop()])
      .then(function (rows) {
        const options = rows[0] || {};
        const shop = rows[1] || {};
        self._allGoodsTypes = options.goodsTypes && options.goodsTypes.length
          ? options.goodsTypes
          : GOODS_TYPES;
        self._allowProcessedFood = options.allowProcessedFood !== false;
        const patch = self.buildGoodsTypes(self.data.currentGoodsType);
        patch.farmerId = Number(shop.farmerId || 0);
        patch.licenseTypes = options.licenseTypes || LICENSE_TYPES;
        patch.bannedWordList = options.bannedWords || [];
        patch.warnWordList = options.warnWords || [];
        patch.bannedWordsLoaded = true;
        self.setData(patch, function () {
          self.refreshQualification();
        });
      })
      .catch(function () {});
  },

  load: function (id) {
    const self = this;
    this.setData({ loading: true });
    api
      .getMerchantGoodsDetail(id)
      .then(function (g) {
        const goodsType = Number(g.goodsType || 1);
        const natureCode = natureCodeOf(goodsType);
        const categories = CATEGORY_TREE[natureCode];
        const catIndex = Math.max(0, categories.findIndex(function (c) { return c.key === g.categoryKey; }));
        const licIndex = Math.max(0, LICENSE_TYPES.findIndex(function (t) { return t.key === g.licenseType; }));
        const images = (g.images && g.images.length ? g.images : (g.mainImage ? [g.mainImage] : []))
          .filter(Boolean)
          .slice(0, MAX_IMAGES);
        const media = g.media || [];
        const video = media.filter(function (m) { return m.type === 'video'; })[0] || null;
        const videoStatus = video ? String(video.status || '') : (g.videoUrl ? 'ready' : '');
        const skuRows = (g.skus && g.skus.length
          ? g.skus
          : [{ skuId: 0, spec: '默认', priceFen: g.priceFen || 0, stock: g.stock || 0 }]
        ).map(function (s) {
          return {
            skuId: Number(s.skuId || 0),
            spec: String(s.spec || '默认'),
            price: (Number(s.priceFen || 0) / 100).toFixed(2),
            stock: String(Number(s.stock || 0)),
          };
        });
        const patch = Object.assign(self.buildGoodsTypes(goodsType), {
          loading: false,
          categories: categories,
          name: g.name || '',
          categoryIndex: catIndex,
          licenseTypeIndex: licIndex,
          skus: skuRows,
          description: g.description || '',
          status: Number(g.status || 0),
          statusText: g.statusText || '',
          offlineReason: g.offlineReason || '',
          offlineSuggestion: g.offlineSuggestion || '',
          offlineByName: g.offlineByName || '',
          offlineTime: g.offlineTime || '',
          reviewStatus: g.reviewStatus || '',
          images: images,
          image: images[0] || '',
          licenseUrl: g.licenseUrl || '',
          licenseIssuer: g.licenseIssuer || '',
          // pending 资质也要回显有效期：只改价格时不能让商家重填已经提交过的日期
          qualificationValidTo: g.qualificationValidTo || '',
          specs: g.specs && g.specs.length ? g.specs : ['默认'],
          videoUrl: g.videoUrl || (video && video.status === 'ready' ? video.url || '' : ''),
          videoPoster: g.videoPoster || (video && video.posterUrl) || '',
          videoMediaId: video ? Number(video.id || 0) : 0,
          videoStatus: videoStatus,
          videoStatusText: video ? video.statusText || '' : '',
          videoError: video ? video.errorMessage || '' : '',
          videoUploading: false,
          videoIsDraft: false,
          videoRemoved: false,
        });
        self.setData(patch, function () {
          self.refreshQualification();
          if (video && ['uploaded', 'queued', 'processing'].indexOf(String(video.status)) > -1) {
            self.startVideoPolling(Number(video.id || 0));
          }
        });
      })
      .catch(function () {
        /*
         * 2026-12-07：原来失败只把 loading 关掉，商家看到的是**一张全空的新增表单**；
         * 但此时 d.id 通常已有值，onSave 走的是「编辑」路径 ——
         * 填完保存会覆盖真实商品。所以必须置 loadFailed 并禁用保存。
         */
        self.setData({ loading: false, loadFailed: true });
      });
  },

  onName: function (e) {
    const name = e.detail.value;
    this.setData({
      name: name,
      nameBannedHits: goodsValidation.findBannedWords(name, this.data.bannedWordList, !this.data.bannedWordsLoaded),
      nameWarnHits: goodsValidation.findBannedWords(name, this.data.warnWordList, false),
    });
  },
  onSkuPrice: function (e) {
    const index = Number(e.currentTarget.dataset.index);
    const skus = this.data.skus.slice();
    if (!skus[index]) return;
    skus[index] = Object.assign({}, skus[index], { price: e.detail.value });
    this.setData({ skus: skus });
  },
  onSkuStock: function (e) {
    const index = Number(e.currentTarget.dataset.index);
    const skus = this.data.skus.slice();
    if (!skus[index]) return;
    skus[index] = Object.assign({}, skus[index], { stock: e.detail.value });
    this.setData({ skus: skus });
  },
  onDesc: function (e) { this.setData({ description: e.detail.value }); },
  onIssuer: function (e) { this.setData({ licenseIssuer: e.detail.value }); },
  onLicenseType: function (e) {
    const index = Number(e.detail.value) || 0;
    if (!this.data.licenseTypes[index]) return;
    this.setData({ licenseTypeIndex: index });
  },
  onQualificationValidTo: function (e) { this.setData({ qualificationValidTo: e.detail.value }); },
  onCategory: function (e) {
    this.setData({ categoryIndex: Number(e.detail.value) });
    this.refreshQualification();
  },

  onGoodsTypeTap: function (e) {
    const index = Number(e.currentTarget.dataset.index);
    const type = this.data.goodsTypes[index];
    if (!type) return;
    if (type.disabled || (Number(type.key) === 2 && !this.data.allowProcessedFood)) {
      wx.showToast({ title: '加工食品暂未开放，请选择其他商品性质', icon: 'none' });
      return;
    }
    const natureCode = natureCodeOf(type.key);
    this.setData({
      goodsTypeIndex: index,
      currentGoodsType: Number(type.key),
      processedFoodBlocked: false,
      categoryIndex: 0,
      categories: CATEGORY_TREE[natureCode],
    }, this.refreshQualification.bind(this));
  },

  refreshQualification: function () {
    const d = this.data;
    const type = d.goodsTypes[d.goodsTypeIndex];
    const category = d.categories[d.categoryIndex];
    if (!type || Number(type.key) !== 2 || !category || !d.farmerId) {
      this.setData({ qualificationRequired: false, qualificationReusable: false, qualificationLoading: false });
      return;
    }
    const self = this;
    this.setData({ qualificationLoading: true });
    api.getMerchantQualificationContext({
      farmerId: d.farmerId,
      goodsType: 2,
      categoryKey: category.key,
    }).then(function (ctx) {
      const pending = ctx.pending || null;
      self.setData({
        qualificationLoading: false,
        qualificationRequired: !!ctx.required,
        qualificationReusable: !!ctx.reusable,
        farmerQualificationId: ctx.farmerQualificationId || 0,
        // 待审核资质不能复用，但有效期要预填，避免编辑商品时被迫重填
        qualificationValidTo: ctx.validTo || (pending && pending.validTo) || ctx.pendingValidTo || '',
      });
    }).catch(function () {
      self.setData({ qualificationLoading: false, qualificationRequired: true, qualificationReusable: false });
    });
  },

  /* ---------------- 图片 ---------------- */

  /** 压缩 → base64 → 上传，返回服务端永久 URL */
  uploadImagePath: function (filePath) {
    return new Promise(function (resolve, reject) {
      wx.compressImage({
        src: filePath,
        quality: 70,
        success: function (c) {
          const fs = wx.getFileSystemManager();
          fs.readFile({
            filePath: c.tempFilePath,
            encoding: 'base64',
            success: function (r) {
              const ext = (String(c.tempFilePath).split('.').pop() || 'jpg').toLowerCase();
              api.uploadImage({ scene: 'goods', data: r.data, ext: ext })
                .then(function (up) { resolve((up && up.url) || ''); })
                .catch(reject);
            },
            fail: reject,
          });
        },
        fail: reject,
      });
    });
  },

  /** 资质图片：单张替换 */
  onPickImage: function (e) {
    const field = e.currentTarget.dataset.field || 'licenseUrl';
    const self = this;
    // QA 阻塞项：隐私授权未确认时 chooseMedia 会被静默拦截
    privacy.ensure().then(function (ok) {
      if (!ok) return;
      self.doPickImage(field);
    });
  },

  doPickImage: function (field) {
    const self = this;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: function (res) {
        const file = (res.tempFiles || [])[0];
        if (!file) return;
        self.setData({ uploading: field });
        self.uploadImagePath(file.tempFilePath)
          .then(function (url) {
            const patch = { uploading: '' };
            patch[field] = url;
            self.setData(patch);
            wx.showToast({ title: '图片已上传', icon: 'none' });
          })
          .catch(function () { self.setData({ uploading: '' }); });
      },
    });
  },

  /** 商品图片：一次最多补足 6 张 */
  onAddImages: function () {
    const self = this;
    const remain = MAX_IMAGES - this.data.images.length;
    if (remain <= 0) {
      wx.showToast({ title: '最多上传 ' + MAX_IMAGES + ' 张图片', icon: 'none' });
      return;
    }
    privacy.ensure().then(function (ok) {
      if (!ok) return;
      self.doAddImages(remain);
    });
  },

  doAddImages: function (remain) {
    const self = this;
    wx.chooseMedia({
      count: remain,
      mediaType: ['image'],
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: function (res) {
        const files = (res.tempFiles || []).filter(Boolean);
        if (!files.length) return;
        self.setData({ uploading: 'images' });
        let added = 0;
        let chain = Promise.resolve();
        files.forEach(function (file) {
          chain = chain
            .then(function () { return self.uploadImagePath(file.tempFilePath); })
            .then(function (url) {
              if (!url || self.data.images.length >= MAX_IMAGES) return;
              if (self.data.images.indexOf(url) > -1) return;
              added += 1;
              const images = self.data.images.concat([url]);
              self.setData({ images: images, image: images[0] || '' });
            })
            .catch(function () {});
        });
        const done = function () {
          self.setData({ uploading: '' });
          wx.showToast({
            title: added ? '已添加 ' + added + ' 张图片' : '图片上传失败，请重试',
            icon: 'none',
          });
        };
        chain.then(done, done);
      },
    });
  },

  onPreviewImage: function (e) {
    const index = Number(e.currentTarget.dataset.index) || 0;
    const urls = this.data.images;
    if (!urls.length) return;
    wx.previewImage({ current: urls[index] || urls[0], urls: urls });
  },

  onSetCover: function (e) {
    const index = Number(e.currentTarget.dataset.index) || 0;
    if (index <= 0) return;
    const images = this.data.images.slice();
    const moved = images.splice(index, 1)[0];
    images.unshift(moved);
    this.setData({ images: images, image: images[0] || '' });
    wx.showToast({ title: '已设为封面', icon: 'none' });
  },

  onMoveImage: function (e) {
    const index = Number(e.currentTarget.dataset.index) || 0;
    const direction = Number(e.currentTarget.dataset.direction) || 0;
    const target = index + direction;
    const images = this.data.images.slice();
    if (target < 0 || target >= images.length) return;
    const tmp = images[index];
    images[index] = images[target];
    images[target] = tmp;
    this.setData({ images: images, image: images[0] || '' });
  },

  onRemoveImage: function (e) {
    const index = Number(e.currentTarget.dataset.index) || 0;
    const images = this.data.images.slice();
    images.splice(index, 1);
    this.setData({ images: images, image: images[0] || '' });
  },

  /* ---------------- 视频 ---------------- */

  onPickVideo: function () {
    const self = this;
    if (this.data.videoUploading) return;
    if (this.data.videoMediaId || this.data.videoUrl) {
      wx.showToast({ title: '一个商品只能有 1 个视频，请先删除现有视频', icon: 'none' });
      return;
    }
    privacy.ensure().then(function (ok) {
      if (!ok) return;
      self.doPickVideo();
    });
  },

  doPickVideo: function () {
    const self = this;
    wx.chooseMedia({
      count: 1,
      mediaType: ['video'],
      sourceType: ['album', 'camera'],
      maxDuration: 60,
      camera: 'back',
      success: function (res) {
        const file = (res.tempFiles || [])[0];
        if (!file) return;
        const upload = function (filePath) {
          if (!wx.getFileSystemManager) {
            self.uploadVideo(filePath);
            return;
          }
          wx.getFileSystemManager().getFileInfo({
            filePath: filePath,
            success: function (info) {
              if (Number(info.size || 0) > MAX_VIDEO_BYTES) {
                wx.showToast({ title: '压缩后视频仍超过 ' + MAX_VIDEO_MB + 'MB', icon: 'none' });
                return;
              }
              self.uploadVideo(filePath);
            },
            fail: function () {
              self.uploadVideo(filePath);
            },
          });
        };
        // 先压缩再上传：微信 compressVideo 失败时退回原视频，不阻断流程
        if (wx.compressVideo) {
          wx.compressVideo({
            src: file.tempFilePath,
            quality: 'medium',
            success: function (r) { upload((r && r.tempFilePath) || file.tempFilePath); },
            fail: function () { upload(file.tempFilePath); },
          });
        } else {
          upload(file.tempFilePath);
        }
      },
    });
  },

  uploadVideo: function (filePath) {
    const self = this;
    const matched = /\.(mp4|mov)(?:\?|$)/i.exec(String(filePath));
    const name = 'merchant-goods.' + (matched ? matched[1].toLowerCase() : 'mp4');
    // 上传期间用户可能删除视频：用令牌作废这次上传的结果，避免已删视频被 .then 复活
    const token = (this._videoUploadToken = (this._videoUploadToken || 0) + 1);
    this.setData({
      videoUploading: true,
      // 不清 videoRemoved：如果之前删过已保存的视频，新上传只是替换，
      // 保存时服务端仍要清掉旧媒体行（保留这条新草稿）
      videoStatus: 'uploading',
      videoStatusText: '上传中…',
      videoError: '',
    });
    api.uploadMerchantGoodsVideo(filePath, name)
      .then(function (row) {
        const mediaId = Number((row && (row.id || row.mediaId)) || 0);
        const status = String((row && row.status) || 'queued');
        if (token !== self._videoUploadToken) {
          // 已删除：服务端可能已经收下这份草稿，顺手清理，避免留下孤儿文件
          if (mediaId) api.removeMerchantGoodsVideo(mediaId).catch(function () {});
          return;
        }
        self.setData({
          videoUploading: false,
          videoMediaId: mediaId,
          videoIsDraft: true,
          videoStatus: status,
          videoStatusText: (row && row.statusText) || '排队中',
          videoUrl: (row && row.url) || '',
          videoPoster: (row && row.posterUrl) || '',
          videoError: '',
        });
        if (status === 'ready') {
          wx.showToast({ title: '视频已上传', icon: 'none' });
        } else {
          wx.showToast({ title: '视频已上传，正在转码', icon: 'none' });
          self.startVideoPolling(mediaId);
        }
      })
      .catch(function () {
        if (token !== self._videoUploadToken) return;
        self.setData({ videoUploading: false, videoStatus: '', videoStatusText: '' });
      });
  },

  startVideoPolling: function (mediaId) {
    if (!mediaId) return;
    this.stopVideoPolling();
    const self = this;
    const tick = function () { self.pollVideoOnce(mediaId); };
    this._videoTimer = setInterval(tick, 3000);
    tick();
  },

  stopVideoPolling: function () {
    if (this._videoTimer) {
      clearInterval(this._videoTimer);
      this._videoTimer = null;
    }
  },

  pollVideoOnce: function (mediaId) {
    const self = this;
    api.getMerchantGoodsMediaStatus([mediaId]).then(function (rows) {
      const row = (rows || [])[0];
      if (!row || row.missing) {
        self.stopVideoPolling();
        return;
      }
      const patch = {
        videoStatus: row.status || '',
        videoStatusText: row.statusText || '',
        videoError: row.errorMessage || '',
      };
      if (row.url) patch.videoUrl = row.url;
      if (row.posterUrl) patch.videoPoster = row.posterUrl;
      self.setData(patch);
      if (row.status === 'ready') {
        self.stopVideoPolling();
        wx.showToast({ title: '视频转码完成', icon: 'none' });
      } else if (row.status === 'failed') {
        self.stopVideoPolling();
        wx.showToast({ title: '视频转码失败，请删除后重新上传', icon: 'none' });
      }
    }).catch(function () {
      // 轮询失败不打断编辑，下一轮继续
    });
  },

  onPreviewVideo: function () {
    const url = this.data.videoUrl;
    if (!url) {
      wx.showToast({ title: this.data.videoStatusText || '视频还在转码', icon: 'none' });
      return;
    }
    if (wx.previewMedia) {
      wx.previewMedia({ sources: [{ url: url, type: 'video', poster: this.data.videoPoster }] });
    }
  },

  onRemoveVideo: function () {
    const id = this.data.videoMediaId;
    const isDraft = this.data.videoIsDraft;
    const hadVideo = !!(id || this.data.videoUrl || this.data.videoUploading);
    // 作废仍在进行中的上传：否则 .then 会在删除后把 mediaId / 地址写回来
    this._videoUploadToken = (this._videoUploadToken || 0) + 1;
    this.stopVideoPolling();
    // 草稿可以直接删；已挂到商品上的视频（含转码中的行）在保存时由服务端清理
    if (id && isDraft) {
      api.removeMerchantGoodsVideo(id).catch(function () {});
    }
    this.setData({
      videoUrl: '',
      videoPoster: '',
      videoMediaId: 0,
      videoStatus: '',
      videoStatusText: '',
      videoError: '',
      videoUploading: false,
      videoIsDraft: false,
      videoRemoved: isDraft ? this.data.videoRemoved : (hadVideo || this.data.videoRemoved),
    });
  },

  /* ---------------- 保存 ---------------- */

  onSave: function () {
    const d = this.data;
    if (d.saving) return;
    /*
     * 2026-12-07：编辑态拉取失败时表单是空的，此时保存会用空值覆盖真实商品。
     * 直接拦住，让商家先重试加载。
     */
    if (d.loadFailed) {
      return wx.showToast({ title: '商品信息未加载成功，请先重新加载', icon: 'none' });
    }
    const nameError = goodsValidation.checkName(d.name, d.bannedWordList, !d.bannedWordsLoaded);
    if (nameError) return wx.showToast({ title: nameError, icon: 'none' });
    if (!d.images.length) return wx.showToast({ title: '请至少上传一张商品图片', icon: 'none' });
    if (d.processedFoodBlocked) {
      return wx.showToast({ title: '加工食品暂未开放，请先改选其他商品性质', icon: 'none' });
    }
    if (d.videoUploading) return wx.showToast({ title: '视频正在上传，请稍候', icon: 'none' });
    if (d.videoStatus === 'failed') {
      return wx.showToast({ title: '视频转码失败，请删除后重新上传', icon: 'none' });
    }
    // BUG-006：逐 SKU 独立定价，每一行单独校验；不再用商品级价格覆盖全部规格
    const skuRows = [];
    for (let i = 0; i < d.skus.length; i++) {
      const row = d.skus[i];
      const parsedPrice = goodsValidation.parsePriceInput(row.price);
      if (!parsedPrice.ok) {
        return wx.showToast({ title: '「' + row.spec + '」' + parsedPrice.message, icon: 'none' });
      }
      const parsedStock = goodsValidation.parseStockInput(row.stock);
      if (!parsedStock.ok) {
        return wx.showToast({ title: '「' + row.spec + '」' + parsedStock.message, icon: 'none' });
      }
      skuRows.push({
        skuId: Number(row.skuId || 0),
        spec: row.spec,
        priceFen: parsedPrice.fen,
        stock: parsedStock.value,
      });
    }
    if (!skuRows.length) return wx.showToast({ title: '请至少填写一个规格的价格与库存', icon: 'none' });
    const priceFen = Math.min.apply(null, skuRows.map(function (s) { return s.priceFen; }));
    const totalStock = skuRows.reduce(function (sum, s) { return sum + s.stock; }, 0);
    const descHits = goodsValidation.findBannedWords(d.description, d.bannedWordList, !d.bannedWordsLoaded);
    if (descHits.length) {
      return wx.showToast({ title: '商品简介包含违禁词：' + descHits.join('、'), icon: 'none' });
    }
    const goodsType = Number(d.goodsTypes[d.goodsTypeIndex].key);
    if (goodsType === 2 && !d.qualificationReusable && !d.licenseUrl) {
      return wx.showToast({ title: '该农户没有可复用资质，请上传食品加工资质', icon: 'none' });
    }
    if (goodsType === 2 && !d.qualificationReusable && !String(d.qualificationValidTo || '').trim()) {
      return wx.showToast({ title: '请填写资质有效期', icon: 'none' });
    }

    const payload = {
      id: d.id,
      name: d.name.trim(),
      categoryKey: d.categories[d.categoryIndex].key,
      // 商品级价格/库存是列表与兜底字段：取最低 SKU 价、库存合计
      priceFen: priceFen,
      stock: totalStock,
      skus: skuRows,
      goodsType: goodsType,
      licenseType: goodsType === 2 ? d.licenseTypes[d.licenseTypeIndex].key : '',
      licenseUrl: goodsType === 2 ? d.licenseUrl : '',
      licenseIssuer: goodsType === 2 ? d.licenseIssuer.trim() : '',
      farmerQualificationId: goodsType === 2 && d.qualificationReusable ? d.farmerQualificationId : undefined,
      qualificationValidTo: goodsType === 2 && !d.qualificationReusable ? d.qualificationValidTo : '',
      image: d.images[0] || '',
      images: d.images,
      // 视频：新上传传 mediaId（服务端挂载草稿），已有视频传回落地字段；空表示删除
      videoMediaId: d.videoMediaId || 0,
      videoUrl: d.videoUrl || '',
      videoPoster: d.videoPoster || '',
      // 已保存商品上删除视频：单靠空 videoUrl 不够（转码中的行会被保留），显式标记
      videoRemoved: !!d.videoRemoved,
      description: d.description.trim(),
      specs: skuRows.map(function (s) { return s.spec; }),
    };
    const self = this;
    const submit = function () {
      self.setData({ saving: true });
      api
        .saveMerchantGoods(payload)
        .then(function () {
          self.stopVideoPolling();
          wx.showToast({ title: d.id ? '已保存' : '已新增，默认下架', icon: 'none' });
          setTimeout(function () {
            wx.navigateBack({ delta: 1 });
          }, 700);
        })
        .catch(function (err) {
          /*
           * QA 一般项：此前是空 catch —— 保存商品失败后按钮转圈结束、页面不动，
           * 商家以为存上了（实际什么都没提交）。这是商家最核心的写操作，必须明确反馈。
           */
          self.stopVideoPolling();
          wx.showToast({
            title: (err && err.message) || '保存失败，请检查网络后重试',
            icon: 'none',
            duration: 2500,
          });
        })
        .then(function () {
          self.setData({ saving: false });
        });
    };

    /*
     * warn 级别违禁词：只提示，不阻断。名称/简介/规格名一起过一遍，
     * 用户确认后继续保存，取消则留在表单里修改。
     */
    const warnText = [d.name, d.description].concat(skuRows.map(function (s) { return s.spec; })).join('\n').toLowerCase();
    const warnHits = (d.warnWordList || []).filter(function (word) {
      return warnText.indexOf(String(word).toLowerCase()) > -1;
    });
    if (warnHits.length) {
      wx.showModal({
        title: '违禁词提示',
        content: '商品文案包含提示词：' + warnHits.join('、') + '。平台仅作提醒，确认仍要保存吗？',
        confirmText: '确认保存',
        cancelText: '返回修改',
        success: function (res) {
          if (res.confirm) submit();
        },
      });
      return;
    }
    submit();
  },
});

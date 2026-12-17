const api = require('../../../api/mp');
const util = require('../../../utils/util');
const money = require('../../../utils/money');
// 隐私合规：chooseMedia 前必须先确认隐私授权
const privacy = require('../../../utils/privacy');

/** 元字符串 → 分；非法输入返回 NaN，交给保存前校验 */
function yuanToFen(text) {
  const raw = String(text === undefined || text === null ? '' : text).trim();
  if (!raw) return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return NaN;
  return Math.round(Number(raw) * 100);
}

/** 执照照片体积上限：超过的手机原图在后端 base64 通道会被拒，先在前端挡住 */
const MAX_LICENSE_SIZE = 3 * 1024 * 1024;

/** 主体类型是否需要营业执照（未选类型时返回 false：先选类型，再显示明细） */
function needDocOf(options, entityType) {
  if (!entityType) return false;
  const hit = (options || []).filter(function (o) { return o.key === entityType; })[0];
  return hit ? !!hit.needLicense : false;
}

/**
 * 主体类型选择器的展示态
 *
 * 服务端下发的 options 里，「个人（自产农副产品直销）」对非豁免户是 disabled ——
 * 小程序的原生 picker 不能单独禁用某一项，所以这里先过滤掉，
 * 否则商家选中一个不该选的项，只能靠服务端 40311 报错兜底，体验很差。
 */
function typeViewOf(options, entityType) {
  const list = (options || []).filter(function (o) { return !o.disabled; });
  let index = 0;
  list.forEach(function (o, i) { if (o.key === entityType) index = i; });
  return {
    licenseSelectable: list,
    licenseSelectableNames: list.map(function (o) { return o.name; }),
    licenseTypeIndex: index,
    licenseTypeName: (list[index] || {}).name || '',
    licenseNeedDoc: needDocOf(list, entityType),
  };
}

/** 本地临时文件 → base64（服务端只收 base64，tempFilePath 运营端打不开） */
function readBase64(filePath) {
  return new Promise(function (resolve) {
    wx.getFileSystemManager().readFile({
      filePath: filePath,
      encoding: 'base64',
      success: function (r) { resolve(r.data || ''); },
      fail: function () { resolve(''); },
    });
  });
}

Page({
  data: {
    loading: true,
    saving: false,
    failed: false,
    /** 商家是否确认过店铺设置；false 时页面顶部会提示「运费还没确认过」 */
    setupDone: false,
    /** 平台运费模板接管时，三项配送参数只读，提交时也不回传 */
    fromTemplate: false,
    templateName: '',
    templateRegional: false,
    templateDisabled: false,
    /* 营业时间：默认用两个原生时间滚轮（开始 / 结束）；
     * 历史数据若是多时段（08:00-12:00,14:00-19:00），自动切到多时段文本模式，避免把旧配置改坏 */
    businessStart: '08:00',
    businessEnd: '19:00',
    businessMulti: false,
    businessText: '',
    form: {
      name: '',
      phone: '',
      address: '',
      businessHours: '',
      intro: '',
      logo: '',
      deliveryEnabled: true,
      // 展示单位是元；提交时转回分
      deliveryFee: '0.00',
      freeDelivery: '0.00',
      minOrder: '0.00',
    },
    /* ---------------- 主体证照（平台核验，商家只能提交） ---------------- */
    /** 服务端下发的商家视角视图；null = 还没加载到 */
    license: null,
    licenseOptions: [],
    licenseSelectable: [],
    licenseSelectableNames: [],
    licenseTypeIndex: 0,
    licenseTypeName: '',
    /** 当前所选主体类型是否需要执照（豁免户为 false，明细区整块隐藏） */
    licenseNeedDoc: false,
    licenseExpireLong: false,
    licenseSaving: false,
    /**
     * 编辑态：已核验的店默认折叠（点「申请变更」才展开）。
     * 未登记/被驳回/已过期/待补齐时默认展开 —— 这几种状态不填就没法开业。
     */
    licenseEditing: false,
    licenseForm: {
      entityType: '',
      licenseNo: '',
      licenseName: '',
      licenseImg: '',
      licenseExpire: '',
    },
  },

  onShow: function () {
    this.load();
  },

  load: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api.getMerchantShop()
      .then(function (shop) {
        const lic = shop.license || null;
        const licOptions = (lic && lic.options) || [];
        const entityType = (lic && lic.entityType) || '';
        // license 是整块视图，不进 form：否则每次 setData 都重复带一份大对象
        const formData = Object.assign({}, shop, {
          deliveryFee: money.fen2yuan(shop.deliveryFeeFen || 0),
          freeDelivery: money.fen2yuan(shop.freeDeliveryFen || 0),
          minOrder: money.fen2yuan(shop.minOrderFen || 0),
        });
        delete formData.license;
        self.setData({
          loading: false,
          setupDone: !!shop.setupDone,
          fromTemplate: !!shop.fromTemplate,
          templateName: shop.templateName || '',
          templateRegional: !!shop.templateRegional,
          templateDisabled: !!shop.templateDisabled,
          form: formData,
          license: lic,
          licenseOptions: licOptions,
          licenseExpireLong: !!lic && lic.licenseExpire === '长期',
          licenseForm: {
            entityType: entityType,
            licenseNo: (lic && lic.licenseNo) || '',
            licenseName: (lic && lic.licenseName) || '',
            licenseImg: (lic && lic.licenseImg) || '',
            // 「长期」不塞进日期选择器：picker 只认 YYYY-MM-DD
            licenseExpire: lic && lic.licenseExpire && lic.licenseExpire !== '长期'
              ? lic.licenseExpire : '',
          },
          licenseEditing: !!lic && ['missing', 'rejected', 'expired', 'incomplete']
            .indexOf(lic.state) > -1,
        });
        self.setData(typeViewOf(licOptions, entityType));
        self.onHoursLoaded(shop.businessHours);
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  /** 把已有的营业时间解析成滚轮的开始/结束；多时段则保留原文 */
  onHoursLoaded: function (value) {
    const raw = String(value || '').trim();
    const parts = raw.split(/[,，;；]/).map(function (x) { return x.trim(); }).filter(Boolean);
    if (parts.length > 1) {
      this.setData({ businessMulti: true, businessText: raw });
      return;
    }
    const m = /^((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d|24:00)$/.exec(parts[0] || '');
    if (m && m[1] !== m[2]) {
      this.setData({ businessMulti: false, businessStart: m[1], businessEnd: m[2] });
      return;
    }
    this.setData({ businessMulti: false, businessStart: '08:00', businessEnd: '19:00' });
  },

  onBusinessStart: function (event) {
    this.setData({ businessStart: String(event.detail.value || '08:00') });
  },

  onBusinessEnd: function (event) {
    this.setData({ businessEnd: String(event.detail.value || '19:00') });
  },

  onBusinessTextInput: function (event) {
    this.setData({ businessText: String(event.detail.value || '') });
  },

  /** 单时段 ⇄ 多时段：切换时尽量保留当前值 */
  onBusinessMultiToggle: function () {
    const multi = !this.data.businessMulti;
    if (multi) {
      this.setData({
        businessMulti: true,
        businessText: this.data.businessStart + '-' + this.data.businessEnd,
      });
      return;
    }
    /*
     * 从多时段切回滚轮：只取第一个时段（onHoursLoaded 会把「逗号分隔」
     * 重新判成多时段，直接复用会导致按钮点了没反应）。
     */
    const first = String(this.data.businessText || '').split(/[,，;；]/)[0].trim();
    const m = /^((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d|24:00)$/.exec(first);
    this.setData({
      businessMulti: false,
      businessStart: m && m[1] !== m[2] ? m[1] : '08:00',
      businessEnd: m && m[1] !== m[2] ? m[2] : '19:00',
    });
  },

  /** 当前编辑态 → 提交值 */
  businessHoursValue: function () {
    if (this.data.businessMulti) return String(this.data.businessText || '').trim();
    return this.data.businessStart + '-' + this.data.businessEnd;
  },

  onInput: function (event) {
    const field = event.currentTarget.dataset.field;
    if (!field) return;
    this.setData({ ['form.' + field]: event.detail.value });
  },

  onDeliveryChange: function (event) {
    this.setData({ 'form.deliveryEnabled': !!event.detail.value });
  },

  onSave: function () {
    const self = this;
    if (this.data.saving) return;
    if (!String(this.data.form.name || '').trim()) {
      wx.showToast({ title: '请填写店铺名称', icon: 'none' });
      return;
    }
    if (!util.isValidPhone(this.data.form.phone)) {
      wx.showToast({ title: '请填写正确的联系电话', icon: 'none' });
      return;
    }
    const businessHours = this.businessHoursValue();
    if (!util.isValidBusinessHours(businessHours)) {
      wx.showToast({
        title: this.data.businessMulti ? '多时段格式如 08:00-12:00,14:00-19:00' : '开始和结束时间不能相同',
        icon: 'none',
      });
      return;
    }
    const form = this.data.form;
    const payload = {
      name: form.name,
      phone: form.phone,
      address: form.address,
      businessHours: businessHours,
      intro: form.intro,
      logo: form.logo,
      deliveryEnabled: form.deliveryEnabled,
    };
    if (!this.data.fromTemplate) {
      const feeFen = yuanToFen(form.deliveryFee);
      const freeFen = yuanToFen(form.freeDelivery);
      const minFen = yuanToFen(form.minOrder);
      if (isNaN(feeFen) || feeFen < 0 || feeFen > 50000) {
        wx.showToast({ title: '快递费请填 0–500 元', icon: 'none' });
        return;
      }
      if (isNaN(freeFen) || freeFen < 0 || freeFen > 100000) {
        wx.showToast({ title: '包邮门槛请填 0–1000 元', icon: 'none' });
        return;
      }
      if (isNaN(minFen) || minFen < 0 || minFen > 100000) {
        wx.showToast({ title: '起送额请填 0–1000 元', icon: 'none' });
        return;
      }
      payload.deliveryFeeFen = feeFen;
      payload.freeDeliveryFen = freeFen;
      payload.minOrderFen = minFen;
    }
    this.setData({ saving: true });
    // 第一次保存 = 商家确认过运费/起送价，提示语要说清「可以去上架了」
    const firstConfirm = !this.data.setupDone;
    api.saveMerchantShop(payload)
      .then(function () {
        wx.showToast({ title: firstConfirm ? '设置已确认' : '已保存', icon: 'success' });
        return self.load();
      })
      .catch(function (err) {
        /*
         * QA 一般项：此前 `.catch(function(){})` 把保存失败吞掉 ——
         * 商家点保存看到转圈结束却没有任何提示，以为已保存（运费/起送价其实没写进去）。
         * 请求层不一定弹 toast（小程序侧无全局兜底），这里必须明确告知。
         */
        wx.showToast({
          title: (err && err.message) || '保存失败，请检查网络后重试',
          icon: 'none',
          duration: 2200,
        });
      })
      .then(function () {
        self.setData({ saving: false });
      });
  },

  /* ---------------- 主体证照（《电商法》第二十七条：平台核验登记） ---------------- */

  /** 顶部待办条 → 展开表单并滚到证照卡（证照卡在页面底部，不跳的话商家找不到） */
  onLicenseJump: function () {
    this.setData({ licenseEditing: true });
    wx.pageScrollTo({
      selector: '#license-card',
      duration: 260,
      // selector 需要基础库 2.23.1+，老基础库退化成滚到底
      fail: function () { wx.pageScrollTo({ scrollTop: 99999, duration: 260 }); },
    });
  },

  onLicenseEdit: function () {
    this.setData({ licenseEditing: true });
  },

  /** 取消编辑：回滚到服务端已有值，避免改了一半没提交却留在表单里 */
  onLicenseCancel: function () {
    const lic = this.data.license || {};
    const entityType = lic.entityType || '';
    this.setData({
      licenseEditing: false,
      licenseExpireLong: lic.licenseExpire === '长期',
      licenseForm: {
        entityType: entityType,
        licenseNo: lic.licenseNo || '',
        licenseName: lic.licenseName || '',
        licenseImg: lic.licenseImg || '',
        licenseExpire: lic.licenseExpire && lic.licenseExpire !== '长期' ? lic.licenseExpire : '',
      },
    });
    this.setData(typeViewOf(this.data.licenseOptions, entityType));
  },

  onLicenseType: function (event) {
    const list = this.data.licenseSelectable || [];
    const hit = list[Number(event.detail.value || 0)];
    if (!hit) return;
    this.setData({ 'licenseForm.entityType': hit.key });
    this.setData(typeViewOf(this.data.licenseOptions, hit.key));
  },

  onLicenseInput: function (event) {
    const field = event.currentTarget.dataset.field;
    if (!field) return;
    this.setData({ ['licenseForm.' + field]: event.detail.value });
  },

  onLicenseExpire: function (event) {
    this.setData({ 'licenseForm.licenseExpire': String(event.detail.value || '') });
  },

  onLicenseLongTerm: function (event) {
    this.setData({ licenseExpireLong: !!event.detail.value });
  },

  /**
   * 执照照片上传
   *
   * 必须走 /api/mp/upload/image 换永久 URL：直接提交 wx.chooseMedia 的临时路径，
   * 运营端核验时打不开，商家重开小程序后也失效 —— 等于没交。
   */
  onLicenseImg: function () {
    const self = this;
    // QA 阻塞项：隐私授权未确认时 chooseMedia 会被静默拦截
    privacy.ensure().then(function (ok) {
      if (!ok) return;
      self.doLicenseImg();
    });
  },

  doLicenseImg: function () {
    const self = this;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['camera', 'album'],
      // 压缩后再传：手机原图常见 5MB+，走 base64 通道会被后端拒
      sizeType: ['compressed'],
      success: function (res) {
        const file = (res.tempFiles || [])[0] || {};
        const tempPath = file.tempFilePath || '';
        if (!tempPath) return;
        if (Number(file.size || 0) > MAX_LICENSE_SIZE) {
          wx.showToast({ title: '照片过大，请重拍或从相册选压缩图', icon: 'none' });
          return;
        }
        wx.showLoading({ title: '上传中', mask: true });
        readBase64(tempPath)
          .then(function (data) {
            if (!data) throw new Error('read');
            const ext = (String(tempPath).split('.').pop() || 'jpg').toLowerCase()
              .replace(/[^a-z0-9]/g, '') || 'jpg';
            return api.uploadImage({ scene: 'license', data: data, ext: ext });
          })
          .then(function (r) {
            wx.hideLoading();
            if (!r || !r.url) throw new Error('upload');
            self.setData({ 'licenseForm.licenseImg': r.url });
            wx.showToast({ title: '照片已上传', icon: 'none' });
          })
          .catch(function () {
            wx.hideLoading();
            wx.showToast({ title: '上传失败，请检查网络后重试', icon: 'none' });
          });
      },
    });
  },

  onLicensePreview: function () {
    const url = this.data.licenseForm.licenseImg || (this.data.license && this.data.license.licenseImg);
    if (!url) return;
    wx.previewImage({ urls: [url], current: url });
  },

  onLicenseSubmit: function () {
    const self = this;
    if (this.data.licenseSaving) return;
    const f = this.data.licenseForm;
    const needDoc = this.data.licenseNeedDoc;

    if (!f.entityType) {
      wx.showToast({ title: '请选择经营主体类型', icon: 'none' });
      return;
    }
    if (needDoc) {
      if (!String(f.licenseNo || '').trim()) {
        wx.showToast({ title: '请填写统一社会信用代码', icon: 'none' });
        return;
      }
      if (!String(f.licenseName || '').trim()) {
        wx.showToast({ title: '请填写执照上的名称', icon: 'none' });
        return;
      }
      if (!String(f.licenseImg || '').trim()) {
        wx.showToast({ title: '请上传营业执照照片', icon: 'none' });
        return;
      }
      if (!this.data.licenseExpireLong && !String(f.licenseExpire || '').trim()) {
        wx.showToast({ title: '请选有效期；长期执照请打开「长期」', icon: 'none' });
        return;
      }
    }

    // 豁免户不回传证照字段：服务端也会清空，前端先保持干净
    const payload = {
      entityType: f.entityType,
      licenseNo: needDoc ? String(f.licenseNo || '').trim() : '',
      licenseName: needDoc ? String(f.licenseName || '').trim() : '',
      licenseImg: needDoc ? String(f.licenseImg || '').trim() : '',
      licenseExpire: needDoc
        ? (this.data.licenseExpireLong ? '长期' : String(f.licenseExpire || '').trim())
        : '',
    };

    const doSubmit = function () {
      self.setData({ licenseSaving: true });
      api.saveMerchantLicense(payload)
        .then(function (res) {
          self.setData({
            licenseSaving: false,
            licenseEditing: false,
            license: (res && res.license) || self.data.license,
          });
          if (res && res.license && res.license.options) {
            self.setData(typeViewOf(res.license.options, res.license.entityType || ''));
            self.setData({ licenseOptions: res.license.options });
          }
          wx.showToast({
            title: res && res.changed ? '已提交，等待平台核验' : '内容没有改动',
            icon: 'none',
          });
        })
        .catch(function () {
          self.setData({ licenseSaving: false });
        });
    };

    /*
     * 已核验的店换证：提交后核验清零、C 端立即停止公示主体信息。
     * 商家必须知情 —— 否则会以为「我只是更新一下」，结果买家页上的执照信息突然没了。
     */
    if (this.data.license && this.data.license.state === 'verified') {
      wx.showModal({
        title: '提交后需重新核验',
        content: '换证提交后，本店主体信息将暂不在买家页面公示，'
          + '待平台核验通过（通常 1 个工作日内）后自动恢复。',
        confirmText: '确认提交',
        success: function (r) { if (r.confirm) doSubmit(); },
      });
      return;
    }
    doSubmit();
  },

  onRetry: function () {
    this.load();
  },
});

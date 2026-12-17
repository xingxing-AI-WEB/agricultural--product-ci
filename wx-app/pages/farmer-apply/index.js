/**
 * 助残农户认证：材料提交 / 认证档案
 * - certStatus = -1 未入驻、2 已驳回 → 可编辑表单，提交后进入「待审核」
 * - certStatus = 0 待审核、1 已认证 → 只读档案（材料由运营端审核，C 端不可改）
 * - 合规：最小必要采集；不采集身份证号 / 残疾证号；证件材料审核通过后 24h 内删除
 */

const api = require('../../api/mp');
const track = require('../../utils/track');
// 地区文本去重（直辖市省名市名同名 → 压成「天津市武清区」）
const regionUtil = require('../../utils/region');
// 隐私合规：chooseMedia 前必须先确认隐私授权（微信「用户隐私保护指引」）
const privacy = require('../../utils/privacy');

/** 单张材料上限：超过的手机原图很常见，先挡在提交前 */
const MAX_MATERIAL_SIZE = 5 * 1024 * 1024;

const PHONE_RE = /^1[3-9]\d{9}$/;

Page({
  data: {
    loading: true,
    failed: false,
    title: '助残农户认证',
    readonly: false,
    editable: true,
    /** -1 未入驻 / 0 待审核 / 1 已认证 / 2 已驳回；驱动底部按钮文案（2026-12-07） */
    certStatus: -1,
    cert: null,

    // 表单
    name: '',
    contactName: '',
    phone: '',
    region: [],
    regionText: '',
    disabilityType: '',
    disabilityLevel: 0,
    disabilityIndex: -1,
    disabilityLevelIndex: -1,

    disabilityTypes: [],
    disabilityLevels: [],
    materialTypes: [],
    /** 材料行（类型定义 + 已上传状态合并，模板只读这一份） */
    materialRows: [],
    /** [{ type, name, hasFile }]，演示环境只记录文件名，不做真实上传 */
    materials: [],
    /** 正在读取/校验的材料类型（行内显示「处理中」，避免重复点击） */
    choosingType: '',
    /** 选择失败的类型集合，用于行内「重试」 */
    materialFailed: {},

    agreed: false,
    authOpen: false,
    submitting: false,
    /** 2026-11-26（修复③）：是否销售加工食品——选「是」则 food_license 变必传 */
    sellsProcessedFood: false,
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'farmer_apply' }, 'farmer-apply');
    this.load();
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  load: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api
      .getFarmerCert()
      .then(function (c) {
        const editable = c.certStatus === -1 || c.certStatus === 2;
        const materials = (c.materials || []).map(function (m) {
          return { type: m.type, name: m.name, url: m.url || '', hasFile: true };
        });
        self.setData({
          loading: false,
          failed: false,
          cert: c,
          editable: editable,
          readonly: !editable,
          // 驳回/未入驻的按钮文案与双按钮布局据此区分（2026-12-07）
          certStatus: Number(c.certStatus),
          title: editable ? '助残农户认证' : '认证档案',
          name: c.name || '',
          contactName: c.contactName || '',
          phone: c.phone || '',
          region: c.region || [],
          regionText: c.regionText || '',
          disabilityType: c.disabilityType || '',
          disabilityLevel: Number(c.disabilityLevel || 0),
          disabilityIndex: (c.disabilityTypes || []).indexOf(c.disabilityType),
          disabilityLevelIndex: Math.max(0, Number(c.disabilityLevel || 1) - 1),
          disabilityTypes: c.disabilityTypes || [],
          disabilityLevels: c.disabilityLevels || [],
          materialTypes: c.materialTypes || [],
          materialRows: buildRows(c.materialTypes, materials, {}, ''),
          materials: materials,
        });
        return c;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  onRetry: function () {
    this.load();
  },

  /* ---------------- 表单 ---------------- */

  onNameInput: function (e) {
    this.setData({ name: e.detail.value });
  },
  onContactInput: function (e) {
    this.setData({ contactName: e.detail.value });
  },
  onPhoneInput: function (e) {
    this.setData({ phone: e.detail.value });
  },
  onRegionChange: function (e) {
    const v = e.detail.value || [];
    this.setData({ region: v, regionText: regionUtil.regionFromArray(v) });
  },
  onDisabilityChange: function (e) {
    const i = Number(e.detail.value) || 0;
    this.setData({ disabilityIndex: i, disabilityType: this.data.disabilityTypes[i] || '' });
  },
  onDisabilityLevelChange: function (e) {
    const i = Number(e.detail.value) || 0;
    this.setData({ disabilityLevelIndex: i, disabilityLevel: i + 1 });
  },
  onAgreeChange: function (e) {
    const v = e.detail.value || [];
    this.setData({ agreed: v.length > 0 });
  },
  onAuthToggle: function () {
    this.setData({ authOpen: !this.data.authOpen });
  },

  /* ---------------- 材料上传（Mock：只记录文件名） ---------------- */

  onUpload: function (e) {
    const type = e.currentTarget.dataset.type;
    const self = this;
    if (this.data.choosingType) return;
    const meta = this.data.materialTypes.filter(function (t) { return t.key === type; })[0] || {};

    const rows = function (failed, choosing) {
      return buildRows(
        self.data.materialTypes, self.data.materials, failed, choosing
      );
    };

    this.setData({
      choosingType: type,
      materialRows: rows(this.data.materialFailed, type),
    });

    const finish = function (patch) {
      self.setData(Object.assign({ choosingType: '' }, patch));
    };

    const failed = function (msg) {
      const errs = Object.assign({}, self.data.materialFailed);
      errs[type] = true;
      finish({ materialFailed: errs, materialRows: rows(errs, '') });
      wx.showToast({ title: msg, icon: 'none' });
    };

    // QA 阻塞项：微信隐私授权未确认时 chooseMedia 会被静默拦截，先 ensure 再调
    const doChoose = function () {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      // 压缩后再上传：手机原图 base64 普遍 2~6MB，服务端上限 4MB（body）/
      // 3MB（base64 内容），不压缩时大图必然被拒（QA 阻塞项）
      sizeType: ['compressed'],
      success: function (res) {
        const file = (res.tempFiles || [])[0] || {};
        const size = Number(file.size || 0);
        const tempPath = file.tempFilePath || '';
        // 5MB 上限：超过的手机原图很常见，先挡在提交前，避免审核端加载失败
        if (size > MAX_MATERIAL_SIZE) {
          return failed('图片超过 5MB，请压缩后重试');
        }
        if (!tempPath) return failed('没有拿到图片，请重试');
        // P0 修复（2026-11-05）：真实上传（base64 → /api/mp/upload/image），
        // 此前只记录文件名不传文件，提交的材料无实体，审核端无从查看
        self.uploadOne(tempPath).then(function (url) {
          if (!url) return failed('上传失败，请检查网络后重试');
          const name = (meta.name || '材料') + '.jpg';
          const list = self.data.materials.filter(function (m) { return m.type !== type; });
          list.push({ type: type, name: name, url: url, hasFile: true, size: size });
          const ordered = orderMaterials(list, self.data.materialTypes);
          const errs = Object.assign({}, self.data.materialFailed);
          delete errs[type];
          self.setData({ materials: ordered, materialFailed: errs });
          finish({ materialRows: buildRows(self.data.materialTypes, ordered, errs, '') });
          wx.showToast({ title: '已上传材料', icon: 'none' });
        });
      },
      fail: function (err) {
        const msg = String((err && err.errMsg) || '');
        // 用户主动取消不算失败，不显示红色重试
        if (msg.indexOf('cancel') > -1) {
          finish({ materialRows: rows(self.data.materialFailed, '') });
          return;
        }
        failed('选择失败，请重试');
      },
    });
    }; // doChoose

    // QA 阻塞项：微信隐私授权未确认时 chooseMedia 会被静默拦截，先 ensure 再调
    privacy.ensure().then(function (ok) {
      if (!ok) {
        finish({});
        return;
      }
      doChoose();
    }).catch(function () {
      // 兜底：ensure 自身出错也要解除「正在选择」状态，否则整页上传按钮永久禁用
      finish({});
      failed('暂时无法获取授权，请稍后重试');
    });
  },

  /** P0 修复（2026-11-05）：单张材料上传——读 base64 → /api/mp/upload/image → 永久 URL。
   * 与 refund-apply 同一套通道（scene: farmer-cert），失败返回 null 由调用方给行内重试 */
  uploadOne: function (tempPath) {
    const self = this;
    return new Promise(function (resolve) {
      const fs = wx.getFileSystemManager();
      fs.readFile({
        filePath: tempPath,
        encoding: 'base64',
        success: function (r) {
          const ext = (String(tempPath).split('.').pop() || 'jpg').toLowerCase();
          api.uploadImage({ scene: 'farmer-cert', data: r.data, ext: ext })
            .then(function (res) { resolve(res && res.url ? res.url : null); })
            .catch(function () { resolve(null); });
        },
        fail: function () { resolve(null); },
      });
    });
  },

  onRemoveMaterial: function (e) {
    const type = e.currentTarget.dataset.type;
    const list = this.data.materials.filter(function (m) { return m.type !== type; });
    const errs = Object.assign({}, this.data.materialFailed);
    delete errs[type];
    this.setData({
      materials: list,
      materialFailed: errs,
      materialRows: buildRows(this.data.materialTypes, list, errs, ''),
    });
  },

  /* ---------------- 经营意向 ---------------- */

  /** 2026-11-26（修复③）：切换「是否销售加工食品」 */
  onToggleProcessedFood: function (e) {
    const on = !!(e && e.detail && e.detail.value);
    this.setData({ sellsProcessedFood: on });
  },

  /* ---------------- 提交 ---------------- */

  onSubmit: function () {
    const self = this;
    if (this.data.submitting) return;
    if (this.data.choosingType) return toast('材料处理中，请稍候');

    const d = this.data;
    if (!d.name.trim()) return toast('请填写店铺名称');
    if (!d.contactName.trim()) return toast('请填写联系人姓名');
    if (!PHONE_RE.test(d.phone.trim())) return toast('请填写正确的联系手机号');
    if (!d.regionText) return toast('请选择所在地区');
    if (!d.disabilityType) return toast('请选择残疾类型');
    if (!(d.disabilityLevel >= 1 && d.disabilityLevel <= 4)) return toast('请选择残疾等级');

    const uploaded = d.materials.map(function (m) { return m.type; });
    const missing = d.materialTypes.filter(function (t) {
      return t.required && uploaded.indexOf(t.key) < 0;
    });
    if (missing.length) return toast('请上传' + missing[0].name);
    /*
     * 2026-11-26（修复③）：选了「销售加工食品」就必须传食品资质。
     * 之前 food_license 是选填项，入驻后没有信号告诉系统「这家店要卖加工食品」，
     * 审核时也不知道该不该要求资质。
     */
    if (d.sellsProcessedFood && uploaded.indexOf('food_license') < 0) {
      return toast('您选择了销售加工食品，请上传食品经营资质');
    }
    if (!d.agreed) return toast('请先阅读并同意授权说明');

    this.setData({ submitting: true });
    api
      .submitFarmerCert({
        name: d.name.trim(),
        contactName: d.contactName.trim(),
        phone: d.phone.trim(),
        region: d.region,
        regionText: d.regionText,
        disabilityType: d.disabilityType,
        disabilityLevel: d.disabilityLevel,
        materials: d.materials.map(function (m) {
          return { type: m.type, name: m.name, url: m.url || '' };
        }),
        agreed: true,
        // 2026-11-26（修复③）：告诉服务端这家店是否卖加工食品，审核时据此判定资质要求
        sellsProcessedFood: d.sellsProcessedFood ? 1 : 0,
      })
      .then(function () {
        self.setData({ submitting: false });
        track.track('farmer_cert_submit', {}, 'farmer-apply');
        wx.showToast({ title: '已提交，等待审核', icon: 'none' });
        self.load();
      })
      .catch(function (err) {
        self.setData({ submitting: false });
        toast((err && err.message) || '提交失败，请重试');
      });
  },

  onBackCenter: function () {
    wx.navigateBack({ delta: 1 });
  },
});

/** 按 materialTypes 顺序重排，保证 UI 稳定 */
function orderMaterials(list, types) {
  const out = [];
  (types || []).forEach(function (t) {
    const hit = list.filter(function (m) { return m.type === t.key; })[0];
    if (hit) out.push(hit);
  });
  return out;
}

/** 类型定义 + 选择状态合并成材料行 */
function buildRows(types, materials, failed, choosing) {
  const list = materials || [];
  const bad = failed || {};
  return (types || []).map(function (t) {
    const hit = list.filter(function (m) { return m.type === t.key; })[0];
    const state = choosing === t.key ? 'choosing' : (hit ? 'done' : (bad[t.key] ? 'fail' : 'idle'));
    const kb = hit && hit.size ? Math.round(hit.size / 1024) : 0;
    const required = !!t.required;
    return {
      key: t.key,
      name: t.name,
      desc: t.desc,
      required: required,
      uploaded: !!hit,
      fileName: hit ? hit.name : '',
      sizeText: !hit || !kb ? '' : (kb >= 1024 ? (kb / 1024).toFixed(1) + 'MB' : kb + 'KB'),
      state: state,
      placeholder: t.name,
    };
  });
}

function toast(title) {
  wx.showToast({ title: title, icon: 'none' });
}

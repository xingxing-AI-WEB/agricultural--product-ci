/**
 * 助残农户认证：材料提交 / 认证档案
 * - certStatus = -1 未入驻、2 已驳回 → 可编辑表单，提交后进入「待审核」
 * - certStatus = 0 待审核、1 已认证 → 只读档案（材料由运营端审核，C 端不可改）
 * - 合规：最小必要采集；不采集身份证号 / 残疾证号；证件材料审核通过后 24h 内删除
 */

const api = require('../../api/mp');
const track = require('../../utils/track');

const PHONE_RE = /^1[3-9]\d{9}$/;

Page({
  data: {
    loading: true,
    failed: false,
    title: '助残农户认证',
    readonly: false,
    editable: true,
    cert: null,

    // 表单
    name: '',
    contactName: '',
    phone: '',
    region: [],
    regionText: '',
    disabilityType: '',
    manageType: '',
    disabilityIndex: -1,
    manageIndex: -1,

    disabilityTypes: [],
    manageTypes: [],
    materialTypes: [],
    /** 材料行（类型定义 + 已上传状态合并，模板只读这一份） */
    materialRows: [],
    /** [{ type, name, hasFile }]，Mock 环境只记录文件名，不做真实上传 */
    materials: [],

    agreed: false,
    authOpen: false,
    submitting: false,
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
          return { type: m.type, name: m.name, hasFile: true };
        });
        self.setData({
          loading: false,
          failed: false,
          cert: c,
          editable: editable,
          readonly: !editable,
          title: editable ? '助残农户认证' : '认证档案',
          name: c.name || '',
          contactName: c.contactName || '',
          phone: c.phone || '',
          region: c.region || [],
          regionText: c.regionText || '',
          disabilityType: c.disabilityType || '',
          manageType: c.manageType || '',
          disabilityIndex: (c.disabilityTypes || []).indexOf(c.disabilityType),
          manageIndex: (c.manageTypes || []).indexOf(c.manageType),
          disabilityTypes: c.disabilityTypes || [],
          manageTypes: c.manageTypes || [],
          materialTypes: c.materialTypes || [],
          materialRows: buildRows(c.materialTypes, materials),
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
    this.setData({ region: v, regionText: v.join(' ') });
  },
  onDisabilityChange: function (e) {
    const i = Number(e.detail.value) || 0;
    this.setData({ disabilityIndex: i, disabilityType: this.data.disabilityTypes[i] || '' });
  },
  onManageChange: function (e) {
    const i = Number(e.detail.value) || 0;
    this.setData({ manageIndex: i, manageType: this.data.manageTypes[i] || '' });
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
    const meta = this.data.materialTypes.filter(function (t) { return t.key === type; })[0] || {};

    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: function (res) {
        const file = (res.tempFiles || [])[0] || {};
        const name = (meta.name || '材料') + '.jpg';
        const list = self.data.materials.filter(function (m) { return m.type !== type; });
        list.push({ type: type, name: name, hasFile: true, size: file.size || 0 });
        const ordered = orderMaterials(list, self.data.materialTypes);
        self.setData({ materials: ordered, materialRows: buildRows(self.data.materialTypes, ordered) });
        wx.showToast({ title: '已选择材料', icon: 'none' });
      },
      fail: function () {},
    });
  },

  onRemoveMaterial: function (e) {
    const type = e.currentTarget.dataset.type;
    const list = this.data.materials.filter(function (m) { return m.type !== type; });
    this.setData({
      materials: list,
      materialRows: buildRows(this.data.materialTypes, list),
    });
  },

  /* ---------------- 提交 ---------------- */

  onSubmit: function () {
    const self = this;
    if (this.data.submitting) return;

    const d = this.data;
    if (!d.name.trim()) return toast('请填写农户 / 农场名称');
    if (!d.contactName.trim()) return toast('请填写联系人姓名');
    if (!PHONE_RE.test(d.phone.trim())) return toast('请填写正确的联系手机号');
    if (!d.regionText) return toast('请选择所在地区');
    if (!d.disabilityType) return toast('请选择残疾类型');
    if (!d.manageType) return toast('请选择经营类型');

    const uploaded = d.materials.map(function (m) { return m.type; });
    const missing = d.materialTypes.filter(function (t) {
      return t.required && uploaded.indexOf(t.key) < 0;
    });
    if (missing.length) return toast('请上传' + missing[0].name);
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
        manageType: d.manageType,
        materials: d.materials.map(function (m) { return { type: m.type, name: m.name }; }),
        agreed: true,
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

/** 类型定义 + 上传状态合并成材料行 */
function buildRows(types, materials) {
  const list = materials || [];
  return (types || []).map(function (t) {
    const hit = list.filter(function (m) { return m.type === t.key; })[0];
    return {
      key: t.key,
      name: t.name,
      desc: t.desc,
      required: t.required,
      uploaded: !!hit,
      fileName: hit ? hit.name : '',
      placeholder: t.name,
    };
  });
}

function toast(title) {
  wx.showToast({ title: title, icon: 'none' });
}

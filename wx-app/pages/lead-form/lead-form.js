/**
 * 供货入驻 · 招商表单（E 批次 内容与荣誉）
 *
 * 数据流：曝光位「招募卡」（首页故事流）/「我的」页入口 → 本页提交
 *   → POST /api/mp/lead/submit → 运营端线索池（admin 内容与荣誉组）人工跟进。
 *
 * 校验分工：前端只做「让用户少点一次提交」的轻校验（姓名 / 手机号格式），
 * 24h 限频（40079）等业务规则全部以服务端为准，错误提示原样展示服务端文案。
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const track = require('../../utils/track');

/** 与服务端同口径：1 开头共 11 位（不再收紧 13-9 段，避免新号段被误拦） */
const PHONE_RE = /^1\d{10}$/;

Page({
  data: {
    name: '',
    phone: '',
    region: [],
    regionText: '',
    category: '',
    scale: '',
    note: '',
    submitting: false,
  },

  onNameInput: function (e) {
    this.setData({ name: e.detail.value });
  },
  onPhoneInput: function (e) {
    this.setData({ phone: e.detail.value });
  },
  onRegionChange: function (e) {
    const v = e.detail.value;
    this.setData({ region: v, regionText: v.join(' ') });
  },
  onCategoryInput: function (e) {
    this.setData({ category: e.detail.value });
  },
  onScaleInput: function (e) {
    this.setData({ scale: e.detail.value });
  },
  onNoteInput: function (e) {
    this.setData({ note: e.detail.value });
  },

  onSubmit: function () {
    const self = this;
    if (this.data.submitting) return;

    const d = this.data;
    const name = d.name.trim();
    const phone = d.phone.trim();

    if (!name) {
      wx.showToast({ title: '请填写姓名', icon: 'none' });
      return;
    }
    if (!PHONE_RE.test(phone)) {
      wx.showToast({ title: '请填写正确的手机号', icon: 'none' });
      return;
    }

    this.setData({ submitting: true });
    // 线索要归因到提交人（fromUserId），必须先有登录态；
    // 未登录时 ensureLogin 走静默 wx.login，失败才提示
    auth
      .ensureLogin()
      .then(function () {
        return api.submitLead({
          name: name,
          phone: phone,
          region: d.regionText,
          category: d.category.trim(),
          scale: d.scale.trim(),
          note: d.note.trim(),
        });
      })
      .then(function () {
        self.setData({ submitting: false });
        track.track('lead_submit', { hasRegion: !!d.regionText, hasNote: !!d.note.trim() }, 'lead-form');
        wx.showToast({ title: '已提交，请等待平台联系', icon: 'none' });
        setTimeout(function () {
          wx.navigateBack({ delta: 1 });
        }, 900);
      })
      .catch(function (err) {
        self.setData({ submitting: false });
        // 40079 限频等服务端文案原样透出，不做二次包装
        wx.showToast({ title: (err && err.message) || '提交失败，请稍后再试', icon: 'none' });
      });
  },
});

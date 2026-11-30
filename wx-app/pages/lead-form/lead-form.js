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
// 地区文本去重（直辖市省名市名同名 → 压成「天津市武清区」）
const regionUtil = require('../../utils/region');

/** 与服务端同口径：1 开头共 11 位（不再收紧 13-9 段，避免新号段被误拦） */
const PHONE_RE = /^1\d{10}$/;

/**
 * 口语词 → 平台品类映射（1104 会议：用户输入「红薯」要能自动归类）。
 * 键 = 口语关键词（包含匹配，按数组顺序先中先得），值 = 平台 7 大类目名（与 seed.CATEGORIES 同源）。
 * 命中多个词时取第一个命中的类目；未命中传空串，运营端看到原文自行归类。
 */
const CATEGORY_HINTS = [
  ['蜜', '天然蜂蜜'], ['蜂', '天然蜂蜜'],
  ['竹编', '竹编手作'], ['编', '竹编手作'], ['篮', '竹编手作'], ['筐', '竹编手作'], ['手艺', '竹编手作'], ['手作', '竹编手作'],
  ['鸡', '散养禽蛋'], ['鸭', '散养禽蛋'], ['鹅', '散养禽蛋'], ['蛋', '散养禽蛋'],
  ['木耳', '山野干货'], ['香菇', '山野干货'], ['菇', '山野干货'], ['笋', '山野干货'], ['腊', '山野干货'], ['干货', '山野干货'], ['山货', '山野干货'],
  ['米', '生态粮油'], ['稻', '生态粮油'], ['麦', '生态粮油'], ['面', '生态粮油'], ['玉米', '生态粮油'], ['油', '生态粮油'], ['花生', '生态粮油'], ['豆', '生态粮油'],
  ['苹果', '新鲜水果'], ['橙', '新鲜水果'], ['橘', '新鲜水果'], ['柚', '新鲜水果'], ['桃', '新鲜水果'], ['梨', '新鲜水果'], ['葡萄', '新鲜水果'], ['枣', '新鲜水果'], ['瓜', '新鲜水果'], ['果', '新鲜水果'],
  ['红薯', '时令蔬菜'], ['土豆', '时令蔬菜'], ['白菜', '时令蔬菜'], ['青菜', '时令蔬菜'], ['萝卜', '时令蔬菜'], ['辣椒', '时令蔬菜'], ['西红柿', '时令蔬菜'], ['黄瓜', '时令蔬菜'], ['茄子', '时令蔬菜'], ['菜', '时令蔬菜'],
];

/** 把「我家有什么」原文映射成平台品类名（未命中返回空串） */
function guessCategory(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  for (let i = 0; i < CATEGORY_HINTS.length; i++) {
    if (s.indexOf(CATEGORY_HINTS[i][0]) > -1) return CATEGORY_HINTS[i][1];
  }
  return '';
}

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
    this.setData({ region: v, regionText: regionUtil.regionFromArray(v) });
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
          // 1104 会议：口语词自动归类（如「红薯」→「时令蔬菜」），未命中为空串
          categoryTag: guessCategory(d.category),
          scale: d.scale.trim(),
          note: d.note.trim(),
        });
      })
      .then(function () {
        self.setData({ submitting: false });
        track.track('lead_submit', { hasRegion: !!d.regionText, hasNote: !!d.note.trim() }, 'lead-form');
        wx.showToast({ title: '已提交，请等平台联系您', icon: 'none' });
        setTimeout(function () {
          // P2：用户可能已手动返回，navigateBack 失败就兜底回首页，别静默卡住
          wx.navigateBack({
            delta: 1,
            fail: function () {
              wx.switchTab({ url: '/pages/home/index' });
            },
          });
        }, 900);
      })
      .catch(function (err) {
        self.setData({ submitting: false });
        // 40079 限频等服务端文案原样透出，不做二次包装
        wx.showToast({ title: (err && err.message) || '提交失败，请稍后再试', icon: 'none' });
      });
  },
});

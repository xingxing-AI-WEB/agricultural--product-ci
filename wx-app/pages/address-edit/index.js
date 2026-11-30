/**
 * 收货地址 · 新增 / 编辑
 * 手机号做基础格式校验；地区使用微信原生 region picker
 */

const api = require('../../api/mp');
const track = require('../../utils/track');
// 地区文本去重（直辖市省名市名同名 → 压成「天津市武清区」）
const regionUtil = require('../../utils/region');

Page({
  data: {
    addressId: '',
    name: '',
    phone: '',
    region: ['湖南省', '长沙市', '岳麓区'],
    regionText: '湖南省 长沙市 岳麓区',
    detail: '',
    isDefault: false,
    submitting: false,
    isEdit: false,
  },

  onLoad: function (query) {
    const q = query || {};
    if (q.addressId) {
      this.setData({ addressId: q.addressId, isEdit: true });
      this.loadAddress(q.addressId);
    } else {
      this.loadDefaultRegion();
    }
    track.track('page_view', { pageName: 'address_edit' }, 'address-edit');
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  loadDefaultRegion: function () {
    const self = this;
    // 无编辑对象时留空，交由用户选择
    this.setData({ regionText: '' }, function () {
      self.takeSnapshot();
    });
  },

  loadAddress: function (id) {
    const self = this;
    api.getAddressList().then(function (list) {
      const a = (list || []).filter(function (x) { return String(x.addressId) === String(id); })[0];
      if (!a) {
        // 取不到就别留一个全空表单：提示后退出
        wx.showToast({ title: '没找到这个地址，可能已删除', icon: 'none', duration: 2000 });
        setTimeout(function () { wx.navigateBack({ delta: 1 }); }, 900);
        return;
      }
      self.setData({
        name: a.name,
        phone: a.phone,
        regionText: a.region,
        detail: a.detail,
        isDefault: !!a.isDefault,
      }, function () {
        // 编辑态：以服务端回填的值为基准建立快照，供脏数据离开保护比对
        self.takeSnapshot();
      });
    }).catch(function () {
      wx.showToast({ title: '地址加载失败，请稍后再试', icon: 'none', duration: 2000 });
      setTimeout(function () { wx.navigateBack({ delta: 1 }); }, 900);
    });
  },

  onNameInput: function (e) {
    this.setData({ name: e.detail.value });
    this.updateDirtyGuard();
  },
  onPhoneInput: function (e) {
    this.setData({ phone: e.detail.value });
    this.updateDirtyGuard();
  },
  onDetailInput: function (e) {
    this.setData({ detail: e.detail.value });
    this.updateDirtyGuard();
  },
  onRegionChange: function (e) {
    const v = e.detail.value;
    this.setData({ region: v, regionText: regionUtil.regionFromArray(v) });
    this.updateDirtyGuard();
  },
  onDefaultChange: function (e) {
    this.setData({ isDefault: e.detail.value });
    this.updateDirtyGuard();
  },

  /* ---------------- 脏数据离开保护 ---------------- */

  /** 记录表单基准值（编辑态在地址回填后、新增态在进页时调用） */
  takeSnapshot: function () {
    const d = this.data;
    this._snapshot = {
      name: d.name,
      phone: d.phone,
      regionText: d.regionText,
      detail: d.detail,
      isDefault: d.isDefault,
    };
    this.updateDirtyGuard();
  },

  /**
   * 表单有修改时开启返回确认（基础库 2.12.0+），改回原样自动关闭；
   * 低版本基础库没有该 API 时静默跳过。
   */
  updateDirtyGuard: function () {
    const d = this.data;
    const s = this._snapshot;
    if (!s) return;
    const dirty =
      d.name !== s.name ||
      d.phone !== s.phone ||
      d.regionText !== s.regionText ||
      d.detail !== s.detail ||
      d.isDefault !== s.isDefault;
    if (dirty === this._dirtyGuardOn) return;
    this._dirtyGuardOn = dirty;
    if (!wx.enableAlertBeforeUnload) return;
    if (dirty) {
      wx.enableAlertBeforeUnload({ message: '地址还没保存，确定要离开吗？' });
    } else {
      wx.disableAlertBeforeUnload();
    }
  },

  /**
   * 保存成功后主动解除离开确认。
   * 若只 navigateBack 而不关守卫，enableAlertBeforeUnload 仍认为表单有未保存修改，
   * 会在「已保存」提示后紧接着弹出「地址还没保存，确定要离开吗？」，让用户误以为没保存。
   */
  clearDirtyGuard: function () {
    this._snapshot = null;
    this._dirtyGuardOn = false;
    if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
  },

  onSave: function () {
    const self = this;
    if (this.data.submitting) return;

    const name = this.data.name.trim();
    const phone = this.data.phone.trim();
    const detail = this.data.detail.trim();

    if (!name) {
      wx.showToast({ title: '请填写收货人姓名', icon: 'none' });
      return;
    }
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      wx.showToast({ title: '请填写正确的手机号', icon: 'none' });
      return;
    }
    if (!this.data.regionText) {
      wx.showToast({ title: '请选择所在地区', icon: 'none' });
      return;
    }
    if (!detail) {
      wx.showToast({ title: '请填写详细地址', icon: 'none' });
      return;
    }

    this.setData({ submitting: true });
    api
      .saveAddress({
        addressId: this.data.addressId || undefined,
        name: name,
        phone: phone,
        region: this.data.regionText,
        detail: detail,
        isDefault: this.data.isDefault ? 1 : 0,
      })
      .then(function () {
        // 先解除守卫再提示/返回，避免「已保存」后又被拦下询问是否离开
        self.clearDirtyGuard();
        self.setData({ submitting: false });
        wx.showToast({ title: '已保存', icon: 'success' });
        setTimeout(function () {
          wx.navigateBack({ delta: 1 });
        }, 700);
      })
      .catch(function (err) {
        self.setData({ submitting: false });
        if (err && err.message) wx.showToast({ title: err.message, icon: 'none' });
      });
  },
});

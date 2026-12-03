const track = require('../../utils/track');
const userStore = require('../../store/user');
const api = require('../../api/mp');

Page({
  data: {
    /** 用户 ID：客服定位账号的第一标识，登录后才有 */
    uid: 0,
    /** 客服联系方式（运营端「平台设置」下发，未配置则不展示） */
    servicePhone: '',
    serviceWechat: '',
    faqs: [
      {
        id: 'order',
        title: '订单、支付与取消',
        open: true,
        text: '待付款订单可在订单详情取消；支付后由商家发货。未发货前如需取消，请在订单页发起退款，平台会协调商家处理。',
      },
      {
        id: 'refund',
        title: '退款与售后',
        open: false,
        text: '待发货可取消并退款；待收货或已完成订单可申请仅退款。商家审核后进入退款处理，进度以订单详情为准。',
      },
      {
        id: 'farmer',
        title: '农户认证与商家版',
        open: false,
        text: '先进入「我的 → 农户中心」提交认证；已有入驻码可直接认领店铺。认证并认领成功后，农户中心会显示「进入商家版」。',
      },
      {
        id: 'love',
        title: '爱心值与捐赠',
        open: false,
        text: '每日暖心获得的爱心值只能捐赠，不能换零钱或公益时长。捐赠时可选择具体农户店铺，记录会显示实际去向。',
      },
    ],
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'help' }, 'help');
    // 资料可能是缓存里的旧数据，但 userId 是稳定标识，缓存值可直接用
    const profile = userStore.getProfile();
    if (profile && profile.userId) this.setData({ uid: profile.userId });
    this.loadServiceInfo();
  },

  /** 客服联系方式：静默失败，未配置时整行不渲染 */
  loadServiceInfo: function () {
    const self = this;
    api.getContentConfig().then(function (c) {
      if (!c) return;
      self.setData({
        servicePhone: String(c.servicePhone || '').trim(),
        serviceWechat: String(c.serviceWechat || '').trim(),
      });
    }).catch(function () { /* 用空串兜底 */ });
  },

  /** 复制用户 ID：让用户把「我是谁」一秒钟交给客服，而不是描述昵称 */
  onCopyUid: function () {
    const uid = this.data.uid;
    if (!uid) {
      wx.showToast({ title: '登录后可查看', icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: String(uid),
      success: function () {
        track.track('help_copy_uid', {}, 'help');
      },
    });
  },

  onToggle: function (e) {
    const id = e.currentTarget.dataset.id;
    this.setData({
      faqs: this.data.faqs.map(function (item) {
        return Object.assign({}, item, { open: item.id === id ? !item.open : false });
      }),
    });
  },
});

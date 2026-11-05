/**
 * 证书发放动效（1105 反馈 item 6）
 *
 * 只做一件事：把「一笔捐赠换一张证书」这个后台动作，变成一个能看见的仪式 ——
 * 对折的纸缓缓向中间展开，四周有光。证书本体沿用 cert-list 的版式与字段。
 *
 * 底板取图不在这里：cert.photo 由服务端按定向农户给（定向捐赠 = 该农户的视频封面，
 * 公共池 = 公益默认图），前端不猜。
 */
Component({
  options: { styleIsolation: 'apply-shared' },

  properties: {
    show: { type: Boolean, value: false },
    cert: { type: Object, value: null },
  },

  data: {
    initial: '爱',
  },

  observers: {
    // 无头像时用昵称首字兜底（与 cert-list 同一口径）
    'cert': function (cert) {
      const name = (cert && cert.holderName) || '';
      this.setData({ initial: name ? name.slice(0, 1) : '爱' });
    },
  },

  methods: {
    noop: function () {},

    onClose: function () {
      this.triggerEvent('close');
    },

    onGoList: function () {
      this.triggerEvent('close');
      wx.navigateTo({ url: '/pages/cert-list/index' });
    },
  },
});

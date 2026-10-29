const money = require('../../utils/money');
const config = require('../../config/index');

/**
 * 门店卡片（M2 · LBS）
 *
 * 展示重点按「社区电商」优先级排：
 *   距离（最重要）> 配送能力（批次 4：全国快递）> 门店类型与营业时间
 * 助残老路径门店没有距离与门店语义，本组件只在社区路径使用。
 */
Component({
  options: { styleIsolation: 'apply-shared' },

  properties: {
    shop: { type: Object, value: {} },
    /** compact：首页横向滑动卡片；normal：列表整行 */
    mode: { type: String, value: 'normal' },
    from: { type: String, value: 'shop_list' },
  },

  data: {
    feeText: '',
    typeLabel: '',
    // 配送能力（批次 4：全国快递）
    canDelivery: false,
    // 距离
    distanceText: '',
    tierClass: '',
    tierLabel: '',
    showTier: false,
    scoreText: '',
    soldText: '',
  },

  observers: {
    shop: function (s) {
      if (!s || !s.shopId) return;
      const canDelivery = !!Number(s.deliveryEnabled);

      // 快递费文案：满额包邮 / 快递 ¥x
      let feeText = '';
      if (canDelivery) {
        const free = Number(s.freeDeliveryFen || 0);
        const fee = Number(s.deliveryFeeFen || 0);
        feeText = free > 0 ? '满 ' + money.fen2yuan(free) + ' 包邮' : '快递 ¥' + money.fen2yuan(fee);
      }

      const tier = typeof s.tier === 'number' ? s.tier : -1;
      this.setData({
        feeText: feeText,
        typeLabel: s.shopTypeLabel || config.const.SHOP_TYPE_LABEL[s.shopType] || '门店',
        canDelivery: canDelivery,
        distanceText: s.distanceText || '',
        tierClass: tier === 0 ? 't0' : tier === 1 ? 't1' : 't2',
        tierLabel: s.tierLabel || '',
        showTier: tier === 0 || tier === 1,
        scoreText: s.score ? Number(s.score).toFixed(1) : '5.0',
        soldText: s.soldCount ? '已售 ' + s.soldCount : '',
      });
    },
  },

  methods: {
    onTap: function () {
      // 同 goods-card：不用 tap，避免原生 tap 与自定义事件双触发
      this.triggerEvent('cardtap', {
        shopId: this.data.shop.shopId,
        from: this.data.from,
      });
    },

    onCall: function () {
      const phone = this.data.shop.phone;
      if (!phone) {
        wx.showToast({ title: '该门店未留电话', icon: 'none' });
        return;
      }
      wx.makePhoneCall({ phoneNumber: phone });
    },
  },
});
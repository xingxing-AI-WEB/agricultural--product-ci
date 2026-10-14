const money = require('../../utils/money');
const config = require('../../config/index');

/**
 * 门店卡片（M2 · LBS）
 *
 * 展示重点按「社区电商」优先级排：
 *   距离（最重要）> 履约能力（自提/配送）> 门店类型与营业时间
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
    // 履约能力
    canPickup: false,
    canDelivery: false,
    fulfillText: '',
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
      const canPickup = !!Number(s.pickupEnabled);
      const canDelivery = !!Number(s.deliveryEnabled);

      // 配送费文案：0 元显示「免配送费」，否则「配送 ¥x」
      let feeText = '';
      if (canDelivery) {
        const free = Number(s.freeDeliveryFen || 0);
        const fee = Number(s.deliveryFeeFen || 0);
        feeText = free > 0 ? '满 ' + money.fen2yuan(free) + ' 免配送费' : '配送 ¥' + money.fen2yuan(fee);
      }

      // 履约一句话：两种都支持就说「可自提可配送」，只有一种就直说
      let fulfillText = '';
      if (canPickup && canDelivery) fulfillText = '可自提 · 可配送';
      else if (canPickup) fulfillText = '仅到店自提';
      else if (canDelivery) fulfillText = '仅商家配送';

      const tier = typeof s.tier === 'number' ? s.tier : -1;
      this.setData({
        feeText: feeText,
        typeLabel: s.shopTypeLabel || config.SHOP_TYPE_LABEL[s.shopType] || '门店',
        canPickup: canPickup,
        canDelivery: canDelivery,
        fulfillText: fulfillText,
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
      this.triggerEvent('tap', {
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
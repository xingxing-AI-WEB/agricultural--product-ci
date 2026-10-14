const money = require('../../utils/money');

/** 首页 / 列表商品卡（gcard）：1:1 主图 + 左上角角标 + 2 行截断名称 + 价格 + 圆形加购 */
Component({
  options: { styleIsolation: 'apply-shared' },

  properties: {
    goods: { type: Object, value: {} },
    from: { type: String, value: 'home_rec' },
  },

  data: {
    priceText: '0.00',
    soldOut: false,
  },

  observers: {
    goods: function (g) {
      if (!g) return;
      this.setData({
        priceText: money.fen2yuan(g.price || 0),
        soldOut: typeof g.stock === 'number' && g.stock <= 0,
      });
    },
  },

  methods: {
    onTap: function () {
      if (this.data.soldOut) {
        wx.showToast({ title: '该商品暂时缺货', icon: 'none' });
        return;
      }
      this.triggerEvent('tap', { goodsId: this.data.goods.goodsId, from: this.data.from });
    },
    onAdd: function (e) {
      // catchtap 已阻止冒泡，不会进入详情
      if (this.data.soldOut) {
        wx.showToast({ title: '该商品暂时缺货', icon: 'none' });
        return;
      }
      this.triggerEvent('add', { goods: this.data.goods, from: this.data.from });
    },
  },
});

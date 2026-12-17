const money = require('../../utils/money');
const util = require('../../utils/util');

/** 分类页 / 列表页横向商品行（crow） */
Component({
  options: { styleIsolation: 'apply-shared' },

  properties: {
    goods: { type: Object, value: {} },
    from: { type: String, value: 'goods_list' },
    /**
     * 加购按钮开关。v2 起全站不做购物车（下单只走单品直购），默认关闭；
     * 留着这个属性是为了将来真要恢复加购时不必再改组件。
     */
    showAdd: { type: Boolean, value: false },
  },

  data: {
    priceText: '0.00',
    soldOut: false,
    /** QA 严重项：mainImage 是 /uploads/... 相对路径时拼 baseUrl，/assets 包内图保持原样 */
    picUrl: '',
  },

  observers: {
    goods: function (g) {
      if (!g) return;
      this.setData({
        priceText: money.fen2yuan(g.price || 0),
        // 商品级售罄以服务端为准（按 SKU 全无货判定）；老数据没有 soldOut 字段时回退 stock
        soldOut: typeof g.soldOut === 'boolean' ? g.soldOut : (typeof g.stock === 'number' && g.stock <= 0),
        picUrl: util.serverAssetUrl(g.mainImage || ''),
      });
    },
  },

  methods: {
    onTap: function () {
      // 自定义事件不能叫 tap：避免组件标签的 bind:tap 同时收到原生 tap 造成二次跳转
      this.triggerEvent('cardtap', { goodsId: this.data.goods.goodsId, from: this.data.from });
    },
    onAdd: function () {
      if (this.data.soldOut) {
        wx.showToast({ title: '该商品暂时缺货', icon: 'none' });
        return;
      }
      this.triggerEvent('add', { goods: this.data.goods, from: this.data.from });
    },
  },
});

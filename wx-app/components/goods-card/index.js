const money = require('../../utils/money');
const util = require('../../utils/util');

/** 首页 / 列表商品卡（gcard）：1:1 主图 + 左上角角标 + 2 行截断名称 + 价格。 */
Component({
  options: { styleIsolation: 'apply-shared' },

  properties: {
    goods: { type: Object, value: {} },
    from: { type: String, value: 'home_rec' },
    /** v2 全站无购物车，默认不显示加购按钮。 */
    showAdd: { type: Boolean, value: false },
    /** 农户故事页等需要「月销 + 好评率」的场景打开；列表默认保持原样 */
    showReview: { type: Boolean, value: false },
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
      if (this.data.soldOut) {
        wx.showToast({ title: '该商品暂时缺货', icon: 'none' });
        return;
      }
      // 自定义事件不能叫 tap：组件的 bind:tap 会同时收到原生 tap，
      // 父页面拿到没有 goodsId 的事件，会再跳一次「商品不存在」。
      this.triggerEvent('cardtap', { goodsId: this.data.goods.goodsId, from: this.data.from });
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

/**
 * 下单确认
 * - 来源：from=cart（购物车勾选项）/ from=buynow（单品直购）
 * - v0.4 社区电商：商品挂门店，下单必须选择「到店自提 / 商家配送」，
 *   费用与可用性由服务端口径决定（旧快递运费路径已移除）
 * - 防重复提交：按钮 loading + 幂等 token
 * - 支付：Mock 环境直接走支付成功分支；真实环境调起 wx.requestPayment
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const cart = require('../../store/cart');
const config = require('../../config/index');
const money = require('../../utils/money');
const track = require('../../utils/track');
const location = require('../../utils/location');

Page({
  data: {
    from: 'cart',
    items: [],
    address: null,
    totalText: '0.00',
    freightText: '0.00',
    payText: '0.00',
    freeShippingTip: '',
    remark: '',
    submitting: false,
    loading: true,
    totalFen: 0,
    freightFen: 0,
    payFen: 0,
    payAmountFen: 0,

    /* v0.4 履约 */
    isCommunity: false,
    shopId: 0,
    shopName: '',
    shopAddress: '',
    distanceText: '',
    distanceKnown: true,
    fulfillOptions: [],
    fulfillType: 0,
    fulfillTip: '',
    // 购物车跨店时的提示（本期不支持拆单）
    crossShopTip: '',
  },

  onLoad: function (query) {
    const q = query || {};
    this._from = q.from || 'cart';
    this._buyNow = {
      goodsId: q.goodsId || '',
      skuId: q.skuId || '',
      qty: parseInt(q.qty, 10) || 1,
    };
    this._idempotentKey = 'oc_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
    this.setData({ from: this._from });
    this.loadItems();
    this.loadAddress();
    track.track('page_view', { pageName: 'order_confirm', from: this._from }, 'order-confirm');
  },

  onShow: function () {
    const app = getApp();
    if (app.globalData && app.globalData.selectedAddress) {
      this.setData({ address: app.globalData.selectedAddress });
      app.globalData.selectedAddress = null;
      // 配送才需要地址，切换地址后重算配送费
      if (this.data.isCommunity) this.loadFulfillOptions();
    }
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  /* ---------------- 数据 ---------------- */

  loadItems: function () {
    const self = this;
    if (this._from === 'buynow') {
      const b = this._buyNow;
      return api
        .getGoodsDetail({ goodsId: b.goodsId })
        .then(function (g) {
          const sku = (g.skus || []).filter(function (s) { return String(s.skuId) === String(b.skuId); })[0] || (g.skus || [])[0];
          const items = [
            {
              goodsId: g.goodsId,
              skuId: sku.skuId,
              name: g.name,
              spec: sku.spec,
              image: (g.images || [])[0] || '',
              price: sku.price,
              qty: Math.min(b.qty, sku.stock),
              priceText: money.fen2yuan(sku.price),
              shopId: g.shopId || 0,
              isCommunity: !!g.isCommunity,
              fulfillTypes: g.fulfillTypes || [],
            },
          ];
          self._shop = g.shop || null;
          self.setItems(items);
        })
        .catch(function () {
          self.setData({ loading: false });
        });
    }

    const sel = cart.selectedItems().map(function (i) {
      return {
        goodsId: i.goodsId,
        skuId: i.skuId,
        name: i.name,
        spec: i.spec,
        image: i.image,
        price: i.price,
        qty: i.qty,
        priceText: money.fen2yuan(i.price),
        shopId: i.shopId || 0,
        isCommunity: !!i.isCommunity,
        fulfillTypes: i.fulfillTypes || [],
      };
    });
    this.setItems(sel);
    return Promise.resolve();
  },

  setItems: function (items) {
    this.setData({ items: items, loading: false }, function () {
      this.resolveFulfill();
      this.calcAmount();
    });
  },

  loadAddress: function () {
    const self = this;
    return api
      .getAddressList()
      .then(function (list) {
        const def = (list || []).filter(function (a) { return a.isDefault; })[0] || (list || [])[0] || null;
        self.setData({ address: self.data.address || def }, function () {
          if (self.data.isCommunity) self.loadFulfillOptions();
        });
      })
      .catch(function () {});
  },

  /**
   * 解析履约方式并做跨店检测
   * 本期不支持拆单：一旦混选多店，直接提示而不是静默失败
   */
  resolveFulfill: function () {
    const items = this.data.items || [];

    const noShop = items.filter(function (i) { return !i.shopId; });
    if (noShop.length) {
      this.setData({
        isCommunity: false,
        shopId: 0,
        fulfillOptions: [],
        fulfillType: 0,
        crossShopTip: '部分商品未关联门店，暂时无法下单',
      });
      return;
    }

    const shopIds = {};
    items.forEach(function (i) { shopIds[i.shopId] = 1; });
    const ids = Object.keys(shopIds);
    if (ids.length > 1) {
      this.setData({
        isCommunity: true,
        shopId: 0,
        fulfillOptions: [],
        fulfillType: 0,
        crossShopTip: '一次只能下单同一家门店的商品（当前选了 ' + ids.length + ' 家），请分开结算',
      });
      return;
    }

    this.setData({
      isCommunity: true,
      shopId: Number(ids[0]),
      shopName: (this._shop && this._shop.name) || '',
      shopAddress: (this._shop && this._shop.address) || '',
      crossShopTip: '',
    });
    this.loadFulfillOptions();
  },

  /** 拉取履约选项（服务端唯一口径：距离、起送价、配送费、门店能力） */
  loadFulfillOptions: function () {
    const self = this;
    if (!this.data.isCommunity || !this.data.shopId) return Promise.resolve();
    const loc = location.toParams(location.current());
    return api
      .getFulfillOptions({
        shopId: this.data.shopId,
        goodsAmountFen: this.data.totalFen,
        addressId: this.data.address ? this.data.address.addressId : '',
        lng: loc.lng,
        lat: loc.lat,
      })
      .then(function (res) {
        const options = res.options || [];
        // 默认推荐服务端给的方案；保持当前已选（若仍可用）
        let picked = self.data.fulfillType;
        const stillOk = options.filter(function (o) { return o.type === picked && o.available; })[0];
        if (!stillOk) picked = res.recommendType || (options.filter(function (o) { return o.available; })[0] || {}).type || 0;

        self.setData({
          fulfillOptions: options,
          fulfillType: picked,
          shopName: res.shopName || self.data.shopName,
          shopAddress: (res.address || self.data.shopAddress) || self.data.shopAddress,
          distanceText: res.distanceText || '',
          // 距离算不出来时把配送置灰，页面需要能解释原因（否则用户只看到「不可选」）
          distanceKnown: res.distanceKnown !== false,
        }, function () {
          self.calcAmount();
        });
      })
      .catch(function () {
        // 定位或网络异常时不阻塞下单，服务端仍会二次校验
        self.setData({ fulfillOptions: [], fulfillType: 0 });
      });
  },

  /** 金额试算（费用按所选履约方式取服务端给的费用） */
  calcAmount: function () {
    const total = this.data.items.reduce(function (s, i) { return s + i.price * i.qty; }, 0);
    const isCom = this.data.isCommunity && this.data.fulfillType > 0;
    let freight = 0;
    let freeTip = '';

    if (isCom) {
      const opt = (this.data.fulfillOptions || []).filter(function (o) {
        return o.type === this.data.fulfillType;
      }, this)[0];
      freight = opt && opt.available ? Number(opt.feeFen || 0) : 0;
      freeTip = opt ? opt.desc || '' : '';
    } else if (this.data.isCommunity) {
      freeTip = this.data.crossShopTip || '请选择履约方式';
    }

    const pay = total + freight;
    this.setData({
      totalFen: total,
      freightFen: freight,
      payFen: pay,
      totalText: money.fen2yuan(total),
      freightText: freight === 0 ? '免配送费' : money.fen2yuan(freight),
      payText: money.fen2yuan(pay),
      freeShippingTip: freeTip,
      fulfillTip: isCom && this.data.fulfillType === 1
        ? '自提免配送费，请到店出示自提码取货'
        : (isCom && this.data.fulfillType === 2
          ? (this.data.distanceText ? '门店距你约 ' + this.data.distanceText : '') + '，由门店配送上门'
          : ''),
    });
  },

  onRemarkInput: function (e) {
    this.setData({ remark: e.detail.value });
  },

  /* ---------------- 交互 ---------------- */

  onAddressTap: function () {
    wx.navigateTo({ url: '/pages/address-list/index?select=1' });
  },

  /** 选择履约方式 */
  onFulfillTap: function (e) {
    const type = Number(e.currentTarget.dataset.type);
    const opt = (this.data.fulfillOptions || []).filter(function (o) { return o.type === type; })[0];
    if (!opt) return;
    if (!opt.available) {
      wx.showToast({ title: opt.desc || '该方式不可用', icon: 'none' });
      return;
    }
    this.setData({ fulfillType: type }, this.calcAmount);
    track.track('fulfill_select', { type: type, orderAmount: this.data.totalFen }, 'order-confirm');
  },

  /** 打开门店详情（自提时看地址） */
  onShopTap: function () {
    if (!this.data.shopId) return;
    wx.navigateTo({ url: '/pages/shop-detail/index?shopId=' + this.data.shopId });
  },

  onSubmit: function () {
    const self = this;
    if (this.data.submitting) return;

    if (!this.data.items.length) {
      wx.showToast({ title: '没有可结算的商品', icon: 'none' });
      return;
    }

    // 社区路径：跨店 / 未选履约方式直接拦
    if (this.data.crossShopTip) {
      wx.showToast({ title: this.data.crossShopTip, icon: 'none' });
      return;
    }
    if (!this.data.fulfillType) {
      wx.showToast({ title: '请选择自提或配送', icon: 'none' });
      return;
    }

    // 配送必须选地址
    if (this.data.fulfillType === 2 && !this.data.address) {
      wx.showToast({ title: '配送需要收货地址，请先添加', icon: 'none' });
      wx.navigateTo({ url: '/pages/address-list/index?select=1' });
      return;
    }

    this.setData({ submitting: true });

    const loc = location.toParams(location.current());

    auth
      .ensureLogin()
      .then(function () {
        const payload = {
          items: self.data.items.map(function (i) {
            return { goodsId: i.goodsId, skuId: i.skuId, qty: i.qty };
          }),
          remark: self.data.remark,
          idempotentKey: self._idempotentKey,
          // 履约方式必传：1 到店自提 / 2 商家配送
          fulfillType: self.data.fulfillType,
          shopId: self.data.shopId,
          lng: loc.lng,
          lat: loc.lat,
        };
        if (self.data.fulfillType === 2 && self.data.address) {
          payload.addressId = self.data.address.addressId;
        }
        return api.createOrder(payload);
      })
      .then(function (res) {
        track.track('order_submit', {
          orderNo: res.orderNo,
          payAmount: res.payAmount,
          from: self._from,
          fulfillType: res.fulfillType,
        }, 'order-confirm');
        if (self._from === 'cart') cart.removeSelected();
        return self.mockPayOrRealPay(res);
      })
      .then(function (orderNo) {
        self.setData({ submitting: false });
        wx.redirectTo({ url: '/pages/order-detail/index?orderNo=' + orderNo });
      })
      .catch(function (err) {
        self.setData({ submitting: false });
        if (err && err.message) wx.showToast({ title: err.message, icon: 'none' });
      });
  },

  mockPayOrRealPay: function (res) {
    const orderNo = res.orderNo;
    if (config.mock.pay) {
      return new Promise(function (resolve) {
        wx.showLoading({ title: '支付中', mask: true });
        setTimeout(function () {
          api
            .payOrder({ orderNo: orderNo })
            .then(function () {
              wx.hideLoading();
              track.track('pay_result', { orderNo: orderNo, result: 'success' }, 'order-confirm');
              wx.showToast({ title: '支付成功', icon: 'success' });
              resolve(orderNo);
            })
            .catch(function () {
              wx.hideLoading();
              resolve(orderNo);
            });
        }, 700);
      });
    }

    // 真实微信支付：由服务端返回支付参数
    return new Promise(function (resolve) {
      wx.requestPayment({
        timeStamp: res.timeStamp,
        nonceStr: res.nonceStr,
        package: res.package,
        signType: res.signType || 'RSA',
        paySign: res.paySign,
        success: function () {
          resolve(orderNo);
        },
        fail: function () {
          track.track('pay_result', { orderNo: orderNo, result: 'fail' }, 'order-confirm');
          // 支付失败保持待付款，跳订单详情让用户继续支付
          resolve(orderNo);
        },
      });
    });
  },
});

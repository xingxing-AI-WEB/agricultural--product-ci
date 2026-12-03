/**
 * 下单确认
 * - 只支持单品直购：from=buynow（每个订单 = 一个店铺，不做购物车、不做跨店拆单）
 * - v0.4 社区电商：商品挂店铺，履约只剩「全国快递」（自提已删除），
 *   费用与可用性由服务端口径决定，页面不再调 wx.getLocation
 * - 防重复提交：按钮 loading + 幂等 token
 * - 支付：Mock 环境直接走支付成功分支；真实环境调起 wx.requestPayment
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const config = require('../../config/index');
const money = require('../../utils/money');
const track = require('../../utils/track');
// 地区文本去重（直辖市省名市名同名 → 压成「天津市武清区」）
const regionUtil = require('../../utils/region');

Page({
  data: {
    from: 'buynow',
    items: [],
    address: null,
    totalText: '0.00',
    freightText: '0.00',
    payText: '0.00',
    loveDeductEligible: false,
    loveDeductReason: '',
    loveDeductAvailableLove: 0,
    loveDeductMaxLove: 0,
    loveDeductMaxFen: 0,
    loveDeductMaxText: '0.00',
    useLoveDeduct: false,
    loveDeductFen: 0,
    loveDeductText: '0.00',
    /** 费用说明：只在别处说不清运费怎么算时才给值，避免和配送方式/顶部横幅重复 */
    feeNote: '',
    /** 配送方式文案 */
    fulfillText: '待选择',
    remark: '',
    submitting: false,
    loading: true,
    totalFen: 0,
    freightFen: 0,
    payFen: 0,
    payAmountFen: 0,

    /* v0.4 履约（批次 4：只剩全国快递） */
    isCommunity: false,
    shopId: 0,
    shopName: '',
    fulfillOptions: [],
    fulfillType: 0,
    fulfillTip: '',
    // 无法下单的原因（商品没有可发货店铺时使用）
    crossShopTip: '',
  },

  onLoad: function (query) {
    const q = query || {};
    this._from = q.from || 'buynow';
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
      this.setData({ address: this.normalizeAddress(app.globalData.selectedAddress) });
      app.globalData.selectedAddress = null;
      // 配送才需要地址，切换地址后重算配送费（一单一店，单店重算）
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
          // P0 修复（2026-11-05）：商品已下架/无 SKU 时 sku 为 undefined，
          // 下一行 sku.skuId 抛错被 catch 吞掉 → 页面白屏无提示。
          const sku = (g.skus || []).filter(function (s) { return String(s.skuId) === String(b.skuId); })[0] || (g.skus || [])[0];
          if (!sku) {
            self.setData({ loading: false });
            wx.showToast({ title: '这件已下架，或规格已停售', icon: 'none', duration: 2000 });
            setTimeout(function () { wx.navigateBack({ delta: 1 }); }, 900);
            return;
          }
          const items = [
            {
              goodsId: g.goodsId,
              skuId: sku.skuId,
              name: g.name,
              spec: sku.spec,
              image: (g.images || [])[0] || '',
              price: sku.price,
              weightG: Number(g.weightG || 0),
              qty: Math.min(b.qty, sku.stock),
              priceText: money.fen2yuan(sku.price),
              shopId: g.shopId || 0,
              shopName: (g.shop && g.shop.name) || g.farmerName || '',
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

    // 既不是购物车也不是直购：一律当作缺参，别渲染一个空结算页
    this.setData({ loading: false });
    wx.showToast({ title: '商品信息不全，请重新选择', icon: 'none' });
    return Promise.resolve();
  },

  setItems: function (items) {
    const self = this;
    this.setData({ items: items, loading: false }, function () {
      self.resolveFulfill();
      self.calcAmount();
      // 抵扣与商品行强相关（逐行按各行比例算），商品一变就得重新问服务端
      self.loadOrderQuote();
    });
  },

  /**
   * 收货地址展示前统一去重地区文本：
   * 老地址里可能存着「天津市 天津市 武清区」这类重复省市（直辖市省名市名同名），
   * 不去重就会在订单确认页原样显示出来。
   */
  normalizeAddress: function (addr) {
    if (!addr) return addr;
    addr.region = regionUtil.dedupeRegionText(addr.region);
    return addr;
  },

  loadAddress: function () {
    const self = this;
    return api
      .getAddressList()
      .then(function (list) {
        const def = (list || []).filter(function (a) { return a.isDefault; })[0] || (list || [])[0] || null;
        self.setData({ address: self.normalizeAddress(self.data.address || def) }, function () {
          if (self.data.isCommunity) self.loadFulfillOptions();
        });
      })
      .catch(function () {});
  },

  /** 货款合计（只认当前 items，避免首次加载时 totalFen 还是 0 就去问运费） */
  itemsTotalFen: function () {
    return (this.data.items || []).reduce(function (s, i) {
      return s + Number(i.price || 0) * Number(i.qty || 0);
    }, 0);
  },

  /** 总重量（克），与货款口径一起传给履约试算 */
  itemsWeightG: function () {
    return (this.data.items || []).reduce(function (s, i) {
      return s + Number(i.weightG || 0) * Number(i.qty || 0);
    }, 0);
  },

  /**
   * 解析履约方式（一单一店：直接拉该店履约选项，不再有跨店分组）
   */
  resolveFulfill: function () {
    const items = this.data.items || [];

    const noShop = items.filter(function (i) { return !i.shopId; });
    if (noShop.length) {
      const names = noShop.slice(0, 2).map(function (i) { return '「' + i.name + '」'; }).join('');
      this.setData({
        isCommunity: false,
        shopId: 0,
        fulfillOptions: [],
        fulfillType: 0,
        shopName: '',
        crossShopTip: names + (noShop.length > 2 ? '等商品' : '商品')
          + '还没有能发货的店铺，暂时下不了单。已请平台尽快补上，请稍后再试。',
      });
      return;
    }

    const first = items[0] || {};
    const self = this;
    this.setData({
      isCommunity: true,
      shopId: Number(first.shopId || 0),
      shopName: first.shopName || (this._shop && this._shop.name) || '',
      crossShopTip: '',
    }, function () {
      self.loadFulfillOptions();
    });
  },

  /** 拉取履约选项（服务端唯一口径：起送价、快递费、店铺能力；页面不再上报定位） */
  loadFulfillOptions: function () {
    const self = this;
    if (!this.data.isCommunity || !this.data.shopId) return Promise.resolve();
    return api
      .getFulfillOptions({
        shopId: this.data.shopId,
        goodsAmountFen: this.itemsTotalFen(),
        weightG: this.itemsWeightG(),
        addressId: this.data.address ? this.data.address.addressId : '',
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
        }, function () {
          self.calcAmount();
        });
      })
      .catch(function () {
        // 网络异常时不阻塞下单：兜底「全国快递」可提交态（与跨店拆单失败口径一致），
        // 运费按 0 展示并注明以服务端为准，服务端下单时仍会二次校验
        self.setData({
          fulfillType: config.const.FULFILL.DELIVERY,
          fulfillOptions: [
            {
              type: config.const.FULFILL.DELIVERY,
              name: config.const.FULFILL_TEXT[config.const.FULFILL.DELIVERY],
              available: true,
              feeFen: 0,
              desc: '运费暂时没算出来，下单时会重新核算',
            },
          ],
        }, function () {
          self.calcAmount();
        });
      });
  },

  /** 金额试算（一单一店：取所选履约方式的运费） */
  calcAmount: function () {
    const total = this.data.items.reduce(function (s, i) { return s + i.price * i.qty; }, 0);
    const isCom = this.data.isCommunity;
    const ft = this.data.fulfillType;
    let freight = 0;
    let feeNote = '';
    let fulfillTip = '';

    if (isCom && ft > 0) {
      const opt = (this.data.fulfillOptions || []).filter(function (o) {
        return o.type === ft;
      }, this)[0];
      freight = opt && opt.available ? Number(opt.feeFen || 0) : 0;
      // 运费口径（含满额包邮）就写在所选配送方式下面，费用说明再抄一遍是重复
      fulfillTip = '商家接单后由产地发出，快递配送上门';
    } else if (isCom) {
      // 单店但履约选项还没回来：此时别处说不出运费怎么算，这句才有价值
      feeNote = '快递费按店铺标准收取';
      fulfillTip = '';
    } else {
      // 没有店铺归属（数据未配全）：把原因写在这里，不留一块空白
      feeNote = '暂时没有可选的配送方式';
    }

    // 爱心值抵扣只抵货款，不抵运费。
    const loveDeduct = Math.min(Number(this.data.loveDeductFen || 0), total);
    const pay = Math.max(0, total - loveDeduct) + freight;
    this.setData({
      totalFen: total,
      freightFen: freight,
      payFen: pay,
      totalText: money.fen2yuan(total),
      loveDeductText: money.fen2yuan(loveDeduct),
      freightText: freight === 0 ? '包邮' : money.fen2yuan(freight),
      payText: money.fen2yuan(pay),
      feeNote: feeNote,
      fulfillTip: fulfillTip,
      fulfillText: ft === 2 ? '快递配送' : (isCom ? '待选择' : '暂不可用'),
    });
  },

  /**
   * 拉订单试算（服务端唯一口径）。
   * 仅爱心推广员或商家购买他人商品时，服务端会返回可用的爱心值抵扣额度。
   */
  loadOrderQuote: function () {
    const self = this;
    const toPayload = function (arr) {
      return (arr || []).map(function (i) {
        return { goodsId: i.goodsId, skuId: i.skuId, qty: i.qty };
      });
    };
    const items = toPayload(this.data.items);
    if (!items.length) return Promise.resolve();

    return api
      .quoteOrder({ items: items })
      .then(function (res) {
        const data = res || {};
        self.setData(
          {
            loveDeductEligible: !!data.loveDeduct && data.loveDeduct.eligible,
            loveDeductAvailableLove: Number((data.loveDeduct || {}).availableLove || 0),
            loveDeductMaxLove: Number((data.loveDeduct || {}).maxLove || 0),
            loveDeductMaxFen: Number((data.loveDeduct || {}).maxFen || 0),
            loveDeductMaxText: money.fen2yuan(Number((data.loveDeduct || {}).maxFen || 0)),
            loveDeductReason: String((data.loveDeduct || {}).reason || ''),
            useLoveDeduct: !!self.data.useLoveDeduct && !!data.loveDeduct.eligible,
            loveDeductFen: self.data.useLoveDeduct && data.loveDeduct.eligible
              ? Number(data.loveDeduct.maxFen || 0) : 0,
          },
          function () {
            self.calcAmount();
          }
        );
        return res;
      })
      .catch(function () {
        self.setData({
          loveDeductEligible: false,
          loveDeductMaxLove: 0,
          loveDeductMaxFen: 0,
          loveDeductMaxText: '0.00',
          loveDeductReason: '',
          useLoveDeduct: false,
          loveDeductFen: 0,
        }, function () {
          self.calcAmount();
        });
        return null;
      });
  },

  onRemarkInput: function (e) {
    this.setData({ remark: e.detail.value });
  },

  onLoveDeductChange: function (e) {
    const checked = !!(e && e.detail && e.detail.value);
    if (checked && !this.data.loveDeductEligible) {
      wx.showToast({
        title: this.data.loveDeductReason || '当前没有可用于抵扣的可兑爱心值',
        icon: 'none',
      });
      return;
    }
    this.setData({
      useLoveDeduct: checked,
      loveDeductFen: checked ? Number(this.data.loveDeductMaxFen || 0) : 0,
    }, () => this.calcAmount());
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
      wx.showToast({ title: opt.desc || '这个方式暂时不可用', icon: 'none' });
      return;
    }
    this.setData({ fulfillType: type });
    this.calcAmount();
    track.track('fulfill_select', { type: type, orderAmount: this.data.totalFen }, 'order-confirm');
  },

  /**
   * 门店行点击
   *
   * v2 起没有门店列表页：一家农户就是一个发货点，门店跟着商品走（原型的「她的店」）。
   * 所以这里不再提供换店 —— 换了店就不是她家的货了。点一下只说清楚这件事。
   */
  onSubmit: function () {
    const self = this;
    if (this.data.submitting) return;

    if (!this.data.items.length) {
      wx.showToast({ title: '没有可下单的商品', icon: 'none' });
      return;
    }

    // 只有「商品没有发货店铺」才是真的下不了单
    if (this.data.crossShopTip) {
      // 用弹窗而不是 Toast：这段话说的是「为什么下不了单」，两行 Toast 会被截断
      wx.showModal({
        title: '暂时无法下单',
        content: this.data.crossShopTip,
        showCancel: false,
        confirmText: '知道了',
        confirmColor: '#2F5C46',
      });
      return;
    }

    if (!this.data.fulfillType) {
      wx.showToast({ title: '请选择配送方式', icon: 'none' });
      return;
    }

    const needAddress = Number(this.data.fulfillType) === 2;
    if (needAddress && !this.data.address) {
      wx.showToast({ title: '快递配送需要收货地址，请先添加', icon: 'none' });
      wx.navigateTo({ url: '/pages/address-list/index?select=1' });
      return;
    }

    this.setData({ submitting: true });

    auth
      .ensureLogin()
      .then(function () {
        const payload = {
          items: self.data.items.map(function (i) {
            return { goodsId: i.goodsId, skuId: i.skuId, qty: i.qty };
          }),
          remark: self.data.remark,
          idempotentKey: self._idempotentKey,
          // 履约方式必传：2 全国快递（1 自提已下线，服务端会拒绝）
          fulfillType: self.data.fulfillType,
          shopId: self.data.shopId,
          useLoveDeduct: !!self.data.useLoveDeduct,
        };
        if (self.data.fulfillType === 2 && self.data.address) {
          payload.addressId = self.data.address.addressId;
        }
        return api.createOrder(payload);
      })
      .then(function (res) {
        if (res && res.__done) return null;
        track.track('order_submit', {
          orderNo: res.orderNo,
          payAmount: res.payAmount,
          from: self._from,
          fulfillType: res.fulfillType,
        }, 'order-confirm');
        return self.mockPayOrRealPay(res);
      })
      .then(function (r) {
        if (!r) return;
        const orderNo = r.orderNo;
        self.setData({ submitting: false });
        // 支付完成先进「助农凭证」：这一屏是整套体验的收口（原型 v2）。
        // P0 修复（2026-11-05）：支付取消/失败不再进成功凭证页（用户没付钱
        // 却看到「支付成功·这一单帮到了…」是误导），改跳订单详情继续支付。
        if (r.paid) {
          wx.redirectTo({ url: '/pages/pay-result/index?orderNo=' + orderNo });
        } else {
          wx.showToast({
            title: r.paying ? '支付结果确认中，请稍后刷新' : '支付未完成，可在订单中继续支付',
            icon: 'none',
            duration: 2200,
          });
          setTimeout(function () {
            wx.redirectTo({ url: '/pages/order-detail/index?orderNo=' + orderNo });
          }, 600);
        }
      })
      .catch(function (err) {
        self.setData({ submitting: false });
        if (err && err.message) wx.showToast({ title: err.message, icon: 'none' });
      });
  },

  /** 统一返回 { orderNo, paid }：paid=false 时由调用方跳订单详情而非成功凭证页 */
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
              resolve({ orderNo: orderNo, paid: true });
            })
            .catch(function () {
              wx.hideLoading();
              track.track('pay_result', { orderNo: orderNo, result: 'fail' }, 'order-confirm');
              resolve({ orderNo: orderNo, paid: false });
            });
        }, 700);
      });
    }

    // 真实微信支付：先由服务端下单并签名，客户端不自行拼接支付参数。
    return new Promise(function (resolve) {
      api.preparePayment({ orderNo: orderNo })
        .then(function (pay) {
          wx.requestPayment({
            timeStamp: pay.timeStamp,
            nonceStr: pay.nonceStr,
            package: pay.package,
            signType: pay.signType || 'RSA',
            paySign: pay.paySign,
            success: function () {
              // 支付成功只表示调起成功，订单状态以服务端支付通知为准。
              resolve({ orderNo: orderNo, paid: false, paying: true });
            },
            fail: function () {
              track.track('pay_result', { orderNo: orderNo, result: 'fail' }, 'order-confirm');
              resolve({ orderNo: orderNo, paid: false });
            },
          });
        })
        .catch(function () {
          resolve({ orderNo: orderNo, paid: false });
        });
    });
  },
});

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
const money = require('../../utils/money');
const track = require('../../utils/track');
// 统一支付入口：mode 由服务端 /payment/prepare 下发（QA 严重项修复，
// 此前本页自己分支客户端 config.mock.pay）
const payment = require('../../utils/payment');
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
    /** 首屏商品/地址拉取失败（2026-12-07）：true 时整页显示重试态 */
    loadFailed: false,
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
    // 运费是否已由服务端成功计算；失败/加载中不得用 0 元兜底成“包邮”
    fulfillReady: false,
    fulfillError: '',
    // 金额是否可展示/提交（运费计算失败时为 false，禁止用 0 元伪装包邮）
    amountReady: true,
    // 无法下单的原因（商品没有可发货店铺时使用）
    crossShopTip: '',
  },

  onLoad: function (query) {
    const q = query || {};
    this._from = q.from || 'buynow';
    // 内容归因（S3）：来源故事视频 id，下单时随订单定格
    this._sourceStoryVideoId = q.storyVideoId || '';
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

  /**
   * 重试（2026-12-07）：首屏失败后由 wxml 的重试按钮调用。
   * 只重跑数据加载，不改已选地址/备注。
   */
  onRetry: function () {
    this.setData({ loadFailed: false, loading: true });
    this.loadItems();
    this.loadAddress();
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
          /*
           * 2026-12-07：原来只 setData({loading:false})，用户看到的是
           * 一个「合计 ¥0.00 + 提交订单」的空结算页，点提交才被拦。
           * 现在置 loadFailed，wxml 渲染整页重试态。
           */
          self.setData({ loading: false, loadFailed: true });
        });
    }

    // 既不是购物车也不是直购：一律当作缺参，别渲染一个空结算页
    this.setData({ loading: false, loadFailed: true });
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
    const seq = (this._fulfillSeq = (this._fulfillSeq || 0) + 1);
    this.setData({ fulfillReady: false, fulfillError: '', amountReady: false }, function () {
      self.calcAmount();
    });
    return api
      .getFulfillOptions({
        shopId: this.data.shopId,
        goodsAmountFen: this.itemsTotalFen(),
        weightG: this.itemsWeightG(),
        addressId: this.data.address ? this.data.address.addressId : '',
      })
      .then(function (res) {
        if (seq !== self._fulfillSeq) return;
        const options = res.options || [];
        // 默认推荐服务端给的方案；保持当前已选（若仍可用）
        let picked = self.data.fulfillType;
        const stillOk = options.filter(function (o) { return o.type === picked && o.available; })[0];
        if (!stillOk) picked = res.recommendType || (options.filter(function (o) { return o.available; })[0] || {}).type || 0;

        self.setData({
          fulfillOptions: options,
          fulfillType: picked,
          shopName: res.shopName || self.data.shopName,
          fulfillReady: true,
        }, function () {
          self.calcAmount();
        });
      })
      .catch(function () {
        if (seq !== self._fulfillSeq) return;
        // 网络异常时仍给出可重试状态，但不能伪造 0 元运费让用户误以为包邮
        self.setData({
          fulfillType: 0,
          fulfillOptions: [],
          fulfillReady: false,
          fulfillError: '运费暂时无法计算，请重试',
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
    const selectedOpt = (this.data.fulfillOptions || []).filter(function (o) {
      return o.type === ft;
    }, this)[0];
    const hasSelected = !!(selectedOpt && selectedOpt.available);
    const amountReady = !isCom || (this.data.fulfillReady && ft > 0 && hasSelected);
    let freight = 0;
    let feeNote = '';
    let fulfillTip = '';

    if (isCom && !this.data.fulfillReady) {
      feeNote = this.data.fulfillError || '运费暂时无法计算，请稍后重试';
      fulfillTip = '';
    } else if (isCom && hasSelected) {
      freight = Number(selectedOpt.feeFen || 0);
      // 运费口径（含满额包邮）就写在所选配送方式下面，费用说明再抄一遍是重复
      fulfillTip = '商家接单后由产地发出，快递配送上门';
    } else if (isCom) {
      feeNote = ft > 0 ? '该配送方式暂时不可用' : '请选择配送方式';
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
      payFen: amountReady ? pay : 0,
      payAmountFen: amountReady ? pay : 0,
      amountReady: amountReady,
      totalText: money.fen2yuan(total),
      loveDeductText: money.fen2yuan(loveDeduct),
      freightText: amountReady ? (freight === 0 ? '包邮' : money.fen2yuan(freight)) : '待计算',
      payText: amountReady ? money.fen2yuan(pay) : '--',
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

    if (this.data.isCommunity && !this.data.fulfillReady) {
      wx.showToast({ title: this.data.fulfillError || '运费暂时无法计算，请重试', icon: 'none' });
      this.loadFulfillOptions();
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
        // 内容归因（S3）：来源视频（有则带，服务端会校验是否已发布）
        if (self._sourceStoryVideoId) {
          payload.sourceStoryVideoId = Number(self._sourceStoryVideoId);
        }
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
        // QA 严重项修复：paying（收银台调起成功、等服务端通知）此前直接跳订单详情，
        // 「助农凭证」页在真实支付链路里永远到不了 —— 现在统一进 pay-result，
        // 由该页轮询 receipt（服务端支付通知到达后快照才存在）。
        if (r.paid || r.paying) {
          wx.redirectTo({ url: '/pages/pay-result/index?orderNo=' + orderNo + '&paying=' + (r.paying ? '1' : '0') });
        } else {
          wx.showToast({
            title: r.cancelled ? '已取消支付' : '支付未完成，可在订单中继续支付',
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

  /**
   * 统一支付入口（QA 严重项修复）：
   * 此前本页自己分支 `config.mock.pay`（客户端开关）而不是服务端 pay.mode ——
   * 生产环境一旦客户端配置残留 mock 分支，真实支付单会被当 mock 单处理。
   * 现在统一走 utils/payment.js 的 requestPayment：mode 由服务端
   * /payment/prepare 下发（mock → 服务端模拟通知；wechat → wx.requestPayment）。
   */
  mockPayOrRealPay: function (res) {
    const orderNo = res.orderNo;
    return payment.requestPayment(orderNo).then(function (r) {
      if (r.paid) track.track('pay_result', { orderNo: orderNo, result: 'success' }, 'order-confirm');
      return r;
    });
  },
});

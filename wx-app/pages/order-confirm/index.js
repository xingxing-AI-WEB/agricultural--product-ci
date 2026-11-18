/**
 * 下单确认
 * - 来源：from=buynow（单品直购）/ from=cart（购物车勾选，可跨店）
 * - 跨店：购物车允许多家店铺商品共存，结算时按 shopId 拆单；
 *   页面按店铺分组展示「共 N 家店铺 / 每店小计 / 合计运费」，
 *   提交走 batch-create + batch-pay（单店仍走原 create/pay）
 * - v0.4 社区电商：商品挂店铺，批次 4 起履约只剩「全国快递」（自提已删除），
 *   费用与可用性由服务端口径决定，页面不再调 wx.getLocation
 * - 防重复提交：按钮 loading + 幂等 token
 * - 支付：Mock 环境直接走支付成功分支；真实环境调起 wx.requestPayment
 */

const api = require('../../api/mp');
const auth = require('../../utils/auth');
const cart = require('../../store/cart');
const config = require('../../config/index');
const money = require('../../utils/money');
const track = require('../../utils/track');

Page({
  data: {
    from: 'buynow',
    items: [],
    address: null,
    totalText: '0.00',
    freightText: '0.00',
    payText: '0.00',
    /** 自购抵扣（推广员复购时佣金池抵货款，只抵货款不抵快递费） */
    deductFen: 0,
    deductText: '0.00',
    selfBuy: false,
    loveDeductEligible: false,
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
    // 跨店拆单：多店时按 shopId 分组，每组一单、独立算运费
    multiShop: false,
    shopCount: 0,
    shopGroups: [],
    freightTotalFen: 0,
    freightTotalText: '0.00',
    // 无法下单的原因（仅商铺归属缺失时使用；跨店已支持，不再拦截）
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
      this.setData({ address: app.globalData.selectedAddress });
      app.globalData.selectedAddress = null;
      // 配送才需要地址，切换地址后重算配送费（跨店要逐店重算）
      if (this.data.multiShop) this.loadMultiShopFulfill();
      else if (this.data.isCommunity) this.loadFulfillOptions();
    }
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  /* ---------------- 数据 ---------------- */

  loadItems: function () {
    const self = this;
    if (this._from === 'cart') {
      const selected = cart.selectedItems();
      if (!selected.length) {
        this.setData({ loading: false });
        wx.showToast({ title: '购物车里没有勾选的商品', icon: 'none' });
        return Promise.resolve();
      }
      const items = selected.map(function (i) {
        return {
          goodsId: i.goodsId,
          skuId: i.skuId,
          name: i.name,
          spec: i.spec,
          image: i.image,
          price: i.price,
          weightG: Number(i.weightG || 0),
          qty: Number(i.qty || 1),
          priceText: money.fen2yuan(i.price),
          shopId: Number(i.shopId || 0),
          shopName: i.farmerName || '',
          isCommunity: Number(i.shopId || 0) > 0,
          fulfillTypes: i.fulfillTypes || [],
        };
      });
      self.setItems(items);
      // 购物车里的价格/库存/门店归属可能已过期，静默用服务端口径刷新一次
      return self.refreshItemsFromServer();
    }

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

  /** 用服务端口径（goods/batch）刷新购物车条目的门店归属 / 履约能力 / 实时价 */
  refreshItemsFromServer: function () {
    const self = this;
    const items = this.data.items || [];
    if (!items.length) return Promise.resolve();
    const ids = items.map(function (i) { return i.goodsId; });
    return api
      .getGoodsBatch({ goodsIds: ids.join(',') })
      .then(function (map) {
        const fresh = self.data.items.map(function (i) {
          const g = (map || {})[i.goodsId];
          if (!g) return i;
          const sku = (g.skus || []).filter(function (s) { return String(s.skuId) === String(i.skuId); })[0];
          const price = sku ? sku.price : i.price;
          const shopId = Number(g.shopId || 0);
          return Object.assign({}, i, {
            name: g.name || i.name,
            image: g.mainImage || i.image,
            price: price,
            weightG: Number(g.weightG || i.weightG || 0),
            priceText: money.fen2yuan(price),
            shopId: shopId,
            isCommunity: shopId > 0,
            fulfillTypes: g.fulfillTypes || [],
          });
        });
        // 门店归属/履约方式/金额变了就要重拉履约选项（包邮门槛按货款判断）
        const needRefresh = fresh.some(function (f, idx) {
          const old = items[idx] || {};
          return Number(f.shopId) !== Number(old.shopId)
            || Number(f.price) !== Number(old.price)
            || Number(f.qty) !== Number(old.qty)
            || String((f.fulfillTypes || []).join(',')) !== String((old.fulfillTypes || []).join(','));
        });
        self.setData({ items: fresh }, function () {
          // 跨店分组的小计/重量也依赖实时价，价格一变就要重建分组
          if (needRefresh || self.data.multiShop) self.resolveFulfill();
          else self.calcAmount();
          self.loadSelfBuyQuote();
        });
      })
      .catch(function () {
        // 刷新失败不阻塞：按本地数据继续（服务端下单时还会再校验一次）
      });
  },

  setItems: function (items) {
    const self = this;
    this.setData({ items: items, loading: false }, function () {
      self.resolveFulfill();
      self.calcAmount();
      // 抵扣与商品行强相关（逐行按各行比例算），商品一变就得重新问服务端
      self.loadSelfBuyQuote();
    });
  },

  loadAddress: function () {
    const self = this;
    return api
      .getAddressList()
      .then(function (list) {
        const def = (list || []).filter(function (a) { return a.isDefault; })[0] || (list || [])[0] || null;
        self.setData({ address: self.data.address || def }, function () {
          if (self.data.multiShop) self.loadMultiShopFulfill();
          else if (self.data.isCommunity) self.loadFulfillOptions();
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

  /** 按 shopId 分组：每组 = 一个待拆订单（同店商品合并，跨店各自成单） */
  buildShopGroups: function (items) {
    const map = {};
    (items || []).forEach(function (i) {
      const sid = Number(i.shopId || 0);
      if (!map[sid]) {
        map[sid] = {
          shopId: sid,
          shopName: i.shopName || i.farmerName || '',
          items: [],
          totalFen: 0,
          weightG: 0,
          fulfillType: 0,
          fulfillText: '待选择',
          freightFen: 0,
          freightText: '0.00',
          feeNote: '',
        };
      }
      const g = map[sid];
      g.items.push(i);
      g.totalFen += Number(i.price || 0) * Number(i.qty || 0);
      g.weightG += Number(i.weightG || 0) * Number(i.qty || 0);
      if (!g.shopName) g.shopName = i.shopName || i.farmerName || '';
    });
    return Object.keys(map).map(function (k) {
      const g = map[k];
      g.totalText = money.fen2yuan(g.totalFen);
      if (!g.shopName) g.shopName = '店铺 ' + g.shopId;
      return g;
    });
  },

  /**
   * 解析履约方式并按店铺分组
   * - 单店：沿用原逻辑，拉该店履约选项
   * - 多店：不再拦截，按 shopId 分组后逐店拉运费，页面展示「共 N 家店铺」
   */
  resolveFulfill: function () {
    const items = this.data.items || [];

    const noShop = items.filter(function (i) { return !i.shopId; });
    if (noShop.length) {
      const names = noShop.slice(0, 2).map(function (i) { return '「' + i.name + '」'; }).join('');
      this.setData({
        isCommunity: false,
        multiShop: false,
        shopCount: 0,
        shopGroups: [],
        shopId: 0,
        fulfillOptions: [],
        fulfillType: 0,
        shopName: '',
        crossShopTip: names + (noShop.length > 2 ? '等商品' : '商品')
          + '还没有能发货的店铺，暂时下不了单。已请平台尽快补上，请稍后再试。',
      });
      return;
    }

    const groups = this.buildShopGroups(items);
    const multi = groups.length > 1;
    const first = groups[0] || {};
    const self = this;
    this.setData({
      isCommunity: true,
      multiShop: multi,
      shopCount: groups.length,
      shopGroups: groups,
      shopId: multi ? 0 : Number(first.shopId || 0),
      shopName: multi ? '' : (first.shopName || (this._shop && this._shop.name) || ''),
      crossShopTip: '',
    }, function () {
      if (multi) self.loadMultiShopFulfill();
      else self.loadFulfillOptions();
    });
  },

  /**
   * 跨店：逐店拉履约选项，算出每店运费与合计运费。
   * 任一店失败时保留「全国快递」可提交态，运费按 0 展示并注明以服务端为准，
   * 不让一次试算失败把整页卡死（服务端下单时仍会二次计算）。
   */
  loadMultiShopFulfill: function () {
    const self = this;
    const groups = this.data.shopGroups || [];
    if (!groups.length) return Promise.resolve();
    const addressId = this.data.address ? this.data.address.addressId : '';
    return Promise.all(groups.map(function (g) {
      return api
        .getFulfillOptions({
          shopId: g.shopId,
          goodsAmountFen: g.totalFen,
          weightG: g.weightG,
          addressId: addressId,
        })
        .catch(function () { return null; });
    })).then(function (resList) {
      const next = groups.map(function (g, idx) {
        const res = resList[idx];
        if (!res) {
          return Object.assign({}, g, {
            fulfillType: config.const.FULFILL.DELIVERY,
            fulfillText: config.const.FULFILL_TEXT[config.const.FULFILL.DELIVERY],
            freightFen: 0,
            freightText: '0.00',
            feeNote: '运费暂时没算出来，提交时会重新核算',
          });
        }
        const options = res.options || [];
        const first = options[0] || {};
        const picked = options.filter(function (o) { return o.available; })[0];
        if (!picked) {
          // 该店暂停营业 / 不支持快递：与单店口径一致，保持不可提交，并把原因写清楚
          return Object.assign({}, g, {
            shopName: res.shopName || g.shopName,
            fulfillType: 0,
            fulfillText: '暂不可配送',
            freightFen: 0,
            freightText: '0.00',
            feeNote: first.desc || '该店铺暂不可配送',
          });
        }
        const fee = Number(picked.feeFen || 0);
        return Object.assign({}, g, {
          shopName: res.shopName || g.shopName,
          fulfillType: picked.type || config.const.FULFILL.DELIVERY,
          fulfillText: picked.name || config.const.FULFILL_TEXT[picked.type] || '快递配送',
          freightFen: fee,
          freightText: money.fen2yuan(fee),
          // 本店运费那一行已经报了数，note 只留服务端给的口径说明（如「再买 ¥X 包邮」）
          feeNote: picked.desc || '',
        });
      });
      const totalFreight = next.reduce(function (s, g) { return s + Number(g.freightFen || 0); }, 0);
      self.setData({
        shopGroups: next,
        shopCount: next.length,
        freightTotalFen: totalFreight,
        freightTotalText: money.fen2yuan(totalFreight),
      }, function () {
        self.calcAmount();
      });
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

  /** 金额试算（单店取所选履约方式；跨店汇总各店独立运费） */
  calcAmount: function () {
    const total = this.data.items.reduce(function (s, i) { return s + i.price * i.qty; }, 0);
    const isCom = this.data.isCommunity;
    const multi = this.data.multiShop;
    const ft = this.data.fulfillType;
    let freight = 0;
    let feeNote = '';
    let fulfillTip = '';

    if (multi) {
      freight = (this.data.shopGroups || []).reduce(function (s, g) {
        return s + Number(g.freightFen || 0);
      }, 0);
      // 拆单规则顶部横幅已经说过一遍，这里不再复述
      fulfillTip = '商家接单后由产地发出，快递配送上门';
    } else if (isCom && ft > 0) {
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

    // 自购抵扣与爱心值抵扣都只抵货款，两者由服务端保证互斥。
    const deduct = Math.min(Number(this.data.deductFen || 0), total);
    const loveDeduct = Math.min(Number(this.data.loveDeductFen || 0), Math.max(0, total - deduct));
    const pay = Math.max(0, total - deduct - loveDeduct) + freight;
    this.setData({
      totalFen: total,
      freightFen: freight,
      freightTotalFen: freight,
      payFen: pay,
      totalText: money.fen2yuan(total),
      deductText: money.fen2yuan(deduct),
      loveDeductText: money.fen2yuan(loveDeduct),
      freightText: freight === 0 ? '包邮' : money.fen2yuan(freight),
      freightTotalText: money.fen2yuan(freight),
      payText: money.fen2yuan(pay),
      feeNote: feeNote,
      fulfillTip: fulfillTip,
      fulfillText: multi ? '快递配送（按店发货）'
        : (ft === 2 ? '快递配送' : (isCom ? '待选择' : '暂不可用')),
    });
  },

  /**
   * 拉自购抵扣（服务端唯一口径）
   *
   * 抵扣是「逐行 × 该行命中的佣金池比例」，L2/L3 单品覆盖会让各行比例不同，
   * 前端无法用单一比例复现 —— 所以一律问服务端，不在本地估。
   * 失败时按 0 处理（宁可不显示优惠，也不能报一个付不出去的价）。
   */
  loadSelfBuyQuote: function () {
    const self = this;
    const groups = this.data.multiShop ? (this.data.shopGroups || []) : [];
    const toPayload = function (arr) {
      return (arr || []).map(function (i) {
        return { goodsId: i.goodsId, skuId: i.skuId, qty: i.qty };
      });
    };
    const items = toPayload(this.data.items);
    if (!items.length) return Promise.resolve();

    // 跨店时抵扣按订单维度使用：逐店试算再汇总，不能用整购物车的合计去估
    if (groups.length > 1) {
      return Promise.all(groups.map(function (g) {
        return api.quoteOrder({ items: toPayload(g.items) }).catch(function () { return null; });
      })).then(function (list) {
        let deduct = 0;
        let selfBuy = false;
        let loveAvailable = 0;
        let loveMaxLove = 0;
        let loveMaxFen = 0;
        let loveRate = 10;
        list.forEach(function (res) {
          if (!res) return;
          selfBuy = selfBuy || !!res.selfBuy;
          deduct += Number(res.deductFen || 0);
          const love = res.loveDeduct || {};
          loveAvailable = Math.max(loveAvailable, Number(love.availableLove || 0));
          loveRate = Number(love.loveRate || loveRate) || 10;
          if (!res.selfBuy && love.eligible) {
            loveMaxLove += Number(love.maxLove || 0);
            loveMaxFen += Number(love.maxFen || 0);
          }
        });
        loveMaxLove = Math.min(loveMaxLove, loveAvailable);
        loveMaxFen = Math.round(loveMaxLove * 100 / loveRate);
        const useLove = !!self.data.useLoveDeduct && !selfBuy && loveMaxLove > 0;
        self.setData({
          selfBuy: selfBuy,
          deductFen: deduct,
          loveDeductEligible: !selfBuy && loveMaxLove > 0,
          loveDeductAvailableLove: loveAvailable,
          loveDeductMaxLove: loveMaxLove,
          loveDeductMaxFen: loveMaxFen,
          loveDeductMaxText: money.fen2yuan(loveMaxFen),
          useLoveDeduct: useLove,
          loveDeductFen: useLove ? loveMaxFen : 0,
        }, function () {
          self.calcAmount();
        });
        return list;
      });
    }

    return api
      .quoteOrder({ items: items })
      .then(function (res) {
        const data = res || {};
        self.setData(
          {
            selfBuy: !!data.selfBuy,
            deductFen: Number(data.deductFen || 0),
            loveDeductEligible: !!data.loveDeduct && data.loveDeduct.eligible,
            loveDeductAvailableLove: Number((data.loveDeduct || {}).availableLove || 0),
            loveDeductMaxLove: Number((data.loveDeduct || {}).maxLove || 0),
            loveDeductMaxFen: Number((data.loveDeduct || {}).maxFen || 0),
            loveDeductMaxText: money.fen2yuan(Number((data.loveDeduct || {}).maxFen || 0)),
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
        if (self.data.deductFen !== 0) {
          self.setData({
            selfBuy: false,
            deductFen: 0,
            loveDeductEligible: false,
            loveDeductMaxLove: 0,
            loveDeductMaxFen: 0,
            loveDeductMaxText: '0.00',
            useLoveDeduct: false,
            loveDeductFen: 0,
          }, function () {
            self.calcAmount();
          });
        }
        return null;
      });
  },

  onRemarkInput: function (e) {
    this.setData({ remark: e.detail.value });
  },

  onLoveDeductChange: function (e) {
    const checked = !!(e && e.detail && e.detail.value);
    if (checked && !this.data.loveDeductEligible) {
      wx.showToast({ title: '当前没有可用于抵扣的可兑爱心值', icon: 'none' });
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
  /** 下单成功后清掉购物车里已购的勾选条目（直购不碰购物车） */
  clearPurchasedCart: function () {
    if (this._from !== 'cart') return;
    cart.removeSelected();
  },

  onSubmit: function () {
    const self = this;
    if (this.data.submitting) return;

    if (!this.data.items.length) {
      wx.showToast({ title: '没有可下单的商品', icon: 'none' });
      return;
    }

    // 只有「商品没有发货店铺」才是真的下不了单；跨店已支持拆单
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

    const multi = this.data.multiShop && (this.data.shopGroups || []).length > 1;
    const groups = multi ? this.data.shopGroups : [];
    if (multi) {
      const missing = groups.filter(function (g) { return !g.fulfillType; });
      if (missing.length) {
        wx.showToast({ title: '有店铺暂不可配送，请稍后重试', icon: 'none' });
        return;
      }
    } else if (!this.data.fulfillType) {
      wx.showToast({ title: '请选择配送方式', icon: 'none' });
      return;
    }

    const needAddress = multi
      ? groups.some(function (g) { return Number(g.fulfillType) === 2; })
      : Number(this.data.fulfillType) === 2;
    if (needAddress && !this.data.address) {
      wx.showToast({ title: '快递配送需要收货地址，请先添加', icon: 'none' });
      wx.navigateTo({ url: '/pages/address-list/index?select=1' });
      return;
    }

    this.setData({ submitting: true });

    auth
      .ensureLogin()
      .then(function () {
        // 跨店：按店铺分组拆单，一次批量下单 + 一次批量支付
        if (multi) {
          const addressId = self.data.address ? self.data.address.addressId : undefined;
          const payloadGroups = groups.map(function (g) {
            return {
              shopId: g.shopId,
              fulfillType: g.fulfillType,
              addressId: addressId,
              useLoveDeduct: !!self.data.useLoveDeduct,
              items: (g.items || []).map(function (i) {
                return { goodsId: i.goodsId, skuId: i.skuId, qty: i.qty };
              }),
            };
          });
          return api.createOrderBatch({
            groups: payloadGroups,
            idempotentKey: self._idempotentKey,
            remark: self.data.remark,
          })
            .then(function (r) {
              const nos = (r.orders || []).map(function (o) { return o.orderNo; });
              // 真实微信支付不能走旧的批量 mock 支付：先把订单建好，
              // 再让用户回订单列表逐笔拉起微信收银台。
              if (!config.mock.pay) {
                return { __done: true, count: nos.length, needPay: true };
              }
              return api.payOrderBatch({ orderNos: nos }).then(function () {
                return { __done: true, count: nos.length, needPay: false };
              });
            })
            .then(function (r) {
              self.clearPurchasedCart();
              self.setData({ submitting: false });
              track.track('order_batch_submit', {
                shopCount: r.count,
                payAmount: self.data.payFen,
                from: self._from,
              }, 'order-confirm');
              if (r.needPay) {
                wx.showToast({ title: '已创建 ' + r.count + ' 单，请逐笔支付', icon: 'none' });
              } else {
                wx.showToast({ title: '已拆为 ' + r.count + ' 单并支付', icon: 'success' });
              }
              wx.redirectTo({ url: '/pages/order-list/index' });
              return { __done: true };
            });
        }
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
        self.clearPurchasedCart();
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

/**
 * 代管 · 发货专用工作台（plans/009 / D1「只能发货」）
 *
 * 为什么不是「完整工作台 + 藏掉几个按钮」：
 *   藏按钮既容易漏（漏一个就露馅），也会让家人困惑「这些灰的为什么点不了」。
 *   代管人真正要做的事只有一件——把待发货订单发出去，所以这里就是一张待发货清单。
 *
 * 服务端已经用 delegateGuard 默认拒绝兜底：这个页面拿不到的接口是真拿不到，
 * 前端的精简只是体验层，不是权限层。改这里不会放宽任何权限。
 */

const api = require('../../../api/mp');
const track = require('../../../utils/track');
const merchantShipping = require('../../../utils/merchantShipping');

Page({
  data: {
    loading: true,
    failed: false,
    ctx: {},
    list: [],
    total: 0,
    shipping: '',
  },

  onLoad: function () {
    track.track('page_view', { pageName: 'merchant_deliver' }, 'merchant');
  },

  onShow: function () {
    this.load();
  },

  onPullDownRefresh: function () {
    this.load().then(function () {
      wx.stopPullDownRefresh();
    });
  },

  load: function () {
    const self = this;
    this.setData({ loading: true, failed: false });
    return api
      .getMerchantContext()
      .then(function (ctx) {
        // 不是代管人：说明从别处误入（分享链接、旧路由缓存），送回完整工作台
        if (ctx && ctx.canSwitch && !ctx.delegated) {
          wx.redirectTo({ url: '/pages/merchant/workbench/index' });
          return null;
        }
        if (!ctx || !ctx.canSwitch) {
          if (!self._guardRedirected) {
            self._guardRedirected = true;
            wx.showModal({
              title: '代管关系已失效',
              content: (ctx && ctx.reason) || '店主可能已移除你的代管权限。',
              showCancel: false,
              success: function () {
                wx.switchTab({ url: '/pages/mine/index' });
              },
            });
          }
          self.setData({ loading: false, failed: false, ctx: ctx || {} });
          return null;
        }
        return api.getMerchantOrders({ status: '1', pageNum: 1, pageSize: 20 }).then(function (page) {
          return { ctx: ctx, page: page };
        });
      })
      .then(function (res) {
        if (!res) return;
        const list = ((res.page && res.page.list) || []).map(function (o) {
          const items = o.items || [];
          const first = items[0] || {};
          // goodsName 里常常已经带了规格（「高山有机番茄 3斤装」），再拼一次会重复
          const spec = first.spec && String(first.goodsName || '').indexOf(first.spec) === -1
            ? ' ' + first.spec : '';
          const more = items.length > 1 ? ' 等 ' + items.length + ' 种商品' : '';
          // 设计稿 M23：商品逐行列出（「高山土蜂蜜 500g ×1」），不用「等 N 种商品」折叠
          const goodsBrief = items.map(function (it) {
            const s = it.spec && String(it.goodsName || '').indexOf(it.spec) === -1
              ? ' ' + it.spec : '';
            return (it.goodsName || '商品') + s + ' ×' + (it.qty || 0);
          });
          return Object.assign({}, o, {
            // 卡片只给「发什么、发给谁」，不展示金额：钱不在这张单上，看了也没用
            summary: (first.goodsName || '商品') + spec + ' ×' + (first.qty || 0) + more,
            goodsBrief: goodsBrief,
            canShip: o.canShip !== false,
          });
        });
        self.setData({
          loading: false,
          failed: false,
          ctx: res.ctx || {},
          list: list,
          total: Number((res.page && res.page.total) || list.length),
        });
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
      });
  },

  /** 发货：选快递公司 → 填运单号 → order/accept（服务端唯一发货出口） */
  onShip: function (e) {
    const orderNo = e.currentTarget.dataset.no;
    const self = this;
    if (this.data.shipping) return;
    merchantShipping.chooseShipment(function (shipment) {
      self.setData({ shipping: orderNo });
      api
        .acceptMerchantOrder({
          orderNo: orderNo,
          expressCompany: shipment.expressCompany,
          expressNo: shipment.expressNo,
        })
        .then(function () {
          wx.showToast({ title: '已发货', icon: 'success' });
          return self.load();
        })
        .catch(function () {})
        .then(function () {
          self.setData({ shipping: '' });
        });
    });
  },

  /** 退出代管（D4：代管人可以自己退出，不必求店主踢人） */
  onExit: function () {
    const self = this;
    const owner = (this.data.ctx && this.data.ctx.ownerName) || '店主';
    wx.showModal({
      title: '退出代管',
      content: '退出后将看不到 ' + owner + ' 的订单，也不能再帮忙发货。以后还需要时，可以让 ' + owner + ' 重新发一次邀请码。',
      confirmText: '退出代管',
      success: function (r) {
        if (!r.confirm) return;
        api
          .revokeDelegate()
          .then(function () {
            wx.showToast({ title: '已退出代管', icon: 'success' });
            setTimeout(function () {
              wx.switchTab({ url: '/pages/mine/index' });
            }, 600);
          })
          .catch(function () {});
      },
    });
  },

  onRetry: function () {
    this.load();
  },
});

/**
 * 支付成功 · 助农凭证（原型 v2 第三屏）
 *
 * 客户卖的从来不是萝卜干，是「我帮到了一个人」——这一屏就是那句话的收口，
 * 所以它只讲三件事：帮到了谁、她实得多少、这笔钱怎么走到她手里。
 *
 * 数字全部来自服务端成交时定格的结算快照（GET /api/mp/order/receipt）：
 *   - 农户实得 = 快照供货方科目
 *   - 推广人爱心值 = 佣金池份额 × 快照汇率（单轨下佣金不发现金，解冻即折算爱心值）
 * 结算配置未就绪时金额为 null，这里显示「配置生效后自动计算」，
 * 绝不拿当前配置倒推一个事后解释不了的数字。
 */

const api = require('../../api/mp');
const money = require('../../utils/money');
const track = require('../../utils/track');

/**
 * 从农户主体名里取「人」的称呼：李大哥家庭农场 → 李大哥。
 * 支付成功页的情绪落点是「帮到了一个人」，主语必须是人；
 * 主体名（农场/合作社/基地）放到副行，避免读成「帮到了李大哥家庭农场」。
 */
function personOf(name) {
  const text = String(name || '').trim();
  const person = text.replace(/(家庭农场|合作社|蔬菜基地|竹编工坊|生态养殖场|养殖场|果园|山货坊|养蜂场|农场|基地|工坊)$/, '');
  return person || text;
}

Page({
  data: {
    orderNo: '',
    loading: true,
    failed: false,
    farmerId: 0,
    farmerName: '',
    farmerPerson: '',
    farmerRegion: '',
    payText: '',
    freightText: '',
    deductText: '',
    loveDeductText: '',
    showFreight: false,
    showDeduct: false,
    showLoveDeduct: false,
    configured: true,
    farmerIncomeText: '',
    hasPromoter: false,
    promoterLove: null,
    settleDays: 0,
    loveRate: 0,
  },

  onLoad: function (query) {
    const orderNo = (query && query.orderNo) || '';
    this.setData({ orderNo: orderNo });
    track.track('page_view', { pageName: 'pay_result', orderNo: orderNo }, 'pay-result');
    this.load();
  },

  onUnload: function () {
    track.flushOnUnload();
  },

  load: function () {
    const self = this;
    if (!this.data.orderNo) {
      this.setData({ loading: false, failed: true });
      return Promise.resolve(null);
    }
    this.setData({ loading: true, failed: false });
    return api
      .getOrderReceipt({ orderNo: this.data.orderNo })
      .then(function (res) {
        const f = (res && res.farmer) || {};
        const freightFen = Number(res.freightFen || 0);
        const deductFen = Number(res.deductFen || 0);
        const loveDeductFen = Number(res.loveDeductFen || 0);
        self.setData({
          loading: false,
          farmerId: f.farmerId || 0,
          farmerName: f.name || '这位农户',
          farmerPerson: personOf(f.name || '这位农户'),
          farmerRegion: f.region || '',
          payText: money.fen2yuan(res.payAmountFen || 0),
          freightText: money.fen2yuan(freightFen),
          showFreight: freightFen > 0,
          deductText: money.fen2yuan(deductFen),
          showDeduct: deductFen > 0,
          loveDeductText: money.fen2yuan(loveDeductFen),
          showLoveDeduct: loveDeductFen > 0,
          configured: !!res.configured,
          farmerIncomeText: res.farmerIncomeFen === null || res.farmerIncomeFen === undefined
            ? ''
            : money.fen2yuan(res.farmerIncomeFen),
          hasPromoter: !!res.hasPromoter,
          promoterLove: res.promoterLove,
          settleDays: Number(res.settleDays || 0),
          loveRate: Number(res.loveRate || 0),
        });
        return res;
      })
      .catch(function () {
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  onRetry: function () {
    this.load();
  },

  /** 再来一单：直接回「TA 的产品」，比回详情页少一次点击 */
  onAgain: function () {
    if (!this.data.farmerId) {
      wx.switchTab({ url: '/pages/home/index' });
      return;
    }
    track.track('receipt_buy_again', { farmerId: this.data.farmerId }, 'pay-result');
    wx.navigateTo({
      url: '/pages/goods-list/index?farmerId=' + this.data.farmerId +
        '&farmerName=' + encodeURIComponent(this.data.farmerName),
    });
  },

  /** 看她的故事：故事是这套产品的入口，成交后把人送回故事里 */
  onStory: function () {
    if (!this.data.farmerId) {
      wx.switchTab({ url: '/pages/home/index' });
      return;
    }
    track.track('receipt_to_story', { farmerId: this.data.farmerId }, 'pay-result');
    wx.navigateTo({ url: '/pages/farmer-story/index?farmerId=' + this.data.farmerId });
  },

  /** 订单详情：物流进度 / 售后都还在那一页，凭证页不留死胡同 */
  onOrderDetail: function () {
    if (!this.data.orderNo) return;
    wx.navigateTo({ url: '/pages/order-detail/index?orderNo=' + this.data.orderNo });
  },
});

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
    /** QA 严重项修复：真实支付链路里本页以 paying=1 进入（收银台已调起、等服务端通知），
     *  此前没有这个分支 —— 直接 load receipt 必然失败（快照在支付通知到达后才存在），
     *  用户看到「加载失败」。现在进入确认后轮询，通知到达即展示凭证。 */
    paying: false,
    loading: true,
    failed: false,
    farmerId: 0,
    farmerName: '',
    farmerPerson: '',
    farmerRegion: '',
    payText: '',
    freightText: '',
    loveDeductText: '',
    showFreight: false,
    showLoveDeduct: false,
    configured: true,
    farmerIncomeText: '',
    settleDays: 0,
    loveRate: 0,
  },

  onLoad: function (query) {
    const orderNo = (query && query.orderNo) || '';
    const paying = query && query.paying === '1';
    // 轮询计数显式初始化（此前依赖 undefined < 15 侥幸成立，改为明确值）
    this._pollCount = 0;
    this._pollTimer = null;
    this.setData({ orderNo: orderNo, paying: paying });
    track.track('page_view', { pageName: 'pay_result', orderNo: orderNo, paying: paying ? 1 : 0 }, 'pay-result');
    this.load();
  },

  onUnload: function () {
    track.flushOnUnload();
    // 停止轮询，避免页面销毁后继续打接口
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
  },

  /** 页面隐藏（如跳去订单详情）时也停轮询，避免后台持续打接口 */
  onHide: function () {
    this._wasHidden = true;
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
  },

  /** 返回本页时恢复支付结果轮询 */
  onShow: function () {
    if (!this._wasHidden) return;
    this._wasHidden = false;
    if (this.data.paying) this.load();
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
        if (!res) {
          self.setData({ loading: false, failed: true });
          return null;
        }
        const f = (res && res.farmer) || {};
        const freightFen = Number(res.freightFen || 0);
        const loveDeductFen = Number(res.loveDeductFen || 0);
        self.setData({
          loading: false,
          farmerId: f.farmerId || 0,
          farmerName: f.name || '这位农户',
          farmerPerson: personOf(f.name || '这位农户'),
          // 设计稿 M35：只显示到市（「云南曲靖」），不带到村；整行是「李大姐 · 云南曲靖」
          farmerRegion: String(f.region || '').split('·')[0].trim() || f.region || '',
          payText: money.fen2yuan(res.payAmountFen || 0),
          freightText: money.fen2yuan(freightFen),
          showFreight: freightFen > 0,
          loveDeductText: money.fen2yuan(loveDeductFen),
          showLoveDeduct: loveDeductFen > 0,
          configured: !!res.configured,
          farmerIncomeText: res.farmerIncomeFen === null || res.farmerIncomeFen === undefined
            ? ''
            : money.fen2yuan(res.farmerIncomeFen),
          /*
           * 2026-12-04：不再取 hasPromoter / promoterLove。
           * 买家凭证不展示推广员得了多少 —— 那是分账内部口径，
           * C 端出现「推广人」= 把分销结构公示给消费者（文案红线）。
           * 服务端同批已移除这两个字段。
           */
          settleDays: Number(res.settleDays || 0),
          loveRate: Number(res.loveRate || 0),
        });
        return res;
      })
      .catch(function (e) {
        /*
         * 登录态失效/凭证不存在时继续轮询没有意义；只有「通知还没到」才轮询。
         */
        if (e && (e.code === 40101 || e.code === 40102 || e.code === 40400)) {
          self.setData({ loading: false, failed: true });
          return null;
        }
        /*
         * QA 严重项修复：paying 态下 receipt 拉不到是「通知还没到」，不是失败。
         * 轮询最多 30 秒（15 次 × 2s），到点仍拉不到才展示失败态，
         * 失败态给「去订单详情」入口而不是死胡同。
         */
        if (self.data.paying && self._pollCount < 15) {
          self._pollCount += 1;
          // 保持 loading 骨架（wx:else 分支此时无数据可渲染），只静默轮询
          self._pollTimer = setTimeout(function () {
            self._pollTimer = null;
            self.load();
          }, 2000);
          return null;
        }
        self.setData({ loading: false, failed: true });
        return null;
      });
  },

  onRetry: function () {
    this._pollCount = 0;
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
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

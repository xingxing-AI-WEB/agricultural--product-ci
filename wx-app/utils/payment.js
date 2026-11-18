/**
 * 小程序支付入口。
 *
 * wx.requestPayment success 只表示收银台调起成功，不能据此把订单标为已支付。
 * 真实环境的订单状态以服务端支付通知/主动查单为准；mock 环境由服务端模拟通知。
 */
const api = require('../api/mp')

function requestPayment(orderNo) {
  return api.preparePayment({ orderNo: orderNo }).then(function (pay) {
    if (pay.mode === 'mock') {
      return api.payOrder({ orderNo: orderNo }).then(function (result) {
        return { orderNo: orderNo, paid: true, paying: false, transactionId: result.transactionId || '' }
      })
    }
    return new Promise(function (resolve) {
      wx.requestPayment({
        timeStamp: pay.timeStamp,
        nonceStr: pay.nonceStr,
        package: pay.package,
        signType: pay.signType || 'RSA',
        paySign: pay.paySign,
        success: function () {
          resolve({ orderNo: orderNo, paid: false, paying: true })
        },
        fail: function (err) {
          resolve({
            orderNo: orderNo,
            paid: false,
            paying: false,
            cancelled: !!(err && /cancel/i.test(String(err.errMsg || err.message || ''))),
          })
        },
      })
    })
  })
}

/**
 * 支付结果只描述客户端收银台结果：
 * - paid=true 仅 mock 环境；
 * - paying=true 表示收银台已调起成功，最终以服务端回调为准；
 * - cancelled=true 表示用户主动关闭/取消；
 * 绝不能把“未付款 + 非 paying”显示成支付成功。
 */
function resultView(result) {
  if (result && result.paid) {
    return { title: '支付成功', icon: 'success', tone: 'success' };
  }
  if (result && result.paying) {
    return { title: '支付结果确认中，请稍后刷新', icon: 'none', tone: 'paying' };
  }
  if (result && result.cancelled) {
    return { title: '已取消支付', icon: 'none', tone: 'cancelled' };
  }
  return { title: '支付未完成，请重试', icon: 'none', tone: 'fail' };
}

module.exports = { requestPayment, resultView }

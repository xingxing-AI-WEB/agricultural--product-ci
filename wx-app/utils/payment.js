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

module.exports = { requestPayment }

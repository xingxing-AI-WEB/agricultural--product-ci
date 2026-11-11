/** 商家订单视图与写操作边界，避免运营端/商家端各复制一套收窄逻辑。 */

const merchantScope = require('./merchantScope');
const { bizError } = require('./http');

function amountOf(m, order) {
  return merchantScope.orderItemsFor(m, order).reduce(function (sum, item) {
    return sum + Number(item.price || 0) * Number(item.qty || 0);
  }, 0);
}

function scopedOrder(m, order) {
  if (!order || m.kind === 'platform') return order;
  const items = merchantScope.orderItemsFor(m, order);
  const amountFen = amountOf(m, order);
  return Object.assign({}, order, {
    items: items,
    totalAmount: amountFen,
    payAmount: amountFen,
    merchantAmountFen: amountFen,
  });
}

function assertWholeOrder(m, order) {
  if (!order || m.kind === 'platform') return order;
  if (merchantScope.orderItemsFor(m, order).length !== (order.items || []).length) {
    throw bizError(40932, '该订单包含其他商家的商品，不能整单操作，请联系平台拆分');
  }
  return order;
}

module.exports = { amountOf, scopedOrder, assertWholeOrder };

/** 订单发货的唯一入口：运营端和小程序商家端共用状态迁移、轨迹与通知。 */

const orderState = require('./orderState');
const util = require('./util');
const logistics = require('./logistics');
const { bizError } = require('./http');

function normalizeInput(input) {
  const company = String(input && input.expressCompany || '').trim().slice(0, 32);
  const no = String(input && input.expressNo || '').trim();
  if (!company) throw bizError(40002, '请填写快递公司');
  if (!no) throw bizError(40002, '请填写快递运单号');
  if (no.length > 64) throw bizError(40002, '运单号过长（64 位以内）');
  return { company: company, no: no };
}

async function ship(ctx, order, input) {
  if (!order) throw bizError(40005, '订单不存在');
  if (Number(order.status) !== orderState.STATUS.WAIT_SHIP) {
    throw bizError(40901, '订单当前不是待发货状态，请刷新');
  }
  if (Number(order.fulfillType) !== 2) {
    throw bizError(40006, '该订单不是快递发货订单');
  }
  const raw = normalizeInput(input);
  const exp = await logistics.verifyShipment(raw.company, raw.no, {
    phone: order.receiverPhone,
  });
  const now = Date.now();
  order.deliverTime = now;
  order.shipTime = now;
  orderState.transition(ctx, order, orderState.STATUS.WAIT_RECEIVE, {
    triggerEnd: input.triggerEnd || 'MERCHANT',
    operatorId: Number(input.operatorId || 0),
    bizSeq: exp.waybillNo,
    remark: '商家发货：' + exp.carrierName,
  });
  order.express = {
    company: exp.carrierName,
    no: exp.waybillNo,
    carrierCode: exp.carrierCode,
    providerCode: exp.providerCode || '',
    verifyStatus: exp.verifyStatus,
    verificationNote: exp.verificationNote || '',
    verifiedAt: exp.verifiedAt || now,
    verifyProvider: exp.verifyProvider || '',
    lastTrackedAt: exp.verifiedAt || now,
    traces: (exp.events || []).length ? exp.events : [{
      time: util.formatTime(now, 'YYYY-MM-DD HH:mm'),
      text: '【已发货】' + exp.carrierName + ' ' + exp.waybillNo +
        (exp.verifyStatus === 'verified' ? '，物流轨迹已核验' : '，等待快递员揽收'),
    }],
  };
  const shop = ((ctx && ctx.d && ctx.d.shops) || []).filter(function (s) {
    return Number(s.shopId) === Number(order.shopId);
  })[0];
  order.express.origin = {
    shopId: Number(order.shopId || 0),
    name: shop ? shop.name || '' : '',
    address: shop ? [shop.province, shop.city, shop.district, shop.address].filter(Boolean).join(' ') : '',
  };
  if (exp.verifyStatus === 'verified' || exp.verifyStatus === 'pending_pickup' ||
      exp.verifyStatus === 'provider_unavailable') {
    try {
      const sub = await logistics.subscribeKuaidi100(
        Object.assign({}, exp, { phone: order.receiverPhone }),
        process.env.KD100_CALLBACK_URL
      );
      order.express.subscriptionStatus = sub.ok ? 'subscribed' : 'failed';
      order.express.subscriptionNote = sub.reason || '';
    } catch (e) {
      order.express.subscriptionStatus = 'failed';
      order.express.subscriptionNote = e.message || '订阅失败';
    }
  }
  require('./sweep').pushMessage(
    ctx.d,
    order.userId,
    'order',
    '商家已发货',
    '订单 ' + order.orderNo + ' 已由 ' + exp.carrierName + ' 发出，运单号 ' + exp.waybillNo + '，请注意查收。',
    { noticeKey: 'order-ship:' + order.orderNo }
  );
  return order;
}

module.exports = { ship };

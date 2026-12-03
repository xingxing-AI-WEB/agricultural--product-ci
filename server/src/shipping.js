/** 订单发货的唯一入口：运营端和小程序商家端共用状态迁移、轨迹与通知。 */

const orderState = require('./orderState');
const util = require('./util');
const logistics = require('./logistics');
const addressText = require('./addressText');
const { bizError } = require('./http');

/**
 * 校验快递公司是否在运营配置的白名单内。
 *
 * 口径：
 *   - 白名单为空 = 不限（新建环境 / 还没配过，不能因此拦住正常发货）；
 *   - 非空时按「互相包含」匹配：白名单里存「中通」，商家填「中通快递」应通过，
 *     反过来也成立。运营更容易用简称配置，商家更容易填全称，硬性全等会误拦。
 */
function assertCarrierAllowed(company, d) {
  if (!d) return;
  const whitelist = require('./platformConfig').expressWhitelist(d);
  if (!whitelist.length) return;
  const hit = whitelist.some(function (w) {
    return w === company || w.indexOf(company) > -1 || company.indexOf(w) > -1;
  });
  if (!hit) {
    throw bizError(40002, '快递公司「' + company + '」不在平台允许的范围内：' + whitelist.join('、'));
  }
}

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
  // 平台设置里的「快递公司白名单」：商家端与运营端发货都经这里，统一拦
  assertCarrierAllowed(raw.company, ctx && ctx.d);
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
    address: shop ? [shop.province, shop.city, shop.district,
      addressText.cleanAddress(shop.address || '', [shop.province, shop.city, shop.district])].filter(Boolean).join(' ') : '',
  };

  /*
   * 方案 A（2026-11-16）：发货后把物流信息同步给微信「发货信息管理」。
   * 成功/跳过/失败都记在 order.express.wechatUpload（express 是 JSON 列，无需加表字段），
   * 失败不阻断发货 —— 微信接口不可用时商家仍然要能把货发出去。
   */
  try {
    const wxLogistics = require('./wechatLogistics');
    const wxUpload = await wxLogistics.runOnce(String(order.orderNo), function () {
      return wxLogistics.uploadShippingInfo(ctx, order);
    });
    order.express.wechatUpload = Object.assign({
      provider: 'wechat',
      time: util.formatTime(now, 'YYYY-MM-DD HH:mm:ss'),
    }, wxUpload);
    if (wxUpload.status === 'failed') {
      console.error('[shipping] 微信发货信息上传失败 ' + order.orderNo + '：' + wxUpload.reason);
    }
  } catch (e) {
    order.express.wechatUpload = {
      provider: 'wechat',
      status: 'failed',
      reason: e.message || '上传发货信息失败',
      time: util.formatTime(now, 'YYYY-MM-DD HH:mm:ss'),
    };
    console.error('[shipping] 微信发货信息上传异常 ' + order.orderNo + '：' + (e && e.message));
  }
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

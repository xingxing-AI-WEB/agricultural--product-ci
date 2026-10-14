/**
 * M3 · 履约规则（自提 / 配送）
 *
 * 状态机复用既有 0–6（服务端唯一口径），靠 fulfillType 区分语义：
 *
 *   履约方式=1 到店自提
 *     0 待付款 → 1 待接单 → 2 待取货（商家接单时生成 6 位自提码）→ 3 已完成（商家核销）
 *
 *   履约方式=2 商家配送
 *     0 待付款 → 1 待接单 → 2 待收货（商家接单并发货）→ 3 已完成（用户确认收货）
 *
 * 这样设计的原因：
 *   - 订单状态码、权限、结算、售后逻辑共用一套；
 *   - 运营端/前端只需要按 fulfillType 换文案与可用动作，不需要两套状态机。
 *
 * 本模块只放「纯规则 + 校验」，不碰数据落库，落库由调用方（路由）负责。
 */

const config = require('./config');
const { bizError } = require('./http');
const BIZ = config.BIZ;
const E = BIZ.enums;

const F = BIZ.fulfill;
const TYPE = BIZ.enums.fulfillType;

/** 自提 / 配送 类型的订单文案覆盖（复用 status 码，只换说法） */
const FULFILL_STATUS_TEXT = {
  1: {
    1: '待接单',
    2: '待接单',
  },
  2: {
    1: '待取货',
    2: '待收货',
  },
  3: {
    1: '已完成',
    2: '已完成',
  },
};

/**
 * 订单状态文案：按履约方式覆盖（fulfillType 缺失时退回基础文案）
 */
function statusText(order) {
  const ft = Number(order.fulfillType || 0);
  const byS = FULFILL_STATUS_TEXT[order.status];
  if (byS && byS[ft]) return byS[ft];
  const base = {
    0: '待付款', 1: '待接单', 2: '待收货', 3: '已完成',
    4: '已取消', 5: '售后中', 6: '已退款',
  };
  return base[order.status] || '';
}

/**
 * C 端可用动作
 * 自提给「出示自提码」，配送给「确认收货」
 */
function mpActions(order) {
  const ft = Number(order.fulfillType || 0);
  const st = order.status;

  if (st === 0) return ['pay', 'cancel'];
  if (st === 1) return ['detail'];
  if (st === 2) {
    // 自提：核销由商家做，用户只能看码
    return ft === TYPE.PICKUP ? ['pickup-code', 'detail'] : ['logistics', 'confirm'];
  }
  if (st === 3) return ['detail', 'refund'];
  if (st === 4) return ['detail'];
  if (st === 5) return ['detail'];
  return ['detail'];
}

/** 运营端/门店端可用动作 */
function adminActions(order) {
  const st = order.status;
  const acts = [];
  // 社区：接单（自提生成自提码 / 配送标记发货）
  if (st === 1) acts.push('accept');
  if (st === 5) acts.push('aftersale');
  return acts;
}

/**
 * 生成 6 位自提码
 * 不用随机数（Math.random 可预测），用「时间戳 + 计数器」派生，保证同一毫秒内不重复
 */
function genPickupCode(d) {
  const len = F.pickupCodeLength;
  const used = {};
  (d.pickupRecords || []).forEach(function (r) { used[r.pickupCode] = true; });
  // 也把订单上已生成的码纳入去重，避免核销记录还没写入时撞码
  (d.orders || []).forEach(function (o) { if (o.pickupCode) used[o.pickupCode] = true; });

  const base = Date.now() % 100000000;
  for (let i = 0; i < 1000; i++) {
    const n = (base + i * 7919) % Math.pow(10, len);
    const code = String(n).padStart(len, '0');
    if (!used[code]) return code;
  }
  throw new Error('自提码生成失败：候选已耗尽');
}

/**
 * 计算配送费
 * @returns {{fee:number, free:boolean, reason:string}}
 */
function calcDeliveryFee(shop, goodsAmountFen) {
  const fee = Number(shop.deliveryFeeFen === undefined ? F.deliveryFeeFen : shop.deliveryFeeFen);
  const freeThreshold = Number(shop.freeDeliveryFen || F.freeDeliveryFen);
  const minOrder = Number(shop.minOrderFen || F.minOrderFen);

  if (minOrder > 0 && goodsAmountFen < minOrder) {
    return {
      fee: fee,
      free: false,
      reason: 'minOrder',
      needFen: minOrder - goodsAmountFen,
      msg: '未达起送价，还差 ¥' + ((minOrder - goodsAmountFen) / 100).toFixed(2),
    };
  }
  if (freeThreshold > 0 && goodsAmountFen >= freeThreshold) {
    return { fee: 0, free: true, reason: 'threshold', needFen: 0, msg: '已满额免配送费' };
  }
  return { fee: fee, free: false, reason: 'normal', needFen: 0, msg: '配送费 ¥' + (fee / 100).toFixed(2) };
}

/**
 * 下单前履约可行性校验（服务端唯一口径，前端提示不能替代这里）
 *
 * @param {object} ctx 请求上下文（只用 ctx.d）
 * @param {object} opts { shopId, fulfillType, goodsAmountFen, lng, lat, items }
 * @returns {object} { shop, distanceM, deliveryFee }
 * @throws 业务异常码 40008 / 40011
 */
function checkFulfill(ctx, opts) {
  const o = opts || {};
  const ft = Number(o.fulfillType);

  if (ft !== TYPE.PICKUP && ft !== TYPE.DELIVERY) {
    throw bizError(40008, '请选择履约方式');
  }

  // 1) 门店必须存在且营业中
  const shop = (ctx.d.shops || []).filter(function (s) { return s.shopId === Number(o.shopId); })[0];
  if (!shop) throw bizError(40011, '门店不存在，请重新选择');
  if (Number(shop.status) !== E.shopStatus.OPEN) throw bizError(40011, '该门店暂停营业，请选择其他门店');

  // 2) 门店是否支持该履约方式
  if (ft === TYPE.PICKUP && Number(shop.pickupEnabled) !== 1) {
    throw bizError(40011, '该门店不支持到店自提');
  }
  if (ft === TYPE.DELIVERY && Number(shop.deliveryEnabled) !== 1) {
    throw bizError(40011, '该门店不支持配送，请改为到店自提');
  }

  // 3) 商品必须都属于该门店（跨店必须拆单，本期不支持）
  const items = o.items || [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const g = (ctx.d.goods || []).filter(function (x) { return x.goodsId === it.goodsId; })[0];
    if (!g) throw bizError(40011, '商品不存在');
    if (Number(g.shopId) !== Number(shop.shopId)) {
      throw bizError(40011, '一次只能下单同一家门店的商品');
    }
    // 商品级履约限制（门店支持 ≠ 每个商品都支持）
    const types = g.fulfillTypes || [];
    const need = ft === TYPE.PICKUP ? 'pickup' : 'delivery';
    if (types.length && types.indexOf(need) === -1) {
      throw bizError(40011, '「' + g.name + '」不支持' + (need === 'pickup' ? '到店自提' : '配送'));
    }
  }

  // 4) 配送才需要校验范围（自提不受距离限制，用户可以骑车去）
  let distanceM = 0;
  let deliveryFee = 0;
  if (ft === TYPE.DELIVERY) {
    const geo = require('./geo');
    const loc = geo.resolveLocation(o.lng, o.lat);
    const shopHasGeo = Number(shop.lng) !== 0 && Number(shop.lat) !== 0;

    if (shopHasGeo && !loc.fallback) {
      distanceM = geo.distanceM(loc.lng, loc.lat, Number(shop.lng), Number(shop.lat));
      const range = Number(shop.deliveryRangeM || F.deliveryRangeM);
      if (distanceM > range) {
        throw bizError(40011, '超出配送范围（' + (range / 1000) + 'km），请改为到店自提');
      }
    } else {
      // 拿不到可信坐标时不能默认放行：
      //   门店没配坐标 → 无法判断范围；用户/地址没坐标 → resolveLocation 会退到
      //   兜底点（长沙市中心），此时算出的距离是假的，可能把几公里外的用户判成
      //   「在范围内」，商家照单配送必然超时。因此两种情况都要求补坐标或改自提。
      if (!shopHasGeo) {
        throw bizError(40011, '该门店尚未配置位置信息，暂不支持配送，请改为到店自提');
      }
      throw bizError(40011, '无法确定你的位置，无法判断是否在配送范围内，请补充收货地址坐标或改为到店自提');
    }

    const r = calcDeliveryFee(shop, Number(o.goodsAmountFen || 0));
    if (r.reason === 'minOrder') {
      throw bizError(40011, r.msg);
    }
    deliveryFee = r.fee;
  }

  return { legacy: false, shop: shop, distanceM: distanceM, deliveryFee: deliveryFee };
}

/**
 * 履约方式选项（给结算页渲染用）
 * 含是否可选、不可选原因、费用与预计耗时
 */
function optionsFor(shop, goodsAmountFen, distanceM) {
  if (!shop) return [];
  const out = [];

  const pickupOk = Number(shop.pickupEnabled) === 1;
  out.push({
    type: TYPE.PICKUP,
    name: '到店自提',
    available: pickupOk,
    feeFen: F.pickupFeeFen,
    feeText: '自提免运费',
    rangeText: '',
    prepareMin: Number(shop.avgPrepareMin || F.avgPrepareMin),
    desc: pickupOk ? '骑车到店，凭自提码取货' : '该门店暂不支持自提',
    address: shop.address || '',
  });

  const deliveryOk = Number(shop.deliveryEnabled) === 1;
  const range = Number(shop.deliveryRangeM || F.deliveryRangeM);
  // distanceM 为 0 表示「没算出来」（缺门店坐标或缺用户坐标），不等于「就在旁边」。
  // 结算页若把它当成范围内，用户会看到一个实际送不到的可选项，下单时才被服务端拒绝。
  const distKnown = Number(distanceM) > 0;
  const inRange = deliveryOk && distKnown && Number(distanceM) <= range;
  const fee = calcDeliveryFee(shop, goodsAmountFen);
  let desc = fee.msg;
  if (deliveryOk && !distKnown) desc = '需补充位置信息后才能判断是否可配送';
  else if (deliveryOk && !inRange) desc = '超出 ' + range / 1000 + 'km 配送范围';
  else if (fee.reason === 'minOrder') desc = fee.msg;

  out.push({
    type: TYPE.DELIVERY,
    name: '商家配送',
    available: deliveryOk && inRange && fee.reason !== 'minOrder',
    feeFen: fee.fee,
    feeText: fee.free ? '免配送费' : '¥' + (fee.fee / 100).toFixed(2),
    rangeText: range ? range / 1000 + 'km 内配送' : '',
    prepareMin: Number(shop.avgPrepareMin || F.avgPrepareMin) + 20,
    desc: desc,
    address: shop.address || '',
  });

  return out;
}

module.exports = {
  TYPE: TYPE,
  statusText: statusText,
  mpActions: mpActions,
  adminActions: adminActions,
  genPickupCode: genPickupCode,
  calcDeliveryFee: calcDeliveryFee,
  checkFulfill: checkFulfill,
  optionsFor: optionsFor,
  /** 自提记录状态文案 */
  pickupStatusText: function (s) {
    return { 0: '待核销', 1: '已核销', 2: '已过期' }[s] || '';
  },
};
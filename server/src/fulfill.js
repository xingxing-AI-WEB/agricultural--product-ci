/**
 * M3 · 履约规则（全国发快递，批次 4）
 *
 * 2026-10-27 拍板：删除自提，履约只剩「全国发快递」一种。
 *   履约方式=2 快递
 *     0 待付款 → 1 待接单 → 2 待收货（商家接单即发货，必填快递公司 + 运单号）→ 3 已完成（用户确认收货）
 *
 *   履约方式=1 到店自提（已下线）：枚举值保留只为识别旧 JSON 数据，
 *   业务接口一律不认（下单传 1 → 40008）；未上线无真实历史单，不做渲染兜底。
 *
 * 状态机复用既有 0–6（服务端唯一口径），订单状态码、权限、结算、售后逻辑共用一套。
 * 本模块只放「纯规则 + 校验」，不碰数据落库，落库由调用方（路由）负责。
 */

const config = require('./config');
const { bizError } = require('./http');
const BIZ = config.BIZ;
const E = BIZ.enums;

const F = BIZ.fulfill;
const TYPE = BIZ.enums.fulfillType;

/**
 * 订单状态文案（快递口径；fulfillType 缺失时退回基础文案）
 */
function statusText(order) {
  const base = {
    0: '待付款', 1: '待发货', 2: '待收货', 3: '已完成',
    4: '已取消', 5: '售后中', 6: '已退款',
  };
  return base[order.status] || '';
}

/**
 * C 端可用动作
 * 待收货给「查看物流 + 确认收货」
 */
function mpActions(order) {
  const st = order.status;

  if (st === 0) return ['pay', 'cancel'];
  if (st === 1) return ['detail', 'cancel'];
  if (st === 2) return ['logistics', 'confirm', 'refund'];
  if (st === 3) {
    // 7 天售后窗口：过期后不再下发 refund 动作，前端不渲染入口
    // 售后窗口天数：0 是合法值（关闭售后），不能用 `|| 7` 吞掉
    const days = require('./settlementConfig').daysOf(BIZ.order && BIZ.order.afterSaleDays, 7);
    const base = Number(order.receiveTime || order.finishTime || 0);
    if (base && Date.now() > base + days * 24 * 3600 * 1000) return ['detail'];
    return ['detail', 'refund'];
  }
  if (st === 4) return ['detail'];
  if (st === 5) return ['detail'];
  return ['detail'];
}

/** 运营端可用动作 */
function adminActions(order) {
  const st = order.status;
  const acts = [];
  // 快递：接单即发货（必填快递公司 + 运单号）
  if (st === 1) acts.push('accept');
  if (st === 5) acts.push('aftersale');
  return acts;
}

/**
 * 计算快递费
 * 口径（2026-10-27 拍板：固定运费 + 满额包邮；2026-10-29 增加偏远附加）：
 *   偏远地区（新疆/西藏/内蒙古/青海/宁夏/海南）不参与包邮，收「基础运费 + 附加费」；
 *   其余地区货款达到 freeDeliveryFen → 免运费，否则收固定 deliveryFeeFen。
 *   minOrderFen 是起送门槛，没到直接不可下单（0 = 不限）。
 *
 * @param {object} shop 店铺
 * @param {number} goodsAmountFen 货款（分）
 * @param {string} province 收货省（如「新疆维吾尔自治区」）
 * @returns {{fee:number, free:boolean, reason:string, remote:boolean, needFen:number, msg:string}}
 */
function isRemoteProvince(province, list) {
  const p = String(province || '').trim();
  if (!p) return false;
  return (list || F.remoteProvinces || []).some(function (x) { return p.indexOf(x) === 0; });
}

function calcDeliveryFee(shop, goodsAmountFen, province, policy, totalWeightG) {
  const tpl = policy || null;
  const packaging = tpl ? Number(tpl.packagingWeightG || 0) : 0;
  const weight = Math.max(0, Number(totalWeightG || 0) + packaging);
  const rule = tpl ? require('./freightTemplates').resolveRule(tpl, province) : null;
  const nonDefaultRegion = !!(rule && !rule.default);
  if (rule && rule.disabled) {
    return {
      fee: 0, free: false, remote: false, disabled: true, reason: 'disabled',
      needFen: 0, chargeableWeightG: weight, regionName: rule.name,
      msg: '该地区暂不支持配送',
    };
  }
  const base = rule ? Number(rule.firstFeeFen)
    : Number(shop.deliveryFeeFen === undefined ? F.deliveryFeeFen : shop.deliveryFeeFen);
  const firstWeight = rule ? Number(rule.firstWeightG || 1000) : Number(tpl && tpl.firstWeightG || 1000);
  const extraUnit = rule ? Number(rule.extraWeightUnitG || firstWeight) : firstWeight;
  const extraFee = rule ? Number(rule.extraFeeFen || 0) : Number(tpl && tpl.extraWeightFeeFen || 0);
  const weightFee = (weight > firstWeight && extraFee > 0)
    ? Math.ceil((weight - firstWeight) / extraUnit) * extraFee
    : 0;
  const fee = base + weightFee;
  const freeThreshold = rule ? Number(rule.freeThresholdFen || 0)
    : (tpl ? Number(tpl.freeThresholdFen)
      : (shop.freeDeliveryFen === undefined || shop.freeDeliveryFen === null
        ? Number(F.freeDeliveryFen || 0) : Number(shop.freeDeliveryFen)));
  const minOrder = tpl ? Number(tpl.minOrderFen || 0) : Number(shop.minOrderFen || F.minOrderFen);

  if (minOrder > 0 && goodsAmountFen < minOrder) {
    return {
      fee: fee,
      free: false,
      remote: false,
      reason: 'minOrder',
      needFen: minOrder - goodsAmountFen,
      chargeableWeightG: weight,
      regionName: rule ? rule.name : '',
      msg: '未达起送价，还差 ¥' + ((minOrder - goodsAmountFen) / 100).toFixed(2),
    };
  }

  /*
   * 全场免运费开关（模板级，2026-11-18）。
   *
   * 位置很关键：放在「起送门槛」之后、「偏远附加 / 满额包邮」之前。
   *   - 起送门槛仍生效：起送是「能不能下单」，免运费是「收不收运费」，两件事
   *   - 偏远附加不再叠加：免运费就是对全国都免，否则新疆用户还会被收 8 元
   *   - 不再走包邮文案：直接给明确原因，运营在联调时一眼能看出开关生效了
   *
   * 用途：0.01 元 / 1 元真实支付联调时，避免运费干扰对金额的核对。
   */
  if (tpl && tpl.freeShipping) {
    return {
      fee: 0, free: true, remote: false, reason: 'freeShipping', needFen: 0,
      chargeableWeightG: weight, regionName: rule ? rule.name : '',
      firstFeeFen: base, firstWeightG: firstWeight, extraWeightUnitG: extraUnit,
      msg: '当前全场免运费',
    };
  }

  if (!rule && isRemoteProvince(province, tpl ? tpl.remoteProvinces : null)) {
    const surcharge = tpl ? Number(tpl.remoteSurchargeFen || 0) : Number(F.remoteSurchargeFen || 0);
    return {
      fee: fee + surcharge,
      free: false,
      remote: true,
      reason: 'remote',
      needFen: 0,
      msg: '偏远地区运费 ¥' + ((fee + surcharge) / 100).toFixed(2) +
        '（含附加费 ¥' + (surcharge / 100).toFixed(2) + '，不参与包邮）',
    };
  }

  if (freeThreshold > 0 && goodsAmountFen >= freeThreshold) {
    return {
      fee: 0, free: true, remote: false, reason: 'threshold', needFen: 0,
      chargeableWeightG: weight, regionName: rule ? rule.name : '',
      firstFeeFen: base, firstWeightG: firstWeight, extraWeightUnitG: extraUnit,
      msg: '已满额包邮',
    };
  }
  return {
    fee: fee,
    free: false,
    remote: nonDefaultRegion,
    reason: 'normal',
    needFen: freeThreshold > 0 ? freeThreshold - goodsAmountFen : 0,
    weightFeeFen: weightFee,
    weightG: weight,
    chargeableWeightG: weight,
    firstWeightG: firstWeight,
    firstFeeFen: base,
    extraWeightUnitG: extraUnit,
    regionName: rule ? rule.name : '',
    msg: nonDefaultRegion
      ? rule.name + '运费 ¥' + (fee / 100).toFixed(2) +
        (weightFee ? '（含续重 ¥' + (weightFee / 100).toFixed(2) + '，共 ' + (weight / 1000).toFixed(1) + 'kg）' : '')
      : freeThreshold > 0
      ? '再买 ¥' + ((freeThreshold - goodsAmountFen) / 100).toFixed(2) + ' 包邮' +
        (weightFee ? '（当前含续重 ¥' + (weightFee / 100).toFixed(2) + '）' : '')
      : '快递费 ¥' + (fee / 100).toFixed(2) +
        (weightFee ? '（含续重 ¥' + (weightFee / 100).toFixed(2) + '，共 ' + (weight / 1000).toFixed(1) + 'kg）' : ''),
  };
}

/**
 * 下单前履约可行性校验（服务端唯一口径，前端提示不能替代这里）
 *
 * 快递是全国范围，不看坐标不算距离 —— deliveryRangeM 与定位参数一律忽略。
 * 篡改坐标骗过「范围内」的攻击面随距离校验一起消失。
 *
 * @param {object} ctx 请求上下文（只用 ctx.d）
 * @param {object} opts { shopId, fulfillType, goodsAmountFen, items }
 * @returns {object} { shop, deliveryFee }
 * @throws 业务异常码 40008 / 40011
 */
function checkFulfill(ctx, opts) {
  const o = opts || {};
  const ft = Number(o.fulfillType);

  if (ft !== TYPE.DELIVERY) {
    // 自提已下线（2026-10-27）：传 1 是旧客户端/旧链接，明确告知而不是含糊报「方式非法」
    throw bizError(40008, ft === TYPE.PICKUP ? '自提已停用，请选择快递配送' : '请选择快递配送');
  }

  // 1) 店铺必须存在且营业中
  const shop = (ctx.d.shops || []).filter(function (s) { return s.shopId === Number(o.shopId); })[0];
  if (!shop) throw bizError(40011, '店铺不存在，请重新选择');
  if (Number(shop.status) !== E.shopStatus.OPEN) throw bizError(40011, '该店铺暂停营业，请选择其他店铺');

  // 2) 店铺是否支持快递配送（店铺级开关，2026-10-27 拍板）
  if (Number(shop.deliveryEnabled) !== 1) {
    throw bizError(40011, '该店铺暂不支持快递配送');
  }

  // 3) 商品必须都属于该店铺（跨店必须拆单，本期不支持）
  const items = o.items || [];
  let totalWeightG = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const g = (ctx.d.goods || []).filter(function (x) { return x.goodsId === it.goodsId; })[0];
    if (!g) throw bizError(40011, '商品不存在');
    totalWeightG += Number(g.weightG || 0) * Number(it.qty || 0);
    if (Number(g.shopId) !== Number(shop.shopId)) {
      throw bizError(40011, '一次只能下单同一家店铺的商品');
    }
    // 商品级限制：空数组 = 不限制；非空必须含 delivery
    const types = g.fulfillTypes || [];
    if (types.length && types.indexOf('delivery') === -1) {
      throw bizError(40011, '「' + g.name + '」不支持快递配送');
    }
  }

  // 4) 起送门槛与快递费（运费模板优先，未配置回退门店字段）
  const policy = require('./freightTemplates').ofShop(ctx.d, shop);
  const r = calcDeliveryFee(shop, Number(o.goodsAmountFen || 0), o.province, policy, totalWeightG);
  if (r.disabled) throw bizError(40011, r.msg);
  if (r.reason === 'minOrder') {
    throw bizError(40011, r.msg);
  }

  return { legacy: false, shop: shop, deliveryFee: r.fee, detail: r };
}

/**
 * 履约方式选项（给结算页渲染用）
 *
 * 快递是唯一方式：返回数组永远只有一项。保留数组结构是因为
 * order-confirm 页按列表渲染，将来加「同城闪送」之类不用改页面骨架。
 *
 * @param {object} shop 店铺
 * @param {number} goodsAmountFen 货款（分）
 */
function optionsFor(shop, goodsAmountFen, province, policy, totalWeightG) {
  if (!shop) return [];
  const deliveryOk = Number(shop.deliveryEnabled) === 1;
  const fee = calcDeliveryFee(shop, goodsAmountFen, province, policy, totalWeightG);
  let desc = fee.msg;
  if (!deliveryOk) desc = '该店铺暂不支持快递配送';
  else if (fee.reason === 'minOrder' || fee.disabled) desc = fee.msg;

  return [{
    type: TYPE.DELIVERY,
    name: '快递配送',
    available: deliveryOk && fee.reason !== 'minOrder' && !fee.disabled,
    feeFen: fee.fee,
    feeText: fee.free ? '包邮' : '¥' + (fee.fee / 100).toFixed(2),
    weightG: fee.weightG || 0,
    weightFeeFen: fee.weightFeeFen || 0,
    weightText: fee.weightG ? (fee.weightG / 1000).toFixed(1) + 'kg' : '',
    regionName: fee.regionName || '',
    firstWeightG: fee.firstWeightG || 0,
    firstFeeFen: fee.firstFeeFen || 0,
    rangeText: '',
    desc: desc,
    remote: fee.remote,
    needFen: fee.needFen,
    address: shop.address || '',
  }];
}

module.exports = {
  TYPE: TYPE,
  statusText: statusText,
  mpActions: mpActions,
  adminActions: adminActions,
  calcDeliveryFee: calcDeliveryFee,
  checkFulfill: checkFulfill,
  optionsFor: optionsFor,
};

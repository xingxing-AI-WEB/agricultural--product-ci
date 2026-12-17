/**
 * 平台设置的运行时读取入口。
 *
 * 为什么不直接 require('./routes/admin/platformSettings')：
 *   - C 端模块（adminRules / shipping / shopLicense）需要读这些开关，
 *     直接依赖 routes/admin/* 会把运营端路由拉进 C 端依赖图；
 *   - 这里只做一层薄封装，读取失败一律回落到「安全默认值」，
 *     不允许因为配置读不到就让下单 / 发货 / 展示链路报错。
 *
 * 默认值取向（重要）：
 *   脱敏 sensitiveMask 默认 **开**、证照公示 licensePublic 默认 **开** ——
 *   配置缺失时按最保守的口径走，宁可多脱一层，也不要在读不到配置时泄露明文。
 */

/** 安全默认值：读不到配置时用这套 */
const FALLBACK = {
  sensitiveMask: 1,
  licensePublic: 1,
  expressWhitelist: '',
  remoteProvinces: '',
  /*
   * 时效类默认值与 routes/admin/platformSettings.DEFAULTS 保持一致：
   * 发货时限 48h、提前 24h 提醒、坏果包赔 7 天。
   * 配置读不到时按「对商家更宽松」的 48h 判断，而不是 24h —— 误判超时会
   * 直接影响商家的履约考核与预警，宁可晚提醒一次，也不能凭空判超时。
   */
  deliverHours: 48,
  overtimeRemindHours: 24,
  damageWindowDays: 7,
};

/**
 * 取当前平台设置快照。
 * @param {object} d 请求级数据快照
 * @returns {object} 至少包含 FALLBACK 里的四个键
 */
function snapshot(d) {
  try {
    const mod = require('./routes/admin/platformSettings');
    const cur = mod.current(d || {});
    return {
      sensitiveMask: Number(cur.sensitiveMask) === 0 ? 0 : 1,
      licensePublic: Number(cur.licensePublic) === 0 ? 0 : 1,
      expressWhitelist: String(cur.expressWhitelist || ''),
      remoteProvinces: String(cur.remoteProvinces || ''),
      deliverHours: intOf(cur.deliverHours, FALLBACK.deliverHours),
      overtimeRemindHours: intOf(cur.overtimeRemindHours, FALLBACK.overtimeRemindHours),
      damageWindowDays: intOf(cur.damageWindowDays, FALLBACK.damageWindowDays),
    };
  } catch (e) {
    // 配置模块异常不应阻断业务，按安全默认值继续
    return Object.assign({}, FALLBACK);
  }
}

/** 非负整数兜底（0 合法：表示关闭该项，与 daysOf 口径一致） */
function intOf(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback;
}

/** 是否脱敏（默认开） */
function shouldMask(d) {
  return snapshot(d).sensitiveMask === 1;
}

/** 是否公示证照（默认开） */
function shouldPublishLicense(d) {
  return snapshot(d).licensePublic === 1;
}

/**
 * 快递公司白名单。
 * @returns {string[]} 空数组 = 不限
 */
function expressWhitelist(d) {
  const raw = snapshot(d).expressWhitelist;
  return String(raw || '')
    .split(',')
    .map(function (s) { return s.trim(); })
    .filter(Boolean);
}

/** 偏远省份列表；空数组 = 不限（各模板自行决定是否加收） */
function remoteProvinces(d) {
  const raw = snapshot(d).remoteProvinces;
  return String(raw || '')
    .split(',')
    .map(function (s) { return s.trim(); })
    .filter(Boolean);
}

/**
 * 发货时效（小时）：商家应在支付后多少小时内发货（F1/F6）。
 * 这是「承诺」与「判定」的同一口径 —— 商品详情页展示、后台超时预警、
 * 商家工作台待办都读它，避免页面写 48h、预警按 24h 各算各的。
 */
function deliverHours(d) {
  return snapshot(d).deliverHours;
}

/** 超时提醒提前量（小时）：发货时限前多少小时开始预警 */
function overtimeRemindHours(d) {
  return snapshot(d).overtimeRemindHours;
}

/** 坏果包赔窗口（天）：签收后多少天内可申请售后（0 = 关闭） */
function damageWindowDays(d) {
  return snapshot(d).damageWindowDays;
}

/**
 * 计算一笔待发货订单的发货时限与预警状态（F1/F6 唯一判定口径）。
 *
 * 为什么集中在这里：
 *   改造前「24h 未发货」是 adminRules.BIZ.ACCEPT_TIMEOUT_MS 与前端
 *   admin/src/config/constants.ts 各自硬编码 24 小时，运营在平台设置里
 *   把「发货时效 / 超时提醒」改成 48h/12h 对判定毫无影响（页面明确写着
 *   「尚未接入任何判定逻辑」）。这里把三者收敛到「平台设置 → 这里 → 所有消费方」。
 *
 * @param {object} order 订单
 * @param {object} d     请求快照
 * @param {number} now   可注入当前时间，便于测试
 * @returns {{dueAt:number,warnAt:number,overdue:boolean,warn:boolean,deliverHours:number,remainMs:number}|null}
 *          非待发货订单返回 null
 */
function shipSla(order, d, now) {
  if (!order || Number(order.status) !== 1 || !order.payTime) return null;
  const hours = deliverHours(d);
  // 0 = 不设时限：此时永远不判超时，也不预警
  if (!hours) return null;
  const base = Number(order.payTime);
  const dueAt = base + hours * 3600 * 1000;
  const warnAt = dueAt - overtimeRemindHours(d) * 3600 * 1000;
  const t = Number(now || Date.now());
  return {
    deliverHours: hours,
    dueAt: dueAt,
    warnAt: warnAt,
    remainMs: dueAt - t,
    overdue: t > dueAt,
    warn: t >= warnAt && t <= dueAt,
  };
}

module.exports = {
  FALLBACK,
  snapshot,
  shouldMask,
  shouldPublishLicense,
  expressWhitelist,
  remoteProvinces,
  deliverHours,
  overtimeRemindHours,
  damageWindowDays,
  shipSla,
};

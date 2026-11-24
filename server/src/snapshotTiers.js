/**
 * 快照集合分级（spec-arch-optimization v1.3 §6.3）
 *
 *   live    全量进快照（默认）
 *   window  按 id 窗口载入最近 N 行（M3 才启用，本模块先支持解析）
 *   none    不进快照；读取由 track.js 的 get 陷阱抛 50011
 *
 * 为什么分级要可配置：回滚。tier=none 是资金路径的切换开关，
 * 线上出问题时必须能不重新发版就切回 live：
 *   XZ_SNAPSHOT_TIER_PAYMENT_NOTIFY_EVENTS=live
 */

const TIER_DEFAULT = {
  // 判重已下推主键（idempotency.claimEvent），业务层不再读这个集合；
  // 留在快照里纯属浪费（它是三张只增不减速增长表之一）。
  paymentNotifyEvents: 'none',
};

const VALID = ['live', 'window', 'none'];

/** paymentNotifyEvents → XZ_SNAPSHOT_TIER_PAYMENT_NOTIFY_EVENTS */
function envKeyOf(collection) {
  return 'XZ_SNAPSHOT_TIER_' + String(collection)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toUpperCase();
}

/** 解析单个集合的分级；非法值回退默认值（不抛错，避免一个错的环境变量打挂服务） */
function tierOf(collection) {
  const raw = process.env[envKeyOf(collection)];
  const value = raw === undefined || raw === null ? '' : String(raw).trim().toLowerCase();
  if (VALID.indexOf(value) > -1) return value;
  return TIER_DEFAULT[collection] || 'live';
}

/** 某一层包含哪些集合 */
function collectionsOf(collections, tier) {
  return (collections || []).filter(function (c) { return tierOf(c) === tier; });
}

/** 不进快照的集合名集合（供 wrapSnapshot 的 get 陷阱使用） */
function absentOf(collections) {
  return new Set(collectionsOf(collections, 'none'));
}

/** window 层保留行数（M3 使用；此处集中定义避免两处默认值不一致） */
function windowRows() {
  const n = Number(process.env.XZ_SNAPSHOT_WINDOW_ROWS || 20000);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 20000;
}

module.exports = { TIER_DEFAULT, tierOf, collectionsOf, absentOf, envKeyOf, windowRows };

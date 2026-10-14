/**
 * Mock 地理工具（v0.4 LBS）
 *
 * 与后端 server/src/geo.js 同一口径：
 *   - Haversine 球面距离
 *   - 矩形粗筛 + 精排（不用 Geohash 邻域，避免跨纬度带漏召回）
 *   - 距离分层：≤1km / 1–2km / >2km
 */

const R = 6371000; // 地球半径（米）
const NEAR_M = 1000;
const MID_M = 2000;
const DEFAULT_LNG = 112.948;
const DEFAULT_LAT = 28.171;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

/** Haversine 距离（米） */
function distanceM(lng1, lat1, lng2, lat2) {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** 定位回落：缺坐标时用默认中心点（长沙岳麓） */
function resolveLocation(lng, lat) {
  const hasLng = lng !== undefined && lng !== null && lng !== '' && !isNaN(Number(lng));
  const hasLat = lat !== undefined && lat !== null && lat !== '' && !isNaN(Number(lat));
  if (hasLng && hasLat) return { lng: Number(lng), lat: Number(lat), fallback: false };
  return { lng: DEFAULT_LNG, lat: DEFAULT_LAT, fallback: true };
}

/** 距离分层：1 = ≤1km，2 = 1–2km，3 = >2km */
function tierOf(d) {
  if (d <= NEAR_M) return 1;
  if (d <= MID_M) return 2;
  return 3;
}

const TIER_LABEL = { 1: '1km 内', 2: '1-2km', 3: '2km 外' };

function distanceText(d) {
  if (d < 1000) return Math.round(d) + 'm';
  return (d / 1000).toFixed(1) + 'km';
}

/**
 * 按半径矩形粗筛 + Haversine 精排
 * @param {Array} rows 待排序数组（每项需有 lng/lat）
 * @param {number} lng 用户经度
 * @param {number} lat 用户纬度
 * @param {number} radiusM 半径上限
 */
function sortByDistance(rows, lng, lat, radiusM) {
  const r = Number(radiusM || MID_M);
  const latPad = r / 111320;
  const lngPad = r / (111320 * Math.cos(toRad(lat)) || 1);
  const list = rows.filter(function (x) {
    if (!x || x.lng === 0 || x.lat === 0) return false;
    return Math.abs(x.lng - lng) <= lngPad && Math.abs(x.lat - lat) <= latPad;
  });
  return list
    .map(function (x) {
      const d = distanceM(lng, lat, x.lng, x.lat);
      return Object.assign({}, x, {
        distanceM: Math.round(d),
        distanceText: distanceText(d),
        tier: tierOf(d),
        tierLabel: TIER_LABEL[tierOf(d)],
      });
    })
    .filter(function (x) { return x.distanceM <= r; })
    .sort(function (a, b) {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.distanceM !== b.distanceM) return a.distanceM - b.distanceM;
      return (b.soldCount || 0) - (a.soldCount || 0);
    });
}

/** 生成 6 位自提码（时间戳派生 + 去重，不用 Math.random） */
function genPickupCode(db) {
  const len = 6;
  const used = {};
  (db.pickupRecords || []).forEach(function (r) { used[r.pickupCode] = true; });
  (db.orders || []).forEach(function (o) { if (o.pickupCode) used[o.pickupCode] = true; });

  const base = Date.now() % 100000000;
  for (let i = 0; i < 1000; i++) {
    const n = (base + i * 7919) % Math.pow(10, len);
    const code = String(n).padStart(len, '0');
    if (!used[code]) return code;
  }
  return null;
}

module.exports = {
  NEAR_M: NEAR_M,
  MID_M: MID_M,
  DEFAULT_LNG: DEFAULT_LNG,
  DEFAULT_LAT: DEFAULT_LAT,
  distanceM: distanceM,
  resolveLocation: resolveLocation,
  tierOf: tierOf,
  TIER_LABEL: TIER_LABEL,
  distanceText: distanceText,
  sortByDistance: sortByDistance,
  genPickupCode: genPickupCode,
};

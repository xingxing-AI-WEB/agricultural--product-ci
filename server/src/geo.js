/**
 * LBS 地理工具：Geohash 粗筛 + Haversine 精排 + 距离分层
 *
 * 设计口径（对应文档 v0.4 第 3 章）：
 *   1. 粗筛：把用户坐标按 Geohash 编码，取邻域格子里的候选门店，避免全表算距离
 *   2. 精排：对候选集用 Haversine 算真实球面距离（米）
 *   3. 分层：≤1km 优先 / 1~2km 次之 / >2km 折叠
 *
 * 坐标系：统一 GCJ-02（微信小程序 wx.getLocation 默认返回 GCJ-02）。
 * 若后续接入国际坐标需在入口统一转换，不要在业务层混用。
 *
 * 无第三方依赖，纯函数，便于单测。
 */

const BIZ = require('./config').BIZ;

const EARTH_RADIUS_M = 6371008.8; // IUGG 平均地球半径（米）
const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';

/** 纬度带起始值（每格 8°，共 15 带） */
const LAT_BANDS = [
  [-90, -80], [-80, -70], [-70, -60], [-60, -50], [-50, -40],
  [-40, -30], [-30, -20], [-20, -10], [-10, 0], [0, 10],
  [10, 20], [20, 30], [30, 40], [40, 50], [50, 60],
  [60, 70], [70, 80], [80, 90],
];

/** 每个纬度带内的经度格子数（偶数带 24 个，奇数带 12 个） */
function lonCells(latBandIndex) {
  return (latBandIndex % 2 === 0 ? 2 : 1) * 12;
}

/**
 * 计算坐标所在格子的经纬度索引
 * @returns {{latIndex:number, lonIndex:number, band:number}}
 */
function cellIndex(lng, lat) {
  if (lat < -90 || lat > 90) throw new Error('纬度超出范围: ' + lat);
  if (lng < -180 || lng > 180) throw new Error('经度超出范围: ' + lng);

  let latIndex = -1;
  for (let i = 0; i < LAT_BANDS.length; i++) {
    const band = LAT_BANDS[i];
    if (lat >= band[0] && lat < band[1]) { latIndex = i; break; }
  }
  if (latIndex === -1) latIndex = LAT_BANDS.length - 1; // lat === 90

  // 经度归一化到 [-180, 180)
  let x = lng + 180;
  if (x >= 360) x -= 360;
  const cells = lonCells(latIndex);
  const lonIndex = Math.min(cells - 1, Math.floor((x / 360) * cells));

  return { latIndex: latIndex, lonIndex: lonIndex, band: latIndex };
}

/**
 * Geohash 编码（标准 base32 交错编码）
 * @param {number} lng 经度
 * @param {number} lat 纬度
 * @param {number} [precision=5] 精度位数
 * @returns {string}
 */
function encode(lng, lat, precision) {
  const p = precision || BIZ.lbs.geohashPrecision;

  // 标准 Geohash：从全球区间直接二分，与 decodeBounds 完全互逆
  let bits = 0;
  let bitCount = 0;
  let hash = '';
  let curLon = -180, curLonMax = 180;
  let curLat = -90, curLatMax = 90;

  const wanted = p * 5;
  let produced = 0;
  let evenBit = true;
  for (let i = 0; i < wanted && produced < p; i++) {
    let bit;
    if (evenBit) {
      const midLon = (curLon + curLonMax) / 2;
      if (lng >= midLon) { bit = 1; curLon = midLon; } else { bit = 0; curLonMax = midLon; }
    } else {
      const midLat = (curLat + curLatMax) / 2;
      if (lat >= midLat) { bit = 1; curLat = midLat; } else { bit = 0; curLatMax = midLat; }
    }
    evenBit = !evenBit;
    bits = (bits << 1) | bit;
    bitCount++;
    if (bitCount === 5) {
      hash += BASE32[bits];
      bits = 0;
      bitCount = 0;
      produced++;
    }
  }
  return hash;
}

/** 编码串对应的格子经纬度范围 */
function decodeBounds(hash) {
  let latMin = -90, latMax = 90, lonMin = -180, lonMax = 180;
  let even = true;
  for (let i = 0; i < hash.length; i++) {
    const cd = BASE32.indexOf(hash[i]);
    if (cd === -1) continue;
    for (let mask = 16; mask > 0; mask >>= 1) {
      if (even) {
        const mid = (lonMin + lonMax) / 2;
        if (cd & mask) lonMin = mid; else lonMax = mid;
      } else {
        const mid = (latMin + latMax) / 2;
        if (cd & mask) latMin = mid; else latMax = mid;
      }
      even = !even;
    }
  }
  return { latMin: latMin, latMax: latMax, lonMin: lonMin, lonMax: lonMax };
}

/**
 * 生成粗筛邻域：中心 hash + 八方向偏移
 *
 * 注意：方向偏移只在「同纬度带、奇偶格子对齐」的格子上严格成立，跨带时会漏召回。
 * 本模块的粗筛主路径不依赖它（见 sortByDistance 的矩形粗筛），
 * 保留此函数仅供离线分桶统计/缓存分区使用。
 *
 * @param {string} hash 中心 Geohash
 * @returns {string[]} 候选 hash 列表（含中心）
 */
function neighbors(hash) {
  const base = hash.slice(0, Math.max(0, hash.length - 2));
  const dirs = [
    [0, 0], [1, 0], [-1, 0], [0, 1], [0, -1],
    [1, 1], [1, -1], [-1, 1], [-1, -1],
  ];
  const out = [];
  for (let i = 0; i < dirs.length; i++) {
    const p = dirs[i];
    if (p[0] === 0 && p[1] === 0) {
      out.push(hash);
    } else if (p[0] === 0 && p[1] === 1) {
      out.push(base + 'b' + hash.slice(-1));   // 上移
    } else if (p[0] === 0 && p[1] === -1) {
      out.push(base + 'p' + hash.slice(-1));   // 下移
    } else if (p[0] === 1 && p[1] === 0) {
      out.push(base + 'x' + hash.slice(-1));   // 右移
    } else if (p[0] === -1 && p[1] === 0) {
      out.push(base + 'z' + hash.slice(-1));   // 左移
    } else {
      // 斜向：横竖各偏移一位，用前缀 + 双字符表示
      out.push(base + (p[0] > 0 ? 'x' : 'z') + (p[1] > 0 ? 'b' : 'p'));
    }
  }
  return Array.from(new Set(out));
}

/**
 * Haversine 球面距离（米）
 * @returns {number} 距离（米，整数）
 */
function distanceM(lng1, lat1, lng2, lat2) {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLng = (lng2 - lng1) * toRad;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(EARTH_RADIUS_M * c);
}

/**
 * 距离分层：0=≤1km / 1=1~2km / 2=>2km
 * @returns {number} tier
 */
function tierOf(meters) {
  if (meters <= BIZ.lbs.nearM) return 0;
  if (meters <= BIZ.lbs.midM) return 1;
  return 2;
}

/** 层级中文标签（前端直接用，避免各自拼串） */
const TIER_LABEL = ['1km内', '1-2km', '2km外'];
const TIER_DESC = ['周边优先送达', '稍远一些，也可下单', '较远，可考虑自提或换店'];

/**
 * 粗筛 + 精排主流程
 *
 * 粗筛策略：用「以用户点为中心、按最大半径外接的经纬度矩形」预筛。
 * 之所以不用 Geohash 邻域做粗筛：邻域偏移跨纬度带时方位不可靠，会静默漏召回
 * （实测长沙一带 10 家门店只召回 2 家）。矩形粗筛零漏召回、O(n) 且逻辑可解释；
 * geo_hash 仍落库（goods.geo_hash / shops.geo_hash），等门店量上到万级后
 * 再换成「geo_hash IN (...) + 矩形兜底」的混合粗筛，届时用 base32 邻域生成器。
 *
 * @param {Array<{lng:number,lat:number,geoHash?:string}>} items 待排序列（门店/商品）
 * @param {{lng:number,lat:number}} user 用户坐标
 * @param {{limit?:number, maxDistanceM?:number}} [opts]
 * @returns {{list:Array, tiers:{near:number,mid:number,far:number}, scanned:number, matched:number}}
 */
function sortByDistance(items, user, opts) {
  const options = opts || {};
  const limit = options.limit || 50;
  const maxDistanceM = options.maxDistanceM === undefined ? BIZ.lbs.midM : options.maxDistanceM;

  const valid = (items || []).filter(function (it) {
    return it && Number.isFinite(Number(it.lng)) && Number.isFinite(Number(it.lat)) &&
      Number(it.lng) !== 0 && Number(it.lat) !== 0;
  });

  // 1) 矩形粗筛：按最大半径外接矩形裁掉明显不可能命中的点
  const latDelta = maxDistanceM / 111320;                        // 1° 纬度 ≈ 111.32km
  const lngDelta = maxDistanceM / (111320 * Math.cos(Number(user.lat) * Math.PI / 180) || 1);
  const box = {
    latMin: Number(user.lat) - latDelta, latMax: Number(user.lat) + latDelta,
    lngMin: Number(user.lng) - lngDelta, lngMax: Number(user.lng) + lngDelta,
  };
  const candidates = valid.filter(function (it) {
    const lat = Number(it.lat);
    const lng = Number(it.lng);
    return lat >= box.latMin && lat <= box.latMax && lng >= box.lngMin && lng <= box.lngMax;
  });
  const scope = candidates.length > 0 ? candidates : valid;

  // 2) 精排
  const scored = scope.map(function (it) {
    const meters = distanceM(Number(user.lng), Number(user.lat), Number(it.lng), Number(it.lat));
    return Object.assign({}, it, { distanceM: meters, tier: tierOf(meters) });
  }).filter(function (it) { return it.distanceM <= maxDistanceM; });

  // 3) 排序：层级 → 距离 → 销量
  scored.sort(function (a, b) {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.distanceM !== b.distanceM) return a.distanceM - b.distanceM;
    return (b.soldCount || 0) - (a.soldCount || 0);
  });

  const tiers = { near: 0, mid: 0, far: 0 };
  scored.forEach(function (it) {
    if (it.tier === 0) tiers.near++;
    else if (it.tier === 1) tiers.mid++;
    else tiers.far++;
  });

  return {
    list: scored.slice(0, limit),
    tiers: tiers,
    scanned: valid.length,
    matched: scored.length,
    coarseHit: !!(candidates && candidates.length),
  };
}

/**
 * 计算两点的距离描述文案（如「距您 850 米」）
 */
function describe(meters) {
  if (meters < 1000) return '距您 ' + meters + ' 米';
  return '距您 ' + (Math.round(meters / 100) / 10) + ' 公里';
}

/**
 * 解析前端传来的坐标，非法/缺失时回落到配置的兜底中心点
 * @param {number|string} lng
 * @param {number|string} lat
 * @returns {{lng:number, lat:number, fallback:boolean, source:string}}
 */
function resolveLocation(lng, lat) {
  const nLng = Number(lng);
  const nLat = Number(lat);
  const ok = Number.isFinite(nLng) && Number.isFinite(nLat) &&
    nLng >= -180 && nLng <= 180 && nLat >= -90 && nLat <= 90 &&
    !(nLng === 0 && nLat === 0);
  if (ok) return { lng: nLng, lat: nLat, fallback: false, source: 'user' };
  return {
    lng: BIZ.lbs.fallbackLng, lat: BIZ.lbs.fallbackLat,
    fallback: true, source: 'fallback',
  };
}

module.exports = {
  encode: encode,
  decodeBounds: decodeBounds,
  neighbors: neighbors,
  distanceM: distanceM,
  tierOf: tierOf,
  TIER_LABEL: TIER_LABEL,
  TIER_DESC: TIER_DESC,
  sortByDistance: sortByDistance,
  describe: describe,
  resolveLocation: resolveLocation,
};
/**
 * 定位工具（M2 · LBS）
 *
 * 设计要点：
 *   1. 三级降级：真实定位 → 本地缓存（30 分钟内） → 不传坐标（服务端回落默认城市）
 *      页面永远拿得到一个可用的 location 对象，不会因为拒绝授权而白屏。
 *   2. 授权只弹一次：用 wx.getSetting 判断 scope.userLocation，
 *      已拒绝过就不再弹窗，直接走缓存/降级，避免反复打扰用户。
 *   3. 坐标系：wx.getLocation 返回 GCJ-02，与服务端 geo.js 口径一致，不做转换。
 *   4. 逆地理不依赖腾讯定位服务：本项目只用到经纬度做距离计算，
 *      城市名用配置里的默认城市兜底，避免多一次网络请求与配额风险。
 */

const config = require('../config/index');

/** 本地缓存 key */
const CACHE_KEY = 'xz_location';
/** 缓存有效期：30 分钟（社区电商场景，用户不会频繁移动） */
const CACHE_TTL_MS = 30 * 60 * 1000;

/** 内存态：同一次会话内复用，避免页面来回切换反复请求定位 */
let memoryCache = null;
/** 授权状态：undefined=未知 / true=已授权 / false=已拒绝 */
let authState = undefined;

/** 读缓存（storage → memory，后者更新更快） */
function readCache() {
  if (memoryCache && Date.now() - memoryCache.time < CACHE_TTL_MS) return memoryCache;
  try {
    const raw = wx.getStorageSync(CACHE_KEY);
    if (raw && raw.lng && raw.lat && Date.now() - raw.time < CACHE_TTL_MS) {
      memoryCache = raw;
      return raw;
    }
  } catch (e) {
    // storage 不可用时忽略
  }
  return null;
}
/** 写缓存（source 一并落库：手动选点后缓存也能还原来源） */
function writeCache(loc) {
  const payload = { lng: loc.lng, lat: loc.lat, time: Date.now(), source: loc.source || 'wx' };
  memoryCache = payload;
  try {
    wx.setStorageSync(CACHE_KEY, payload);
  } catch (e) {
    // 写失败不影响本次使用
  }
}

/** 清除缓存（下拉刷新时用） */
function clearCache() {
  memoryCache = null;
  try {
    wx.removeStorageSync(CACHE_KEY);
  } catch (e) {
    // ignore
  }
}

/** 构造降级位置：不带坐标，服务端会回落默认城市 */
function fallback(reason) {
  return {
    lng: null,
    lat: null,
    source: 'fallback',
    reason: reason || '',
    /** 是否已明确被用户拒绝（页面据此提示「去设置」而非反复引导授权） */
    denied: reason === 'denied',
    text: '按默认城市推荐',
  };
}

/** 读取 wx.getSetting 的授权状态 */
function readSetting(cb) {
  if (!wx.getSetting) {
    cb(undefined);
    return;
  }
  wx.getSetting({
    success: function (res) {
      const v = res.authSetting ? res.authSetting['scope.userLocation'] : undefined;
      authState = v;
      cb(v);
    },
    fail: function () {
      cb(undefined);
    },
  });
}

/**
 * 打开系统定位设置页（用户此前拒绝过时，页面提示里给出入口）
 * @param {function} [done]
 */
function openSetting(done) {
  if (!wx.openSetting) {
    if (done) done();
    return;
  }
  wx.openSetting({
    success: function (res) {
      authState = res.authSetting ? res.authSetting['scope.userLocation'] : undefined;
      if (authState) clearCache();
      if (done) done(authState);
    },
    fail: function () {
      if (done) done();
    },
  });
}

/**
 * 获取当前位置（核心方法）
 *
 * @param {object} [opts]
 * @param {boolean} [opts.force=false] 忽略缓存强制重新定位（下拉刷新用）
 * @param {boolean} [opts.silent=false] 失败时不 toast
 * @param {function} [opts.done] 回调 (location) => {}
 * @returns {object} location 对象（同步返回缓存/降级结果，真实定位异步回填）
 */
function current(opts) {
  const options = opts || {};
  const cb = options.done || function () {};

  // 1) 缓存优先（force 时跳过）
  if (!options.force) {
    const cached = readCache();
    if (cached) {
      const manual = cached.source === 'manual';
      const loc = {
        lng: cached.lng, lat: cached.lat,
        source: manual ? 'manual' : 'cache',
        reason: '',
        denied: false,
        text: manual ? '已使用地图选点' : '已使用上次定位',
      };
      cb(loc);
      return loc;
    }
  }

  // 2) 已知被拒绝 → 不再弹窗，直接降级
  if (authState === false) {
    const loc = fallback('denied');
    cb(loc);
    return loc;
  }

  // 3) 真机定位
  if (!wx.getLocation) {
    const loc = fallback('unsupported');
    cb(loc);
    return loc;
  }

  let settled = false;
  // 兜底：8 秒还没回来就降级，避免页面骨架卡住
  const timer = setTimeout(function () {
    if (settled) return;
    settled = true;
    const loc = fallback('timeout');
    cb(loc);
  }, 8000);

  wx.getLocation({
    type: 'gcj02',
    altitude: 0,
    isHighAccuracy: true,
    highAccuracyExpireTime: 4000,
    success: function (res) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      writeCache({ lng: res.longitude, lat: res.latitude });
      const loc = {
        lng: res.longitude,
        lat: res.latitude,
        source: 'wx',
        reason: '',
        denied: false,
        text: '',
      };
      cb(loc);
    },
    fail: function (err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const msg = (err && err.errMsg) || '';
      // 拒绝授权：记下状态，后续不再弹窗
      if (msg.indexOf('auth deny') > -1 || msg.indexOf('auth denied') > -1) {
        authState = false;
        const loc = fallback('denied');
        cb(loc);
        return;
      }
      const loc = fallback('failed');
      if (!options.silent) {
        wx.showToast({ title: '定位失败，已按默认城市推荐', icon: 'none' });
      }
      cb(loc);
    },
  });

  // 同步返回一个占位，页面先用它渲染骨架
  return { lng: null, lat: null, source: 'pending', reason: '', denied: false, text: '定位中…' };
}

/**
 * 组装请求参数：把 location 转成接口要的 lng/lat
 * 降级时不传（服务端会用默认城市兜底，比传 0 更安全）
 *
 * @param {object} location current() 的返回值
 * @returns {object} { lng?, lat? }
 */
function toParams(location) {
  const loc = location || {};
  if (loc.lng === null || loc.lng === undefined || loc.lat === null || loc.lat === undefined) return {};
  return { lng: loc.lng, lat: loc.lat };
}

/**
 * 定位状态文案（页面直接渲染，避免各页面各拼一套）
 * @param {object} location
 * @returns {{text:string, denied:boolean, canRetry:boolean}}
 */
function statusText(location) {
  const loc = location || {};
  if (loc.source === 'wx') {
    return { text: config.defaultCity || '当前定位', denied: false, canRetry: false };
  }
  if (loc.source === 'manual') {
    return { text: '地图选点', denied: false, canRetry: false };
  }
  if (loc.source === 'cache') {
    return { text: '上次定位', denied: false, canRetry: false };
  }
  if (loc.denied) {
    return { text: '未使用你的位置', denied: true, canRetry: true };
  }
  return { text: config.defaultCity || '默认城市', denied: false, canRetry: true };
}

/**
 * 打开地图手动选点（定位被拒 / 定位不准时的兜底能力）
 * 选点结果写入定位缓存（30 分钟内所有页面复用），source 标记为 manual。
 *
 * @param {object} [opts]
 * @param {function} [opts.done] 回调 (location) => {}，取消时回调 fallback 定位
 * @param {boolean} [opts.silent=true] 取消/失败时是否 toast
 */
function chooseOnMap(opts) {
  const options = opts || {};
  const cb = options.done || function () {};

  if (!wx.chooseLocation) {
    const loc = fallback('unsupported');
    if (!options.silent) {
      wx.showToast({ title: '当前版本不支持地图选点', icon: 'none' });
    }
    cb(loc);
    return;
  }

  wx.chooseLocation({
    success: function (res) {
      const loc = {
        lng: res.longitude,
        lat: res.latitude,
        source: 'manual',
        reason: '',
        denied: false,
        text: '地图选点',
      };
      writeCache(loc);
      cb(loc);
    },
    fail: function () {
      // 用户取消：保持原状，回调降级定位（不写缓存）
      cb(fallback('cancelled'));
    },
  });
}

module.exports = {
  current: current,
  toParams: toParams,
  statusText: statusText,
  chooseOnMap: chooseOnMap,
  clearCache: clearCache,
  openSetting: openSetting,
  readSetting: readSetting,
  CACHE_TTL_MS: CACHE_TTL_MS,
};
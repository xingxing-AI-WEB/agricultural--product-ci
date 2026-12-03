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
    };
  } catch (e) {
    // 配置模块异常不应阻断业务，按安全默认值继续
    return Object.assign({}, FALLBACK);
  }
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

module.exports = {
  FALLBACK,
  snapshot,
  shouldMask,
  shouldPublishLicense,
  expressWhitelist,
  remoteProvinces,
};

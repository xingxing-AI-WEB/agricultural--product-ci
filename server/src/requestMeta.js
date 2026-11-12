/**
 * 请求来源信息（审计日志用）
 *
 * 旧实现把 IP 写死成 10.10.1.21、地点写死成「湖南·长沙」，导致运营同学
 * 明明在天津，日志却显示长沙。这里改为从请求头/连接里取真实客户端 IP；
 * 地点只在反向代理或网关显式下发城市头时展示，没有就留空，
 * 绝不再伪造一个城市。
 *
 * 安全约束：X-Forwarded-For / X-Real-IP / 城市头全部可以由客户端随手伪造，
 * 只有请求来自本机或内网（视为可信反向代理）时才采信；公网直连一律用 socket
 * 地址，避免审计日志的 IP / 地点被请求头污染。代理不在内网时用环境变量
 * XZ_TRUST_PROXY=1 显式声明信任。
 */

/** 去掉 IPv6 映射前缀，统一 127.0.0.1 / ::1 写法 */
function normalizeIp(raw) {
  let ip = String(raw || '').trim();
  if (!ip) return '';
  // X-Forwarded-For 可能是 "client, proxy1, proxy2"，只取第一段
  if (ip.indexOf(',') > -1) ip = ip.split(',')[0].trim();
  if (ip.indexOf('::ffff:') === 0) ip = ip.slice(7);
  if (ip === '::1') ip = '127.0.0.1';
  return ip;
}

/** 是否信任代理头：显式开关，或对端是本机/内网（Nginx 与 Node 同机部署） */
function proxyTrusted(req) {
  const flag = String(process.env.XZ_TRUST_PROXY || '').trim().toLowerCase();
  if (flag === '1' || flag === 'true' || flag === 'yes' || flag === 'on') return true;
  const peer = normalizeIp(req && req.socket && req.socket.remoteAddress);
  if (!peer) return false;
  return isPrivateIp(peer);
}

/**
 * 从 X-Forwarded-For 取值。
 * 链式代理下左侧可能是客户端自带（可伪造）、右侧是最近一跳代理追加的地址，
 * 所以从右往左取第一个公网地址；全是内网（多层内网代理）时取最右一跳。
 */
function forwardedIp(raw) {
  const parts = String(raw || '')
    .split(',')
    .map(normalizeIp)
    .filter(Boolean);
  if (!parts.length) return '';
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (!isPrivateIp(parts[i])) return parts[i];
  }
  return parts[parts.length - 1];
}

/** 客户端 IP：代理可信时优先代理头，否则只信 socket */
function clientIp(req) {
  const headers = (req && req.headers) || {};
  if (proxyTrusted(req)) {
    const forwarded = forwardedIp(headers['x-forwarded-for']);
    if (forwarded) return forwarded;
    const real = normalizeIp(headers['x-real-ip']);
    if (real) return real;
  }
  return normalizeIp(req && req.socket && req.socket.remoteAddress);
}

function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip === '127.0.0.1' || ip === 'localhost') return true;
  const lower = String(ip).toLowerCase();

  /*
   * IPv6：代理与直连都可能走 IPv6。没有这层判断时，fe80::/10 或 fc00::/7
   * 会被当成公网，导致代理头不被采信、审计地点被误判为「未知」。
   */
  if (lower.indexOf(':') > -1) {
    if (lower.indexOf('::ffff:') === 0) return isPrivateIp(lower.slice(7));
    // 未指定地址 / 回环 ::1
    if (lower === '::' || lower === '::1' || lower === '0:0:0:0:0:0:0:1') return true;
    // fc00::/7（唯一本地地址）：fc00 - fdff
    if (/^f[cd][0-9a-f]{2}:/.test(lower)) return true;
    // fe80::/10（链路本地）：fe80 - febf
    if (/^fe[89ab][0-9a-f]:/.test(lower)) return true;
    return false;
  }

  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(lower);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10 || a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

/** 城市头：只在请求来自可信代理时采用，公网直连的客户端头一律忽略 */
function headerCity(req) {
  if (!proxyTrusted(req)) return '';
  const headers = (req && req.headers) || {};
  const raw = headers['x-geo-city'] || headers['x-ip-city'] ||
    headers['x-real-city'] || headers['cf-ipcity'] || '';
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    return decodeURIComponent(text);
  } catch (e) {
    return text;
  }
}

/**
 * 日志地点：
 * - 网关给了城市头 → 直接用；
 * - 内网/本机 → 「内网」；
 * - 公网但没接 IP 归属地库 → 空串（页面显示「未知」），不猜城市。
 */
function locationOf(req, ip) {
  const city = headerCity(req);
  if (city) return city;
  const value = ip === undefined ? clientIp(req) : ip;
  if (isPrivateIp(value)) return '内网';
  return '';
}

module.exports = {
  normalizeIp: normalizeIp,
  clientIp: clientIp,
  isPrivateIp: isPrivateIp,
  locationOf: locationOf,
};

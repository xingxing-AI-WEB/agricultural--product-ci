/**
 * 敏感上传物能力 URL 签名。
 *
 * 敏感场景（认证材料/营业执照/退款凭证）的 /uploads 与 OSS /api/media 地址
 * 必须带短期 HMAC 签名；公开商品图等保持原行为。
 */
const crypto = require('crypto');

const SECRET = process.env.XZ_MEDIA_SECRET || process.env.XZ_JWT_SECRET || 'xz-media-dev-only';
const TTL_MS = Math.max(1000, Number(process.env.XZ_MEDIA_URL_TTL_MS || 30 * 60 * 1000));
const PRIVATE_PREFIXES = ['farmer-cert-', 'license-', 'refund-'];

function stripSignature(raw) {
  const s = String(raw || '');
  const qIndex = s.indexOf('?');
  if (qIndex < 0) return s;
  const base = s.slice(0, qIndex);
  const query = s.slice(qIndex + 1).split('&').filter(function (part) {
    return part && !/^(exp|sig)=/.test(part);
  }).join('&');
  return query ? base + '?' + query : base;
}

function parse(raw) {
  const base = stripSignature(raw);
  const u = new URL(base, 'http://xz.local');
  return { base: base, pathname: u.pathname, key: u.searchParams.get('key') || '' };
}

function isPrivateName(name) {
  const n = String(name || '');
  return PRIVATE_PREFIXES.some(function (prefix) { return n.indexOf(prefix) === 0; });
}

function isPrivateMedia(raw) {
  const p = parse(raw);
  if (p.pathname.indexOf('/uploads/') === 0) {
    return isPrivateName(p.pathname.slice('/uploads/'.length));
  }
  if (p.pathname === '/api/media' && p.key) {
    return isPrivateName(p.key.split('/').pop());
  }
  return false;
}

function signUrl(raw, now) {
  if (!isPrivateMedia(raw)) return String(raw || '');
  const base = stripSignature(raw);
  const exp = String((now || Date.now()) + TTL_MS);
  const sig = crypto.createHmac('sha256', SECRET).update(base + '|' + exp).digest('hex').slice(0, 32);
  return base + (base.indexOf('?') > -1 ? '&' : '?') + 'exp=' + exp + '&sig=' + sig;
}

function verifyUrl(raw, now) {
  if (!isPrivateMedia(raw)) return true;
  const s = String(raw || '');
  const qIndex = s.indexOf('?');
  if (qIndex < 0) return false;
  const params = new URLSearchParams(s.slice(qIndex + 1));
  const exp = params.get('exp') || '';
  const sig = params.get('sig') || '';
  if (!exp || !sig) return false;
  if (Number(exp) < (now || Date.now())) return false;
  const base = stripSignature(s);
  const want = crypto.createHmac('sha256', SECRET).update(base + '|' + exp).digest('hex').slice(0, 32);
  const a = Buffer.from(sig);
  const b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** 响应递归签名（只改字符串，不改变对象结构） */
function signIn(value, depth) {
  const d = depth || 0;
  if (d > 12 || value == null) return value;
  if (typeof value === 'string') return signUrl(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) value[i] = signIn(value[i], d + 1);
    return value;
  }
  if (Buffer.isBuffer(value)) return value;
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    value[keys[i]] = signIn(value[keys[i]], d + 1);
  }
  return value;
}

/** 请求入库前剥离签名，数据里只保存基础地址 */
function stripIn(value, depth) {
  const d = depth || 0;
  if (d > 12 || value == null) return value;
  if (typeof value === 'string') return stripSignature(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) value[i] = stripIn(value[i], d + 1);
    return value;
  }
  if (Buffer.isBuffer(value)) return value;
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    value[keys[i]] = stripIn(value[keys[i]], d + 1);
  }
  return value;
}

module.exports = {
  TTL_MS,
  stripSignature,
  isPrivateMedia,
  isPrivateKey: function (key) { return isPrivateName(String(key || '').split('/').pop()); },
  signUrl,
  verifyUrl,
  signIn,
  stripIn,
};

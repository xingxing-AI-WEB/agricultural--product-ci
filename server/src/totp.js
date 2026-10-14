/**
 * TOTP 动态口令（RFC 6238，兼容 Google Authenticator / 微软身份验证器）
 * 零依赖实现：Base32 + HMAC-SHA1 + 30 秒步长 + 6 位数字
 */

const crypto = require('crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (let i = 0; i < buf.length; i++) {
    value = (value << 8) | buf[i];
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str).replace(/=+$/, '').replace(/\s+/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = B32.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** 生成新的 Base32 密钥（默认 20 字节，与多数验证器默认一致） */
function generateSecret(bytes) {
  return base32Encode(crypto.randomBytes(bytes || 20));
}

/** 计算某一时刻的动态码 */
function code(secret, atMs, stepSeconds, digits) {
  const step = stepSeconds || 30;
  const len = digits || 6;
  const counter = Math.floor((atMs === undefined ? Date.now() : atMs) / 1000 / step);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 4294967296), 0);
  buf.writeUInt32BE(counter % 4294967296, 4);
  const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const num = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(num % Math.pow(10, len)).padStart(len, '0');
}

/** 校验（默认容忍前后各 1 个时间窗，处理时钟漂移） */
function verify(secret, input, window_) {
  if (!secret || !input) return false;
  const w = window_ === undefined ? 1 : window_;
  const now = Date.now();
  const target = String(input).trim();
  for (let i = -w; i <= w; i++) {
    if (code(secret, now + i * 30000) === target) return true;
  }
  return false;
}

/** 生成可被验证器扫描的 otpauth 链接（前端可据此渲染二维码） */
function otpauthUri(secret, account, issuer) {
  const label = encodeURIComponent((issuer || '乡助优选') + ':' + account);
  return 'otpauth://totp/' + label + '?secret=' + secret +
    '&issuer=' + encodeURIComponent(issuer || '乡助优选') + '&algorithm=SHA1&digits=6&period=30';
}

module.exports = { generateSecret, code, verify, otpauthUri, base32Encode, base32Decode };

/**
 * 密码哈希与口令策略（零依赖，用 Node 内置 crypto 的 scrypt）
 *
 * 存储格式：scrypt$N$r$p$saltBase64$keyBase64
 * - 每个账号独立随机盐，抗彩虹表
 * - 校验用 timingSafeEqual，抗时序侧信道
 * - 兼容历史明文密码：首次登录校验通过后自动升级为哈希（见 auth.adminLogin）
 */

const crypto = require('crypto');
const { promisify } = require('util');

const scryptAsync = promisify(crypto.scrypt);

const N = 16384;      // CPU/内存代价
const R = 8;
const P = 1;
const KEYLEN = 32;

/** 生成哈希 */
function hash(plain) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(plain), salt, KEYLEN, { N: N, r: R, p: P });
  return ['scrypt', N, R, P, salt.toString('base64'), key.toString('base64')].join('$');
}

async function hashAsync(plain) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(String(plain), salt, KEYLEN, { N: N, r: R, p: P });
  return ['scrypt', N, R, P, salt.toString('base64'), Buffer.from(key).toString('base64')].join('$');
}

/** 进程内缓存（种子数据每次 buildSeed 都会算哈希，缓存避免重复开销） */
const cache = new Map();
function hashCached(plain) {
  const key = 'k:' + plain;
  if (!cache.has(key)) cache.set(key, hash(plain));
  return cache.get(key);
}

function isHashed(stored) {
  return typeof stored === 'string' && stored.indexOf('scrypt$') === 0;
}

/** 校验：返回 true/false */
function verify(plain, stored) {
  if (!stored) return false;
  if (!isHashed(stored)) {
    // 历史明文密码：等值比较（调用方负责升级存储）
    return String(stored) === String(plain);
  }
  const parts = String(stored).split('$');
  if (parts.length !== 6) return false;
  const n = parseInt(parts[1], 10);
  const r = parseInt(parts[2], 10);
  const p = parseInt(parts[3], 10);
  const salt = Buffer.from(parts[4], 'base64');
  const expected = Buffer.from(parts[5], 'base64');
  let key;
  try {
    key = crypto.scryptSync(String(plain), salt, expected.length, { N: n, r: r, p: p });
  } catch (e) {
    return false;
  }
  if (key.length !== expected.length) return false;
  return crypto.timingSafeEqual(key, expected);
}

async function verifyAsync(plain, stored) {
  if (!stored) return false;
  if (!isHashed(stored)) {
    return String(stored) === String(plain);
  }
  const parts = String(stored).split('$');
  if (parts.length !== 6) return false;
  const n = parseInt(parts[1], 10);
  const r = parseInt(parts[2], 10);
  const p = parseInt(parts[3], 10);
  const salt = Buffer.from(parts[4], 'base64');
  const expected = Buffer.from(parts[5], 'base64');
  try {
    const key = Buffer.from(await scryptAsync(String(plain), salt, expected.length, { N: n, r: r, p: p }));
    if (key.length !== expected.length) return false;
    return crypto.timingSafeEqual(key, expected);
  } catch (e) {
    return false;
  }
}

/** 是否需要升级存储形态（明文 → 哈希） */
function needsUpgrade(stored) {
  return !isHashed(stored);
}

/**
 * 口令强度策略（用于新建账号 / 改密）
 * 规则：≥ 8 位，且同时包含字母与数字
 */
function checkPolicy(plain) {
  const s = String(plain || '');
  if (s.length < 8) return { ok: false, message: '密码至少 8 位（需包含字母和数字）' };
  if (!/[A-Za-z]/.test(s) || !/[0-9]/.test(s)) return { ok: false, message: '密码需同时包含字母和数字' };
  return { ok: true, message: '' };
}

module.exports = {
  hash, hashAsync, hashCached, verify, verifyAsync, isHashed, needsUpgrade, checkPolicy,
  SCRYPT: { N: N, r: R, p: P },
};

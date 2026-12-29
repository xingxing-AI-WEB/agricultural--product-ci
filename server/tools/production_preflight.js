/**
 * Production release gate for secrets that must never be accepted in a
 * deployed runtime. This runs before code replacement/restart.
 */
if (!process.env.NODE_ENV) process.env.NODE_ENV = 'production';
const fs = require('fs');
const config = require('../src/config');
const auth = require('../src/auth');
const wechatPay = require('../src/wechatPay');

const failures = [];
const pay = config.payment || {};
const wx = pay.wechat || {};

function requireValue(name, value, minLength) {
  if (!String(value || '').trim()) {
    failures.push(name + ' is required');
    return;
  }
  if (minLength && String(value).length < minLength) {
    failures.push(name + ' must be at least ' + minLength + ' characters');
  }
}

function requireHttps(name, value) {
  requireValue(name, value);
  if (value && !/^https:\/\//i.test(String(value))) {
    failures.push(name + ' must be an HTTPS URL');
  }
}

function requireRootHttpsOrigin(name, value) {
  requireValue(name, value);
  const raw = String(value || '').trim();
  if (!raw) return;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (e) {
    failures.push(name + ' must be a valid URL');
    return;
  }
  if (parsed.protocol !== 'https:') failures.push(name + ' must use HTTPS');
  if (parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username || parsed.password) {
    failures.push(name + ' must be an origin without path, query, credentials, or fragment');
  }
}

function requireKeyFile(name, value) {
  const raw = String(value || '').trim();
  requireValue(name, raw);
  if (!raw || raw.indexOf('-----BEGIN') > -1) return;
  const resolved = require('path').isAbsolute(raw)
    ? raw
    : require('path').resolve(__dirname, '..', raw);
  if (!fs.existsSync(resolved)) failures.push(name + ' file does not exist: ' + resolved);
}

requireValue('XZ_JWT_SECRET', process.env.XZ_JWT_SECRET, 32);
requireValue('WX_APPID', process.env.WX_APPID);
requireValue('WX_SECRET', process.env.WX_SECRET);
if (auth.demoLoginEnabled) failures.push('XZ_ALLOW_DEMO_LOGIN must be false in production');
/* P1-4（2026-11-25）：认领 = 首个登录者接管预置账号及资产，生产不允许 */
if (auth.openidClaimEnabled) failures.push('XZ_ALLOW_OPENID_CLAIM must be false in production');
if (String(process.env.XZ_LOGISTICS_CALLBACK_ALLOW_UNSIGNED || '').toLowerCase() === 'true') {
  failures.push('XZ_LOGISTICS_CALLBACK_ALLOW_UNSIGNED must be false in production');
}
if (String(process.env.XZ_LOGISTICS_PROVIDER_REQUIRED || '').toLowerCase() === 'true' &&
    (!process.env.KD100_CUSTOMER || !process.env.KD100_KEY)) {
  failures.push('KD100_CUSTOMER and KD100_KEY are required when XZ_LOGISTICS_PROVIDER_REQUIRED=true');
}
if (String(process.env.XZ_EXPERIENCE_PAY || '').toLowerCase() === 'true') {
  failures.push('XZ_EXPERIENCE_PAY must be false in production');
}
if (String(process.env.XZ_EXPERIENCE_LOGIN || '').toLowerCase() === 'true') {
  failures.push('XZ_EXPERIENCE_LOGIN must be false in production');
}
if (String(process.env.XZ_DEMO_AUTO_SHIP || '').toLowerCase() !== 'false') {
  failures.push('XZ_DEMO_AUTO_SHIP must be false in production');
}
if (String(process.env.XZ_DEMO_AUTO_CERT || '').toLowerCase() !== 'false') {
  failures.push('XZ_DEMO_AUTO_CERT must be false in production');
}
if (String(pay.mode || '').toLowerCase() !== 'wechat') {
  failures.push('XZ_PAY_MODE must be wechat in production');
}
if (String(config.driver || '').toLowerCase() !== 'mysql') {
  failures.push('DB_DRIVER must be mysql in production');
}
if (String(process.env.XZ_ALLOW_WEAK_ADMIN_PASSWORD || '').toLowerCase() === 'true') {
  failures.push('XZ_ALLOW_WEAK_ADMIN_PASSWORD must not be true in production; reset admin passwords first');
}
const ossEnabled = !!(
  process.env.ALIYUN_OSS_BUCKET &&
  process.env.ALIYUN_OSS_ENDPOINT &&
  process.env.ALIYUN_OSS_ACCESS_KEY_ID &&
  process.env.ALIYUN_OSS_ACCESS_KEY_SECRET
);
const ossPublicBase = String(process.env.ALIYUN_OSS_PUBLIC_BASE || '').trim();
const ossMode = String(process.env.ALIYUN_OSS_URL_MODE || (ossPublicBase ? 'public' : 'proxy')).toLowerCase();
if (['proxy', 'public'].indexOf(ossMode) === -1) {
  failures.push('ALIYUN_OSS_URL_MODE must be proxy or public');
}
if (ossEnabled && ossMode === 'proxy') {
  requireRootHttpsOrigin('XZ_PUBLIC_BASE_URL', process.env.XZ_PUBLIC_BASE_URL);
  try {
    const pubHost = new URL(String(process.env.XZ_PUBLIC_BASE_URL || '')).host.toLowerCase();
    const endpointHost = new URL(
      /^https?:\/\//i.test(String(process.env.ALIYUN_OSS_ENDPOINT || ''))
        ? String(process.env.ALIYUN_OSS_ENDPOINT)
        : 'https://' + String(process.env.ALIYUN_OSS_ENDPOINT || '')
    ).host.toLowerCase();
    if (pubHost && (pubHost === endpointHost || /\.aliyuncs\.com$/i.test(pubHost))) {
      failures.push('XZ_PUBLIC_BASE_URL must be the backend API origin, not the OSS endpoint/CDN host; /api/media proxy would 404');
    }
  } catch (e) {}
}
if (ossEnabled && ossMode === 'public' && ossPublicBase) {
  requireRootHttpsOrigin('ALIYUN_OSS_PUBLIC_BASE', ossPublicBase);
}
if (String(wx.mode || '').toLowerCase() !== 'direct') {
  failures.push('WX_PAY_MODE must be direct for the current release');
}
if (!wx.mchid) failures.push('WX_PAY_MCHID is required');
if (!wx.appid) failures.push('WX_PAY_APPID is required');
if (wx.appid && process.env.WX_APPID && String(wx.appid) !== String(process.env.WX_APPID)) {
  failures.push('WX_PAY_APPID must match WX_APPID');
}
requireValue('WX_PAY_API_V3_KEY', wx.apiV3Key);
requireValue('WX_PAY_MERCHANT_SERIAL_NO', wx.merchantSerialNo);
requireKeyFile('WX_PAY_MERCHANT_PRIVATE_KEY', wx.merchantPrivateKeyPath);
requireValue('WX_PAY_PUBLIC_KEY_ID', wx.publicKeyId);
requireKeyFile('WX_PAY_PUBLIC_KEY', wx.publicKeyPath);
requireHttps('WX_PAY_NOTIFY_URL', wx.notifyUrl);
requireHttps('WX_PAY_REFUND_NOTIFY_URL', wx.refundNotifyUrl);
if (!wechatPay.credentialsReady(wx)) failures.push('WeChat Pay credentials are incomplete');

if (failures.length) {
  console.error('[production-preflight] FAIL');
  failures.forEach(function (message) { console.error('- ' + message); });
  process.exit(1);
}

console.log('[production-preflight] PASS');

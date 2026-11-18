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

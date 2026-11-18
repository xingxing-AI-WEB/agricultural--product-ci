/**
 * 微信支付 A 直连配置自检（上线前 / 改配置后运行）
 *
 * 用法：
 *   node tools/check_wechat_pay_config.js
 *
 * 只读配置，不发起真实支付、不打印任何密钥内容。
 * 退出码：0 配置完整；1 有阻塞项。
 */

const fs = require('fs');
const path = require('path');

const config = require('../src/config');
const wechatPay = require('../src/wechatPay');

const pay = config.payment || {};
const wx = pay.wechat || {};
const mode = String(wx.mode || 'direct').toLowerCase();

const blockers = [];
const warnings = [];

function filled(name, value) {
  if (!String(value || '').trim()) blockers.push('缺少 ' + name);
}

function checkFile(name, value) {
  const raw = String(value || '').trim();
  if (!raw) {
    blockers.push('缺少 ' + name);
    return;
  }
  if (raw.indexOf('-----BEGIN') > -1) return; // 直接内联 PEM
  const serverDir = path.join(__dirname, '..');
  const resolved = path.isAbsolute(raw) ? raw : (
    fs.existsSync(path.resolve(serverDir, raw))
      ? path.resolve(serverDir, raw)
      : path.resolve(process.cwd(), raw)
  );
  if (!fs.existsSync(resolved)) {
    blockers.push(name + ' 文件不存在：' + resolved);
  } else {
    try {
      fs.accessSync(resolved, fs.constants.R_OK);
    } catch (e) {
      blockers.push(name + ' 文件不可读：' + resolved);
    }
  }
}

console.log('微信支付 A 直连配置自检');
console.log('='.repeat(56));
console.log('支付总开关 XZ_PAY_MODE      : ' + (pay.mode || '(未配置)'));
console.log('通道模式   WX_PAY_MODE      : ' + mode);
console.log('凭据完整   credentialsReady : ' + (wechatPay.credentialsReady(wx) ? '是' : '否'));
console.log('平台商户号 WX_PAY_MCHID     : ' + (wx.mchid || '(未配置)'));
console.log('小程序 AppID WX_PAY_APPID   : ' + (wx.appid || '(未配置)'));
console.log('支付回调   notify_url       : ' + (wx.notifyUrl || '(未配置)'));
console.log('退款回调   refund_notify_url: ' + (wx.refundNotifyUrl || '(未配置)'));
console.log('-'.repeat(56));

if (mode !== 'direct') {
  blockers.push('一期只支持 WX_PAY_MODE=direct，当前为 ' + mode);
}

filled('WX_PAY_MCHID', wx.mchid);
filled('WX_PAY_APPID', wx.appid);
filled('WX_PAY_API_V3_KEY', wx.apiV3Key);
filled('WX_PAY_MERCHANT_SERIAL_NO', wx.merchantSerialNo);
checkFile('WX_PAY_MERCHANT_PRIVATE_KEY', wx.merchantPrivateKeyPath);
filled('WX_PAY_PUBLIC_KEY_ID', wx.publicKeyId);
checkFile('WX_PAY_PUBLIC_KEY', wx.publicKeyPath);

if (!wx.notifyUrl) {
  blockers.push('缺少 WX_PAY_NOTIFY_URL');
} else if (!/^https:\/\//i.test(String(wx.notifyUrl))) {
  blockers.push('WX_PAY_NOTIFY_URL 必须是公网 HTTPS 地址');
} else if (String(wx.notifyUrl).indexOf('?') > -1) {
  blockers.push('WX_PAY_NOTIFY_URL 不能携带查询参数');
}

if (!wx.refundNotifyUrl) {
  blockers.push('缺少 WX_PAY_REFUND_NOTIFY_URL');
} else if (!/^https:\/\//i.test(String(wx.refundNotifyUrl))) {
  blockers.push('WX_PAY_REFUND_NOTIFY_URL 必须是公网 HTTPS 地址');
} else if (String(wx.refundNotifyUrl).indexOf('?') > -1) {
  blockers.push('WX_PAY_REFUND_NOTIFY_URL 不能携带查询参数');
}

if (pay.mode !== 'wechat') {
  warnings.push('XZ_PAY_MODE 当前不是 wechat；即使商户参数完整，下单仍走 mock 支付');
}

const wxSecret = String(process.env.WX_SECRET || '').trim();
if (pay.mode === 'wechat' && !wxSecret) {
  warnings.push('WX_SECRET 未配置：小程序登录会走 demo openid，真实 JSAPI 支付会报「appid和openid不匹配」');
} else if (wxSecret && wxSecret.length !== 32) {
  warnings.push('WX_SECRET 长度为 ' + wxSecret.length + '，微信小程序 AppSecret 应为 32 位；请重新复制，避免多一个字符/注释');
}

if (wx.appid && process.env.WX_APPID && String(wx.appid) !== String(process.env.WX_APPID)) {
  warnings.push('WX_PAY_APPID 与小程序登录 WX_APPID 不一致；直连模式下 openid 必须属于同一 AppID');
}

if (blockers.length) {
  console.log('\n阻塞项：');
  blockers.forEach(function (x) { console.log('  ✗ ' + x); });
}
if (warnings.length) {
  console.log('\n提醒：');
  warnings.forEach(function (x) { console.log('  ! ' + x); });
}
if (!blockers.length && !warnings.length) {
  console.log('\n配置完整，可以进入 0.01 元真实支付联调。');
}
console.log('='.repeat(56));

process.exit(blockers.length ? 1 : 0);

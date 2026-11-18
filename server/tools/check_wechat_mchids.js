/**
 * 微信支付商户号连通性诊断（不落单，除非显式 --jsapi）
 *
 * 用途：企业有多个候选商户号时，快速判断：
 *   1. 当前 APIv3 证书/私钥是否能驱动这个商户号；
 *   2. 收付通模式下，该子商户号是否已授权；
 *   3. 可选：下 1 分钱 JSAPI 单，判断 JSAPI 产品权限（会创建未支付订单，脚本会立即关单）。
 *
 * 用法：
 *   # 直连（A）：候选号是普通商户号，使用 WX_PAY_MCHID 对应的证书逐一试
 *   node tools/check_wechat_mchids.js 274604219 274484213 274443844 274441473
 *
 *   # 收付通（B）：候选号是二级商户号，使用 WX_PAY_SP_MCHID 对应的服务商证书
 *   node tools/check_wechat_mchids.js --mode=partner 274604219 274484213
 *
 *   # 额外验证 JSAPI（需要绑定 AppID 下的真实用户 openid）
 *   node tools/check_wechat_mchids.js --jsapi --openid=oXXXXXXXXXXXXXXXX 274604219
 *
 * 注意：
 *   - 商户号本身没有公开的权限查询接口；本脚本用“查一个不存在的订单”验证认证，
 *     用 1 分钱 JSAPI 下单验证产品权限。
 *   - 直连模式默认复用同一套证书；如果四个商户号各有独立证书，需要用对应证书分别运行。
 *   - 不会打印私钥、APIv3 密钥或证书内容。
 */

const config = require('../src/config');
const wechatPay = require('../src/wechatPay');

function argValue(name) {
  const prefix = '--' + name + '=';
  const hit = process.argv.filter(function (x) { return x.indexOf(prefix) === 0; })[0];
  return hit ? hit.slice(prefix.length) : '';
}

const modeArg = (argValue('mode') || '').toLowerCase();
const jsapi = process.argv.indexOf('--jsapi') > -1;
const openid = argValue('openid');
const mchids = process.argv.slice(2).filter(function (x) { return /^\d{6,32}$/.test(x); });

if (!mchids.length) {
  console.log('用法：node tools/check_wechat_mchids.js [--mode=direct|partner] [--jsapi --openid=xxx] 商户号...');
  process.exit(1);
}

const original = Object.assign({}, config.payment.wechat);
const mode = modeArg || (String(original.mode).toLowerCase() === 'partner' ? 'partner' : 'direct');

function messageOf(e) {
  return String((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 240);
}

function notFound(e) {
  return /ORDER_NOT_EXIST|订单不存在|404/.test(messageOf(e));
}

async function probeAuth(mchid) {
  const c = config.payment.wechat;
  Object.assign(c, original);
  c.mode = mode;
  if (mode === 'partner') {
    c.spMchid = original.spMchid;
    c.spAppid = original.spAppid;
  } else {
    c.mchid = mchid;
    c.appid = original.appid;
  }
  if (!wechatPay.credentialsReady(c)) {
    return { ok: false, level: 'config', message: '凭据不完整（mode=' + mode + '）' };
  }
  const tx = { outTradeNo: ('CHECK' + Date.now() + Math.floor(Math.random() * 1000)).slice(0, 32) };
  const shop = mode === 'partner' ? { wechatSubMchid: mchid } : {};
  try {
    await wechatPay.queryPayment(tx, { shop: shop });
    return { ok: true, level: 'auth', message: '认证通过（查询返回 2xx）' };
  } catch (e) {
    if (notFound(e)) {
      return { ok: true, level: 'auth', message: '认证通过（订单不存在，符合预期）' };
    }
    return { ok: false, level: 'auth', message: messageOf(e) };
  }
}

async function probeJsapi(mchid) {
  const c = config.payment.wechat;
  Object.assign(c, original);
  c.mode = mode;
  if (mode === 'partner') {
    c.spMchid = original.spMchid;
    c.spAppid = original.spAppid;
  } else {
    c.mchid = mchid;
    c.appid = original.appid;
  }
  if (!openid) return { ok: false, level: 'jsapi', message: '缺少 --openid，跳过 JSAPI 实测' };
  if (!c.notifyUrl) return { ok: false, level: 'jsapi', message: '缺少 WX_PAY_NOTIFY_URL，跳过 JSAPI 实测' };
  const outTradeNo = ('JSAPI' + Date.now() + Math.floor(Math.random() * 1000)).slice(0, 32);
  const order = {
    createTime: Date.now(),
    payAmount: 1,
    items: [{ goodsName: 'JSAPI权限诊断（1分，自动关闭）' }],
  };
  const shop = mode === 'partner' ? { wechatSubMchid: mchid } : {};
  try {
    const r = await wechatPay.createMiniProgramPayment(order, {
      shop: shop,
      openid: openid,
      outTradeNo: outTradeNo,
    });
    // 立即关单，避免留下未支付订单
    try {
      await wechatPay.closePayment({ outTradeNo: outTradeNo }, { shop: shop });
    } catch (e) { /* 关单失败不影响权限判断 */ }
    return { ok: true, level: 'jsapi', message: 'JSAPI 已开通（prepay_id=' + String(r.prepayId || '').slice(0, 16) + '...）' };
  } catch (e) {
    return { ok: false, level: 'jsapi', message: messageOf(e) };
  }
}

(async function run() {
  console.log('微信支付商户号诊断');
  console.log('='.repeat(64));
  console.log('模式：' + mode + '（' + (mode === 'partner' ? '服务商/收付通子商户' : '普通商户直连') + '）');
  console.log('候选：' + mchids.join(', '));
  console.log('-'.repeat(64));
  const results = [];
  try {
    for (let i = 0; i < mchids.length; i++) {
      const mchid = mchids[i];
      const auth = await probeAuth(mchid);
      let js = null;
      if (jsapi && auth.ok) js = await probeJsapi(mchid);
      results.push({ mchid: mchid, auth: auth, jsapi: js });
      console.log((i + 1) + '. ' + mchid);
      console.log('   认证：' + (auth.ok ? '通过' : '失败') + ' — ' + auth.message);
      if (js) console.log('   JSAPI：' + (js.ok ? '通过' : '失败') + ' — ' + js.message);
    }
  } finally {
    Object.assign(config.payment.wechat, original);
  }
  const ok = results.filter(function (r) { return r.auth.ok; });
  console.log('='.repeat(64));
  console.log('认证通过：' + ok.length + ' / ' + results.length +
    (ok.length ? '（' + ok.map(function (r) { return r.mchid; }).join(', ') + '）' : ''));
  if (!jsapi) console.log('提示：未加 --jsapi 只验证商户号/证书，不验证 JSAPI 产品权限。');
  process.exit(ok.length ? 0 : 1);
})();

/**
 * 微信支付 APIv3 最小服务端客户端。
 *
 * 支持：
 *   - 平台收付通（partner）：sp_mchid + sub_mchid
 *   - 直连商户（direct）：mchid
 *
 * 统一负责 APIv3 请求签名、应答验签，以及支付/退款的主动查询与关单。
 */

const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const config = require('./config');

const HOST = 'api.mch.weixin.qq.com';

function cfg() {
  return config.payment && config.payment.wechat ? config.payment.wechat : {};
}

function credentialsReady(c) {
  const mode = String((c || cfg()).mode || 'partner').toLowerCase();
  const x = c || cfg();
  const base = !!(x.apiV3Key && x.merchantSerialNo && x.merchantPrivateKeyPath && x.publicKeyPath);
  if (!base) return false;
  if (mode === 'partner') return !!(x.spMchid && x.spAppid);
  return !!(x.mchid && x.appid);
}

function readKey(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.indexOf('-----BEGIN') > -1) return raw;
  return fs.readFileSync(raw, 'utf8');
}

function nonce() {
  return crypto.randomBytes(16).toString('hex');
}

function sign(message, privateKey) {
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(message);
  signer.end();
  return signer.sign(privateKey, 'base64');
}

function verify(headers, body, publicKey) {
  const timestamp = String(headers['wechatpay-timestamp'] || '');
  const nonceStr = String(headers['wechatpay-nonce'] || '');
  const signature = String(headers['wechatpay-signature'] || '');
  if (!timestamp || !nonceStr || !signature) throw new Error('微信支付应答缺少签名头');
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(timestamp + '\n' + nonceStr + '\n' + body + '\n', 'utf8');
  verifier.end();
  if (!verifier.verify(publicKey, Buffer.from(signature, 'base64'))) {
    throw new Error('微信支付应答验签失败');
  }
}

function authorization(method, path, body, c) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonceStr = nonce();
  const privateKey = readKey(c.merchantPrivateKeyPath);
  if (!privateKey) throw new Error('微信支付商户私钥未配置');
  const message = method + '\n' + path + '\n' + timestamp + '\n' + nonceStr + '\n' + body + '\n';
  const signature = sign(message, privateKey);
  const mchid = String(c.mode).toLowerCase() === 'partner' ? c.spMchid : c.mchid;
  return 'WECHATPAY2-SHA256-RSA2048 mchid="' + mchid + '",nonce_str="' + nonceStr +
    '",signature="' + signature + '",timestamp="' + timestamp +
    '",serial_no="' + c.merchantSerialNo + '"';
}

function request(path, body, c, method) {
  if (!credentialsReady(c)) {
    return Promise.reject(new Error('微信支付商户参数未配置完整'));
  }
  const httpMethod = String(method || 'POST').toUpperCase();
  const raw = body === undefined ? '' : JSON.stringify(body);
  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Authorization: authorization(httpMethod, path, raw, c),
    'User-Agent': 'xiangzhu-pay/1.0',
  };
  if (raw) headers['Content-Length'] = Buffer.byteLength(raw);
  return new Promise(function (resolve, reject) {
    const req = https.request({
      hostname: HOST,
      port: 443,
      path: path,
      method: httpMethod,
      headers: headers,
      timeout: 10000,
    }, function (res) {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', function (chunk) { text += chunk; });
      res.on('end', function () {
        try {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            let message = text;
            try { message = JSON.parse(text).message || text; } catch (e) {}
            return reject(new Error('微信支付请求失败 ' + res.statusCode + '：' + message));
          }
          verify(res.headers, text, readKey(c.publicKeyPath));
          resolve(text ? JSON.parse(text) : {});
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('timeout', function () { req.destroy(new Error('微信支付请求超时')); });
    req.on('error', reject);
    if (raw) req.write(raw);
    req.end();
  });
}

function rfc3339(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, '+00:00');
}

function miniProgramSign(appid, prepayId, privateKey) {
  const timeStamp = String(Math.floor(Date.now() / 1000));
  const nonceStr = nonce();
  const pkg = 'prepay_id=' + prepayId;
  const message = appid + '\n' + timeStamp + '\n' + nonceStr + '\n' + pkg + '\n';
  return {
    timeStamp: timeStamp,
    nonceStr: nonceStr,
    package: pkg,
    signType: 'RSA',
    paySign: sign(message, privateKey),
  };
}

async function createMiniProgramPayment(order, input) {
  const c = cfg();
  const mode = String(c.mode || 'partner').toLowerCase();
  const shop = input && input.shop ? input.shop : {};
  const payerOpenid = String((input && input.openid) || '');
  if (!payerOpenid) throw new Error('缺少支付用户 OpenID');
  const description = String((order.items && order.items[0] && order.items[0].goodsName) || '乡善集订单').slice(0, 127);
  const common = {
    description: description,
    out_trade_no: input.outTradeNo,
    time_expire: rfc3339(Number(order.createTime) + require('./rules').CONST.ORDER_TIMEOUT_MS),
    notify_url: c.notifyUrl,
    amount: { total: Number(order.payAmount || 0), currency: 'CNY' },
  };
  let path;
  let body;
  let appid;
  if (mode === 'partner') {
    const subMchid = String(shop.wechatSubMchid || '');
    if (!subMchid) throw new Error('店铺未配置微信支付二级商户号');
    path = '/v3/pay/partner/transactions/jsapi';
    appid = c.spAppid;
    body = Object.assign(common, {
      sp_appid: c.spAppid,
      sp_mchid: c.spMchid,
      sub_mchid: subMchid,
      payer: { sp_openid: payerOpenid },
      settle_info: { profit_sharing: true },
    });
  } else {
    path = '/v3/pay/transactions/jsapi';
    appid = c.appid;
    body = Object.assign(common, {
      appid: c.appid,
      mchid: c.mchid,
      payer: { openid: payerOpenid },
    });
  }
  const result = await request(path, body, c);
  if (!result.prepay_id) throw new Error('微信支付未返回 prepay_id');
  return {
    providerMode: mode,
    prepayId: result.prepay_id,
    params: miniProgramSign(appid, result.prepay_id, readKey(c.merchantPrivateKeyPath)),
  };
}

async function createRefund(order, refund, input) {
  const c = cfg();
  const mode = String(c.mode || 'partner').toLowerCase();
  const shop = input && input.shop ? input.shop : {};
  const body = {
    out_trade_no: String(order.outTradeNo || ''),
    out_refund_no: String(refund.outRefundNo || ''),
    reason: String(refund.reason || '用户申请退款').slice(0, 80),
    notify_url: c.refundNotifyUrl,
    amount: {
      refund: Number(refund.amountFen || 0),
      total: Number(order.payAmount || 0),
      currency: 'CNY',
    },
  };
  if (mode === 'partner') {
    const subMchid = String(shop.wechatSubMchid || '');
    if (!subMchid) throw new Error('店铺未配置微信支付二级商户号');
    body.sub_mchid = subMchid;
  }
  return request('/v3/refund/domestic/refunds', body, c);
}

function partnerQuery(c, shop) {
  const subMchid = String(shop && shop.wechatSubMchid || '').trim();
  if (!subMchid) throw new Error('店铺未配置微信支付二级商户号');
  return 'sp_mchid=' + encodeURIComponent(c.spMchid) +
    '&sub_mchid=' + encodeURIComponent(subMchid);
}

/** 主动查询支付结果；只读，不修改本地订单。 */
async function queryPayment(transaction, input) {
  const c = cfg();
  const mode = String(c.mode || 'partner').toLowerCase();
  const outTradeNo = String(transaction && transaction.outTradeNo || '');
  if (!outTradeNo) throw new Error('缺少微信支付商户订单号');
  const shop = input && input.shop ? input.shop : {};
  if (mode === 'partner') {
    return request('/v3/pay/partner/transactions/out-trade-no/' +
      encodeURIComponent(outTradeNo) + '?' + partnerQuery(c, shop), undefined, c, 'GET');
  }
  return request('/v3/pay/transactions/out-trade-no/' +
    encodeURIComponent(outTradeNo) + '?mchid=' + encodeURIComponent(c.mchid), undefined, c, 'GET');
}

/** 关闭未支付订单。关单返回 ORDERPAID 时，调用方必须转为查询并补记支付。 */
async function closePayment(transaction, input) {
  const c = cfg();
  const mode = String(c.mode || 'partner').toLowerCase();
  const outTradeNo = String(transaction && transaction.outTradeNo || '');
  if (!outTradeNo) throw new Error('缺少微信支付商户订单号');
  const shop = input && input.shop ? input.shop : {};
  if (mode === 'partner') {
    const path = '/v3/pay/partner/transactions/out-trade-no/' +
      encodeURIComponent(outTradeNo) + '/close';
    const subMchid = String(shop.wechatSubMchid || '');
    if (!subMchid) throw new Error('店铺未配置微信支付二级商户号');
    return request(path, { sp_mchid: c.spMchid, sub_mchid: subMchid }, c);
  }
  return request('/v3/pay/transactions/out-trade-no/' +
    encodeURIComponent(outTradeNo) + '/close', { mchid: c.mchid }, c);
}

/** 主动查询退款结果；只读，不修改本地退款单。 */
async function queryRefund(refund) {
  const outRefundNo = String(refund && refund.outRefundNo || '');
  if (!outRefundNo) throw new Error('缺少微信退款单号');
  return request('/v3/refund/domestic/refunds/' + encodeURIComponent(outRefundNo),
    undefined, cfg(), 'GET');
}

module.exports = {
  credentialsReady,
  createMiniProgramPayment,
  createRefund,
  queryPayment,
  closePayment,
  queryRefund,
  miniProgramSign,
  authorization,
  verify,
  rfc3339,
};

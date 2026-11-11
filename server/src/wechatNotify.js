/**
 * 微信支付 APIv3 回调验签与资源解密。
 *
 * 只负责安全解析，不负责业务状态迁移；解析后的幂等事件统一交给 payment.js。
 */

const crypto = require('crypto');
const fs = require('fs');

function readKey(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.indexOf('-----BEGIN') > -1) return raw;
  return fs.readFileSync(raw, 'utf8');
}

function header(headers, name) {
  const h = headers || {};
  return String(h[name] || h[name.toLowerCase()] || h[name.toUpperCase()] || '');
}

function verifyAndDecrypt(headers, rawBody, options) {
  const opts = options || {};
  const timestamp = header(headers, 'wechatpay-timestamp');
  const nonce = header(headers, 'wechatpay-nonce');
  const signature = header(headers, 'wechatpay-signature');
  const serial = header(headers, 'wechatpay-serial');
  if (!timestamp || !nonce || !signature) throw new Error('微信支付回调缺少签名头');
  if (opts.maxSkewSec && Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > opts.maxSkewSec) {
    throw new Error('微信支付回调时间戳已过期');
  }
  if (opts.publicKeyId && serial !== String(opts.publicKeyId)) {
    throw new Error('微信支付回调公钥序列号不匹配');
  }
  const publicKey = readKey(opts.publicKey || opts.publicKeyPath);
  if (!publicKey) throw new Error('微信支付回调公钥未配置');
  const raw = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  const message = timestamp + '\n' + nonce + '\n' + raw + '\n';
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(message, 'utf8');
  verifier.end();
  if (!verifier.verify(publicKey, Buffer.from(signature, 'base64'))) {
    throw new Error('微信支付回调验签失败');
  }

  const payload = JSON.parse(raw);
  const resource = payload.resource || {};
  if (resource.algorithm !== 'AEAD_AES_256_GCM') throw new Error('不支持的微信支付通知加密算法');
  const key = Buffer.from(String(opts.apiV3Key || ''), 'utf8');
  if (key.length !== 32) throw new Error('微信支付 APIv3 Key 必须为 32 字节');
  const ciphertext = Buffer.from(String(resource.ciphertext || ''), 'base64');
  if (ciphertext.length <= 16) throw new Error('微信支付通知密文损坏');
  const authTag = ciphertext.subarray(ciphertext.length - 16);
  const body = ciphertext.subarray(0, ciphertext.length - 16);
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(String(resource.nonce || ''), 'utf8')
  );
  decipher.setAuthTag(authTag);
  decipher.setAAD(Buffer.from(String(resource.associated_data || ''), 'utf8'));
  const decoded = Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  return {
    eventId: String(payload.id || ''),
    eventType: String(payload.event_type || ''),
    resourceType: String(payload.resource_type || ''),
    resource: JSON.parse(decoded),
    payload: payload,
  };
}

function verifyFromConfig(headers, rawBody, cfg) {
  const c = cfg || require('./config').payment.wechat;
  return verifyAndDecrypt(headers, rawBody, {
    publicKey: c.publicKey || c.publicKeyPath,
    publicKeyId: c.publicKeyId,
    apiV3Key: c.apiV3Key,
    maxSkewSec: 300,
  });
}

module.exports = {
  verifyAndDecrypt,
  verifyFromConfig,
};

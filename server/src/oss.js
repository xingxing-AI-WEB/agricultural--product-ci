/**
 * Aliyun OSS storage for images and videos.
 *
 * Credentials are read from environment variables only. Keep the AccessKey
 * secret out of the repository and out of logs.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

function env(name) {
  return String(process.env[name] || '').trim();
}

function normalizeEndpoint(value) {
  return String(value || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

const BUCKET = env('ALIYUN_OSS_BUCKET');
const ENDPOINT = normalizeEndpoint(env('ALIYUN_OSS_ENDPOINT') || 'oss-cn-beijing.aliyuncs.com');
const ACCESS_KEY_ID = env('ALIYUN_OSS_ACCESS_KEY_ID');
const ACCESS_KEY_SECRET = env('ALIYUN_OSS_ACCESS_KEY_SECRET');
const PUBLIC_BASE = env('ALIYUN_OSS_PUBLIC_BASE');
const OBJECT_ACL = env('ALIYUN_OSS_OBJECT_ACL');
const URL_MODE = (env('ALIYUN_OSS_URL_MODE') || (PUBLIC_BASE ? 'public' : 'proxy')).toLowerCase();
const APP_ORIGIN = env('XZ_PUBLIC_BASE_URL').replace(/\/+$/, '');

function enabled() {
  return !!(BUCKET && ENDPOINT && ACCESS_KEY_ID && ACCESS_KEY_SECRET);
}

function encodeKey(key) {
  return String(key || '')
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/');
}

function publicBase() {
  if (PUBLIC_BASE) return PUBLIC_BASE.replace(/\/+$/, '');
  return 'https://' + BUCKET + '.' + ENDPOINT;
}

function objectUrl(key) {
  return publicBase() + '/' + encodeKey(key);
}

function urlFor(key) {
  if (URL_MODE === 'public') return objectUrl(key);
  return (APP_ORIGIN || '') + '/api/media?key=' + encodeURIComponent(encodeKey(key));
}

function keyOfUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  let pathname = '';
  try {
    const u = new URL(raw, APP_ORIGIN || 'https://local.invalid');
    if (u.pathname === '/api/media') {
      pathname = u.searchParams.get('key') || '';
    } else if (/^https?:\/\//i.test(raw)) {
      pathname = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
    }
  } catch (e) {
    return '';
  }
  if (!pathname || pathname.indexOf('..') > -1 || pathname.indexOf('\0') > -1) return '';
  return pathname;
}

function canonicalResource(key) {
  return '/' + BUCKET + '/' + encodeKey(key);
}

function signature(method, key, contentType, date, ossHeaders) {
  const canonicalHeaders = Object.keys(ossHeaders || {})
    .filter(function (name) { return /^x-oss-/i.test(name); })
    .map(function (name) { return name.toLowerCase(); })
    .sort()
    .map(function (name) {
      const value = String(ossHeaders[name] || ossHeaders[Object.keys(ossHeaders).find(function (x) {
        return x.toLowerCase() === name;
      })] || '').trim();
      return name + ':' + value + '\n';
    })
    .join('');
  const stringToSign = method + '\n\n' + String(contentType || '') + '\n' + date + '\n' +
    canonicalHeaders + canonicalResource(key);
  return crypto.createHmac('sha1', ACCESS_KEY_SECRET).update(stringToSign, 'utf8').digest('base64');
}

function requestHeaders(method, key, contentType, withAcl) {
  const date = new Date().toUTCString();
  const headers = { Date: date };
  if (contentType) headers['Content-Type'] = contentType;
  if (withAcl && OBJECT_ACL) headers['x-oss-object-acl'] = OBJECT_ACL;
  const sig = signature(method, key, contentType, date, headers);
  headers.Authorization = 'OSS ' + ACCESS_KEY_ID + ':' + sig;
  return headers;
}

async function responseError(response, action, key) {
  let detail = '';
  try {
    detail = (await response.text()).replace(/\s+/g, ' ').slice(0, 300);
  } catch (e) {}
  return new Error('OSS ' + action + ' failed (' + response.status + ') for ' + key +
    (detail ? ': ' + detail : ''));
}

async function putBuffer(key, buffer, contentType) {
  if (!enabled()) throw new Error('OSS 未配置');
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('OSS 上传内容为空');
  const headers = requestHeaders('PUT', key, contentType, true);
  headers['Content-Length'] = String(buffer.length);
  const response = await fetch(objectUrl(key), {
    method: 'PUT',
    headers: headers,
    body: buffer,
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });
  if (!response.ok) throw await responseError(response, 'PUT', key);
  return urlFor(key);
}

async function putFile(key, filePath, contentType) {
  if (!enabled()) throw new Error('OSS 未配置');
  const stat = await fs.promises.stat(filePath);
  const headers = requestHeaders('PUT', key, contentType, true);
  headers['Content-Length'] = String(stat.size);
  const response = await fetch(objectUrl(key), {
    method: 'PUT',
    headers: headers,
    body: Readable.toWeb(fs.createReadStream(filePath)),
    duplex: 'half',
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });
  if (!response.ok) throw await responseError(response, 'PUT', key);
  return urlFor(key);
}

async function downloadToFile(value, target) {
  if (!enabled()) throw new Error('OSS 未配置');
  const key = keyOfUrl(value);
  if (!key) throw new Error('无效的 OSS 文件地址');
  const headers = requestHeaders('GET', key, '', false);
  const response = await fetch(objectUrl(key), {
    method: 'GET',
    headers: headers,
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });
  if (!response.ok || !response.body) throw await responseError(response, 'GET', key);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(target));
  return target;
}

async function remove(keyOrUrl) {
  if (!enabled()) return false;
  const key = keyOfUrl(keyOrUrl) || String(keyOrUrl || '').replace(/^\/+/, '');
  if (!key || key.indexOf('..') > -1) return false;
  const headers = requestHeaders('DELETE', key, '', false);
  const response = await fetch(objectUrl(key), {
    method: 'DELETE',
    headers: headers,
    signal: AbortSignal.timeout(30 * 1000),
  });
  if (!response.ok && response.status !== 404) throw await responseError(response, 'DELETE', key);
  // 对象已不存在等价于删除成功，避免清理任务反复重试 404
  return response.ok || response.status === 404;
}

/**
 * 生成 Query 预签名 URL。
 *
 * 2026-11-26（code-review 修复）：V1 签名把 HTTP VERB 编进 StringToSign，
 * 所以「用 GET 签名的 URL 发 HEAD」必然 403 SignatureDoesNotMatch。
 * 这里把 method 作为参数，headObject 必须用 signedUrl(key, ttl, 'HEAD')。
 */
function signedUrl(key, ttlSeconds, method) {
  if (!enabled()) throw new Error('OSS 未配置');
  const verb = String(method || 'GET').toUpperCase();
  const expires = Math.floor(Date.now() / 1000) + Math.max(60, Number(ttlSeconds || 6 * 3600));
  const stringToSign = verb + '\n\n\n' + expires + '\n' + canonicalResource(key);
  const sig = crypto.createHmac('sha1', ACCESS_KEY_SECRET)
    .update(stringToSign, 'utf8').digest('base64');
  return objectUrl(key) +
    '?OSSAccessKeyId=' + encodeURIComponent(ACCESS_KEY_ID) +
    '&Expires=' + expires +
    '&Signature=' + encodeURIComponent(sig);
}

function signedGetUrl(key, ttlSeconds) {
  return signedUrl(key, ttlSeconds, 'GET');
}

function signedHeadUrl(key, ttlSeconds) {
  return signedUrl(key, ttlSeconds, 'HEAD');
}

module.exports = {
  BUCKET,
  ENDPOINT,
  // 2026-11-26：分片上传/直传签名模块（ossMultipart.js）需要直接读取凭证与 base
  ACCESS_KEY_ID,
  ACCESS_KEY_SECRET,
  enabled,
  publicBase,
  objectUrl,
  urlFor,
  keyOfUrl,
  signedGetUrl,
  signedHeadUrl,
  putBuffer,
  putFile,
  downloadToFile,
  remove,
};

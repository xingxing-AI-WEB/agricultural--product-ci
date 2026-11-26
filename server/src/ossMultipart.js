/**
 * OSS 分片上传（Multipart Upload）与直传凭证（2026-11-26，P2）
 *
 * 为什么需要：
 *   原来的 putFile 是「一次 PUT 整个文件」，要求 Content-Length 一次给全，
 *   没有分片、没有断点续传。弱网下 10 分钟 AbortSignal 一到就前功尽弃，
 *   期间还一直占着上传池的槽位 —— 这是「传一个也容易失败」的 OSS 侧根因。
 *
 * 现在提供三条能力：
 *   1) 服务端分片上传：initiateMultipart → uploadPart(file) → completeMultipart，
 *      每片独立重试，适合「文件已在服务端磁盘上」的场景（转码产物、接管后的原片）。
 *   2) 客户端直传凭证：createUploadPolicy / signPutUrl，
 *      让客户端把字节直接送进 OSS，**完全不经过 Node**（P2 的核心价值）。
 *   3) 秒传判定：headObject 查对象是否已存在，配合 checksum 去重。
 *
 * 签名：沿用 oss.js 的 V1（HMAC-SHA1）。注意子资源（uploads / partNumber /
 * uploadId）必须参与 CanonicalizedResource，否则 OSS 会 403 SignatureDoesNotMatch。
 */

const crypto = require('crypto');
const fs = require('fs');

const oss = require('./oss');

/** OSS 分片大小：最小 100KB，最大 5GB；5MB 是通用推荐值 */
const MIN_PART_SIZE = 100 * 1024;
const PART_SIZE = Number(process.env.XZ_OSS_PART_SIZE) > 0
  ? Math.max(MIN_PART_SIZE, Number(process.env.XZ_OSS_PART_SIZE))
  : 5 * 1024 * 1024;

/** 分片数上限，防止把超大文件拆成海量小片 */
const MAX_PARTS = 10000;

/* ------------------------------------------------------------------ *
 * 带子资源的签名
 * ------------------------------------------------------------------ */

/**
 * 构造 CanonicalizedResource。
 * OSS V1 签名要求把 ?uploads、?partNumber=N&uploadId=xxx 这类子资源
 * 按字典序拼进 resource，否则签名不匹配。
 */
function canonicalResourceWithSub(key, subResources) {
  const bucket = oss.BUCKET;
  const base = '/' + bucket + '/' + String(key).split('/').map(encodeURIComponent).join('/');
  if (!subResources) return base;
  const parts = Object.keys(subResources)
    .filter(function (k) { return subResources[k] !== undefined && subResources[k] !== null; })
    .sort()
    .map(function (k) {
      const v = subResources[k];
      return v === '' ? k : k + '=' + v;
    });
  return parts.length ? base + '?' + parts.join('&') : base;
}

function signV1(method, key, contentType, date, ossHeaders, subResources) {
  const canonicalHeaders = Object.keys(ossHeaders || {})
    .filter(function (name) { return /^x-oss-/i.test(name); })
    .map(function (name) { return name.toLowerCase(); })
    .sort()
    .map(function (name) {
      const realKey = Object.keys(ossHeaders).find(function (x) {
        return x.toLowerCase() === name;
      });
      return name + ':' + String(ossHeaders[realKey] || '').trim() + '\n';
    })
    .join('');
  const stringToSign = method + '\n\n' + String(contentType || '') + '\n' + date + '\n' +
    canonicalHeaders + canonicalResourceWithSub(key, subResources);
  return crypto.createHmac('sha1', oss.ACCESS_KEY_SECRET)
    .update(stringToSign, 'utf8').digest('base64');
}

function headersWithSub(method, key, contentType, subResources, extra) {
  const date = new Date().toUTCString();
  const headers = Object.assign({ Date: date }, extra || {});
  if (contentType) headers['Content-Type'] = contentType;
  const sig = signV1(method, key, contentType, date, headers, subResources);
  headers.Authorization = 'OSS ' + oss.ACCESS_KEY_ID + ':' + sig;
  return headers;
}

function buildUrl(key, subResources) {
  const base = oss.objectUrl(key);
  if (!subResources) return base;
  const qs = Object.keys(subResources)
    .filter(function (k) { return subResources[k] !== undefined && subResources[k] !== null; })
    .map(function (k) {
      const v = subResources[k];
      return v === '' ? k : k + '=' + encodeURIComponent(v);
    })
    .join('&');
  return qs ? base + '?' + qs : base;
}

function ensureEnabled() {
  if (!oss.enabled()) throw new Error('OSS 未配置');
}

/* ------------------------------------------------------------------ *
 * 分片上传
 * ------------------------------------------------------------------ */

/** 初始化分片上传，返回 uploadId */
async function initiateMultipart(key, contentType) {
  ensureEnabled();
  const sub = { uploads: '' };
  const headers = headersWithSub('POST', key, contentType || 'application/octet-stream', sub, {});
  const response = await fetch(buildUrl(key, sub), {
    method: 'POST',
    headers: headers,
    signal: AbortSignal.timeout(60 * 1000),
  });
  if (!response.ok) {
    const detail = await response.text().catch(function () { return ''; });
    throw new Error('OSS InitiateMultipartUpload 失败(' + response.status + '): ' + String(detail).slice(0, 300));
  }
  const text = await response.text();
  const matched = /<UploadId>([^<]+)<\/UploadId>/.exec(text);
  if (!matched) throw new Error('OSS 未返回 UploadId');
  return matched[1];
}

/** 上传单片（body 为 Buffer），返回 ETag */
async function uploadPart(key, uploadId, partNumber, body) {
  ensureEnabled();
  if (!Buffer.isBuffer(body) || !body.length) throw new Error('分片内容为空');
  const sub = { partNumber: String(partNumber), uploadId: uploadId };
  const headers = headersWithSub('PUT', key, 'application/octet-stream', sub, {
    'Content-Length': String(body.length),
  });
  const response = await fetch(buildUrl(key, sub), {
    method: 'PUT',
    headers: headers,
    body: body,
    signal: AbortSignal.timeout(5 * 60 * 1000),
  });
  if (!response.ok) {
    const detail = await response.text().catch(function () { return ''; });
    throw new Error('OSS UploadPart #' + partNumber + ' 失败(' + response.status + '): ' + String(detail).slice(0, 300));
  }
  const etag = response.headers.get('etag');
  if (!etag) throw new Error('OSS UploadPart #' + partNumber + ' 未返回 ETag');
  return etag;
}

/** 合并分片；parts = [{ partNumber, etag }] */
async function completeMultipart(key, uploadId, parts) {
  ensureEnabled();
  if (!Array.isArray(parts) || !parts.length) throw new Error('缺少分片清单');
  const body = '<CompleteMultipartUpload>' + parts
    .slice()
    .sort(function (a, b) { return a.partNumber - b.partNumber; })
    .map(function (p) {
      /*
       * 2026-11-26（code-review 修复）：OSS CompleteMultipartUpload 的 XML
       * 规范要求 ETag **保留引号**（uploadPart 返回的 ETag 自带引号）。
       * 原来去掉引号会导致 InvalidPart / 分片合并失败。
       */
      const etag = String(p.etag || '').trim();
      const etagXml = (etag.charAt(0) === '"' && etag.charAt(etag.length - 1) === '"')
        ? etag
        : '"' + etag + '"';
      return '<Part><PartNumber>' + p.partNumber + '</PartNumber><ETag>' +
        etagXml + '</ETag></Part>';
    })
    .join('') + '</CompleteMultipartUpload>';
  const sub = { uploadId: uploadId };
  const headers = headersWithSub('POST', key, 'application/xml', sub, {
    'Content-Length': String(Buffer.byteLength(body)),
  });
  const response = await fetch(buildUrl(key, sub), {
    method: 'POST',
    headers: headers,
    body: body,
    signal: AbortSignal.timeout(5 * 60 * 1000),
  });
  if (!response.ok) {
    const detail = await response.text().catch(function () { return ''; });
    throw new Error('OSS CompleteMultipartUpload 失败(' + response.status + '): ' + String(detail).slice(0, 300));
  }
  return oss.urlFor(key);
}

/** 放弃分片上传，清理已上传的碎片（避免 OSS 存垃圾计费） */
async function abortMultipart(key, uploadId) {
  ensureEnabled();
  const sub = { uploadId: uploadId };
  const headers = headersWithSub('DELETE', key, '', sub, {});
  try {
    await fetch(buildUrl(key, sub), {
      method: 'DELETE', headers: headers, signal: AbortSignal.timeout(30 * 1000),
    });
  } catch (e) { /* 放弃失败不影响主流程 */ }
}

/**
 * 把本地文件以分片方式上传到 OSS。
 *
 * 与 putFile 的差别：每片独立 5MB、独立超时与重试；单片失败只重传该片，
 * 不会让整个 96MB 白传。尺寸小于一片时自动退化为单 PUT（更快）。
 *
 * @param {string} key 对象 key
 * @param {string} filePath 本地文件
 * @param {string} [contentType]
 * @param {object} [opts] { onProgress(percent) }
 * @returns {Promise<string>} 对象访问 URL
 */
async function putFileMultipart(key, filePath, contentType, opts) {
  ensureEnabled();
  const stat = await fs.promises.stat(filePath);
  const size = stat.size;
  if (!size) throw new Error('上传文件为空');

  // 小文件不值得分片（一次 PUT 更快，也少两次请求）
  if (size <= PART_SIZE) return oss.putFile(key, filePath, contentType);

  const totalParts = Math.ceil(size / PART_SIZE);
  if (totalParts > MAX_PARTS) {
    throw new Error('文件分片数超过上限（' + totalParts + ' > ' + MAX_PARTS + '）');
  }

  const uploadId = await initiateMultipart(key, contentType);
  const parts = [];
  const handle = await fs.promises.open(filePath, 'r');
  const onProgress = opts && typeof opts.onProgress === 'function' ? opts.onProgress : null;

  try {
    // 复用同一块缓冲：单片 5MB，内存恒定，不会随文件增大
    const buffer = Buffer.allocUnsafe(PART_SIZE);
    for (let i = 0; i < totalParts; i++) {
      const start = i * PART_SIZE;
      const length = Math.min(PART_SIZE, size - start);
      const { bytesRead } = await handle.read(buffer, 0, length, start);
      if (bytesRead !== length) {
        throw new Error('读取分片 #' + (i + 1) + ' 长度不一致（' + bytesRead + '/' + length + '）');
      }
      const chunk = bytesRead === PART_SIZE ? buffer : buffer.subarray(0, bytesRead);

      // 单片重试：网络抖动只补这一片
      let etag = null;
      let lastError = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          etag = await uploadPart(key, uploadId, i + 1, chunk);
          lastError = null;
          break;
        } catch (e) {
          lastError = e;
          if (attempt < 3) {
            await new Promise(function (r) { setTimeout(r, 400 * attempt); });
          }
        }
      }
      if (lastError) throw lastError;

      parts.push({ partNumber: i + 1, etag: etag });
      if (onProgress) onProgress(Math.round(((i + 1) / totalParts) * 100));
    }

    return await completeMultipart(key, uploadId, parts);
  } catch (e) {
    await abortMultipart(key, uploadId);
    throw e;
  } finally {
    await handle.close().catch(function () {});
  }
}

/* ------------------------------------------------------------------ *
 * 直传：让客户端把字节直接送进 OSS，不经过 Node
 * ------------------------------------------------------------------ */

/**
 * 生成 POST 表单直传策略（浏览器 <form> / 小程序 wx.uploadFile 均可用）。
 *
 * @param {string} key 目标对象 key（服务端生成，客户端不可改）
 * @param {object} opts { maxBytes, expireSeconds, contentType }
 */
function createUploadPolicy(key, opts) {
  ensureEnabled();
  const o = opts || {};
  const expireSeconds = Math.max(60, Math.min(3600 * 6, Number(o.expireSeconds) || 900));
  const expire = Math.floor(Date.now() / 1000) + expireSeconds;
  const maxBytes = Number(o.maxBytes) || 100 * 1024 * 1024;
  const contentType = o.contentType || 'application/octet-stream';

  const expiration = new Date(expire * 1000).toISOString();
  const conditions = [
    { bucket: oss.BUCKET },
    ['content-length-range', 1, maxBytes],
    ['eq', '$key', key],
  ];
  if (contentType !== 'application/octet-stream') {
    conditions.push(['eq', '$Content-Type', contentType]);
  }
  const policy = Buffer.from(JSON.stringify({ expiration: expiration, conditions: conditions }), 'utf8')
    .toString('base64');
  const signature = crypto.createHmac('sha1', oss.ACCESS_KEY_SECRET)
    .update(policy, 'utf8').digest('base64');

  return {
    host: oss.publicBase(),
    key: key,
    policy: policy,
    signature: signature,
    accessKeyId: oss.ACCESS_KEY_ID,
    expire: expire,
    successActionStatus: 204,
    contentType: contentType,
  };
}

/** 生成带签名的 PUT 直传 URL（客户端可直接 PUT 字节） */
function signPutUrl(key, contentType, expireSeconds) {
  ensureEnabled();
  const ttl = Math.max(60, Math.min(3600 * 6, Number(expireSeconds) || 900));
  const expires = Math.floor(Date.now() / 1000) + ttl;
  const stringToSign = 'PUT\n\n' + String(contentType || '') + '\n' + expires + '\n' +
    canonicalResourceWithSub(key, null);
  const sig = crypto.createHmac('sha1', oss.ACCESS_KEY_SECRET)
    .update(stringToSign, 'utf8').digest('base64');
  return oss.objectUrl(key) +
    '?OSSAccessKeyId=' + encodeURIComponent(oss.ACCESS_KEY_ID) +
    '&Expires=' + expires +
    '&Signature=' + encodeURIComponent(sig);
}

/* ------------------------------------------------------------------ *
 * 秒传 / 去重
 * ------------------------------------------------------------------ */

/**
 * 查询对象是否已存在并返回大小。用于「同 checksum 秒传」与「上传完成校验」。
 * @returns {Promise<{exists:boolean, size:number, etag:string}>}
 */
async function headObject(key) {
  if (!oss.enabled()) return { exists: false, size: 0, etag: '' };
  /*
   * 2026-11-26（code-review 修复）：V1 签名绑定 HTTP VERB。
   * 原来用 GET 预签名 URL 发 HEAD → 签名不匹配 → 恒 403 →
   * 秒传与直传回执把"已存在"误判为"不存在"，整条链路失效。
   * 现在用 HEAD 专用签名。
   */
  const url = oss.signedHeadUrl(key, 60);
  const response = await fetch(url, {
    method: 'HEAD',
    signal: AbortSignal.timeout(30 * 1000),
  });
  if (response.status === 404 || !response.ok) return { exists: false, size: 0, etag: '' };
  return {
    exists: true,
    size: Number(response.headers.get('content-length') || 0),
    etag: String(response.headers.get('etag') || '').replace(/^"|"$/g, ''),
  };
}

module.exports = {
  PART_SIZE: PART_SIZE,
  MIN_PART_SIZE: MIN_PART_SIZE,
  initiateMultipart: initiateMultipart,
  uploadPart: uploadPart,
  completeMultipart: completeMultipart,
  abortMultipart: abortMultipart,
  putFileMultipart: putFileMultipart,
  createUploadPolicy: createUploadPolicy,
  signPutUrl: signPutUrl,
  headObject: headObject,
  canonicalResourceWithSub: canonicalResourceWithSub,
};

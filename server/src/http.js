/** HTTP 工具：统一响应体（与小程序端 / 运营端约定的 envelope 一致） */

function traceId() {
  return 'req-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-Requested-With',
    'Access-Control-Max-Age': '86400',
  };
}

function send(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, Object.assign(
    { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload) },
    corsHeaders()
  ));
  res.end(payload);
}

function ok(res, data) {
  send(res, 200, { code: 0, message: 'ok', data: data === undefined ? null : data, traceId: traceId() });
}

/**
 * 业务错误统一返回 HTTP 200 + 业务 code：
 * 小程序端 request.js 只认 2xx 拿数据，再按 code 分流（401xx 会触发静默重登）。
 */
function fail(res, code, message, statusCode) {
  send(res, statusCode || 200, { code: code, message: message, data: null, traceId: traceId() });
}

function readBody(req, limitBytes) {
  const limit = limitBytes || 1024 * 1024;
  return new Promise(function (resolve, reject) {
    let size = 0;
    const chunks = [];
    req.on('data', function (c) {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { code: 41300 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', function () {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(Object.assign(new Error('请求体不是合法 JSON'), { code: 40007 }));
      }
    });
    req.on('error', reject);
  });
}

/**
 * raw 二进制请求体（不按 JSON 解析，直接给 Buffer）。
 * 目前只有运营端故事视频上传在用：mp4 走 base64 会白白膨胀 1/3，
 * 本地演示也经不起 60MB+ 的 JSON 字符串。
 */
function readRawBody(req, limitBytes) {
  const limit = limitBytes || 1024 * 1024;
  return new Promise(function (resolve, reject) {
    let size = 0;
    const chunks = [];
    req.on('data', function (c) {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('请求体过大'), { code: 41300 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', function () {
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

/** 查询串解析：同名多值取最后一个，空串保留 */
function parseQuery(search) {
  const out = {};
  if (!search) return out;
  String(search).replace(/^\?/, '').split('&').forEach(function (pair) {
    if (!pair) return;
    const idx = pair.indexOf('=');
    const k = decodeURIComponent(idx === -1 ? pair : pair.slice(0, idx));
    const v = idx === -1 ? '' : decodeURIComponent(pair.slice(idx + 1).replace(/\+/g, ' '));
    out[k] = v;
  });
  return out;
}

function bizError(code, message, data) {
  const e = new Error(message);
  e.code = code;
  e.data = data;
  e.biz = true;
  return e;
}

module.exports = { send, ok, fail, readBody, readRawBody, parseQuery, bizError, corsHeaders };

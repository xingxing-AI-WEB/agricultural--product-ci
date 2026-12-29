/** HTTP 工具：统一响应体（与小程序端 / 运营端约定的 envelope 一致） */

const mediaSign = require('./mediaSign');

function traceId() {
  return 'req-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

/**
 * CORS 白名单（合并结论：采用更严格的生产默认值）
 *
 * 原来是 `Access-Control-Allow-Origin: *` 且放行 Authorization：
 * 任何站点都能带着用户的 token 调后端，一旦 token 从别处泄露（日志、截图、
 * 第三方脚本），攻击者不需要再绕过浏览器同源策略。
 *
 * 运营端与 API 同源部署（XZ_STATIC_DIR 托管 admin/dist），小程序端走 wx.request
 * 不受 CORS 约束 —— 正式环境不需要通配来源。跨域联调环境用 XZ_CORS_ORIGINS
 * 显式列出（逗号分隔）；默认仅在非 production 放行 `*`，生产缺省为「不回显」。
 */
const CORS_ORIGINS = String(process.env.XZ_CORS_ORIGINS || '')
  .split(',')
  .map(function (s) { return s.trim(); })
  .filter(Boolean);
const CORS_ALLOW_ALL = CORS_ORIGINS.length === 0 && process.env.NODE_ENV !== 'production';

function corsHeaders(origin) {
  const headers = {
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-Requested-With',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (CORS_ALLOW_ALL) {
    headers['Access-Control-Allow-Origin'] = '*';
  } else if (origin && CORS_ORIGINS.indexOf(origin) > -1) {
    // 命中白名单才回显：不带 * 就不允许携带凭证的跨站请求
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

/**
 * 通用安全响应头（2026-11-23 安全加固，合并时保留：static.js 依赖本函数）：
 * - nosniff：禁止浏览器按内容嗅探 MIME，挡住「上传伪装文件被当脚本执行」；
 * - X-Frame-Options: SAMEORIGIN：防点击劫持（第三方页面 iframe 嵌套后台）；
 * - Referrer-Policy：跨源时不下发完整 URL（令牌/查询参数不随 Referer 外泄）；
 * - HSTS：仅在 HTTPS 响应时被浏览器采纳，HTTP 下自动忽略，故无副作用。
 * 这里刻意不加严格 CSP：运营端依赖 Element Plus 的内联样式，强 CSP 会导致白屏。
 */
function securityHeaders() {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  };
}

function send(res, statusCode, body, req) {
  const payload = JSON.stringify(mediaSign.signIn(body));
  const origin = req && req.headers ? req.headers.origin : '';
  res.writeHead(statusCode, Object.assign(
    { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload) },
    corsHeaders(origin),
    securityHeaders()
  ));
  res.end(payload);
}

function ok(res, data) {
  send(res, 200, { code: 0, message: 'ok', data: data === undefined ? null : data, traceId: traceId() });
}

/**
 * 业务错误统一返回 HTTP 200 + 业务 code：
 * 小程序端 request.js 只认 2xx 拿数据，再按 code 分流（401xx 会触发静默重登）。
 *
 * req 可选：传了就按请求的 Origin 出 CORS 头（白名单命中才回显），
 * 不传则退化为不带 Allow-Origin（浏览器端同源访问不需要它）。
 */
function fail(res, code, message, statusCode, req) {
  send(res, statusCode || 200, { code: code, message: message, data: null, traceId: traceId() }, req);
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
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      return reject(Object.assign(
        new Error('请求体过大（上限 ' + Math.floor(limit / 1024 / 1024) + 'MB）'),
        { code: 41300 }
      ));
    }

    let size = 0;
    let settled = false;
    const preallocated = Number.isFinite(declared) && declared > 0
      ? Buffer.allocUnsafe(declared)
      : null;
    const chunks = preallocated ? null : [];
    const fail = function (err) {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', function (c) {
      size += c.length;
      if (size > limit) {
        fail(Object.assign(new Error('请求体过大'), { code: 41300 }));
        req.destroy();
        return;
      }
      if (preallocated && size > preallocated.length) {
        fail(Object.assign(new Error('请求体长度与 Content-Length 不一致'), { code: 40007 }));
        req.destroy();
        return;
      }
      if (preallocated) {
        c.copy(preallocated, size - c.length);
      } else {
        chunks.push(c);
      }
    });
    req.on('end', function () {
      if (settled) return;
      settled = true;
      if (preallocated) {
        resolve(size === preallocated.length ? preallocated : preallocated.subarray(0, size));
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    req.on('error', fail);
  });
}

/**
 * 安全解码（2026-11-23 引入，2026-11-25 收紧；合并时采用收紧版）
 *
 * decodeURIComponent 遇到非法百分号编码（如 %zz、%E0%A4%A）会抛 URIError。
 * 原来直接调用会让带畸形查询串的请求 500；早期修法是「回退原文放行」——
 * 那等于**把解码失败的值原样交给业务**，而反向代理/WAF 通常按另一套规则归一化，
 * 两边看到的值不一致，就是经典的过滤器绕过面（P3-6 遗留）。
 *
 * 现在：解码失败即抛 40002，由 app.js 的 buildContext 捕获并映射成 400。
 * 「拒绝」永远比「猜一个近似值」安全 —— 正常客户端不会发出非法百分号编码。
 * 合并说明：保留了对非字符串入参的 String 归一（畸形输入也能给出明确 40002，
 * 而不是在 decodeURIComponent 里抛 TypeError）。
 */
function safeDecode(text) {
  const s = String(text === undefined || text === null ? '' : text);
  try {
    return decodeURIComponent(s);
  } catch (e) {
    throw bizError(40002, '请求参数编码非法');
  }
}

/** 查询串解析：同名多值取最后一个，空串保留 */
function parseQuery(search) {
  const out = {};
  if (!search) return out;
  String(search).replace(/^\?/, '').split('&').forEach(function (pair) {
    if (!pair) return;
    const idx = pair.indexOf('=');
    const k = safeDecode(idx === -1 ? pair : pair.slice(0, idx));
    const v = idx === -1 ? '' : safeDecode(pair.slice(idx + 1).replace(/\+/g, ' '));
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

module.exports = { send, ok, fail, readBody, readRawBody, parseQuery, bizError, corsHeaders, securityHeaders };

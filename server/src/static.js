/**
 * 静态资源托管（可选）
 *
 * 生产/演示便利：把运营端构建产物（admin/dist）挂在同一个端口上，
 * 于是 `node src/app.js` 一条命令 = API + 运营端页面，无跨域、无 vite proxy。
 *
 * 行为：
 * - 只处理非 /api/* 路径；命中文件则返回，未命中回退 index.html（SPA）
 * - 目录不存在时自动跳过（纯 API 模式）
 */

const fs = require('fs');
const path = require('path');
const { securityHeaders } = require('./http');
const mediaSign = require('./mediaSign');

const ROOT = process.env.XZ_STATIC_DIR || path.join(__dirname, '..', '..', 'admin', 'dist');

/**
 * Shared image assets: the mini program's `assets/` directory is the single source of
 * truth for seeded images (goods / banner / charity covers). Both ends reference them as
 * `/assets/images/xxx.jpg`, so the backend also serves this directory.
 */
const ASSET_ROOT = process.env.XZ_ASSET_DIR || path.join(__dirname, '..', '..', 'wx-app', 'assets');
const ASSET_PREFIX = '/assets/';

/**
 * Uploads written by the mini program (avatars and similar). Stored outside the
 * repo-tracked code (server/data is gitignored) and served under `/uploads/`.
 */
const UPLOAD_ROOT = process.env.XZ_UPLOAD_DIR || path.join(__dirname, '..', 'data', 'uploads');
const UPLOAD_PREFIX = '/uploads/';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
};

/**
 * 媒体响应统一带上的头（2026-11-05）：
 * 微信开发者工具模拟器里的 `<video>` 是以 XHR/blob 方式取流的，源是 servicewechat 域，
 * 缺 CORS 头时它会直接抛 MEDIA_ELEMENT_ERROR: Format error（表现为「视频全黑/不出画面」）。
 * 上传物是公开素材，放开 `*` 没有安全风险；Range 相关头必须 Expose，否则模拟器续读会被拦。
 */
const MEDIA_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Content-Type',
  'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
  'Access-Control-Max-Age': '86400',
};

/**
 * 没有扩展名的上传物（例如运营端按原始文件名直接落盘的视频）靠魔数判类型，
 * 判错会退化成 application/octet-stream 而被播放器拒绝（Format error）。
 */
function sniffMime(target) {
  try {
    const fd = fs.openSync(target, 'r');
    const buf = Buffer.alloc(16);
    fs.readSync(fd, buf, 0, 16, 0);
    fs.closeSync(fd);
    const head4 = buf.slice(4, 8).toString('latin1');
    if (head4 === 'ftyp') return 'video/mp4';           // MP4 / MOV（isom/mp42/qt）
    if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
    if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
    if (buf.slice(0, 4).toString('latin1') === 'RIFF') return 'video/webm';
    return 'application/octet-stream';
  } catch (e) {
    return 'application/octet-stream';
  }
}

/** 取文件的 MIME：优先看扩展名，扩展名缺失/不认识时按内容嗅探 */
function mimeOf(target) {
  const ext = path.extname(target).toLowerCase();
  const byExt = MIME[ext];
  if (byExt && byExt !== 'application/octet-stream') return byExt;
  return sniffMime(target);
}

function enabled() {
  try {
    return fs.existsSync(path.join(ROOT, 'index.html'));
  } catch (e) {
    return false;
  }
}

/**
 * /uploads 访问日志（2026-11-05）：
 * 排查「模拟器 <video> 报 MEDIA_ELEMENT_ERROR: Format error」时，必须能分清
 * ① 请求根本没到服务端（域名/HTTPS/客户端策略问题）vs ② 请求到了但响应被拒（解码/头问题）。
 * 日志里同时记 UA 与 Referer，能直接看出是哪一端（devtools / 真机 / 后台）在取流。
 */
const ACCESS_LOG = path.join(__dirname, '..', 'data', 'logs', 'uploads-access.log');
function logAccess(req, status, extra) {
  try {
    const dir = path.dirname(ACCESS_LOG);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const line = [
      new Date().toISOString(),
      req.method,
      req.url,
      'status=' + status,
      'range=' + (req.headers.range || '-'),
      'ref=' + (req.headers.referer || '-'),
      'ua=' + String(req.headers['user-agent'] || '-').slice(0, 60),
      extra || '',
    ].join(' ') + '\n';
    fs.appendFileSync(ACCESS_LOG, line);
  } catch (e) {
    /* 日志失败不影响响应 */
  }
}

/** 防目录穿越：解析后必须仍在 ROOT 内 */
function safeResolve(root, urlPath) {
  /*
   * 畸形百分号编码（`/assets/%zz`）会让 decodeURIComponent 抛 URIError。
   * 这个函数在请求入口被调用，抛出去就是 500 + 一堆错误日志；
   * 解不开的路径本来也不可能命中文件，直接判为「不是静态资源」最省事。
   */
  let clean;
  try {
    clean = decodeURIComponent(String(urlPath).split('?')[0]);
  } catch (e) {
    return null;
  }
  const base = path.resolve(root);
  const relative = clean.replace(/^[/\\]+/, '') || '.';
  const target = path.resolve(base, relative);
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  return target;
}

/**
 * Serve `/assets/*` from the shared asset root (mini program assets).
 * @returns {boolean} true when the response has been sent
 */
function sendFile(req, res, target, maxAge, cacheControl) {
  const stat = fs.statSync(target);
  /*
   * 合并两边：
   *   - 类型判定用 D 的 mimeOf（扩展名缺失/不认识时按魔数嗅探，避免 mp4 被当成
   *     application/octet-stream 而被播放器拒绝）；
   *   - 头用 C 的 securityHeaders —— nosniff / SAMEORIGIN / HSTS 是安全基线；
   *   - 但媒体还要额外的 CORS 头（MEDIA_HEADERS），否则微信开发者工具里
   *     `<video>` 以 XHR 取流会报 MEDIA_ELEMENT_ERROR: Format error（视频全黑）。
   * 两套头的 key 不重叠，合并即可，谁都不用牺牲。
   *
   * 大文件改为流式输出，避免静态资源请求把整个文件读进内存。
   */
  res.writeHead(200, Object.assign({
    'Content-Type': mimeOf(target),
    'Content-Length': stat.size,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl || ('public, max-age=' + maxAge),
  }, MEDIA_HEADERS, securityHeaders()));
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  const stream = fs.createReadStream(target);
  stream.on('error', function () { res.destroy(); });
  stream.pipe(res);
  return true;
}

/**
 * Serve `/uploads/*` (files written at runtime, e.g. the mini program avatar).
 * mp4 故事视频较大：支持 Range（206 分段），否则 video 组件拖动进度条会卡死。
 * @returns {boolean} true when the response has been sent
 */
function serveUpload(req, res, urlPath, searchParams) {
  if (urlPath.indexOf(UPLOAD_PREFIX) !== 0) return false;
  const privateFile = mediaSign.isPrivateMedia(urlPath);
  if (privateFile) {
    const qs = searchParams && searchParams.toString ? searchParams.toString() : '';
    const signed = urlPath + (qs ? '?' + qs : '');
    if (!mediaSign.verifyUrl(signed)) {
      logAccess(req, 403, 'invalid signature ' + urlPath);
      res.writeHead(403, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, securityHeaders()));
      res.end('媒体访问链接已失效，请重试');
      return true;
    }
  }

  // 跨域预检：模拟器以 XHR 取流时会先发 OPTIONS，直接放行
  if (req.method === 'OPTIONS') {
    logAccess(req, 204, 'preflight');
    res.writeHead(204, MEDIA_HEADERS);
    res.end();
    return true;
  }

  const target = safeResolve(UPLOAD_ROOT, urlPath.slice(UPLOAD_PREFIX.length));
  if (!target) return false;
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    logAccess(req, 404, 'notfound ' + urlPath);
    return false;
  }

  const range = req.headers.range;
  const stat = fs.statSync(target);
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range));
    let start = m && m[1] ? parseInt(m[1], 10) : (m && m[2] ? Math.max(0, stat.size - parseInt(m[2], 10)) : 0);
    let end = m && m[2] && m[1] ? parseInt(m[2], 10) : stat.size - 1;
    if (isNaN(start) || start < 0) start = 0;
    if (isNaN(end) || end >= stat.size) end = stat.size - 1;
    if (start >= stat.size || start > end) {
      logAccess(req, 416, 'badrange');
      res.writeHead(416, Object.assign({ 'Content-Range': 'bytes */' + stat.size }, MEDIA_HEADERS));
      res.end();
      return true;
    }
    logAccess(req, 206, 'bytes ' + start + '-' + end + '/' + stat.size);
    res.writeHead(206, Object.assign({
      'Content-Type': mimeOf(target),
      'Content-Range': 'bytes ' + start + '-' + end + '/' + stat.size,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Cache-Control': privateFile ? 'private, no-store' : 'public, max-age=86400',
    }, MEDIA_HEADERS, securityHeaders()));
    if (req.method === 'HEAD') {
      res.end();
      return true;
    }
    fs.createReadStream(target, { start: start, end: end }).pipe(res);
    return true;
  }

  logAccess(req, 200, 'full');
  return sendFile(req, res, target, 86400, privateFile ? 'private, no-store' : null);
}

function serveAsset(req, res, urlPath) {
  if (urlPath.indexOf(ASSET_PREFIX) !== 0) return false;

  const target = safeResolve(ASSET_ROOT, urlPath.slice(ASSET_PREFIX.length));
  if (!target) return false;
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return false;
  return sendFile(req, res, target, 86400);
}

/**
 * 尝试返回静态资源
 * @returns {boolean} true 表示已处理（响应已发出）
 */
function serve(req, res, urlPath) {
  if (!enabled()) return false;

  let target = safeResolve(ROOT, urlPath);
  if (!target) return false;

  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    target = path.join(target, 'index.html');
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    // SPA 回退：非静态资源路径一律交给前端路由
    if (path.extname(urlPath)) return false;
    target = path.join(ROOT, 'index.html');
    if (!fs.existsSync(target)) return false;
  }

  const ext = path.extname(target).toLowerCase();
  const body = fs.readFileSync(target);
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': body.length,
    // 带 hash 的产物长缓存，index.html 不缓存
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
  };
  res.writeHead(200, Object.assign(headers, securityHeaders()));
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}

module.exports = { serve, serveAsset, serveUpload, enabled, ROOT, ASSET_ROOT, UPLOAD_ROOT };

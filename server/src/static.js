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
};

function enabled() {
  try {
    return fs.existsSync(path.join(ROOT, 'index.html'));
  } catch (e) {
    return false;
  }
}

/** 防目录穿越：解析后必须仍在 ROOT 内 */
function safeResolve(root, urlPath) {
  const clean = decodeURIComponent(String(urlPath).split('?')[0]);
  const target = path.normalize(path.join(root, clean));
  if (!target.startsWith(root)) return null;
  return target;
}

/**
 * Serve `/assets/*` from the shared asset root (mini program assets).
 * @returns {boolean} true when the response has been sent
 */
function sendFile(req, res, target, maxAge) {
  const ext = path.extname(target).toLowerCase();
  const body = fs.readFileSync(target);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': 'public, max-age=' + maxAge,
  });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}

/**
 * Serve `/uploads/*` (files written at runtime, e.g. the mini program avatar).
 * @returns {boolean} true when the response has been sent
 */
function serveUpload(req, res, urlPath) {
  if (urlPath.indexOf(UPLOAD_PREFIX) !== 0) return false;

  const target = safeResolve(UPLOAD_ROOT, urlPath.slice(UPLOAD_PREFIX.length));
  if (!target) return false;
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return false;
  return sendFile(req, res, target, 86400);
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
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}

module.exports = { serve, serveAsset, serveUpload, enabled, ROOT, ASSET_ROOT, UPLOAD_ROOT };

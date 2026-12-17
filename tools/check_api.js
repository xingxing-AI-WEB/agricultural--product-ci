/**
 * 接口契约复核（QA 第四轮附）：前端调用的路径 vs 服务端注册的路由。
 *
 * 前端（admin/src/api/*.ts、wx-app/api/mp.js）里出现的字符串路径，
 * 必须能在服务端路由表里找到对应注册；否则就是「调到不存在的接口」（运行时 404）。
 *
 * 只读。用法：node tools/check_api.js（在仓库根目录跑）
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SERVER_SRC = path.join(ROOT, 'server', 'src');

const problems = [];

function read(p) { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; } }

function collectFiles(dir, ext, out) {
  const acc = out || [];
  try {
    fs.readdirSync(dir, { withFileTypes: true }).forEach(function (e) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) collectFiles(full, ext, acc);
      else if (new RegExp(ext + '$').test(e.name)) acc.push(full);
    });
  } catch (e) { /* ignore */ }
  return acc;
}

// ---- 服务端：收集所有注册的 "METHOD /path" ----
const serverRoutes = new Set();
collectFiles(SERVER_SRC, '\\.js').forEach(function (f) {
  const code = read(f) || '';
  const re = /'(GET|POST|PUT|DELETE|PATCH)\s+(\/[^']*)'/g;
  let m;
  while ((m = re.exec(code)) !== null) serverRoutes.add(m[1] + ' ' + m[2]);
  // 兼容 'GET /api/x': { 这种对象键（同上）与 "GET /api/x" 双引号
  const re2 = /"(GET|POST|PUT|DELETE|PATCH)\s+(\/[^"]*)"/g;
  while ((m = re2.exec(code)) !== null) serverRoutes.add(m[1] + ' ' + m[2]);
});

if (!serverRoutes.size) {
  console.error('未解析到服务端路由，检查脚本路径');
  process.exit(2);
}

// 把 /api/mp/order/:orderNo 这类参数段归一为占位符
function normalize(p) {
  return p.replace(/\?.*$/, '').replace(/\/:[A-Za-z_]\w*/g, '/:p').replace(/\/\$\{[^}]*\}/g, '/:p');
}
const serverNormalized = new Map();
serverRoutes.forEach(function (r) {
  const sp = r.split(' ');
  serverNormalized.set(sp[0] + ' ' + normalize(sp[1]), r);
});

/**
 * 前端 api 层的路径写法有两种：
 *   - admin：'/admin/goods/list'（前缀 /api 由 request 层拼）
 *   - wx-app：'/api/mp/order/detail'（完整路径）
 * 统一补成 /api 开头再比对。
 */
function toServerPath(raw) {
  if (raw.indexOf('/api/') === 0) return raw;
  if (raw.charAt(0) === '/') return '/api' + raw;
  return raw;
}

// ---- 前端：收集 api 层里的路径 ----
function checkFrontend(label, dirs, patterns) {
  const files = [];
  dirs.forEach(function (d) { collectFiles(d, '\\.(ts|js)$', files); });
  const calls = new Map(); // normalizedKey -> {raw, file}
  files.forEach(function (f) {
    const code = read(f) || '';
    patterns.forEach(function (re) {
      let m;
      const rx = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
      while ((m = rx.exec(code)) !== null) {
        const method = (m[1] || 'GET').toUpperCase();
        const raw = m[2];
        if (!raw || raw.charAt(0) !== '/') continue;
        const full = toServerPath(raw);
        const key = method + ' ' + normalize(full);
        if (!calls.has(key)) {
          calls.set(key, { raw: raw, full: full, file: path.relative(ROOT, f).replace(/\\/g, '/'), method: method });
        }
      }
    });
  });

  let missing = 0;
  calls.forEach(function (info, key) {
    if (serverNormalized.has(key)) return;
    // 路径参数命名不同时，退一步只用「段数 + 静态段」匹配
    const parts = key.split(' ')[1].split('/');
    let ok = false;
    serverNormalized.forEach(function (orig, sk) {
      if (ok) return;
      const sParts = sk.split(' ')[1].split('/');
      if (sParts.length !== parts.length) return;
      const same = parts.every(function (seg, i) {
        return seg === sParts[i] || seg === ':p' || sParts[i] === ':p';
      });
      if (same) ok = true;
    });
    if (!ok) {
      missing += 1;
      problems.push({
        level: '严重',
        file: info.file,
        msg: '调用了服务端未注册的接口：' + info.method + ' ' + info.raw,
      });
    }
  });
  console.log(label + '：' + files.length + ' 个文件，' + calls.size + ' 个接口，未注册 ' + missing + ' 个');
}

console.log('服务端注册路由：' + serverRoutes.size + ' 条\n');
checkFrontend('admin api', [path.join(ROOT, 'admin', 'src', 'api')], [
  /\b(get|post|put|del|delete)<[^>]*>\(\s*'([^']+)'/gi,
  /method:\s*'(GET|POST|PUT|DELETE)'[^}]*url:\s*'([^']+)'/gi,
]);
checkFrontend('wx-app api', [path.join(ROOT, 'wx-app', 'api')], [
  /http\.(get|post|put|del|delete)\(\s*'([^']+)'/gi,
]);

console.log('');
if (problems.length) {
  console.log('【严重】' + problems.length + ' 项');
  problems.forEach(function (p) { console.log('  - ' + p.file + ' :: ' + p.msg); });
} else {
  console.log('全部前端调用都能在服务端找到对应路由 ✅');
}
process.exit(problems.length ? 1 : 0);

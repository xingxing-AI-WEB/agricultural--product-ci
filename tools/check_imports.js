/**
 * 导入解析检查（QA 2026-12-14）
 *
 * 为什么需要：本机沙箱里 `vite build` 跑不起来（esbuild 子进程 spawn EPERM），
 * 小程序侧更是完全没有打包期校验。而「构建/运行失败」最常见的原因就是
 * import / require 的路径解析不到 —— 那个错误在类型检查（vue-tsc）里也看不全，
 * 小程序侧则表现为「页面白屏 + 控制台一条 module not found」。
 *
 * 覆盖：
 *  A. admin/src 下所有 import ... from '...' （含 @/ 别名、相对路径、类型导入）
 *  B. wx-app 下所有 require('...') / import
 *  C. 小程序 json 的 usingComponents 指向的组件目录是否真的存在
 *
 * 只读。用法：node tools/check_imports.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const problems = [];

function read(p) { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; } }
function exists(p) { try { return fs.existsSync(p); } catch (e) { return false; } }

/**
 * 去掉注释再扫 import/require —— 文档里常写 `require('../../utils/privacy')` 这种用法示例，
 * 不剥离会把示例当成真实依赖，报出根本不存在的路径错误。
 */
function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function walk(dir, exts, out) {
  const acc = out || [];
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return acc; }
  entries.forEach(function (e) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === 'preview') return;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, exts, acc);
    else if (exts.test(e.name)) acc.push(full);
  });
  return acc;
}

/** 尝试给一个无扩展名（或带扩展名）的路径补全，返回命中的文件或 null */
function resolveFile(base) {
  const cands = [base];
  // 常见扩展
  const exts = ['.ts', '.tsx', '.js', '.jsx', '.vue', '.mjs', '.cjs', '.json', '.css', '.scss', '.png', '.jpg', '.svg'];
  exts.forEach(function (e) { cands.push(base + e); });
  // 目录 index
  exts.forEach(function (e) { cands.push(path.join(base, 'index' + e)); });
  for (let i = 0; i < cands.length; i += 1) {
    if (exists(cands[i]) && fs.statSync(cands[i]).isFile()) return cands[i];
  }
  return null;
}

/* ---------------- A. admin ---------------- */
(function checkAdmin() {
  const ADMIN_SRC = path.join(ROOT, 'admin', 'src');
  if (!exists(ADMIN_SRC)) return;
  const files = walk(ADMIN_SRC, /\.(ts|tsx|vue)$/);
  let checked = 0;
  files.forEach(function (file) {
    const code = stripComments(read(file) || '');
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    // import x from '...'  /  import '...'  /  export ... from '...'
    const re = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
    let m;
    while ((m = re.exec(code)) !== null) {
      const spec = m[1];
      if (!spec) continue;
      // 裸包（第三方）跳过
      if (!spec.startsWith('.') && !spec.startsWith('@/')) continue;
      // vue 内置 / 已安装包别名（@/ 之外的 @xxx 是 scope 包）
      if (spec.startsWith('@') && !spec.startsWith('@/')) continue;
      let base;
      if (spec.startsWith('@/')) base = path.join(ADMIN_SRC, spec.slice(2));
      else base = path.resolve(path.dirname(file), spec);
      checked += 1;
      if (!resolveFile(base)) {
        problems.push({ level: '阻塞', file: rel, msg: '导入解析不到：' + spec });
      }
    }
  });
  console.log('admin: ' + files.length + ' 个文件，' + checked + ' 条本地导入');
})();

/* ---------------- B. wx-app 代码 ---------------- */
(function checkWx() {
  const WX = path.join(ROOT, 'wx-app');
  if (!exists(WX)) return;
  const files = walk(WX, /\.js$/).filter(function (f) {
    // 排除 tools 与 mock 里的测试辅助
    return f.indexOf(path.join('wx-app', 'tools')) === -1;
  });
  let checked = 0;
  files.forEach(function (file) {
    const code = stripComments(read(file) || '');
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const re = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
    let m;
    while ((m = re.exec(code)) !== null) {
      const spec = m[1];
      if (!spec.startsWith('.')) continue; // 只查相对路径（npm 包在小程序里走构建）
      const base = path.resolve(path.dirname(file), spec);
      checked += 1;
      if (!resolveFile(base)) {
        problems.push({ level: '阻塞', file: rel, msg: 'require 解析不到：' + spec });
      }
    }
  });
  console.log('wx-app: ' + files.length + ' 个 js，' + checked + ' 条 require');
})();

/* ---------------- C. 小程序组件声明 ---------------- */
(function checkComponents() {
  const WX = path.join(ROOT, 'wx-app');
  if (!exists(WX)) return;
  const jsons = walk(WX, /\.json$/);
  let checked = 0;
  jsons.forEach(function (file) {
    const raw = read(file) || '';
    let obj = null;
    try { obj = JSON.parse(raw); } catch (e) { return; } // 语法错误由 check_pages 负责
    const uc = obj.usingComponents;
    if (!uc) return;
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    Object.keys(uc).forEach(function (tag) {
      const target = uc[tag];
      if (!target) return;
      checked += 1;
      // 绝对路径（/components/xxx/index）从 wx-app 根算
      const base = target.startsWith('/')
        ? path.join(WX, target)
        : path.resolve(path.dirname(file), target);
      if (!resolveFile(base + '.js') && !resolveFile(base)) {
        problems.push({ level: '阻塞', file: rel, msg: 'usingComponents 指向的组件不存在：' + tag + ' → ' + target });
      }
    });
  });
  console.log('组件声明: ' + jsons.length + ' 个 json，' + checked + ' 条 usingComponents');
})();

console.log('');
if (problems.length) {
  console.log('【阻塞】' + problems.length + ' 项');
  problems.forEach(function (p) { console.log('  - ' + p.file + ' :: ' + p.msg); });
} else {
  console.log('全部导入与组件声明均可解析 ✅（构建不会因路径问题失败）');
}
process.exit(problems.length ? 1 : 0);
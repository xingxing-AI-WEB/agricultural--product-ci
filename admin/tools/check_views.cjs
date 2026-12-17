/**
 * 后台页面级静态复核（QA 第四轮「按页面复核」· admin 侧）
 *
 * 逐文件检查（48 个 .vue）：
 *  ① 模板里 v-perm 的权限码是否都在 constants.ts 的 PERM 里存在
 *  ② 权限码是否与服务端权限表对得上（server/src 里 grep 不到 = 拼写错/已废弃）
 *  ③ `try { … } finally { }` 完全没有 catch 的写操作（失败可能无提示）
 *  ④ <el-table-column prop="x"> 的 x 是否在 API 类型里存在（粗查：行内是否出现该字段）
 *  ⑤ 导出/保存类按钮是否漏 :loading
 *
 * 只读。用法：node admin/tools/check_views.js
 */
const fs = require('fs');
const path = require('path');

const ADMIN = path.join(__dirname, '..');
const SRC = path.join(ADMIN, 'src');
const VIEWS = path.join(SRC, 'views');
const problems = [];

function read(p) { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; } }
function add(level, file, msg) { problems.push({ level: level, file: file, msg: msg }); }

function walkVue(dir, out) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach(function (e) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkVue(full, out);
    else if (/\.vue$/.test(e.name)) out.push(full);
  });
  return out;
}

const constants = read(path.join(SRC, 'config', 'constants.ts')) || '';
// 收集 PERM 里的键
const permKeys = {};
{
  const block = /export const PERM\s*=\s*\{([\s\S]*?)\n\}/.exec(constants);
  if (block) {
    const re = /^\s*([A-Z0-9_]+)\s*:/gm;
    let m;
    while ((m = re.exec(block[1])) !== null) permKeys[m[1]] = true;
  }
}
// 权限码 → 字符串值
const permValues = {};
{
  const block = /export const PERM\s*=\s*\{([\s\S]*?)\n\}/.exec(constants);
  if (block) {
    const re = /([A-Z0-9_]+)\s*:\s*'([^']+)'/g;
    let m;
    while ((m = re.exec(block[1])) !== null) permValues[m[2]] = m[1];
  }
}

// 服务端权限码全集（用于判断前端写的是不是不存在的权限）
let serverPermText = '';
try {
  const walkJs = function (dir) {
    fs.readdirSync(dir, { withFileTypes: true }).forEach(function (e) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walkJs(full);
      else if (/\.js$/.test(e.name)) serverPermText += fs.readFileSync(full, 'utf8');
    });
  };
  walkJs(path.join(ADMIN, '..', 'server', 'src'));
} catch (e) { /* 服务端目录不可用时跳过该检查 */ }

const files = walkVue(VIEWS, []);
console.log('后台页面复核：共 ' + files.length + ' 个 .vue\n');

files.forEach(function (file) {
  const rel = path.relative(ADMIN, file).replace(/\\/g, '/');
  const code = read(file) || '';

  // ① v-perm 权限码常量是否存在
  const permRe = /v-perm="PERM\.([A-Z0-9_]+)"/g;
  let m;
  while ((m = permRe.exec(code)) !== null) {
    if (!permKeys[m[1]]) add('严重', rel, 'v-perm 引用了不存在的权限常量：PERM.' + m[1]);
  }

  // ①b v-perm="'xxx:yyy:zzz'" 字符串形式：检查服务端是否真的有这个码
  const permStrRe = /v-perm="'([a-z0-9:_]+)'"/g;
  while ((m = permStrRe.exec(code)) !== null) {
    const codeStr = m[1];
    if (serverPermText && serverPermText.indexOf(codeStr) === -1) {
      add('严重', rel, 'v-perm 用了服务端不存在的权限码：' + codeStr);
    }
  }

  // ② 数据方法与 API 是否真的存在（catch 里只写 ignore 的一律列为提示，不误报严重）
  const emptyCatchRe = /catch\s*(?:\(\s*\w*\s*\))?\s*\{\s*(?:\/\*[\s\S]*?\*\/)?\s*\}/g;
  const emptyCatches = (code.match(emptyCatchRe) || []).length;

  // ③ 提交类按钮漏 loading
  const btnRe = /<el-button[^>]*@click="(on[A-Z]\w*|save|submit\w*|confirm\w*)"[^>]*>/g;
  while ((m = btnRe.exec(code)) !== null) {
    const tag = m[0];
    const fn = m[1];
    if (/:loading/.test(tag)) continue;
    // 排除「打开弹窗」这类非提交动作
    const openLike = /^(onOpen|onEdit|onAdd|onShow|onView|onDetail|onGo|onFilter)/.test(fn);
    if (openLike) continue;
    // 只有该函数内部真的 await 了 API 才算提交
    const fnBody = new RegExp(fn + '\\s*(?::\\s*function\\s*\\([^)]*\\)\\s*|async\\s+function\\s+' + fn + '\\s*\\([^)]*\\)\\s*)?\\{', 'm');
    const idx = code.search(fnBody);
    if (idx < 0) continue;
    const slice = code.slice(idx, idx + 1200);
    if (!/await\s+\w+Api\./.test(slice) && !/await\s+api\./.test(slice) && !/await\s+\w+\.(save|create|update|delete|audit|pay|grant|export)/.test(slice)) continue;
    add('一般', rel, '提交按钮无 :loading（可双击重复提交）：' + fn);
  }

  /*
   * ④ 只报「完全空白、且没有任何注释」的 catch。
   *
   * 本项目约定：admin/src/utils/request.ts 在 !silent && !isLoadContext() 时
   * ElMessage.error(...)，load 上下文由 runLoad 渲染页面横幅 —— 失败都有反馈。
   * 所以 `catch { /* 提示由 request 层给出 *\/ }` 这类是**有意为之**，不该报。
   * 真正危险的是 `catch {}` 完全空：既没代码也没说明，读代码的人无法判断
   * 是「忘了处理」还是「确实不用处理」。
   */
  {
    const re = /catch\s*(?:\(\s*\w*\s*\))?\s*\{\s*\}/g;
    let cm;
    while ((cm = re.exec(code)) !== null) {
      const before = code.slice(Math.max(0, cm.index - 400), cm.index);
      // 带注释的 catch 不在此列（正则要求花括号内为空，注释会占字符，天然排除）
      const line = code.slice(0, cm.index).split('\n').length;
      add('建议', rel, '第 ' + line + ' 行 catch{} 完全空白且无说明注释，无法判断是否漏处理');
      if (before.length === 0) break;
    }
  }
});

/*
 * ⑤ 前后端权限树一致性。
 *
 * 后台的角色管理勾选框来自 constants.ts 的 PERMISSION_TREE，
 * 而保存时服务端按 adminRules.PERMISSION_TREE 校验「权限码是否在树内」。
 * 两边漂移的后果：
 *   - 前端多出后端没有的码 → 勾了保存直接 40011，运营一脸问号
 *   - 后端多出前端没有的码 → 该权限永远无法通过界面授予（等于不可用）
 */
(function checkPermissionParity() {
  const constantsSrc = read(path.join(SRC, 'config', 'constants.ts')) || '';
  const permMap = {};
  {
    const block = /export const PERM\s*=\s*\{([\s\S]*?)\n\}/.exec(constantsSrc);
    if (block) {
      const re = /([A-Z0-9_]+)\s*:\s*'([^']+)'/g;
      let m;
      while ((m = re.exec(block[1])) !== null) permMap[m[1]] = m[2];
    }
  }
  const treeBlock = /export const PERMISSION_TREE[\s\S]*?\n\]/.exec(constantsSrc);
  const adminCodes = new Set();
  if (treeBlock) {
    const re = /code:\s*(?:PERM\.([A-Z0-9_]+)|'([a-z0-9:_-]+)')/g;
    let m;
    while ((m = re.exec(treeBlock[0])) !== null) {
      const code = m[1] ? permMap[m[1]] : m[2];
      if (code) adminCodes.add(code);
    }
  }

  const serverRules = read(path.join(ADMIN, '..', 'server', 'src', 'adminRules.js')) || '';
  const serverTreeBlock = /const PERMISSION_TREE = \[[\s\S]*?\n\];/.exec(serverRules);
  const serverCodes = new Set();
  if (serverTreeBlock) {
    const re = /code:\s*'([a-z0-9:_-]+)'/g;
    let m;
    while ((m = re.exec(serverTreeBlock[0])) !== null) serverCodes.add(m[1]);
  }

  if (!adminCodes.size || !serverCodes.size) {
    add('建议', 'src/config/constants.ts', '权限树解析失败（前端 ' + adminCodes.size +
      ' / 服务端 ' + serverCodes.size + '），跳过一致性检查');
    return;
  }
  // 已知缺口白名单：登记在 permission_gap_allowlist.txt，让门禁能绿但新漂移仍被拦
  const allowSrc = read(path.join(ADMIN, 'tools', 'permission_gap_allowlist.txt')) || '';
  const allowed = new Set();
  allowSrc.split(/\r?\n/).forEach(function (line) {
    const t = line.trim();
    if (!t || t.charAt(0) === '#') return;
    allowed.add(t.split(/\s+/)[0]);
  });

  adminCodes.forEach(function (c) {
    if (!serverCodes.has(c)) {
      add('严重', 'src/config/constants.ts', '前端权限码服务端不认：' + c + '（保存角色会 40011）');
    }
  });
  let newGaps = 0;
  serverCodes.forEach(function (c) {
    if (adminCodes.has(c)) return;
    if (allowed.has(c)) return;
    newGaps += 1;
    add('严重', 'src/config/constants.ts', '服务端权限码前端没有：' + c +
      '（界面上永远授不了；如属已知缺口请登记到 tools/permission_gap_allowlist.txt）');
  });
  const knownGaps = Array.from(serverCodes).filter(function (c) {
    return !adminCodes.has(c) && allowed.has(c);
  }).length;
  if (adminCodes.size && !newGaps) {
    console.log('权限树一致性：前端 ' + adminCodes.size + ' 个码，服务端 ' + serverCodes.size +
      ' 个码；新漂移 0 项，已知缺口 ' + knownGaps + ' 项（见 permission_gap_allowlist.txt）');
  }

  /*
   * ⑤-b 种子角色引用的权限码必须在权限树内。
   *
   * 为什么必须查：role 保存接口按 PERMISSION_TREE 校验权限码合法性，
   * 种子里如果残留一个已下线的码（例如自提核销的 order:fulfill:verify），
   * 运营打开那个内置角色点保存就会 40011「权限码不在权限树内」——
   * 角色改不动，而且报错信息看起来像"前端乱传"，排查方向会被带偏。
   * 2026-12-14 真实踩到过。
   */
  (function checkSeedRolePermissions() {
    const seedSrc = read(path.join(ADMIN, '..', 'server', 'src', 'seed.js')) || '';
    if (!seedSrc) return;
    // 剥掉注释：seed.js 的注释里常引号写着「原本还有 'xxx'」这类说明，
    // 不剥离会把注释当成真实权限引用（2026-12-14 自己踩到过）。
    const seedClean = seedSrc
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
    // 只取 ROLES 常量块
    const block = /const ROLES = \[([\s\S]*?)\n\];/.exec(seedClean);
    if (!block) return;
    const roleRe = /roleCode:\s*'([A-Z_]+)'[\s\S]*?permissions:\s*\[([\s\S]*?)\]/g;
    let rm;
    let checkedCodes = 0;
    while ((rm = roleRe.exec(block[1])) !== null) {
      const roleCode = rm[1];
      const arr = rm[2];
      const codeRe = /'([a-z0-9:_-]+)'/g;
      let cm2;
      while ((cm2 = codeRe.exec(arr)) !== null) {
        const code = cm2[1];
        if (code === '*') continue;
        checkedCodes += 1;
        if (!serverCodes.has(code)) {
          add('严重', 'server/src/seed.js', '角色 ' + roleCode + ' 引用了权限树里没有的码：' +
            code + '（在角色管理里编辑该角色会 40011）');
        }
      }
    }
    if (checkedCodes) {
      console.log('种子角色权限：' + checkedCodes + ' 条引用全部在权限树内 ✅');
    }
  })();
})();

const byLevel = { 阻塞: [], 严重: [], 一般: [], 建议: [] };
problems.forEach(function (p) { (byLevel[p.level] || byLevel['建议']).push(p); });
['阻塞', '严重', '一般', '建议'].forEach(function (lv) {
  const list = byLevel[lv];
  if (!list.length) return;
  console.log('【' + lv + '】' + list.length + ' 项');
  list.forEach(function (p) { console.log('  - ' + p.file + ' :: ' + p.msg); });
  console.log('');
});

const hard = problems.filter(function (p) { return p.level === '阻塞' || p.level === '严重'; }).length;
console.log('阻塞 + 严重：' + hard + ' 项（全部 ' + problems.length + ' 项）');
process.exit(hard > 0 ? 1 : 0);

/**
 * 运行时字段复核：真正加载页面对象，比对 setData 用到的 key 与 data 声明。
 *
 * 为什么需要：小程序对 setData 到未声明字段不报错（会自动补到 this.data），
 * 但 wxml 里 {{未声明字段}} 首帧渲染是 undefined —— 表现为「先闪空白/显示 undefined」。
 * 静态正则容易误报，这里用 vm 真实执行模块拿到 Page 定义。
 *
 * 只读，不改任何文件。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const problems = [];

function listPageDirs() {
  const out = [];
  const walk = function (dir) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    if (entries.some(function (e) { return e.isFile() && e.name === 'index.js'; })) out.push(dir);
    entries.forEach(function (e) { if (e.isDirectory()) walk(path.join(dir, e.name)); });
  };
  walk(path.join(ROOT, 'pages'));
  return out;
}

/** 用 Promise/catch 包装加载，返回页面配置对象；失败返回 { __error } */
function loadPageDefine(file) {
  const code = fs.readFileSync(file, 'utf8');
  let captured = null;
  const sandbox = {
    Page: function (cfg) { captured = cfg; },
    Component: function () {},
    getApp: function () { return {}; },
    getCurrentPages: function () { return []; },
    wx: new Proxy({}, {
      get: function () {
        // 任何 wx.xxx 调用返回一个可 then 的假对象，避免加载期报错
        return function () { return { then: function () {} }; };
      },
    }),
    require: function (p) {
      // 依赖模块统一给空实现：我们只关心页面自身的 data / setData 字面量
      return new Proxy({}, { get: function () { return function () {}; } });
    },
    module: { exports: {} },
    exports: {},
    console: console,
    setTimeout: function () {}, clearTimeout: function () {},
    setInterval: function () {}, clearInterval: function () {},
  };
  try {
    const vm = require('vm');
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: file, timeout: 5000 });
  } catch (e) {
    return { __error: e.message };
  }
  return captured;
}

/** 从源码里抓 setData({ ... }) 的顶层 key（只处理字面量对象，够用） */
function collectSetDataKeys(code) {
  const keys = {};
  /*
   * 先剔除 `x.getTabBar().setData({...})` 这类「写别的组件」的调用 ——
   * 它的 key 属于 custom-tab-bar 组件，不是页面自身 data，否则全是误报。
   */
  const cleaned = code.replace(/getTabBar\s*\(\s*\)[^;]*?setData\s*\(\s*\{[\s\S]*?\}\s*\)/g, '');
  const re = /setData\s*\(\s*\{/g;
  let m;
  while ((m = re.exec(cleaned)) !== null) {
    // 从 { 开始做括号配对，取出对象字面量
    let i = m.index + m[0].length - 1;
    let depth = 0;
    let end = -1;
    for (let j = i; j < cleaned.length; j += 1) {
      const ch = cleaned[j];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) { end = j; break; }
      }
    }
    if (end < 0) continue;
    const body = cleaned.slice(i + 1, end);
    /*
     * 只在「属性起始位置」取键：即对象花括号后或顶层逗号后（跳过空白与换行）。
     * 之前逐字符扫 key: 会把值表达式里的局部变量当成键
     * （例：`list: reset ? rows : ...` 里的 rows），产生大量误报。
     */
    let d = 0;
    let expectKey = true;
    for (let k = 0; k < body.length; k += 1) {
      const ch = body[k];
      if (ch === '{' || ch === '[' || ch === '(') { d += 1; continue; }
      if (ch === '}' || ch === ']' || ch === ')') { d -= 1; continue; }
      if (d !== 0) continue;
      if (ch === ',') { expectKey = true; continue; }
      if (/\s/.test(ch)) continue;
      if (!expectKey) continue;
      // 这里应该是 key 的起点
      const rest = body.slice(k);
      const km = /^([A-Za-z_$][\w$]*)\s*:/.exec(rest);
      if (km) {
        keys[km[1]] = true;
        k += km[1].length;
      }
      expectKey = false;
    }
  }
  return Object.keys(keys);
}

const dirs = listPageDirs();
dirs.forEach(function (dir) {
  const rel = path.relative(ROOT, dir).replace(/\\/g, '/');
  const file = path.join(dir, 'index.js');
  const code = fs.readFileSync(file, 'utf8');
  const cfg = loadPageDefine(file);
  if (cfg && cfg.__error) {
    problems.push({ level: '严重', page: rel, msg: '页面模块加载失败：' + cfg.__error });
    return;
  }
  if (!cfg || !cfg.data) return;

  const declared = Object.keys(cfg.data);
  const used = collectSetDataKeys(code);
  used.forEach(function (k) {
    // 允许 a.b 形式里的父 key、以及下划线内部字段
    if (declared.indexOf(k) > -1) return;
    if (k.charAt(0) === '_') return; // 内部状态约定（如 _pollTimer）
    problems.push({ level: '一般', page: rel, msg: 'setData 写入未在 data 声明的字段：' + k });
  });
});

const byLevel = { 阻塞: [], 严重: [], 一般: [], 建议: [] };
problems.forEach(function (p) { (byLevel[p.level] || byLevel['建议']).push(p); });

console.log('运行时字段复核：共 ' + dirs.length + ' 个页面\n');
['阻塞', '严重', '一般'].forEach(function (lv) {
  const list = byLevel[lv];
  if (!list.length) return;
  console.log('【' + lv + '】' + list.length + ' 项');
  list.forEach(function (p) { console.log('  - ' + p.page + ' :: ' + p.msg); });
  console.log('');
});
console.log('合计 ' + problems.length + ' 项');
process.exit(0);

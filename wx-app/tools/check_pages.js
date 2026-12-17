/**
 * 页面级静态复核脚本（QA 第四轮「按页面复核」）
 *
 * 逐页检查：
 *  ① 四件套文件是否齐全（js / wxml / wxss / json）
 *  ② json 是否合法 JSON
 *  ③ wxml 里 bindtap/catchtap/bindinput 等事件引用的方法，是否在 js 里真的定义
 *     （小程序不会报错，只会静默不响应 —— 最容易漏的一类缺陷）
 *  ④ wxml 里引用的自定义组件是否在 json usingComponents 里声明
 *  ⑤ onPullDownRefresh 有 handler 但 json 未开 enablePullDownRefresh
 *  ⑥ <image src> 是否为空/可疑相对路径（服务端图未过 serverAssetUrl）
 *
 * 只读脚本，不修改任何文件。用法：node tools/check_pages.js [页面目录…]
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const problems = [];

function read(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; }
}
function add(level, page, msg) {
  problems.push({ level: level, page: page, msg: msg });
}

function listPageDirs() {
  const out = [];
  const walk = function (dir) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    const hasPage = entries.some(function (e) {
      return e.isFile() && (e.name === 'index.js' || e.name === 'index.wxml');
    });
    if (hasPage) out.push(dir);
    entries.forEach(function (e) {
      if (e.isDirectory()) walk(path.join(dir, e.name));
    });
  };
  walk(path.join(ROOT, 'pages'));
  return out;
}

const pageDirs = listPageDirs();

pageDirs.forEach(function (dir) {
  const rel = path.relative(ROOT, dir).replace(/\\/g, '/');
  const js = read(path.join(dir, 'index.js'));
  const wxml = read(path.join(dir, 'index.wxml'));
  const json = read(path.join(dir, 'index.json'));

  // ① 四件套
  if (js === null) add('阻塞', rel, '缺少 index.js');
  if (wxml === null) add('阻塞', rel, '缺少 index.wxml');
  if (json === null) add('一般', rel, '缺少 index.json（无法声明组件/下拉刷新）');

  // ② json 合法性
  let jsonObj = null;
  if (json !== null) {
    try { jsonObj = JSON.parse(json); } catch (e) {
      add('阻塞', rel, 'index.json 不是合法 JSON：' + e.message);
    }
  }

  if (!js || !wxml) return;

  // 先剥掉 wxml 注释，避免把注释里提到的示例写法当成真实绑定
  const wxmlClean = wxml.replace(/<!--[\s\S]*?-->/g, '');

  // ③ 事件处理函数是否定义
  // 只取以 on/catch/bind 开头且值不是纯表达式的事件属性
  const evtRe = /\b(?:bind|catch|capture-bind|capture-catch)[:a-z]*\s*=\s*"([A-Za-z_$][\w$]*)"/g;
  const handlerNames = {};
  let m;
  while ((m = evtRe.exec(wxmlClean)) !== null) handlerNames[m[1]] = true;
  Object.keys(handlerNames).forEach(function (name) {
    // 允许 js 里用 `name: function` 或 `name(` 或 `name:` 定义
    const defined =
      new RegExp('(^|[\\s,{])' + name + '\\s*:\\s*function').test(js) ||
      new RegExp('(^|[\\s,{])' + name + '\\s*:\\s*\\(').test(js) ||
      new RegExp('(^|[\\s,{])' + name + '\\s*\\(').test(js) ||
      new RegExp('(^|[\\s,}])' + name + '\\s*\\{').test(js);
    if (!defined) add('严重', rel, 'wxml 绑定了未定义的方法：' + name);
  });

  // ④ 自定义组件是否声明
  const usedComponents = {};
  const tagRe = /<([a-z][a-z0-9]*(?:-[a-z0-9]+)+)[\s/>]/g;
  while ((m = tagRe.exec(wxmlClean)) !== null) usedComponents[m[1]] = true;
  const declared = (jsonObj && jsonObj.usingComponents) || {};
  Object.keys(usedComponents).forEach(function (tag) {
    // 内置/基础组件白名单（含连字符的少数几个）
    const builtin = ['scroll-view', 'swiper-item', 'movable-area', 'movable-view',
      'cover-view', 'cover-image', 'rich-text', 'web-view', 'open-data',
      'official-account', 'functional-page-navigator', 'live-player', 'live-pusher',
      'page-meta', 'navigation-bar', 'keyboard-accessory', 'match-media',
      'page-container', 'share-element', 'root-portal', 'grid-view', 'list-view',
      'sticky-header', 'sticky-section', 'picker-view', 'picker-view-column',
      'checkbox-group', 'radio-group', 'label', 'navigator'];
    if (builtin.indexOf(tag) > -1) return;
    if (!declared[tag]) add('严重', rel, 'wxml 用了未声明的组件：<' + tag + '>');
  });

  // ⑤ 下拉刷新开关
  const hasPullHandler = /onPullDownRefresh\s*[:(]/.test(js);
  const pullEnabled = !!(jsonObj && jsonObj.enablePullDownRefresh === true);
  if (hasPullHandler && !pullEnabled) {
    add('一般', rel, '定义了 onPullDownRefresh 但 json 未开启 enablePullDownRefresh（永不触发）');
  }

  // ⑥ 可疑图片地址
  const imgRe = /<image[^>]*\bsrc\s*=\s*"([^"]*)"/g;
  while ((m = imgRe.exec(wxmlClean)) !== null) {
    const src = m[1].trim();
    if (!src) { add('一般', rel, 'image src 为空（会渲染成破图占位）'); continue; }
    if (/^\{\{.*\}\}$/.test(src)) continue; // 动态绑定交给运行时
    // 服务端上传图走 /uploads/，必须过 serverAssetUrl 才带域名；这里只看明显的裸相对路径
    if (/^\/uploads\//.test(src)) {
      add('严重', rel, 'image 直接写死 /uploads/ 相对路径（未过 serverAssetUrl，真机破图）：' + src);
    }
  }
});

// 输出
const byLevel = { 阻塞: [], 严重: [], 一般: [], 建议: [] };
problems.forEach(function (p) { (byLevel[p.level] || byLevel['建议']).push(p); });

console.log('页面级静态复核：共扫描 ' + pageDirs.length + ' 个页面目录\n');
['阻塞', '严重', '一般', '建议'].forEach(function (lv) {
  const list = byLevel[lv];
  if (!list.length) return;
  console.log('【' + lv + '】' + list.length + ' 项');
  list.forEach(function (p) { console.log('  - ' + p.page + ' :: ' + p.msg); });
  console.log('');
});

const total = problems.filter(function (p) { return p.level === '阻塞' || p.level === '严重'; }).length;
console.log('阻塞 + 严重 合计：' + total + ' 项（全部问题 ' + problems.length + ' 项）');
process.exit(total > 0 ? 1 : 0);

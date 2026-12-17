/**
 * 页面状态完整性复核（QA 第四轮 · 按页面）
 *
 * 有异步数据的页面必须同时具备三态：加载中 / 空 / 失败重试。
 * 只有两态的页面，用户在网络失败时看到的是「空列表」，会误以为没数据。
 *
 * 判定口径（保守，避免误报）：
 *  - 页面里出现 wx.request / api.xxx( 之类的取数调用 → 视为有异步数据
 *  - wxml 里应分别能找到：加载态（loading / sk 骨架）、空态（empty / 暂无 / 空态）、
 *    失败态（failed / 重试 / retry / 加载失败）
 *
 * 只读。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const out = [];

/*
 * 静态页豁免：这些页面的主体是固定文案，接口只用来补充主体名/客服号等可选字段，
 * 拉不到就用空串（整行不渲染）—— 不存在「空列表被误读成没数据」的问题，
 * 强行要求三态反而是噪声。
 */
const STATIC_PAGES = [
  'pages/about',        // 关于我们：接口只补主体/备案/客服
  'pages/help',         // 帮助中心：接口只补客服联系方式
  'pages/launch',       // 启动页：接口只补开屏活动配置
  'pages/address-edit', // 表单页：接口只读地址列表，空列表就是「新增地址」正常态
  'pages/love-donate-entry', // 捐赠入口选择页：推荐项目只是角标装饰，失败降级为通用文案
];

/** 页面是否只是「用接口补可选信息」，主体是静态内容 */
function isStaticPage(rel) {
  return STATIC_PAGES.some(function (p) { return rel === p; });
}

function listPageDirs() {
  const dirs = [];
  const walk = function (dir) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    if (entries.some(function (e) { return e.isFile() && e.name === 'index.js'; })) dirs.push(dir);
    entries.forEach(function (e) { if (e.isDirectory()) walk(path.join(dir, e.name)); });
  };
  walk(path.join(ROOT, 'pages'));
  return dirs;
}

listPageDirs().forEach(function (dir) {
  const rel = path.relative(ROOT, dir).replace(/\\/g, '/');
  if (isStaticPage(rel)) return;
  const js = (function () { try { return fs.readFileSync(path.join(dir, 'index.js'), 'utf8'); } catch (e) { return ''; } })();
  const wxml = (function () { try { return fs.readFileSync(path.join(dir, 'index.wxml'), 'utf8'); } catch (e) { return ''; } })();
  if (!js || !wxml) return;

  // 是否有异步取数
  const hasAsync = /api\.[a-zA-Z]+\(/.test(js) || /wx\.request\(/.test(js);
  if (!hasAsync) return;

  const clean = wxml.replace(/<!--[\s\S]*?-->/g, '');
  // 判定放宽：各页命名风格差异大（sk/skeleton/正在加载/…、sl-empty/暂无/没找到）
  const hasLoading = /\bloading\b|class="[^"]*\bsk\b|骨架|正在加载|正在查找|加载中|\.\.\.|…/.test(clean);
  const hasEmpty = /<empty\b|暂无|没有|空态|emptyText|-empty|没找到|尚未|暂未/.test(clean);
  const hasFailed = /\bfailed\b|\bretry\b|onRetry|重试|加载失败|loadError/.test(clean);

  const missing = [];
  if (!hasLoading) missing.push('加载态');
  if (!hasEmpty) missing.push('空态');
  if (!hasFailed) missing.push('失败重试态');
  if (missing.length) {
    out.push({ page: rel, missing: missing.join('/') });
  }
});

if (!out.length) {
  console.log('页面状态完整性：所有含异步取数的页面都具备三态 ✅');
} else {
  console.log('页面状态完整性：' + out.length + ' 个页面缺少状态分支\n');
  out.forEach(function (o) { console.log('  - ' + o.page + ' :: 缺 ' + o.missing); });
}
process.exit(0);

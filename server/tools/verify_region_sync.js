/**
 * verify_region_sync.js —— 三端地区去重实现一致性 + 边界用例（从零编写）
 *
 * 对象：server/src/regionText.js、admin/src/utils/region.ts（TS 转译后执行）、wx-app/utils/region.js
 * 用例：直辖市同名、真实行政区（吉林省吉林市 / 江西省南昌市南昌县）、空值、纯符号、
 *       超长、多级、村/社区「·」连接、formatRegion / regionFromArray。
 *
 * 独立运行：node tools/verify_region_sync.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
let passed = 0;
let failed = 0;
function ok(msg) { passed += 1; console.log('  [PASS] ' + msg); }
function bad(msg) { failed += 1; console.log('  [FAIL] ' + msg); }
function step(msg) { console.log('--- ' + msg); }

const server = require(path.join(ROOT, 'server', 'src', 'regionText.js'));
const wx = require(path.join(ROOT, 'wx-app', 'utils', 'region.js'));

/** 用项目自带 typescript 转译 admin 的 region.ts，在 VM 里执行拿导出 */
function loadAdminRegion() {
  const ts = require(path.join(ROOT, 'admin', 'node_modules', 'typescript'));
  const src = fs.readFileSync(path.join(ROOT, 'admin', 'src', 'utils', 'region.ts'), 'utf8');
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
  }).outputText;
  const m = { exports: {} };
  new Function('module', 'exports', 'require', js)(m, m.exports, require);
  return m.exports;
}
const admin = loadAdminRegion();

// 输入 → 期望（期望值独立人工给出，不从任何一端的实现里抄）
const CASES = [
  ['天津市 天津市 武清区', '天津市武清区'],
  ['天津市·天津市·武清区', '天津市武清区'],
  ['北京市 北京市 海淀区', '北京市海淀区'],
  ['上海市 上海市 浦东新区', '上海市浦东新区'],
  ['重庆 重庆市 渝中区', '重庆渝中区'],
  ['江西省 南昌市 南昌县', '江西省南昌市南昌县'],
  ['吉林省 吉林市 昌邑区', '吉林省吉林市昌邑区'],
  ['湖南省 湘西土家族苗族自治州 · 十八洞村', '湖南省湘西土家族苗族自治州·十八洞村'],
  ['湖南长沙', '湖南长沙'],
  ['天津市 天津市 天津市', '天津市'],
  ['', ''],
  ['   ', ''],
  ['、、，，', ''],
  ['---', ''],
  [null, ''],
  [undefined, ''],
  ['湖南省长沙市岳麓区麓山南路社区', '湖南省长沙市岳麓区麓山南路社区'],
  ['河北省 石家庄市 正定县 正定镇 三角村', '河北省石家庄市正定县正定镇·三角村'],
  ['天津市 天津区', '天津市天津区'],
  ['A A A A A A A A A A A', 'A'],
  [Array.from({ length: 200 }, function () { return '天津'; }).join(' 天津 '), '天津'],
  ['内蒙古自治区 呼和浩特市', '内蒙古自治区呼和浩特市'],
  ['台湾 台北市 中正区', '台湾台北市中正区'],
];

step('① 三端 dedupeRegionText 输出一致性（含边界）');
let mismatch = 0;
CASES.forEach(function (c) {
  const input = c[0];
  const want = c[1];
  const s = server.dedupeRegionText(input);
  const a = admin.dedupeRegionText(input);
  const w = wx.dedupeRegionText(input);
  if (s !== want || a !== want || w !== want) {
    mismatch += 1;
    bad('输入 ' + JSON.stringify(input) + ' → server=' + JSON.stringify(s) +
      ' admin=' + JSON.stringify(a) + ' wx=' + JSON.stringify(w) + ' 期望=' + JSON.stringify(want));
  }
});
if (!mismatch) ok(CASES.length + ' 组输入三端输出完全一致且与人工期望一致');

step('② formatRegion 三端一致性（含 regionFromArray）');
const FMT = [
  [['天津市', '天津市', '武清区', ''], '天津市武清区'],
  [['北京市', '北京市', '海淀区', ''], '北京市海淀区'],
  [['湖南省', '湘西土家族苗族自治州', '', '十八洞村'], '湖南省湘西土家族苗族自治州·十八洞村'],
  [['吉林省', '吉林市', '昌邑区', ''], '吉林省吉林市昌邑区'],
  [['江西省', '南昌市', '南昌县', ''], '江西省南昌市南昌县'],
  [['', '', '', ''], ''],
  [[null, undefined, '武清区', ''], '武清区'],
];
let fm = 0;
FMT.forEach(function (c) {
  const s = server.formatRegion.apply(null, c[0]);
  const a = admin.formatRegion.apply(null, c[0]);
  const w = wx.formatRegion.apply(null, c[0]);
  const arr = wx.regionFromArray(c[0]);
  if (s !== c[1] || a !== c[1] || w !== c[1] || arr !== c[1]) {
    fm += 1;
    bad('formatRegion ' + JSON.stringify(c[0]) + ' → s=' + s + ' a=' + a + ' w=' + w + ' arr=' + arr + ' 期望=' + c[1]);
  }
});
if (!fm) ok(FMT.length + ' 组 formatRegion / regionFromArray 三端一致');

step('③ 自带用例（admin __regionSelfTest，若仍存在）');
if (typeof admin.__regionSelfTest === 'function') {
  const st = admin.__regionSelfTest();
  if (st.pass) ok('__regionSelfTest 通过（failed=' + st.failed + '）');
  else bad('__regionSelfTest 失败 ' + st.failed + ' 例');
} else {
  console.log('  [SKIP] region.ts 已不含 __regionSelfTest（文件在审计期间被并发改动，以行为用例为准）');
}

step('④ 不误伤真实行政区（专项）');
[
  ['吉林省吉林市', '吉林省吉林市'],
  ['江西省南昌市南昌县', '江西省南昌市南昌县'],
  ['辽宁省沈阳市沈阳新区', '辽宁省沈阳市沈阳新区'],
  ['沙市市 沙市区', '沙市市沙市区'],
].forEach(function (c) {
  const got = server.dedupeRegionText(c[0]);
  if (got === c[1]) ok('「' + c[0] + '」→「' + got + '」未被误删');
  else bad('「' + c[0] + '」→「' + got + '」期望「' + c[1] + '」');
});

console.log('========================================================');
console.log('verify_region_sync: ' + passed + ' PASS / ' + failed + ' FAIL');
process.exit(failed ? 1 : 0);

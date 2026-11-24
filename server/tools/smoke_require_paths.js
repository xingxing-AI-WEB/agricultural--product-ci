#!/usr/bin/env node
/**
 * 源文件 require 路径自检
 *
 * 为什么需要这个：`require('../logger')` 写成 `require('../../logger')` 这类错误，
 * **语法检查抓不到、冒烟也常常抓不到**——那行代码可能只在某个冷分支里执行
 * （比如「退款通知金额不符」这种一年碰不到几次的路径）。
 * 2026-11-24 就真的写错过一次：src/routes/mp.trade.js 把 logger 写成 ../../logger，
 * node --check 通过、全量冒烟全绿，但那行一执行就是 MODULE_NOT_FOUND。
 *
 * 做法：静态提取所有字面量形式的相对 require，按所在文件目录解析，
 * 解析不了就算失败。只扫字面量（`require('x')`），
 * `require(path.join(...))`、`require(变量)` 这类动态调用跳过——静态扫不到，
 * 强行猜测只会制造假红。
 *
 * 用法：node tools/smoke_require_paths.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const REQUIRE_RE = /require\(\s*['"](\.[^'"]*)['"]\s*\)/g;

const broken = [];
const scanned = [];

(function walk(dir) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach(function (ent) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) return walk(full);
    if (!ent.name.endsWith('.js')) return;
    const rel = path.relative(SRC, full).replace(/\\/g, '/');
    scanned.push(rel);
    const text = fs.readFileSync(full, 'utf8');
    let m;
    REQUIRE_RE.lastIndex = 0;
    while ((m = REQUIRE_RE.exec(text)) !== null) {
      const spec = m[1];
      const lineNo = text.slice(0, m.index).split('\n').length;
      try {
        require.resolve(path.resolve(dir, spec));
      } catch (e) {
        broken.push(rel + ':' + lineNo + "  require('" + spec + "')");
      }
    }
  });
})(SRC);

console.log('require 路径自检');
console.log('========================================================');
console.log('  扫描文件：' + scanned.length + ' 个');

try {
  assert.ok(scanned.length > 50, '扫描到的文件数异常（' + scanned.length + '），SRC 路径可能不对');
  assert.deepStrictEqual(broken, [],
    '以下相对 require 解析不到目标文件（运行到那行就是 MODULE_NOT_FOUND）：\n    ' +
    broken.join('\n    '));
  console.log('  [PASS] ' + scanned.length + ' 个源文件里的相对 require 全部可解析');
  console.log('========================================================');
  console.log('✅ 全部通过（1 项）');
  process.exit(0);
} catch (e) {
  console.error('  [FAIL] ' + ((e && e.message) || e));
  process.exit(1);
}

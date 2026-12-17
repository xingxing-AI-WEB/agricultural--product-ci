/**
 * 上滑引导（首条 3 秒淡出）行为自检
 *
 * 这套逻辑没法在纯 Node 里跑真实渲染，所以校验「静态约定」：
 *   1) wxml 里提示节点受 showSwipeHint 控制，且带 swipeHintLeaving 类
 *   2) js 里 data 有这两个字段的初值
 *   3) 3 秒与 400ms 两个时长在 js 与 wxss 之间必须对齐
 *   4) onHide / onUnload 都调了 stopSwipeHint（否则页面隐藏后还在 setData）
 *   5) 只启动一次（_swipeHintDone 记忆），不会翻页后重复弹
 *   6) 入场动画不带 fill-mode（带 fill 会顶掉淡出，已实测踩过）
 *
 * 用法：node tools/check_swipe_hint.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const wxml = read('pages/home/index.wxml');
const js = read('pages/home/index.js');
const wxss = read('pages/home/index.wxss');

const problems = [];
const ok = (msg) => console.log('  [OK] ' + msg);
const bad = (msg) => { problems.push(msg); console.log('  [FAIL] ' + msg); };

console.log('上滑引导自检');
console.log('='.repeat(50));

// 1) wxml 绑定
if (/wx:if="\{\{showSwipeHint\}\}"/.test(wxml) && /swipeHintLeaving/.test(wxml)) {
  ok('wxml 受 showSwipeHint 控制，且带淡出类');
} else {
  bad('wxml 缺少 showSwipeHint / swipeHintLeaving 绑定');
}

// 2) data 初值
if (/showSwipeHint:\s*false/.test(js) && /swipeHintLeaving:\s*false/.test(js)) {
  ok('data 有 showSwipeHint / swipeHintLeaving 初值');
} else {
  bad('data 缺初值（未声明的 setData 字段会让 wxml 首帧读到 undefined）');
}

// 3) 时长对齐：js 3000 + 400，wxss transition 0.4s
const jsHas3000 = /},\s*3000\)/.test(js);
const jsHas400 = /},\s*400\)/.test(js);
const cssHas04 = /transition:\s*opacity\s*0\.4s/.test(wxss);
if (jsHas3000 && jsHas400 && cssHas04) {
  ok('时长对齐：3s 后加淡出类 + 0.4s 过渡 + 400ms 后移除');
} else {
  bad('时长不一致：js(3000=' + jsHas3000 + ', 400=' + jsHas400 + ') wxss(0.4s=' + cssHas04 + ')');
}

// 4) 生命周期清理
const onHideBlock = /onHide:\s*function\s*\(\)\s*\{([\s\S]*?)\n\s*\},/.exec(js);
const onUnloadBlock = /onUnload:\s*function\s*\(\)\s*\{([\s\S]*?)\n\s*\},/.exec(js);
if (onHideBlock && /stopSwipeHint/.test(onHideBlock[1])) {
  ok('onHide 清理了定时器');
} else {
  bad('onHide 未清理 —— 页面隐藏后仍会 setData');
}
if (onUnloadBlock && /stopSwipeHint/.test(onUnloadBlock[1])) {
  ok('onUnload 清理了定时器');
} else {
  bad('onUnload 未清理');
}

// 5) 只启动一次
if (/_swipeHintDone/.test(js) && /if\s*\(this\._swipeHintDone\)\s*return/.test(js)) {
  ok('_swipeHintDone 记忆，翻页后不会重复弹（只在首条）');
} else {
  bad('缺少只启动一次的保护');
}

// 6) 入场动画不得带 fill-mode
if (/animation:\s*feedHintIn\s+[\d.]+s\s+\w+\s+(both|forwards)/.test(wxss)) {
  bad('入场动画带 fill-mode，会顶掉 .is-leaving 的 opacity:0，淡出失效');
} else {
  ok('入场动画未带 fill-mode（不阻断淡出）');
}

console.log('');
if (problems.length) {
  console.log('❌ ' + problems.length + ' 项问题');
  process.exit(1);
}
console.log('✅ 上滑引导约定全部满足');

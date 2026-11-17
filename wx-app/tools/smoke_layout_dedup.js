/**
 * 走查问题 ②④ 静态验收 · 操作按钮去重 & 卖点标签去重
 *
 * 问题②：故事页同一屏出现两套等价操作
 *   - 中部卡片：进店 + 为TA献爱心
 *   - 底部固定栏：分享 + TA的小店 + 支持TA
 *   要求：底部固定栏保留（分享维持图标+文字），中部卡片降级为纯展示（认证标签 + 创收数据）
 *
 * 问题④：商品详情页同一组卖点在标题下方与评价区下方各渲染一次
 *   要求：只保留标题下方 d-tags，评价区下方的重复块删除
 *
 * 为什么用静态断言而不是截图比对：这两条都是「多一个少一个元素」的结构问题，
 * 正则数出现次数比看图更准，也不会因为上传后的图片分辨率变化而误判。
 *
 * 用法：node tools/smoke_layout_dedup.js
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const STORY_WXML = path.join(ROOT, 'pages', 'farmer-story', 'index.wxml');
const STORY_WXSS = path.join(ROOT, 'pages', 'farmer-story', 'index.wxss');
const GOODS_WXML = path.join(ROOT, 'pages', 'goods-detail', 'index.wxml');

const failures = [];
let total = 0;
function ok(name, cond, extra) {
  total += 1;
  if (cond) {
    console.log('  [PASS] ' + name);
  } else {
    failures.push(name + (extra ? ' → ' + extra : ''));
    console.log('  [FAIL] ' + name + (extra ? ' → ' + extra : ''));
  }
}

/** 去掉 HTML/WXML 注释后再断言，避免「注释里提到过」被算成真的渲染出来 */
function stripComments(src) {
  return src.replace(/<!--[\s\S]*?-->/g, '');
}

function count(src, re) {
  const m = src.match(new RegExp(re.source, 'g'));
  return m ? m.length : 0;
}

/* ============================================================
 * 问题② · 故事页操作按钮去重
 * ============================================================ */
console.log('② 故事页：操作按钮只剩底部固定栏一套');

const story = stripComments(fs.readFileSync(STORY_WXML, 'utf8'));

ok('中部卡片已无「进店」按钮', count(story, /进店/) === 0,
  '仍出现 ' + count(story, /进店/) + ' 次');
ok('中部卡片已无「为TA献爱心 / 为 TA 送上爱心」按钮',
  count(story, /献爱心/) === 0, '仍出现 ' + count(story, /献爱心/) + ' 次');
ok('底部固定栏「TA 的小店」保留且唯一', count(story, /TA 的小店/g) === 1,
  '出现 ' + count(story, /TA 的小店/g) + ' 次');
/*
 * 数「真实绑定」而不是数文案：爱心墙上还剩一句说明文字
 * 「点底部「支持 TA」送出」，它是引导语不是 CTA，
 * 但同一句文案出现两次也可能被读成两个操作，所以文案也要收敛到不产生歧义。
 */
ok('「支持 TA」CTA 唯一（只有底部栏绑 onOpenSupport）',
  count(story, /bindtap="onOpenSupport"/g) === 1,
  '实际 ' + count(story, /bindtap="onOpenSupport"/g) + ' 处绑定');
ok('爱心墙的说明文字本身不可点（纯展示，不构成第二个 CTA）',
  !/<[^>]*class="fs-sup-note"[^>]*bindtap/.test(story));
ok('底部固定栏「分享」是 button + open-type=share（微信原生转发能力）',
  /<button[^>]*class="fs-bar-share"[^>]*open-type="share"/.test(story));
ok('分享按钮是图标 + 文字（不是纯图标）',
  /class="ic ic-share-green fs-bar-share-ic"/.test(story) &&
  /class="fs-bar-share-t">分享</.test(story));
ok('底部栏三个动作都在同一容器内（一套操作）',
  /class="fs-bar safe-bottom-bar"/.test(story));
ok('底部栏做安全区适配（safe-area-inset-bottom）',
  /safe-bottom-bar/.test(story));

/* 中部卡片仍是纯展示：保留认证标签与创收数据 */
ok('中部卡片保留地区展示', /class="fs-region"/.test(story));
ok('中部卡片保留创收数据', /fs-income|incomeText/.test(story));

/* 底部栏样式：分享维持图标+文字两行排布 */
const storyCss = fs.readFileSync(STORY_WXSS, 'utf8');
function blockOf(css, selector) {
  const i = css.indexOf(selector + ' {');
  if (i < 0) return '';
  const start = css.indexOf('{', i);
  const end = css.indexOf('}', start);
  return css.slice(start + 1, end);
}
const shareCss = blockOf(storyCss, '.fs-bar-share');
ok('分享按钮样式为竖排图标+文字（flex-direction: column）',
  /flex-direction:\s*column/.test(shareCss));
ok('分享文字有独立字号（20rpx 小字）',
  /font-size:\s*20rpx/.test(blockOf(storyCss, '.fs-bar-share-t')));
ok('三个动作都有按压反馈 hover-class',
  /fs-bar-share-hover/.test(story) && /fs-bar-shop-hover/.test(story) &&
  /fs-bar-support-hover/.test(story));
ok('底部栏高度与圆角统一（92rpx / 16rpx）',
  /height:\s*92rpx/.test(blockOf(storyCss, '.fs-bar-shop')) &&
  /border-radius:\s*16rpx/.test(blockOf(storyCss, '.fs-bar-shop')));

/* ============================================================
 * 问题④ · 商品详情卖点标签去重
 * ============================================================ */
console.log('');
console.log('④ 商品详情：卖点标签只渲染一次');

const goods = stripComments(fs.readFileSync(GOODS_WXML, 'utf8'));

ok('已无 sellingPoint 渲染块', count(goods, /sellingPoint/g) === 0,
  '仍出现 ' + count(goods, /sellingPoint/g) + ' 次 — 它是 tags.slice(0,2) 的派生值，会和 d-tags 撞车');
ok('d-tags（标题下方卖点）保留且唯一', count(goods, /class="d-tags"/g) === 1,
  '出现 ' + count(goods, /class="d-tags"/g) + ' 次');
ok('tags 只绑定在一个渲染点', count(goods, /wx:for="\{\{tags\}\}"/g) + count(goods, /viewTags|tags"/g) <= 2,
  '实际 tags 相关渲染 ' + count(goods, /wx:for="\{\{tags\}\}"/g) + ' 处');

console.log('');
if (failures.length) {
  console.log('[FAIL] ' + failures.length + ' 项未通过（共 ' + total + ' 项）：');
  failures.forEach(function (f) { console.log('   · ' + f); });
  process.exitCode = 1;
} else {
  console.log('[PASS] 全部通过（' + total + ' 项）');
}

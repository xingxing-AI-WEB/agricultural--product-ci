#!/usr/bin/env node
/**
 * Launch page visibility regression.
 *
 * CSS animations are decoration, not the switch that makes content visible.
 * If animation execution is disabled by a renderer, the launch copy must still
 * paint with opacity 1 and a solid fallback background.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'pages', 'launch', 'index.wxss'), 'utf8');
const wxml = fs.readFileSync(path.join(root, 'pages', 'launch', 'index.wxml'), 'utf8');

const launch = /\.launch\s*\{([\s\S]*?)\}/.exec(css);
assert.ok(launch, '启动页缺少 .launch 布局');
assert.ok(/min-height\s*:\s*100vh/.test(launch[1]), '启动页必须有 100vh 高度兜底');
assert.ok(/background-color\s*:/.test(launch[1]), '启动页必须有纯色背景兜底');
assert.ok(/linear-gradient/.test(launch[1]), '启动页渐变背景丢失');

const animated = /\.anim-1,\s*\n\.anim-2,[\s\S]*?\.anim-5\s*\{([\s\S]*?)\}/.exec(css);
assert.ok(animated, '启动页缺少逐段动画规则');
assert.ok(!/opacity\s*:\s*0/.test(animated[1]), '动画元素不能以 opacity:0 作为默认可见状态');
assert.ok(/opacity\s*:\s*1/.test(animated[1]), '启动页动画元素默认必须 opacity:1');
assert.ok(/animation-fill-mode\s*:\s*both/.test(animated[1]), '动画开启时应保留延迟前与结束后的稳定状态');

const launchJs = fs.readFileSync(path.join(root, 'pages', 'launch', 'index.js'), 'utf8');
assert.ok(wxml.includes('{{content.heroTitle}}'), '启动页主文案绑定丢失');
assert.ok(wxml.includes('{{content.goText}}'), '启动页入口按钮绑定丢失');
assert.ok(launchJs.includes("heroTitle: '一起做公益'"), '启动页主文案兜底丢失');
assert.ok(launchJs.includes("goText: '推开集市门'"), '启动页入口文案兜底丢失');

const navWxml = fs.readFileSync(path.join(root, 'components', 'nav-bar', 'index.wxml'), 'utf8');
const goodsWxml = fs.readFileSync(path.join(root, 'pages', 'goods-detail', 'index.wxml'), 'utf8');
const goodsJs = fs.readFileSync(path.join(root, 'pages', 'goods-detail', 'index.js'), 'utf8');
assert.ok(navWxml.includes('right:{{capsuleWidth}}px'),
  '通用导航栏右侧操作必须位于微信胶囊左侧');
assert.ok(goodsWxml.includes('padding-right:{{capsuleWidth}}px'),
  '商品详情分享按钮必须避开微信胶囊');
assert.ok(goodsJs.includes('onService: function'),
  '商品详情右上更多按钮必须有点击处理函数');

console.log('启动页可见性与顶部胶囊安全区回归通过');

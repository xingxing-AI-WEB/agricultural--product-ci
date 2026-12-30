/**
 * 农户故事页 · 顶部视频「点屏幕暂停」专项冒烟（node 跑，不依赖开发者工具）
 *
 * 为什么必须单独测这一条：
 *   render_preview / verify 只做静态渲染与语法校验，事件逻辑一概不执行。
 *   客户反馈的「暂停按钮被 UI 压住、点不到」正是静态检查完全看不见的一类问题，
 *   所以要同时验两层：
 *     ① 结构层 —— WXML/WXSS 的层级与拦截关系（谁能接住点击、谁不能）
 *     ② 行为层 —— 真页面 JS 在假 wx 下跑一遍，点一下到底有没有调到 videoContext
 *
 * 双库前提：videoUrl 为空时小程序整个 <block wx:if="{{videoUrl}}"> 不渲染，
 * 手势层根本不存在。所以这里也断言「服务端给了 videoUrl 才有播放器」这条因果，
 * 至于两库下 videoUrl 是否都下发，由 server/tools/smoke_review_unlock.js 负责。
 *
 * 用法：node tools/smoke_farmer_story_video.js
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const STORY_CONFIG = require(path.join(ROOT, 'config', 'index.js')).STORY_VIDEO || {};
const INITIAL_MUTED = STORY_CONFIG.muted !== false;
const PAGE_JS = path.join(ROOT, 'pages', 'farmer-story', 'index.js');
const PAGE_WXML = path.join(ROOT, 'pages', 'farmer-story', 'index.wxml');
const PAGE_WXSS = path.join(ROOT, 'pages', 'farmer-story', 'index.wxss');
const API_FILE = path.join(ROOT, 'api', 'mp.js');
const AUTH_FILE = path.join(ROOT, 'utils', 'auth.js');
const TRACK_FILE = path.join(ROOT, 'utils', 'track.js');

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

/* ============================================================
 * ① 结构层：WXML 不再用原生 controls，自绘手势层接管点击
 * ============================================================ */
console.log('① 结构层 · WXML 控件与手势层');

const wxml = fs.readFileSync(PAGE_WXML, 'utf8');

ok('video 组件关闭原生 controls（controls="{{false}}"）',
  /controls="\{\{false\}\}"/.test(wxml),
  '仍是原生控制条的话，按钮会继续被遮罩压住');
ok('关闭原生中央播放键（show-center-play-btn="{{false}}"）',
  /show-center-play-btn="\{\{false\}\}"/.test(wxml));
ok('关闭原生左下播放键（show-play-btn="{{false}}"）',
  /show-play-btn="\{\{false\}\}"/.test(wxml));
ok('关闭进度手势（enable-progress-gesture="{{false}}"）',
  /enable-progress-gesture="\{\{false\}\}"/.test(wxml),
  '否则左右滑动进度条会抢走点击');

ok('存在全屏手势层 fs-hero-gesture',
  /class="fs-hero-gesture"[^>]*bindtap="onVideoToggle"/.test(wxml));
ok('手势层只绑 bindtap（不 catchtap 拦截自己）',
  !/class="fs-hero-gesture"[^>]*catchtap/.test(wxml));
ok('中央播放三角 pointer-events 交给手势层（不抢点击）',
  /class="fs-hero-play"[^>]*bindtap="onVideoToggle"/.test(wxml));
ok('静音提示用 catchtap 阻断冒泡（点它不该同时切换播放）',
  /class="fs-hero-mute"[^>]*catchtap="onMuteToggle"/.test(wxml));
ok('错误态重试按钮用 catchtap 阻断冒泡',
  /fs-hero-verr-btn"[^>]*catchtap="onVideoRetry"/.test(wxml));

ok('播放器整体挂在 wx:if="{{videoUrl}}" 下（无视频不渲染，避免空白点击区）',
  /wx:if="\{\{videoUrl\}\}"[\s\S]{0,400}storyVideo/.test(wxml));

/* ============================================================
 * ② 结构层：WXSS 层级 —— 谁能盖住谁
 * ============================================================ */
console.log('');
console.log('② 结构层 · WXSS 层级与点击穿透');

const wxss = fs.readFileSync(PAGE_WXSS, 'utf8');

function blockOf(selector) {
  const i = wxss.indexOf(selector + ' {');
  if (i < 0) return '';
  const start = wxss.indexOf('{', i);
  const end = wxss.indexOf('}', start);
  return wxss.slice(start + 1, end);
}
function zIndexOf(selector) {
  const m = /z-index:\s*(-?\d+)/.exec(blockOf(selector));
  return m ? Number(m[1]) : 0;
}
function hasPointerNone(selector) {
  return /pointer-events:\s*none/.test(blockOf(selector));
}

const zGesture = zIndexOf('.fs-hero-gesture');
const zShade = zIndexOf('.fs-hero-shade');
const zSeal = zIndexOf('.fs-hero-seal');
const zPlay = zIndexOf('.fs-hero-play');
const zMute = zIndexOf('.fs-hero-mute');
const zErr = zIndexOf('.fs-hero-verr');

ok('手势层全屏铺满（position absolute + 四边 0）',
  /position:\s*absolute/.test(blockOf('.fs-hero-gesture')) &&
  /left:\s*0/.test(blockOf('.fs-hero-gesture')) &&
  /top:\s*0/.test(blockOf('.fs-hero-gesture')) &&
  /right:\s*0/.test(blockOf('.fs-hero-gesture')) &&
  /bottom:\s*0/.test(blockOf('.fs-hero-gesture')));
ok('手势层 z-index=' + zGesture + ' 高于底部渐变遮罩 z=' + zShade + '（遮罩不再吃点击）',
  zGesture > zShade, '手势层必须在遮罩之上');
ok('手势层 z-index=' + zGesture + ' 高于印章 z=' + zSeal + '（印章不再吃点击）',
  zGesture > zSeal);
ok('底部渐变遮罩 pointer-events:none（纯装饰，不拦事件）',
  hasPointerNone('.fs-hero-shade'));
ok('助残印章 pointer-events:none（历史 bug：它正好压在原生控制条上）',
  hasPointerNone('.fs-hero-seal'));
ok('中央播放三角 pointer-events:none（点击穿透到手势层）',
  hasPointerNone('.fs-hero-play'));
ok('静音提示 z-index=' + zMute + ' 高于手势层（可点，且 catchtap 不冒泡）',
  zMute > zGesture);
ok('错误态 z-index=' + zErr + ' 最高（挡住一切，只留重试）',
  zErr > zMute && zErr > zGesture);

/* ============================================================
 * ③ 行为层：假 wx 下把真页面跑一遍
 * ============================================================ */
console.log('');
console.log('③ 行为层 · 点击真的调到 videoContext');

const calls = { play: 0, pause: 0, created: 0 };

const FARMER = {
  farmerId: 7,
  name: '李大姐',
  region: '云南昭通·石门村',
  regionFull: '云南省昭通市昭阳区石门村',
  disabilityType: '肢体',
  disabilityText: '肢体残疾',
  certStatus: 1,
  story: '李大姐一只手编竹篮，一天能编三个。',
  incomeTotal: 126800,
  careTotal: 12,
  followed: false,
  coverImage: '/assets/images/cat-craft.jpg',
  video: {
    storyVideoId: 9,
    videoUrl: '/uploads/stories/story-9.mp4',
    posterUrl: '/uploads/stories/story-9.jpg',
    durationSec: 18,
    title: '编竹篮的一天',
    description: '',
  },
};

const fakeApi = {
  getFarmerDetail: function () { return Promise.resolve(JSON.parse(JSON.stringify(FARMER))); },
  getGoodsList: function () { return Promise.resolve({ list: [], total: 0 }); },
  getCareCarers: function () { return Promise.resolve({ list: [], total: 0, hidden: false }); },
  getLoveSummary: function () { return Promise.resolve({ balance: 0, minLove: 10, rate: 10 }); },
  submitCare: function () { return Promise.resolve({ ok: true, careTotal: 13 }); },
  donateLove: function () { return Promise.resolve({ ok: true }); },
};

/* 依赖打桩：只替换真正会发请求/依赖运行时的三个模块 */
function stub(file, exports) {
  require.cache[file] = {
    id: file, filename: file, loaded: true, exports: exports, children: [], paths: [],
  };
}
stub(API_FILE, fakeApi);
stub(AUTH_FILE, { ensureLogin: function () { return Promise.resolve({}); } });
stub(TRACK_FILE, { track: function () {}, flushOnUnload: function () {} });

global.wx = {
  getWindowInfo: function () { return { windowWidth: 375, windowHeight: 812, statusBarHeight: 44 }; },
  getSystemInfoSync: function () { return { windowWidth: 375, windowHeight: 812, statusBarHeight: 44 }; },
  getMenuButtonBoundingClientRect: function () { return { bottom: 88, width: 87 }; },
  getStorageSync: function () { return ''; },
  setStorageSync: function () {},
  showToast: function () {},
  request: function () {},
  navigateBack: function () {},
  navigateTo: function () {},
  switchTab: function () {},
  createVideoContext: function () {
    calls.created += 1;
    return {
      play: function () { calls.play += 1; },
      pause: function () { calls.pause += 1; },
      stop: function () {},
      seek: function () {},
    };
  },
};
global.getApp = function () { return { globalData: { statusBarHeight: 44, navBarHeight: 44, capsuleWidth: 96 } }; };
global.getCurrentPages = function () { return [{}, {}]; };

let pageCfg = null;
global.Page = function (cfg) { pageCfg = cfg; };
delete require.cache[PAGE_JS];
require(PAGE_JS);
if (!pageCfg) throw new Error('Page() 没被调用，页面 JS 未加载');

function mount() {
  const inst = Object.assign({}, pageCfg);
  inst.data = JSON.parse(JSON.stringify(pageCfg.data));
  inst.setData = function (patch, cb) {
    Object.keys(patch).forEach(function (k) {
      inst.data[k] = patch[k];
    });
    if (cb) cb();
  };
  return inst;
}

const tick = function (n) {
  return new Promise(function (r) { setTimeout(r, n || 20); });
};

(async function run() {
  const p = mount();
  p.onLoad({ farmerId: '7' });
  await tick(40);

  ok('农户详情加载完成（loading=false, failed=false）',
    p.data.loading === false && p.data.failed === false);
  ok('videoUrl 已透传（游戏层渲染的前提）', p.data.videoUrl === 'https://xsj.xingxingjob.com/uploads/stories/story-9.mp4',
    '实际 ' + p.data.videoUrl);
  ok('videoPoster 已透传', !!p.data.videoPoster, '实际 ' + p.data.videoPoster);
  ok('初始 autoplay=true / videoPlaying=false / videoError=false',
    p.data.autoplayVideo === true && p.data.videoPlaying === false && p.data.videoError === false);
  ok('初始静音状态与 STORY_VIDEO 配置一致', p.data.videoMuted === INITIAL_MUTED);

  // ---- 点屏幕：播放 ----
  const playBefore = calls.play;
  p.onVideoToggle();
  ok('暂停态点屏幕 → 调 videoContext.play()', calls.play > playBefore);

  // 播放事件回来才置灰按钮（不等 onToggle 自己猜）
  p.onVideoPlay();
  ok('onVideoPlay 事件 → videoPlaying=true', p.data.videoPlaying === true);

  // ---- 点屏幕：暂停 ----
  const pauseBefore = calls.pause;
  p.onVideoToggle();
  ok('播放态点屏幕 → 调 videoContext.pause()', calls.pause > pauseBefore);
  p.onVideoPause();
  ok('onVideoPause 事件 → videoPlaying=false', p.data.videoPlaying === false);

  // ---- 连续点两次：一来一回，不能卡死 ----
  p.onVideoToggle();
  p.onVideoPlay();
  p.onVideoToggle();
  p.onVideoPause();
  ok('连点两轮后状态回到暂停且未卡死', p.data.videoPlaying === false);

  // ---- 视频上下文只创建一次（每次点击都重建会丢播放进度）----
  const createdBefore = calls.created;
  p.onVideoToggle();
  p.onVideoPlay();
  p.onVideoToggle();
  ok('videoContext 复用（多次点击不重建）', calls.created === createdBefore,
    '实际新建 ' + (calls.created - createdBefore) + ' 次');

  // ---- 静音切换 ----
  p.onMuteToggle();
  ok('点静音提示 → videoMuted 取反', p.data.videoMuted === !INITIAL_MUTED);
  p.onMuteToggle();
  ok('再点 → 回到初始静音状态', p.data.videoMuted === INITIAL_MUTED);

  // ---- 加载态 ----
  p.onVideoWaiting();
  ok('onVideoWaiting → videoWaiting=true', p.data.videoWaiting === true);
  p.onVideoPlay();
  ok('开始播放后加载态自动清除', p.data.videoWaiting === false);

  // ---- 错误态：点屏幕不能再调 play，避免反复失败 ----
  p.onVideoError();
  ok('onVideoError → videoError=true 且播放态收敛',
    p.data.videoError === true && p.data.videoPlaying === false && p.data.videoWaiting === false);
  const playOnErr = calls.play;
  p.onVideoToggle();
  ok('错误态点屏幕不触发 play（防死循环重试）', calls.play === playOnErr);

  const pauseOnErr = calls.pause;
  p.onVideoToggle();
  ok('错误态点屏幕也不触发 pause', calls.pause === pauseOnErr);

  // ---- 重试 ----
  p.onVideoRetry();
  ok('重试 → 清错误态并重新 play',
    p.data.videoError === false && calls.play > playOnErr);

  // ---- 换农户：播放态必须重置，不能沿用上一条的「已暂停/失败」----
  p.onVideoError();
  p.onVideoPause();
  await p.loadFarmer();
  await tick(20);
  ok('切换农户后重置 autoplay/playing/waiting/error',
    p.data.autoplayVideo === true && p.data.videoPlaying === false &&
    p.data.videoWaiting === false && p.data.videoError === false);

  /* ============================================================
   * ④ 无视频降级：videoUrl 为空时不应留下可点却无反应的空白层
   * ============================================================ */
  console.log('');
  console.log('④ 降级 · 服务端没给视频时');

  FARMER.video = null;
  const p2 = mount();
  p2.onLoad({ farmerId: '7' });
  await tick(40);
  ok('video 为 null → videoUrl 为空串（wx:if 不渲染播放器）', p2.data.videoUrl === '');
  ok('无视频时回退到头图', p2.data.heroImage !== '' || p2.data.videoPoster === '');

  console.log('');
  if (failures.length) {
    console.log('[FAIL] ' + failures.length + ' 项未通过（共 ' + total + ' 项）：');
    failures.forEach(function (f) { console.log('   · ' + f); });
    process.exitCode = 1;
  } else {
    console.log('[PASS] 全部通过（' + total + ' 项）');
  }
})();

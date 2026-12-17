/**
 * 首页故事流 · 播放控件冒烟（node 跑，不依赖开发者工具）
 *
 * 为什么要有这个：preview/render_preview.py 只渲染静态 HTML，不执行页面 JS。
 * 清屏 / 拖动 / 暂停全是事件逻辑，渲染帧看不出「点了没反应」这类问题。
 * 这里用一套假 wx + 假 API 把真页面跑一遍，专抓运行时错误和状态错位。
 *
 * 用法：node tools/smoke_story_player.js
 */

const path = require('path');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..');

/* ---------------- 假 wx ---------------- */
const calls = { play: 0, pause: 0, seek: [], toast: [] };

global.wx = {
  getWindowInfo: function () { return { windowWidth: 375, windowHeight: 812, statusBarHeight: 44 }; },
  getSystemInfoSync: function () { return { windowWidth: 375, windowHeight: 812, statusBarHeight: 44 }; },
  getMenuButtonBoundingClientRect: function () { return { bottom: 88 }; },
  createVideoContext: function () {
    return {
      play: function () { calls.play += 1; },
      pause: function () { calls.pause += 1; },
      stop: function () {},
      seek: function (sec) { calls.seek.push(Math.round(sec * 10) / 10); },
    };
  },
  showToast: function (o) { calls.toast.push(o && o.title); },
  stopPullDownRefresh: function () {},
  getStorageSync: function () { return ''; },
  setStorageSync: function () {},
  request: function () {},
  getTabBar: function () { return null; },
  navigateTo: function () {},
};

global.getApp = function () { return { globalData: { statusBarHeight: 44 } }; };

/* ---------------- 假数据 / 假 API ---------------- */
const STORIES = [
  {
    cardType: 'story', farmerId: 3, name: '赵大叔果园', region: '陕西延安·梁家河村',
    disabilityType: '言语', story: '赵大叔说不了话，但种出的苹果又脆又甜。',
    coverImage: '/a.jpg', goodsCount: 3,
    videoUrl: 'http://127.0.0.1:8080/uploads/stories/a.mp4',
    videoPoster: '/a.jpg', videoDurationSec: 15, feedKey: 's3-0',
  },
  {
    cardType: 'story', farmerId: 4, name: '陈大哥合作社', region: '黑龙江五常',
    disabilityType: '肢体', story: '陈大哥联合 12 户残疾人家庭成立合作社。',
    coverImage: '/b.jpg', goodsCount: 2,
    videoUrl: 'http://127.0.0.1:8080/uploads/stories/b.mp4',
    videoPoster: '/b.jpg', videoDurationSec: 20, feedKey: 's4-1',
  },
];

let careTotal = 9;
let cared = false;
const API = path.join(ROOT, 'api', 'mp.js');
const fakeApi = {
  getStoryFeed: function () { return Promise.resolve({ list: STORIES, total: 2, stay: null }); },
  getCareSummary: function () {
    return Promise.resolve({
      careTotal: careTotal, myTotal: cared ? 1 : 0, caredToday: cared, followed: cared,
      // 位次口径同 mock（mock/index.js 的 care/summary）：正序第 M 位，刚关爱的人排最后
      myRank: cared ? careTotal : 0,
      carers: {
        list: [
          { userId: 2, nickname: '阿**', avatar: '', timeText: '10:33' },
          { userId: 3, nickname: '小**', avatar: '', timeText: '昨天' },
        ],
        total: careTotal, hidden: false,
      },
    });
  },
  getCareCarers: function () {
    return Promise.resolve({ list: [{ userId: 2, nickname: '阿**', avatar: '', timeText: '10:33' }], total: careTotal, hidden: false });
  },
  submitCare: function () {
    if (cared) return Promise.resolve({ ok: false, reason: 'daily_done', careTotal: careTotal, myTotal: 1 });
    cared = true;
    careTotal += 1;
    return Promise.resolve({ ok: true, careTotal: careTotal, myTotal: 1, first: true });
  },
  reportExposureClick: function () { return Promise.resolve({}); },
  /*
   * 2026-12-07 补：home 页 onLoad 会调 api.getContentConfig()（开屏活动位等配置），
   * fakeApi 之前没提供 → TypeError: api.getContentConfig is not a function，
   * 整个 smoke 直接崩在 onLoad。这里给一份最小可用配置。
   */
  getContentConfig: function () {
    return Promise.resolve({
      charityEnabled: true,
      splashCampaignEnabled: false,
      splashCampaignUrl: '',
      careEnabled: true,
    });
  },
};
require.cache[API] = { id: API, filename: API, loaded: true, exports: fakeApi, children: [], paths: [] };

/* ---------------- 抓 Page 配置 ---------------- */
let page = null;
global.Page = function (cfg) { page = cfg; };

const target = path.join(ROOT, 'pages', 'home', 'index.js');
delete require.cache[target];
require(target);
if (!page) throw new Error('Page() 没被调用');

/* ---------------- 跑起来 ---------------- */
const failures = [];
let total = 0;
function ok(name, cond, extra) {
  total += 1;
  if (cond) console.log('  ✅ ' + name);
  else { failures.push(name + (extra ? ' → ' + extra : '')); console.log('  ❌ ' + name + (extra ? ' → ' + extra : '')); }
}

function mount() {
  const inst = Object.assign({}, page);
  inst.data = JSON.parse(JSON.stringify(page.data));
  inst.setData = function (patch, cb) {
    Object.keys(patch).forEach(function (k) {
      if (k.indexOf('.') > -1) {
        // 'care.loaded' 这种路径写法
        const parts = k.split('.');
        let cur = inst.data;
        for (let i = 0; i < parts.length - 1; i++) cur = cur[parts[i]] = cur[parts[i]] || {};
        cur[parts[parts.length - 1]] = patch[k];
      } else {
        inst.data[k] = patch[k];
      }
    });
    if (cb) cb();
  };
  inst.getTabBar = function () { return null; };
  return inst;
}

const tick = function (n) {
  return new Promise(function (r) { setTimeout(r, n || 12); });
};

(async function run() {
  const p = mount();
  p.onLoad();
  await tick(30);

  ok('首屏加载：拿到 2 条故事', p.data.total === 2);
  ok('首条走视频分支', p.data.videoOn === true);
  ok('进度条初始未填充', p.data.pbarFill === 0);
  ok('关爱汇总已加载', p.data.care.loaded === true);
  ok('关爱头像已脱敏且带首字兜底', p.data.care.carers[0].nickname === '阿**' && p.data.care.carers[0].initial === '阿');
  ok('关爱文案是「等 N 人关爱了 Ta」', p.data.care.note === '等 9 人关爱了 Ta', p.data.care.note);
  // 进度条左右内边距跟着 .story-body 的 40rpx 走（375 屏 = 20px），改 wxss 这里要同步
  ok('进度条几何按 375 宽算好（左内边距 20px）', Math.round(p._pbar.left) === 20 && Math.round(p._pbar.width) === 335);

  // ---- 清屏 ----
  p.enterClear();
  ok('清屏：clearMode=true 且控件收起', p.data.clearMode === true && p.data.chromeOn === false);
  p.onStageTap();
  ok('清屏态单击任意处 → 退出清屏', p.data.clearMode === false && p.data.chromeOn === true);

  // ---- 暂停 ----
  const pauseBefore = calls.pause;
  p.onStageTap();
  ok('正常态单击 → 暂停（UI 立即置灰）', p.data.paused === true);
  ok('暂停真的调了 videoContext.pause', calls.pause > pauseBefore);
  p.onStageTap();
  ok('再单击 → 继续播放', p.data.paused === false);

  // ---- 拖动进度条 ----
  p.onVideoTime({ detail: { duration: 15, currentTime: 3 } });
  ok('播放进度同步到进度条', Math.round(p.data.pbarFill) === 20);
  ok('时间文字 00:03 / 00:15', p.data.timeCurText === '00:03' && p.data.timeDurText === '00:15');

  // 375 宽、左内边距 14、有效宽 347 → 拖到 60% ≈ 14 + 208 = 222
  p.onProgressStart({ touches: [{ clientX: 222 }] });
  ok('按住进度条即暂停', p.data.paused === true && p.data.dragOn === true);
  ok('拖动中时间跟着手指走', p.data.timeCurText === '00:09');
  p.onProgressMove({ touches: [{ clientX: 222 }] });
  p.onProgressEnd({ changedTouches: [{ clientX: 222 }] });
  ok('松手 seek 到 60% ≈ 9s', calls.seek.length === 1 && Math.abs(calls.seek[0] - 9) <= 0.6, '实际 ' + calls.seek[0]);
  ok('松手续播（需求拍板项）', p.data.paused === false);

  // 拖动过程中不能被判成切条
  const idxBefore = p.data.index;
  p.onTouchStart({ touches: [{ clientX: 200, clientY: 400 }] });
  p._dragging = true;
  p.onTouchEnd({ changedTouches: [{ clientX: 60, clientY: 400 }] });
  ok('拖动中横向位移不触发切条', p.data.index === idxBefore);
  p._dragging = false;

  // 拖到末尾 = 切下一条
  const endIdx = p.data.index;
  p.onProgressStart({ touches: [{ clientX: 365 }] });
  p.onProgressEnd({ changedTouches: [{ clientX: 365 }] });
  ok('拖到末尾切下一条', p.data.index === (endIdx + 1) % 2);
  ok('切条后清屏态复位（不记忆）', p.data.clearMode === false);
  ok('切条后进度条归零', p.data.pbarFill === 0);
  await tick(20);

  // ---- 关爱 ----
  p.onCare();
  await tick(40);
  ok('关爱心跳动画已触发', p.data.care.bursts.length === 1);
  ok('关爱后文案变成「共 N 人 · 你是第 N 位」', /共 \d+ 人关爱 · 你是第 \d+ 位/.test(p.data.care.note), p.data.care.note);
  ok('关爱后人数 +1', p.data.care.careTotal === 10);

  // ---- 他人关爱（轮询发现人数上涨）----
  p.data.care.bursts = [];
  careTotal = 12;
  p.pollCare();
  await tick(40);
  ok('轮询发现别人关爱 → 补一波动画', p.data.care.bursts.length === 1);
  ok('轮询把人数刷新到最新', p.data.care.careTotal === 12);

  // ---- 换条时清空上一条的头像（不能把张三的头像挂到李四名下）----
  // 上一步拖到末尾后已停在最后一条；此时 onNext 在等下一页（无 cursor 为空操作），
  // 先回到首条，再验证真正换条时的清态。
  p.data.index = 0;
  p.data.care.carers = [{ userId: 2, nickname: '阿**', initial: '阿' }];
  p.onNext();
  ok('切条瞬间清空上一条的关爱者', p.data.care.carers.length === 0 && p.data.care.loaded === false);
  await tick(40);
  ok('切条后重新拉到新农户的数据', p.data.care.loaded === true);

  console.log('');
  if (failures.length) {
    console.log('❌ ' + failures.length + ' 项未通过：');
    failures.forEach(function (f) { console.log('   · ' + f); });
    process.exitCode = 1;
  } else {
    console.log('✅ 全部通过（' + total + ' 项）');
  }
})();

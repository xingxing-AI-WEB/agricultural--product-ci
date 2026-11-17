/**
 * 「入口视频一致」专项冒烟 · 前端侧
 *
 * 服务端侧已由 server/tools/smoke_story_consistency.js 验证:
 *   带 storyVideoId 请求农户详情时，返回的就是那一条。
 *
 * 但这条链路要成立，前端两个动作必须都做对，本脚本验的就是这两步：
 *   ① 首页跳转时**真的把 storyVideoId 写进 URL**（少写参数，服务端就只能回退到最新）
 *   ② 故事页 onLoad **真的读出参数并传给接口**（读了不传，同样白改）
 *
 * 为什么不用截图/DOM 检查：参数是 URL 与函数入参，看不见摸不着，
 * 只有把真页面 JS 的出口抓下来看才准。
 *
 * 用法：node tools/smoke_story_entry_video.js
 */

const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const HOME_JS = path.join(ROOT, 'pages', 'home', 'index.js');
const STORY_JS = path.join(ROOT, 'pages', 'farmer-story', 'index.js');
const API_FILE = path.join(ROOT, 'api', 'mp.js');
const AUTH_FILE = path.join(ROOT, 'utils', 'auth.js');
const TRACK_FILE = path.join(ROOT, 'utils', 'track.js');
const USER_STORE = path.join(ROOT, 'store', 'user.js');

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

/* ---------------- 假 wx：抓 navigateTo 与 share ---------------- */
const nav = [];
const sharePaths = [];

global.wx = {
  getWindowInfo: function () { return { windowWidth: 375, windowHeight: 812, statusBarHeight: 44 }; },
  getSystemInfoSync: function () { return { windowWidth: 375, windowHeight: 812, statusBarHeight: 44 }; },
  getMenuButtonBoundingClientRect: function () { return { bottom: 88, width: 87 }; },
  getStorageSync: function () { return ''; },
  setStorageSync: function () {},
  showToast: function () {},
  showLoading: function () {},
  hideLoading: function () {},
  request: function () {},
  navigateTo: function (o) { nav.push(o.url); },
  navigateBack: function () {},
  switchTab: function () { nav.push('SWITCHTAB'); },
  setNavigationBarTitle: function () {},
  createVideoContext: function () {
    return { play: function () {}, pause: function () {}, stop: function () {}, seek: function () {} };
  },
};
global.getApp = function () {
  return { globalData: { statusBarHeight: 44, navBarHeight: 44, capsuleWidth: 96 } };
};
global.getCurrentPages = function () { return [{}, {}]; };

/* ---------------- 假依赖 ---------------- */
let lastFarmerDetailParams = null;
const fakeApi = {
  getFarmerDetail: function (params) {
    lastFarmerDetailParams = params;
    return Promise.resolve({
      farmerId: 7, name: '李大姐', region: '云南昭通', disabilityType: '肢体',
      disabilityText: '肢体残疾', story: '一只手编竹篮。', incomeTotal: 1000,
      careTotal: 3, followed: false, coverImage: '/a.jpg',
      video: {
        storyVideoId: 12, farmerId: 7,
        videoUrl: '/uploads/stories/12.mp4', posterUrl: '/uploads/stories/12.jpg',
        durationSec: 15, title: '', description: '',
      },
    });
  },
  getGoodsList: function () { return Promise.resolve({ list: [], total: 0 }); },
  getCareCarers: function () { return Promise.resolve({ list: [], total: 0, hidden: false }); },
  getLoveSummary: function () { return Promise.resolve({ balance: 0, minLove: 10, rate: 10 }); },
  submitCare: function () { return Promise.resolve({ ok: true }); },
  donateLove: function () { return Promise.resolve({ ok: true }); },
  reportStoryClick: function () {},
  reportExposureClick: function () {},
  getStoryFeed: function () { return Promise.resolve({ list: [], total: 0 }); },
  getCareSummary: function () { return Promise.resolve({ careTotal: 0, carers: { list: [], total: 0 } }); },
};

function stub(file, exports) {
  require.cache[file] = {
    id: file, filename: file, loaded: true, exports: exports, children: [], paths: [],
  };
}
stub(API_FILE, fakeApi);
stub(AUTH_FILE, { ensureLogin: function () { return Promise.resolve({}); } });
stub(TRACK_FILE, { track: function () {}, flushOnUnload: function () {} });
stub(USER_STORE, { get: function () { return null; }, load: function () { return Promise.resolve(null); } });

/* ---------------- 加载页面配置 ---------------- */
let captured = null;
global.Page = function (cfg) { captured = cfg; };

function loadPage(file) {
  captured = null;
  delete require.cache[file];
  require(file);
  if (!captured) throw new Error('Page() 没被调用：' + file);
  return captured;
}

function mount(cfg, dataPatch) {
  const inst = Object.assign({}, cfg);
  inst.data = Object.assign(JSON.parse(JSON.stringify(cfg.data)), dataPatch || {});
  inst.setData = function (patch, cb) {
    Object.keys(patch).forEach(function (k) {
      if (k.indexOf('.') > -1) {
        const parts = k.split('.');
        let cur = inst.data;
        for (let i = 0; i < parts.length - 1; i += 1) cur = cur[parts[i]] = cur[parts[i]] || {};
        cur[parts[parts.length - 1]] = patch[k];
      } else {
        inst.data[k] = patch[k];
      }
    });
    if (cb) cb();
  };
  inst.getTabBar = function () { return { setData: function () {} }; };
  return inst;
}

const tick = function (n) { return new Promise(function (r) { setTimeout(r, n || 20); }); };

(async function run() {
  /* ============================================================
   * ① 首页：跳故事页的三个出口都必须带 storyVideoId
   * ============================================================ */
  console.log('① 首页 → 故事页：URL 必须带 storyVideoId');

  const homeCfg = loadPage(HOME_JS);
  const CUR = { farmerId: 7, storyVideoId: 12, goodsId: 3, goodsCount: 2, name: '李大姐' };

  ok('首页新增统一出口 storyUrlOf', typeof homeCfg.storyUrlOf === 'function');

  const url = homeCfg.storyUrlOf(CUR);
  ok('storyUrlOf 拼出 farmerId + storyVideoId',
    url === '/pages/farmer-story/index?farmerId=7&storyVideoId=12', '实际 ' + url);

  const urlNoVideo = homeCfg.storyUrlOf({ farmerId: 7 });
  ok('曝光卡（无 storyVideoId）只拼 farmerId，不多带空参数',
    urlNoVideo === '/pages/farmer-story/index?farmerId=7', '实际 ' + urlNoVideo);

  // 出口一：故事体「看故事」
  const h1 = mount(homeCfg, { current: CUR });
  nav.length = 0;
  h1.onOpenStory();
  ok('onOpenStory 跳转带 storyVideoId',
    nav.length === 1 && nav[0].indexOf('storyVideoId=12') > -1, '实际 ' + nav[0]);

  // 出口二：「我来帮」（多件商品时进故事页）
  const h2 = mount(homeCfg, { current: CUR });
  nav.length = 0;
  h2.onFarmerGoodsTap();
  ok('onFarmerGoodsTap（我来帮）跳转带 storyVideoId',
    nav.length === 1 && nav[0].indexOf('storyVideoId=12') > -1, '实际 ' + nav[0]);

  // 单件商品时「我来帮」走商品详情，不带 farmer-story —— 保持原行为
  const h3 = mount(homeCfg, { current: { farmerId: 7, storyVideoId: 12, goodsId: 3, goodsCount: 1 } });
  nav.length = 0;
  h3.onFarmerGoodsTap();
  ok('单件商品时「我来帮」仍进商品详情（未被本次改动影响）',
    nav.length === 1 && nav[0].indexOf('goods-detail') > -1, '实际 ' + nav[0]);

  // 出口三：分享卡片
  const h4 = mount(homeCfg, { current: CUR });
  const share = h4.onShareAppMessage();
  ok('分享路径带上当前这一集的 storyVideoId',
    share.path === '/pages/farmer-story/index?farmerId=7&storyVideoId=12', '实际 ' + share.path);

  /* ============================================================
   * ② 故事页：把参数读出来并传给接口
   * ============================================================ */
  console.log('');
  console.log('② 故事页 onLoad：读出 storyVideoId 并透传给接口');

  const storyCfg = loadPage(STORY_JS);

  lastFarmerDetailParams = null;
  const s1 = mount(storyCfg);
  s1.onLoad({ farmerId: '7', storyVideoId: '12' });
  await tick(40);
  ok('storyVideoId 存进 data（分享时还要用）', String(s1.data.storyVideoId) === '12',
    '实际 ' + s1.data.storyVideoId);
  ok('调农户详情时带上 storyVideoId',
    !!lastFarmerDetailParams && String(lastFarmerDetailParams.storyVideoId) === '12',
    '实际 ' + JSON.stringify(lastFarmerDetailParams));

  // 无参数入口（扫码 / 农户列表 / 商品页店铺入口）→ 不传，服务端回退最新
  lastFarmerDetailParams = null;
  const s2 = mount(storyCfg);
  s2.onLoad({ farmerId: '7' });
  await tick(40);
  ok('无入口参数时不传 storyVideoId（服务端回退最新一条）',
    !!lastFarmerDetailParams && lastFarmerDetailParams.storyVideoId === undefined,
    '实际 ' + JSON.stringify(lastFarmerDetailParams));

  // 分享要保住当前这一集
  const s3 = mount(storyCfg, { farmerId: '7', storyVideoId: '12', heroImage: '/a.jpg' });
  const share2 = s3.onShareAppMessage();
  ok('故事页分享保住当前这一集',
    share2.path === '/pages/farmer-story/index?farmerId=7&storyVideoId=12', '实际 ' + share2.path);

  const s4 = mount(storyCfg, { farmerId: '7', storyVideoId: '', heroImage: '/a.jpg' });
  const share3 = s4.onShareAppMessage();
  ok('无入口参数时分享不拼空参数',
    share3.path === '/pages/farmer-story/index?farmerId=7', '实际 ' + share3.path);

  console.log('');
  if (failures.length) {
    console.log('[FAIL] ' + failures.length + ' 项未通过（共 ' + total + ' 项）：');
    failures.forEach(function (f) { console.log('   · ' + f); });
    process.exitCode = 1;
  } else {
    console.log('[PASS] 全部通过（' + total + ' 项）');
  }
})();

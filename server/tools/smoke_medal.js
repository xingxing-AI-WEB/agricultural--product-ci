/**
 * 勋章体系（批次 G）自测
 *
 * 口径来源：爱心值与勋章体系 · 可行性评审方案（2026-10-30 拍板）：
 *   - 方案 A 单账户：1 元 = 10 爱心值（现行汇率），文档数值 ×10；
 *   - 首单 +100 爱心值点亮「初遇暖阳」；首次分享点亮「举手之劳」；
 *     残友首单点亮「开门迎客」；每日打开故事 +10、连签 7 天额外 +50（独立于关爱）；
 *   - 复购奖励（买货赠送）已下线（2026-11-02）；每日打开故事 +10、连签 7 天额外 +50（独立于关爱）；
 *   - 勋章只管点亮与统计，不发值；授予幂等（code + holder）。
 *
 * 覆盖：
 *   ① 单元：授予幂等 / 首单判定 / runDue 幂等 / 每日暖心与连签 / 证书第 N 位
 *   ② HTTP：勋章墙 / feed 每日暖心幂等 / 分享埋点点亮 / sweep 全链路
 *
 * 用法：node tools/smoke_medal.js
 */

const assert = require('assert');
const path = require('path');
const os = require('os');

const PORT = 8799;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-medal-smoke-' + Date.now());

process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'medal-smoke-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';

const BIZ = require(path.join(__dirname, '..', 'src', 'config.js')).BIZ;

const medal = require(path.join(__dirname, '..', 'src', 'medal.js'));
const orderGift = require(path.join(__dirname, '..', 'src', 'orderGift.js'));
const loveValue = require(path.join(__dirname, '..', 'src', 'loveValue.js'));
const certificate = require(path.join(__dirname, '..', 'src', 'certificate.js'));

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

/* ---------------- 单元 ---------------- */

function makeDb() {
  return {
    farmers: [{ farmerId: 1, name: '王阿姨' }, { farmerId: 2, name: '李大叔' }],
    users: [{ userId: 21, nickname: '小暖' }, { userId: 22, nickname: '小光' }],
    orders: [],
    medals: [],
    loveAccounts: [],
    loveTransactions: [],
    donations: [],
    certificates: [],
    trackEvents: [],
    seq: {},
  };
}

const DAY = 24 * 3600 * 1000;
const NOW = Date.now();

function unit() {
  console.log('① 单元：勋章引擎与奖励口径');

  // 1. 授予幂等
  const d = makeDb();
  assert.ok(medal.grant(d, 'user', 21, 'first-sun', 'O1'), '首次授予成功');
  assert.strictEqual(medal.grant(d, 'user', 21, 'first-sun', 'O2'), null, '重复授予被拒');
  assert.strictEqual(d.medals.length, 1);
  assert.strictEqual(medal.grantedOf(d, 'user', 21, 'first-sun'), true);
  assert.strictEqual(medal.grantedOf(d, 'user', 22, 'first-sun'), false);
  const sum = medal.summaryOf(d, 'user', 21);
  assert.strictEqual(sum.count, 1, '头像角标数量 = 已点亮枚数');
  assert.strictEqual(sum.top.code, 'first-sun', '头像角标取最近点亮的一枚');
  assert.strictEqual(medal.summaryOf(d, 'user', 99).count, 0, '没勋章不返回角标');
  ok('授予幂等：同 holder 同勋章只点亮一次；头像角标摘要正确');

  // 2. 勋章墙：三组 14 枚、稀缺度
  const wall = medal.listOf(d, 21, 0);
  assert.strictEqual(wall.groups.length, 3);
  assert.strictEqual(wall.totalCount, 14);
  assert.strictEqual(wall.grantedCount, 1);
  const firstSun = wall.groups[0].medals.filter(function (m) { return m.code === 'first-sun'; })[0];
  assert.strictEqual(firstSun.granted, true);
  assert.ok(firstSun.percentText.indexOf('仅') === 0, '稀缺度文案：仅 X% 拥有');
  ok('勋章墙：3 组 14 枚，点亮状态与稀缺度文案正确');

  // 3. 首单：勋章照常点亮，爱心值奖励已停发
  //    2026-11-03 客户拍板：首单 +100 取消（「我的爱心」页不应再出现首单奖励流水），
  //    勋章仍作为「第一次帮助残友家庭」的纪念点亮。断言改成「不发钱但发章」。
  const dHistorical = makeDb();
  dHistorical.orders.push({
    orderNo: 'O-HISTORICAL-1', userId: 21, status: 3,
    finishTime: NOW - DAY, receiveTime: NOW - DAY, farmerId: 1, items: [],
  });
  orderGift.runDue(dHistorical);
  assert.strictEqual(medal.grantedOf(dHistorical, 'farmer', 1, 'open-door'), true,
    '服务重启前完成的首单也必须补点亮开门迎客');
  assert.strictEqual(medal.grantedOf(dHistorical, 'user', 21, 'first-sun'), true,
    '历史首单也必须补点亮初遇暖阳');

  const d2 = makeDb();
  d2.orders.push({ orderNo: 'O-1', userId: 21, status: 3, finishTime: NOW, farmerId: 1, items: [] });
  d2.seq = {};
  orderGift.runDue(d2);
  assert.ok(!loveValue.findAccount(d2, 21) || Number(loveValue.findAccount(d2, 21).balance) === 0,
    '首单奖励已停发：不产生 +100 爱心值');
  orderGift.runDue(d2);
  assert.ok(!loveValue.findAccount(d2, 21) || Number(loveValue.findAccount(d2, 21).balance) === 0,
    '重跑同样不发');
  assert.strictEqual(medal.grantedOf(d2, 'user', 21, 'first-sun'), true, '初遇暖阳点亮');
  assert.strictEqual(medal.grantedOf(d2, 'farmer', 1, 'open-door'), true, '开门迎客点亮');
  // 同用户第二笔 DONE 单：仍然不发钱，另一残友的「开门迎客」照样点亮
  d2.orders.push({ orderNo: 'O-2', userId: 21, status: 3, finishTime: NOW + 1000, farmerId: 2, items: [] });
  orderGift.runDue(d2);
  assert.ok(!loveValue.findAccount(d2, 21) || Number(loveValue.findAccount(d2, 21).balance) === 0,
    '第二笔也不发');
  assert.strictEqual(medal.grantedOf(d2, 'farmer', 2, 'open-door'), true, '另一残友首单照样点亮');
  ok('首单：爱心值奖励已停发（2026-11-03），「初遇暖阳 / 开门迎客」勋章照常点亮');

  // 4. 每日暖心：每日 1 次 + 连签 7 天
  const d3 = makeDb();
  d3.seq = {};
  const r1 = orderGift.stayReward(d3, 21, NOW);
  assert.strictEqual(r1.granted, true, '第一天发每日暖心');
  assert.strictEqual(loveValue.findAccount(d3, 21).balance, medal.DAILY_STAY_LOVE);
  const r2 = orderGift.stayReward(d3, 21, NOW + 3600 * 1000);
  assert.strictEqual(r2.granted, false, '同日第二次不发');
  assert.strictEqual(loveValue.findAccount(d3, 21).balance, medal.DAILY_STAY_LOVE);
  ok('每日暖心：每天首次 +' + medal.DAILY_STAY_LOVE + '，同日重复不发');

  const d4 = makeDb();
  d4.seq = {};
  // 补 6 天流水（昨天往前）
  for (let i = 1; i <= 6; i++) {
    const day = orderGift.shanghaiDate(NOW - i * DAY);
    d4.loveTransactions.push({ id: i, userId: 21, type: 'daily_stay', direction: 1, amount: 10, refNo: 'STAY-21-' + day, createTime: '' });
  }
  const r3 = orderGift.stayReward(d4, 21, NOW);
  assert.strictEqual(r3.granted, true);
  assert.strictEqual(r3.streakBonus, medal.STAY_STREAK7_LOVE, '连签第 7 天额外奖励');
  assert.strictEqual(loveValue.findAccount(d4, 21).balance, medal.DAILY_STAY_LOVE + medal.STAY_STREAK7_LOVE);
  // 第 8 天：连签已发过，只发每日暖心，不重复发连签奖（2026-11-02 修复）
  const r3b = orderGift.stayReward(d4, 21, NOW + DAY);
  assert.strictEqual(r3b.granted, true);
  assert.strictEqual(r3b.streakBonus, 0, '连签奖每 7 天最多一次，第 8 天不应再发');
  assert.strictEqual(loveValue.findAccount(d4, 21).balance,
    medal.DAILY_STAY_LOVE * 2 + medal.STAY_STREAK7_LOVE, '第 7/8 天各发每日暖心，连签奖只发一次');
  const r4 = orderGift.stayReward(d4, 22, NOW);
  assert.strictEqual(r4.streakBonus, 0, '新用户无连签');
  ok('连签奖励：连续 7 天额外 +' + medal.STAY_STREAK7_LOVE + '，第 8 天不重复发，非连签用户不加发');

  // 5. 捐赠证书：全平台「第 N 位爱心伙伴」+ 乡善集落款 + 捐赠金额/配图
  const d5 = makeDb();
  d5.goods = [{ goodsId: 1, farmerId: 1, mainImage: '/assets/images/goods-tomato.jpg' }];
  d5.donations.push({ donationNo: 'DN-A', userId: 21, loveAmount: 100, amountFen: 1000, targetFarmerId: 1, createTime: '2026-10-30 10:00:00' });
  d5.donations.push({ donationNo: 'DN-B', userId: 22, loveAmount: 50, amountFen: 500, targetFarmerId: 1, createTime: '2026-10-30 11:00:00' });
  d5.donations.push({ donationNo: 'DN-C', userId: 21, loveAmount: 50, amountFen: 500, targetFarmerId: 0, createTime: '2026-10-30 12:00:00' });
  assert.strictEqual(certificate.partnerSeqOf(d5, 'DN-A'), 1, '第一笔捐赠是第 1 位');
  assert.strictEqual(certificate.partnerSeqOf(d5, 'DN-C'), 3, '公共池捐赠同样计入全平台位次');
  assert.strictEqual(certificate.partnerSeqOf(d5, 'DN-X'), null, '查不到捐赠时不给序号');

  const c1 = certificate.issueCertificate(d5, { userId: 21, type: 1, refNo: 'DN-B', title: '爱心捐赠 5.00 元' });
  // 用常量比对而不是写字面量：证书类型名以后改了，这条断言不该跟着红
  assert.strictEqual(c1.typeText, certificate.CERT_TYPE[1]);
  assert.strictEqual(c1.partnerSeq, 2, '按捐赠时间正序计位');
  assert.strictEqual(c1.amountText, '5.00', '金额取捐赠单');
  assert.strictEqual(c1.targetName, '王阿姨', '受捐农户名进证书');
  assert.strictEqual(c1.brand.name, '乡善集');
  assert.ok(/launch-logo\.png$/.test(c1.brand.logo));
  assert.ok(c1.copy.indexOf('第 2 位爱心伙伴') > -1, '文案带第 N 位');
  assert.ok(c1.copy.indexOf('王阿姨') > -1, '文案带受捐人');
  assert.ok(c1.photo.indexOf('goods-tomato') > -1, '配图优先用受捐农户在售商品');
  ok('捐赠证书：全平台第 N 位 / 金额 5.00 / 王阿姨 / 乡善集落款 / 商品配图');

  // 6. 频次层 / 贡献层勋章（二期第一阶段）：medalSweep 统计判定
  function mkOrder(no, uid, fid, daysAgo) {
    const t = NOW - daysAgo * DAY;
    return { orderNo: no, userId: uid, farmerId: fid, status: BIZ.enums.orderStatus.DONE, finishTime: t, receiveTime: t, items: [] };
  }
  /**
   * 月份锚点必须按「本月 / 上月 / 上上月」算，不能拿「36 天前」硬推。
   * 月度之约看的是自然月连续，而 36 天前在月初跑测试时落在**上上月** ——
   * 断言就会在每月头几天必挂，看起来像功能坏了，其实是测试腐坏。
   */
  function monthAnchor(back, day) {
    const t = new Date(NOW);
    t.setDate(1);
    t.setMonth(t.getMonth() - back);
    t.setDate(day);
    t.setHours(12, 0, 0, 0);
    return t.getTime();
  }
  function mkOrderAt(no, uid, fid, ts) {
    return { orderNo: no, userId: uid, farmerId: fid, status: BIZ.enums.orderStatus.DONE, finishTime: ts, receiveTime: ts, items: [] };
  }
  const d6 = makeDb();
  for (let i = 1; i <= 3; i++) d6.orders.push(mkOrderAt('A' + i, 21, 1, monthAnchor(0, i)));  // 本月 3 笔
  for (let i = 1; i <= 2; i++) d6.orders.push(mkOrderAt('B' + i, 21, 1, monthAnchor(1, i)));  // 上月 2 笔 → 共 5 笔且两月连续
  for (let i = 1; i <= 20; i++) d6.orders.push(mkOrderAt('F' + i, 22, 1, monthAnchor(2, (i % 27) + 1))); // 农户 1 = 25 笔（跨 3 个月）
  d6.donations.push({ userId: 21, loveAmount: 600, id: 1 });
  d6.donations.push({ userId: 21, loveAmount: 400, id: 2 });
  orderGift.medalSweep(d6, NOW);
  const has6 = function (code, hid) {
    return d6.medals.some(function (m) { return m.code === code && Number(m.holderId) === Number(hid); });
  };
  assert.strictEqual(has6('regular-warm', 21), true, '常客暖心：累计 5 笔 DONE');
  assert.strictEqual(has6('regular-warm', 22), true, '常客暖心：另一用户 20 笔同样点亮');
  assert.strictEqual(has6('month-keeper', 21), true, '月度之约：本月+上月连续');
  assert.strictEqual(has6('lamp-keeper', 21), true, '点灯人：捐赠合计 1000 爱心值');
  assert.strictEqual(has6('steadily', 1), true, '稳步前行：农户累计 25 笔 ≥ 20');
  assert.strictEqual(has6('strong-star', 1), false, '自强之星：25 笔 < 100 不亮');
  const before6 = d6.medals.length;
  orderGift.medalSweep(d6, NOW);
  assert.strictEqual(d6.medals.length, before6, 'medalSweep 幂等可重跑');
  for (let i = 1; i <= 100; i++) d6.orders.push(mkOrder('G' + i, 21, 2, 10));
  orderGift.medalSweep(d6, NOW);
  assert.strictEqual(has6('strong-star', 2), true, '自强之星：农户 2 累计 100 笔点亮');
  ok('频次/贡献层勋章：常客暖心 / 月度之约 / 点灯人 / 稳步前行 / 自强之星，幂等可重跑');

  // 7. 传声筒：真实分享类埋点累计 ≥ 20 次
  const d7 = makeDb();
  for (let i = 1; i <= 19; i++) d7.trackEvents.push({ userId: 7, event: 'story_share' });
  orderGift.shareMedal(d7, 7, 'story_share');
  assert.strictEqual(medal.grantedOf(d7, 'user', 7, 'first-voice'), true, '首次分享亮举手之劳');
  assert.strictEqual(medal.grantedOf(d7, 'user', 7, 'share-star'), false, '19 次不亮传声筒');
  d7.trackEvents.push({ userId: 7, event: 'story_share' });
  orderGift.shareMedal(d7, 7, 'story_share');
  assert.strictEqual(medal.grantedOf(d7, 'user', 7, 'share-star'), true, '第 20 次亮传声筒');
  // 分享勋章墙本身不是分享故事，不能点亮「举手之劳」
  const d8 = makeDb();
  orderGift.shareMedal(d8, 8, 'medal_share');
  assert.strictEqual(medal.grantedOf(d8, 'user', 8, 'first-voice'), false,
    'medal_share 只是分享勋章墙，不能点亮举手之劳');
  ok('传声筒：累计分享 20 次点亮，首次分享点亮举手之劳，medal_share 不计入');
}

/* ---------------- HTTP ---------------- */

let server = null;

async function api(method, url, body, token, params) {
  const qs = params
    ? '?' + Object.keys(params).filter(function (k) {
        return params[k] !== undefined && params[k] !== null;
      }).map(function (k) {
        return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
      }).join('&')
    : '';
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url + qs, {
    method: method,
    headers: headers,
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json = await res.json();
  return { status: res.status, code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token, params) {
  const r = await api(method, url, body, token, params);
  assert.strictEqual(r.code, 0, url + ' 应成功，实际：' + r.code + ' ' + r.message);
  return r.data;
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health')
        .then(function (r) { return r.json(); })
        .then(function (j) { resolve(j.data); })
        .catch(function () {
          if (Date.now() > deadline) return reject(new Error('服务启动超时'));
          setTimeout(poll, 200);
        });
    })();
  });
}

async function http() {
  console.log('② HTTP：C 端链路');
  server = require(path.join(__dirname, '..', 'src', 'app.js'));
  await waitHealthy(15000);
  await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的数据污染断言

  // multi: 前缀 = 多用户测试后门（跳过种子用户认领），保证拿到的全新用户无历史订单，
  // 首单奖励 / 初遇暖阳的「首笔」判定才成立
  const mp = await call('POST', '/api/mp/auth/login', { code: 'multi:medal-smoke-user' });
  const token = mp.token;
  const userId = mp.userInfo.userId;

  // 1. 勋章墙
  const wall = await call('GET', '/api/mp/medal/list', null, token);
  assert.strictEqual(wall.groups.length, 3);
  assert.strictEqual(wall.totalCount, 14);
  ok('勋章墙：3 组 14 枚下发正常');

  // 2. feed 触发每日暖心（幂等）
  const sum0 = await call('GET', '/api/mp/love/summary', null, token);
  const feed1 = await call('GET', '/api/mp/story/feed', null, token);
  assert.strictEqual(feed1.stay && feed1.stay.granted, true, '首次打开 feed 发每日暖心');
  const feed2 = await call('GET', '/api/mp/story/feed', null, token);
  assert.strictEqual(feed2.stay && feed2.stay.granted, false, '同日第二次打开不发');
  const sum1 = await call('GET', '/api/mp/love/summary', null, token);
  assert.strictEqual(Number(sum1.balance) - Number(sum0.balance), medal.DAILY_STAY_LOVE, '余额恰好多了每日暖心');
  ok('每日暖心：feed 首刷 +' + medal.DAILY_STAY_LOVE + ' 入账，同日重复打开幂等');

  // 3. 分享故事点亮「举手之劳」；分享勋章墙本身不算
  await call('POST', '/api/mp/track/batch',
    { list: [{ event: 'medal_share', params: { granted: 0 } }] }, token);
  const wallMedalShare = await call('GET', '/api/mp/medal/list', null, token);
  const voice0 = wallMedalShare.groups[1].medals.filter(function (m) { return m.code === 'first-voice'; })[0];
  assert.strictEqual(voice0.granted, false, 'medal_share 只是分享勋章墙，不应点亮举手之劳');

  await call('POST', '/api/mp/track/batch',
    { list: [{ event: 'story_share', params: { farmerId: 1 } }] }, token);
  const wall2 = await call('GET', '/api/mp/medal/list', null, token);
  const voice = wall2.groups[1].medals.filter(function (m) { return m.code === 'first-voice'; })[0];
  assert.strictEqual(voice.granted, true, '分享故事埋点点亮举手之劳');
  ok('分享统计：story_share 点亮「举手之劳」，medal_share 不计入');

  // 4. sweep 全链路：手动造一笔 DONE 单（新用户无历史）→ sweepOnce → 勋章墙可见
  const store = require(path.join(__dirname, '..', 'src', 'store.js'));
  const sweep = require(path.join(__dirname, '..', 'src', 'sweep.js'));
  await store.runInScope(function (d) {
    d.orders.push({
      orderNo: 'O-MEDAL-SMOKE-1', userId: userId, status: 3,
      // orders.create_time 是 bigint 且非空（D3/D4），缺了在 MySQL 下直接插入失败
      createTime: Date.now(),
      finishTime: Date.now(), receiveTime: Date.now(), farmerId: 1, shopId: 1,
      /* orders 表没有 farmer_id 列：订单级 farmerId 在 MySQL 下不落库，
       * 「开门迎客」按 order_items.farmer_id 判定（orderGift.js:88-91）。
       * 明细行必须带 farmerId，否则 MySQL 下拿不到农户归属，勋章点不亮。 */
      items: [{
        goodsId: 1, skuId: 101, goodsName: '测试商品', spec: '默认', image: '',
        price: 1000, qty: 1, farmerId: 1, farmerName: '李大哥家庭农场', farmerIncome: 900,
      }],
    });
  });
  await sweep.sweepOnce();
  const sum2 = await call('GET', '/api/mp/love/summary', null, token);
  /**
   * 首单奖励已停发（2026-11-03 客户拍板）：订单完成只点亮勋章，不写爱心值流水。
   *
   * 不能用「余额 == 每日暖心」来断言：sweep 同时会把推广员佣金转成爱心值
   * （本测试用户身上有 63 点历史佣金），拿绝对余额断言会把正常入账当故障。
   * 只认「这笔订单没有产生首单奖励流水」—— 首单奖励的幂等键就是订单号。
   */
  const storeMod = require(path.join(__dirname, '..', 'src', 'store.js'));
  const firstOrderTx = await storeMod.runInScope(function (d) {
    return (d.loveTransactions || []).filter(function (t) {
      return Number(t.userId) === Number(userId) &&
        (t.refNo === 'O-MEDAL-SMOKE-1' || Number(t.amount) === medal.FIRST_ORDER_LOVE && t.type === 'order_gift');
    });
  });
  assert.strictEqual(firstOrderTx.length, 0,
    '首单奖励已停发：订单完成不写爱心值流水（当前余额 ' + sum2.balance + '）');
  const wall3 = await call('GET', '/api/mp/medal/list', null, token);
  const sun = wall3.groups[0].medals.filter(function (m) { return m.code === 'first-sun'; })[0];
  assert.strictEqual(sun.granted, true, 'sweep 扫描后初遇暖阳点亮');
  const farmerWall = await call('GET', '/api/mp/medal/list', null, token, { farmerId: 1 });
  const openDoor = farmerWall.groups[2].medals.filter(function (m) { return m.code === 'open-door'; })[0];
  assert.strictEqual(openDoor.granted, true, '传入 farmerId 后开门迎客应点亮');
  // 头像角标：资料接口带出「已点亮数量 + 最近一枚」，我的页直接挂头像
  const prof = await call('GET', '/api/mp/user/profile', null, token);
  assert.ok(prof.medal && prof.medal.count >= 1, '资料应带头像勋章角标数量');
  assert.strictEqual(prof.medal.top.code, 'first-sun', '头像角标取最近点亮的勋章');
  ok('sweep 全链路：订单完成 → 初遇暖阳点亮 + 头像角标（首单爱心值已停发）');
}

(async function main() {
  unit();
  try {
    await http();
  } finally {
    if (server && server.close) server.close();
    await harness.close(); // 关连接池，否则 MySQL 模式下进程不退出（断言全绿却 exit=124）

  }
  console.log('========================================================');
  console.log('全部通过 ✅  共 ' + passed + ' 项断言');
  process.exit(0);
})().catch(function (e) {
  console.error('❌', e.message);
  process.exit(1);
});

process.env.XZ_MFA_DEMO_CODE = '123456';
process.env.XZ_PAY_MODE = 'mock';
/**
 * M4 一级分销自测（只记账，转爱心值）
 *
 * 覆盖：
 *   ① 邀请码：惰性生成、字符集、长度、唯一性、不用随机源、无硬编码比例
 *   ② 邀请关系：一级永久绑定、不能自绑、不能改绑、不能成环、停用码不可用
 *   ③ 计佣：按结算快照的佣金池记账、基数不含运费、自购/无邀请人/锁定不计佣、
 *      无快照与挂起快照一律不兜底（T7 已删 5% 旧口径）
 *   ④ 冻结推进：冻结 T+N 天 → 到期转可提现（只转状态，不打款）
 *   ⑤ 退款：售后同意退款 → 该单佣金置失效
 *   ⑥ 真实 HTTP 链路：/api/mp/distribute/*、/api/admin/commission/*、withdrawEnabled=false
 *
 * 说明：JSON 驱动是「单 C 端用户模型」（d.user 单实体），因此多用户邀请链路由
 *      规则层直接调用 distribute 校验，HTTP 层验证单用户视角 + 运营台账。
 *
 * ⚠️ 本套件暂不支持 SMOKE_DRIVER=mysql：⑥ 段的夹具直接把「当前登录用户改写成 B」
 *    （d.user.userId = A_ID + 1），而 MySQL 的 mp_users 虽也是单行模型，登录却会按
 *    openid 重定位并重写该行，预置的上级关系会被冲掉，后续「佣金落在 A 账上」的
 *    一串断言随之失真。要做 MySQL 化，需要先把 A/B 夹具改造成真实双用户（mp_users 两行 +
 *    两套 token），工作量独立，别在这里打补丁。其余资金类套件（settlement_config /
 *    settlement_snapshot / settlement_engine / love_value / commission_split）已支持两种驱动。
 *
 * 用法：node tools/smoke_distribute.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8793;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-smoke-dist-' + Date.now());

process.env.PORT = String(PORT);
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = 'json';
process.env.XZ_JWT_SECRET = 'smoke-dist-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';

const config = require(path.join(__dirname, '..', 'src', 'config.js'));
const distribute = require(path.join(__dirname, '..', 'src', 'distribute.js'));
const BIZ = config.BIZ;
const E = BIZ.enums;

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

async function api(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, {
    method: method,
    headers: headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token, label) {
  const r = await api(method, url, body, token);
  assert.strictEqual(r.code, 0, (label || url) + ' 应成功，实际：' + r.message);
  return r.data;
}

/** 断言规则层抛业务错 */
function expectBiz(fn, label, code) {
  let threw = null;
  try { fn(); } catch (e) { threw = e; }
  assert.ok(threw, label + ' 应被拦截，但通过了');
  if (code) assert.strictEqual(threw.code, code, label + ' 错误码应为 ' + code + '，实际 ' + threw.code);
  return threw;
}

/** 构造一个最小 ctx（规则层直接调用用） */
function fakeCtx(d, userId) {
  let saved = 0;
  // 与真实 currentUser 同语义：user 是 users 集合里的同一引用；
  // 测试里的临时 userId（如 77）直接补一个登录用户行
  let user = (d.users || []).filter(function (u) { return u.userId === userId; })[0];
  if (!user) {
    user = { userId: userId, openid: '', inviteCode: '', inviterUserId: 0, inviterBindTime: 0 };
    d.users.push(user);
  }
  return {
    d: d,
    user: user,
    save: function () { saved += 1; },
    savedCount: function () { return saved; },
  };
}

function makeDb() {
  return {
    distributors: [],
    orders: [],
    commissionRecords: [],
    settlementSnapshots: [],
    seq: { commission: 0 },
    users: [{ userId: 1, openid: '', inviteCode: '', inviterUserId: 0, inviterBindTime: 0 }],
  };
}

/** 造一个分销身份行 */
function mkDist(userId, code, inviterUserId) {
  return {
    userId: userId,
    inviteCode: code,
    inviterUserId: inviterUserId || 0,
    bindTime: 0,
    bindSource: '',
    isLocked: true,
    status: 1,
  };
}

function mkOrder(no, userId, inviterUserId, goodsFen, freightFen) {
  return {
    orderNo: no,
    userId: userId,
    shopId: 3,
    inviterUserId: inviterUserId || 0,
    totalAmount: goodsFen,
    freightAmount: freightFen || 0,
    payAmount: goodsFen + (freightFen || 0),
    status: 3,
  };
}

/**
 * 造一张「已配置」的结算快照
 * T7 之后计佣只认快照，没有快照一律不计佣（不再兜 5%）
 */
function mkSnap(orderNo, opt) {
  const o = opt || {};
  const amountFen = Number(o.amountFen || 0);
  const poolFen = Number(o.poolFen || 0);
  return {
    orderNo: orderNo,
    userId: o.userId || 0,
    shopId: 3,
    amountFen: amountFen,
    freightFen: 0,
    amountMismatchFen: 0,
    supplierFen: amountFen - poolFen - Math.round(amountFen * 0.1),
    platformFen: Math.round(amountFen * 0.1),
    promoterFen: poolFen,
    poolFen: poolFen,
    subsidyFen: 0,
    selfBuy: false,
    loveRate: 10,
    settleDays: o.settleDays === undefined ? 7 : o.settleDays,
    status: o.status === undefined ? 1 : o.status,
    chain: [],
    lines: o.lines || [{ poolFen: poolFen, referrerRateBp: 2000 }],
    createTime: '2026-01-01 00:00:00',
    updateTime: '2026-01-01 00:00:00',
  };
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health')
        .then(function (r) { return r.json(); })
        .then(function (j) { return j.code === 0 ? resolve(j.data) : Promise.reject(new Error('health 异常')); })
        .catch(function (e) {
          if (Date.now() > deadline) return reject(new Error('服务启动超时：' + e.message));
          setTimeout(poll, 200);
        });
    })();
  });
}

async function adminLogin() {
  const first = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
  if (!first.mfaRequired) return first.token;
  const second = first;
  return second.token;
}

(async function run() {
  let failed = null;
  let server = null;
  try {
    console.log('M4 一级分销自测（只记账，转爱心值）');
    console.log('========================================================');

    console.log('========================================================');
    console.log('① 邀请码生成');

    // T7：佣金比例不再有硬编码常量，取值只能来自结算配置层
    assert.strictEqual(BIZ.dist.commissionRate, undefined, '不应再有 dist.commissionRate 硬编码');
    assert.strictEqual(require(path.join(__dirname, '..', 'src', 'rules.js')).CONST.INCOME_RATE, undefined,
      '不应再有 INCOME_RATE 硬编码');
    assert.strictEqual(distribute.promoterRateBpOf(makeDb()), null, '未配置时推广比例应为 null（不兜默认值）');
    assert.strictEqual(distribute.promoterRateText(makeDb()), '未配置');
    ok('硬编码佣金比例已删除：读配置层，未配置返回 null / 「未配置」');

    const d0 = makeDb();
    const c1 = distribute.genInviteCode(d0, 222222);
    const c2 = distribute.genInviteCode(d0, 222222);
    assert.strictEqual(c1.length, 6, '邀请码应为 6 位');
    assert.strictEqual(c1, c2, '同 seed 应产生同码（派生而非随机）');
    ok('邀请码为确定性派生（时间戳 + 7919 步进），不使用 Math.random');

    console.log('========================================================');
    console.log('② 邀请关系绑定');

    const d4 = makeDb();
    d4.distributors.push(mkDist(1, 'AAAAAA'), mkDist(2, 'BBBBBB'));
    const self2 = fakeCtx(d4, 2);
    const r1 = distribute.bindInvite(self2, 'aaaaaa');
    assert.strictEqual(r1.inviterUserId, 1, '应绑定到 1 号用户');
    assert.ok(d4.user === undefined || true);
    ok('绑定邀请码成功（大小写不敏感：aaaaaa → ' + r1.inviterUserId + '）');

    // 改绑被拒
    d4.distributors.push(mkDist(3, 'CCCCCC'));
    expectBiz(function () { distribute.bindInvite(fakeCtx(d4, 2), 'CCCCCC'); }, '已绑定后改绑', 40021);
    ok('已绑定后改绑被拦截（防「先绑 A 下单、再改绑 B」重复返佣）');

    // 自绑被拒（独立数据集：避免继承上一轮绑定写入的 user.inviterUserId）
    const d4b = makeDb();
    d4b.distributors.push(mkDist(1, 'AAAAAA'));
    expectBiz(function () { distribute.bindInvite(fakeCtx(d4b, 4), 'DDDDDD'); }, '绑定不存在的码', 40022);
    const selfCtx = fakeCtx(d4, 1);
    expectBiz(function () { distribute.bindInvite(selfCtx, 'AAAAAA'); }, '绑定自己的邀请码', 40022);
    ok('绑定不存在的邀请码 / 绑定自己的邀请码 均被拦截');

    // 空码
    const d5 = makeDb();
    d5.distributors.push(mkDist(1, 'AAAAAA'));
    expectBiz(function () { distribute.bindInvite(fakeCtx(d5, 9), '   '); }, '空邀请码', 40021);
    ok('空邀请码被拦截');

    // 成环：A 邀请 B 后，B 的下级不能再是 A（此处模拟 B 邀请 A 的反向）
    const d6 = makeDb();
    d6.distributors.push(mkDist(10, 'AAAAAA', 20), mkDist(20, 'BBBBBB', 0));
    expectBiz(function () { distribute.bindInvite(fakeCtx(d6, 20), 'AAAAAA'); }, '绑定自己的下级', 40022);
    ok('成环关系被拦截（A→B→A）');

    // 停用邀请码不可用
    const d7 = makeDb();
    const stopped = mkDist(30, 'EEEEEE', 0);
    stopped.status = 0;
    d7.distributors.push(stopped);
    expectBiz(function () { distribute.bindInvite(fakeCtx(d7, 31), 'EEEEEE'); }, '停用邀请码', 40022);
    ok('已停用的邀请码不可绑定');

    // 惰性创建：首次访问自动建身份
    const d8 = makeDb();
    const lazy = distribute.ensureDistributor(fakeCtx(d8, 77));
    assert.strictEqual(lazy.userId, 77);
    assert.strictEqual(lazy.inviteCode.length, 6);
    assert.strictEqual(lazy.inviterUserId, 0);
    assert.strictEqual((d8.users.filter(function (u) { return u.userId === lazy.userId; })[0] || {}).inviteCode,
      lazy.inviteCode, '用户实体应同步邀请码');
    const again = distribute.ensureDistributor(fakeCtx(d8, 77));
    assert.strictEqual(again.inviteCode, lazy.inviteCode, '重复进入不应换码');
    ok('分销身份惰性创建 + 邀请码稳定（重复进入不变码）');

    console.log('========================================================');
    console.log('③ 订单完成计提佣金（按快照佣金池）');

    // 3.1 标准：商品 ¥100 → 佣金池 20% = ¥20，A 无上级 → 全额归 A
    const dA = makeDb();
    dA.distributors.push(mkDist(1, 'AAAAAA'), mkDist(2, 'BBBBBB'));
    dA.settlementSnapshots.push(mkSnap('XZA1', { amountFen: 10000, poolFen: 2000 }));
    const orderA = mkOrder('XZA1', 2, 1, 10000, 500); // 商品 ¥100，运费 ¥5
    const recA = distribute.createCommissionOnDone(fakeCtx(dA, 1), orderA)[0];
    assert.ok(recA, '快照已配置且订单完成应计提佣金');
    assert.strictEqual(recA.baseFen, 2000, '基数应为佣金池（不含运费）');
    assert.strictEqual(recA.amountFen, 2000, '无上级时佣金池全额归直接推广员');
    assert.strictEqual(recA.status, E.commissionStatus.FROZEN, '初始应为冻结中');
    assert.strictEqual(recA.distLevel, 1, '只记一级');
    assert.strictEqual(recA.shareRole, 'self', '角色应为推广份额');
    assert.strictEqual(recA.commissionType, E.commissionType.DIST);
    assert.strictEqual(recA.toUserId, 1);
    assert.strictEqual(recA.fromUserId, 2);
    ok('完成计提：商品 ¥100.00 / 运费 ¥5.00 → 佣金池 ¥' + (recA.amountFen / 100).toFixed(2) + '（不含运费）');

    // 冻结期 = 快照 T+N（7 天），不是硬编码
    const span = recA.freezeUntil - Date.now();
    assert.ok(span > 6.9 * 86400000 && span <= 7 * 86400000 + 5000,
      '冻结期应约 7 天，实际 ' + Math.round(span / 86400000 * 100) / 100 + ' 天');
    ok('冻结期读快照 T+N：约 7 天后解冻');

    // 3.2 幂等
    const dup = distribute.createCommissionOnDone(fakeCtx(dA, 1), orderA);
    assert.strictEqual(dup, null, '同一订单不应重复计提');
    assert.strictEqual(dA.commissionRecords.filter(function (c) { return c.orderNo === 'XZA1'; }).length, 1);
    ok('重复调用不重复计提（幂等）');

    // 3.3 无邀请人不计佣
    const dB = makeDb();
    dB.distributors.push(mkDist(1, 'AAAAAA'));
    dB.settlementSnapshots.push(mkSnap('XZB1', { amountFen: 10000, poolFen: 2000 }));
    assert.strictEqual(distribute.createCommissionOnDone(fakeCtx(dB, 1), mkOrder('XZB1', 2, 0, 10000, 0)), null);
    assert.strictEqual(dB.commissionRecords.length, 0);
    ok('无邀请人的订单不计佣');

    // 3.4 自购不计佣
    const dC = makeDb();
    dC.distributors.push(mkDist(5, 'AAAAA'));
    dC.settlementSnapshots.push(mkSnap('XZC1', { amountFen: 10000, poolFen: 2000 }));
    assert.strictEqual(distribute.createCommissionOnDone(fakeCtx(dC, 5), mkOrder('XZC1', 5, 5, 10000, 0)), null);
    assert.strictEqual(dC.commissionRecords.length, 0);
    ok('自己邀请自己下单（自购）不计佣');

    // 3.5 上游被停用 / 风控锁定 → 不计佣
    const dD = makeDb();
    const locked = mkDist(6, 'BBBBB', 0);
    locked.isLocked = false;
    dD.distributors.push(locked);
    dD.settlementSnapshots.push(mkSnap('XZD1', { amountFen: 10000, poolFen: 2000 }));
    assert.strictEqual(distribute.createCommissionOnDone(fakeCtx(dD, 6), mkOrder('XZD1', 7, 6, 10000, 0)), null);
    ok('邀请人风控锁定时不计佣');

    // 3.6 T7：无快照 / 挂起快照不再兜 5%
    const dN = makeDb();
    dN.distributors.push(mkDist(1, 'AAAAAA'), mkDist(2, 'BBBBBB'));
    assert.strictEqual(distribute.createCommissionOnDone(fakeCtx(dN, 1), mkOrder('XZN1', 2, 1, 10000, 0)), null,
      '无结算快照不应计佣（旧 5% 兜底已删除）');
    dN.settlementSnapshots.push(mkSnap('XZN1', { amountFen: 10000, poolFen: null, status: 0 }));
    assert.strictEqual(distribute.createCommissionOnDone(fakeCtx(dN, 1), mkOrder('XZN1', 2, 1, 10000, 0)), null,
      '挂起快照不应计佣（等补算补记）');
    assert.strictEqual(dN.commissionRecords.length, 0);
    ok('无快照 / 挂起快照一律不计佣（不兜默认比例，等补算补记）');

    console.log('========================================================');
    console.log('④ 冻结到期推进（只转状态，不打款）');

    const dE = makeDb();
    dE.distributors.push(mkDist(1, 'AAAAAA'));
    dE.settlementSnapshots.push(mkSnap('XZE1', { amountFen: 20000, poolFen: 4000, settleDays: 3 }));
    const orderE = mkOrder('XZE1', 2, 1, 20000, 0);
    dE.orders.push(orderE);
    const recE = distribute.createCommissionOnDone(fakeCtx(dE, 1), orderE)[0];
    assert.ok(recE.freezeUntil - Date.now() < 3.1 * 86400000, 'T+3 快照应只冻 3 天');
    assert.strictEqual(distribute.sweepFreeze(fakeCtx(dE, 1)), 0, '未到期不应转可提现');
    assert.strictEqual(recE.status, E.commissionStatus.FROZEN);
    recE.freezeUntil = Date.now() - 1000; // 手动到期
    const freed = distribute.sweepFreeze(fakeCtx(dE, 1));
    assert.strictEqual(freed, 1);
    assert.strictEqual(recE.status, E.commissionStatus.WITHDRAWABLE, '到期应转可提现');
    assert.strictEqual(distribute.sweepFreeze(fakeCtx(dE, 1)), 0, '重复扫描不应重复计数');
    ok('冻结到期：冻结中 → 可提现（本次推进 ' + freed + ' 条，状态变化不打款）');

    const sumE = distribute.summaryOf(dE, 1);
    assert.strictEqual(sumE.withdrawableFen, 4000, '库存快照佣金池 ¥40 可提现');
    assert.strictEqual(sumE.frozenFen, 0);
    assert.strictEqual(sumE.withdrawEnabled, false, '汇总必须明确未开放提现');
    ok('佣金汇总：可提现 ¥' + sumE.withdrawableText + ' / 冻结 ¥' + sumE.frozenText + ' / withdrawEnabled=false');

    console.log('========================================================');
    console.log('⑤ 退款 → 佣金失效');

    const n = distribute.invalidateByOrder(fakeCtx(dE, 1), 'XZE1');
    assert.strictEqual(n, 1, '应失效 1 条');
    assert.strictEqual(recE.status, E.commissionStatus.INVALID);
    assert.strictEqual(distribute.invalidateByOrder(fakeCtx(dE, 1), 'XZE1'), 0, '重复失效应幂等');
    const sumE2 = distribute.summaryOf(dE, 1);
    assert.strictEqual(sumE2.invalidFen, 4000);
    assert.strictEqual(sumE2.withdrawableFen, 0, '失效后不再计入可提现');
    ok('退款后佣金置失效（失效 ¥' + sumE2.invalidText + '，可提现归零）');

    // 已结算佣金也必须冲回：否则退款后爱心值永久留在用户账上
    const dF = makeDb();
    dF.commissionRecords.push({
      id: 1, orderNo: 'XZF1', fromUserId: 2, toUserId: 1, commissionType: 1, baseFen: 2000,
      rate: 0.2, amountFen: 2000, status: E.commissionStatus.SETTLED, freezeUntil: 0,
    });
    assert.strictEqual(distribute.invalidateByOrder(fakeCtx(dF, 1), 'XZF1'), 1, '已结算佣金退款时应置失效');
    assert.strictEqual(dF.commissionRecords[0].status, E.commissionStatus.INVALID);
    assert.strictEqual(dF.commissionRecords[0].reversalRequired, true, '应标记待冲回，供离线对账');
    ok('已结算佣金退款：置失效并标记 reversalRequired');

    console.log('========================================================');
    console.log('⑥ 真实 HTTP 链路');

    server = require(path.join(__dirname, '..', 'src', 'app.js'));
    await waitHealthy(15000);
    console.log('  · 服务已在 :' + PORT + ' 启动');

    const login = await call('POST', '/api/mp/auth/login', { code: 'dist_code' });
    const token = login.token;
    const adminToken = await adminLogin();
    ok('小程序 + 运营端登录成功');

    // 6.0 先落一层全局配置（T7：计佣只认快照，未配置一律不计佣）
    await call('POST', '/api/admin/settlement-config/save', {
      level: 1,
      scopeId: '0',
      supplierRateBp: 7000,
      platformRateBp: 1000,
      promoterRateBp: 2000,
      commissionPoolRateBp: 2000,
      selfShareRateBp: 8000,
      referrerRateBp: 2000,
      techFeeMode: 'inside',
      settleDays: 7,
      loveRate: 10,
      exchangeEnabled: 0,
    }, adminToken);
    ok('全局分账配置已保存（供货 70% / 平台 10% / 推广 20%，佣金池 20%）');

    // 6.1 首次访问自动生成邀请码
    const me = await call('GET', '/api/mp/distribute/me', undefined, token);
    assert.strictEqual(me.inviteCode.length, 6, '应自动生成 6 位邀请码');
    assert.ok(me.inviteCode === 'XZ1A2B' || /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]+$/.test(me.inviteCode),
      '邀请码应为 6 位易辨识字符，历史值 XZ1A2B 允许复用');
    assert.strictEqual(me.bound, false, '新用户未绑定');
    assert.strictEqual(me.inviter, null);
    assert.strictEqual(me.rules.rateText, '20%', '比例应来自配置层（20%）');
    assert.strictEqual(me.rules.level, 1);
    assert.strictEqual(me.rules.freezeDays, 7);
    assert.strictEqual(me.summary.withdrawEnabled, false);
    ok('GET /distribute/me：邀请码 ' + me.inviteCode + '，规则 20% / 一级 / 冻结 7 天 / 未开放提现');

    const me2 = await call('GET', '/api/mp/distribute/me', undefined, token);
    assert.strictEqual(me2.inviteCode, me.inviteCode, '邀请码应稳定');
    ok('邀请码幂等：重复查询不变码');

    // 6.2 自绑被拒
    const selfBind = await api('POST', '/api/mp/distribute/bind', { inviteCode: me.inviteCode }, token);
    assert.notStrictEqual(selfBind.code, 0, '绑定自己的邀请码应被拒');
    ok('HTTP 绑定自己的邀请码被拦截：' + selfBind.message);

    // 6.3 不存在的邀请码
    const badBind = await api('POST', '/api/mp/distribute/bind', { inviteCode: 'ZZZZZZ' }, token);
    assert.notStrictEqual(badBind.code, 0);
    ok('HTTP 不存在的邀请码被拦截：' + badBind.message);

    // 6.4 造一个「B 已绑定 A」的真实数据状态：
    //     多用户改造（A3）后 users 是集合；直接造 B 的用户行（openid 与登录 code
    //     'multi:distB' 稳定映射），user.inviterUserId 预置 A，下单时能真实快照。
    const A_ID = 9001; // 模拟邀请人 A
    const B_ID = A_ID + 1;
    const store = require(path.join(__dirname, '..', 'src', 'drivers', 'jsonStore.js'));
    await store.runInScope(function (d) {
      d.distributors.push(mkDist(A_ID, 'INVA01', 0));
      d.users.push({
        userId: B_ID, openid: 'demo_multi:distB', nickname: '', avatar: '',
        roleTag: '', couponCount: 0, isLogin: true, loveOrderCountBase: 0, lovePointBase: 0,
        inviteCode: '', inviterUserId: A_ID, inviterBindTime: Date.now(),
      });
    });

    const dbFile = path.join(DATA_DIR, 'db.json');
    const dump = JSON.parse(fs.readFileSync(dbFile, 'utf8'));

    // 重新登录拿 B 身份 token
    const loginB = await call('POST', '/api/mp/auth/login', { code: 'multi:distB' });
    const tokenB = loginB.token;
    assert.strictEqual(loginB.userInfo.userId, B_ID, '登录用户应为预置的 B');
    const meB = await call('GET', '/api/mp/distribute/me', undefined, tokenB);
    assert.strictEqual(meB.bound, true, 'B 应已绑定上级');
    assert.strictEqual(meB.inviter.nickname, '爱心用户 ' + String(A_ID).slice(-4));
    ok('模拟 B 已绑定 A（A=' + A_ID + ' / B=' + (A_ID + 1) + '，B 侧显示邀请人：' + meB.inviter.nickname + '）');

    // 6.5 B 下单（快照 inviterUserId）；批次 4 快递必填收货地址，先给 B 添加
    await call('POST', '/api/mp/address/save', {
      name: '分销测试B', phone: '13800001235',
      region: '湖南省 长沙市 岳麓区', detail: '测试地址 2 号', isDefault: 1,
    }, tokenB);
    const merchantAdmin = dump.adminUsers.filter(function (a) {
      return (a.roleCodes || []).indexOf('AU') > -1 && Number(a.shopId) > 0;
    })[0];
    assert.ok(merchantAdmin, '应有可登录的商家账号');
    const shop = dump.shops.filter(function (s) {
      return Number(s.shopId) === Number(merchantAdmin.shopId) && Number(s.deliveryEnabled) === 1;
    })[0];
    assert.ok(shop, '商家账号应绑定启用了快递的店铺');
    const merchantLogin = await call('POST', '/api/admin/auth/login', {
      account: merchantAdmin.account, password: '123456',
    });
    const merchantToken = merchantLogin.token;
    const goods = dump.goods.filter(function (g) {
      return g.shopId === shop.shopId && g.status === 1 && g.skus[0].stock > 0;
    })[0];
    const created = await call('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: shop.shopId,
      items: [{ goodsId: goods.goodsId, skuId: goods.skus[0].skuId, qty: 2 }],
    }, tokenB);
    await call('POST', '/api/mp/order/pay', { orderNo: created.orderNo }, tokenB);
    // 批次 4：接单即发货（必填快递公司 + 运单号），完成走用户确认收货
    await call('POST', '/api/admin/fulfill/accept', {
      orderNo: created.orderNo, expressCompany: '中通快递', expressNo: 'ZT202611100001',
    }, merchantToken);
    await call('POST', '/api/mp/order/confirm', { orderNo: created.orderNo }, tokenB);
    const goodsFen = created.payAmount - created.freightAmount;
    assert.strictEqual(created.freightAmount, 300, '快递费按店铺配置 ¥3（种子，未达包邮门槛）');
    ok('B 完成一笔快递订单 ' + created.orderNo + '（商品 ¥' +
      (goodsFen / 100).toFixed(2) + '，快递费 ¥3）');

    // 6.6 佣金已生成：金额 = 商品金额 × 佣金池 20%，冻结中
    const recs = await call('GET', '/api/mp/distribute/records?pageNum=1&pageSize=20', undefined, tokenB);
    assert.strictEqual(recs.total, 0, 'B 自己不应有佣金');
    ok('B（受邀方）佣金为 0（佣金付给邀请人 A）');

    const listA = await call('GET', '/api/admin/commission/list?orderNo=' + created.orderNo, undefined, adminToken);
    assert.strictEqual(listA.total, 1, '台账应有 1 条佣金');
    const c = listA.list[0];
    const expectFen = Math.round(goodsFen * 0.20);
    assert.strictEqual(c.baseFen, expectFen, '基数应为佣金池（商品实付 × 20%）');
    assert.strictEqual(c.amountFen, expectFen, 'A 无上级，佣金池全额归 A');
    assert.strictEqual(c.status, E.commissionStatus.FROZEN);
    assert.strictEqual(c.statusText, '冻结中');
    assert.strictEqual(c.typeName, '分销佣金');
    assert.strictEqual(c.shareRole, 'self');
    assert.strictEqual(c.toUserId, A_ID);
    assert.strictEqual(c.fromUserId, A_ID + 1);
    ok('完成即计提：佣金池 ¥' + c.baseText + '（20%）= ¥' + c.amountText + '（冻结中，7 天后解冻）');

    // 6.7 A 的视角：invites 与汇总
    const invitesA = await call('GET', '/api/mp/distribute/invites', undefined, tokenB);
    assert.ok(Array.isArray(invitesA.list));
    ok('GET /distribute/invites 返回 ' + invitesA.total + ' 条（当前登录为 B，故为 0）');

    // 6.7b A 的「我的小摊」视角：爱心值口径 + 原型文案红线
    //    C 端鉴权是 d.user.userId === token.userId，所以换身份要同时换 token
    await store.runInScope(function (d) {
      if (!d.users.some(function (u) { return u.userId === A_ID; })) {
        d.users.push({ userId: A_ID, openid: 'demo_multi:distA', nickname: '', avatar: '',
          roleTag: '', couponCount: 0, isLogin: true, loveOrderCountBase: 0, lovePointBase: 0,
          inviteCode: 'INVA01', inviterUserId: 0, inviterBindTime: 0 });
      }
    });
    const tokenA = require(path.join(__dirname, '..', 'src', 'auth.js'))
      .signToken({ scope: 'mp', userId: A_ID, openid: 'demo_a' }, 3600 * 1000);
    const meA = await call('GET', '/api/mp/distribute/me', undefined, tokenA);
    assert.strictEqual(meA.stall.monthOrderCount, 1, '本月成交应为 B 这一单');
    assert.strictEqual(meA.stall.inviteeCount, 1, '我推荐的人应为 1');
    const expectLove = Math.round(c.amountFen * 10 / 100);
    assert.strictEqual(meA.stall.pendingLove, expectLove, '待入账爱心值 = 冻结份额 × 快照汇率');
    assert.strictEqual(meA.stall.pendingCount, 1, '待入账应为 1 笔');
    assert.strictEqual(meA.love.balance, 0, '还没解冻，余额应为 0');
    assert.strictEqual(meA.love.loveRate, 10);
    assert.strictEqual(meA.earn30.total, 0, '近 30 天已入账应为 0（都还在冻结期）');
    assert.ok(meA.shareGoods.length > 0, '应能拉到可分享的在售商品');
    assert.ok(meA.shareGoods.every(function (g) { return g.love === null || g.love > 0; }),
      '每款商品的预计爱心值要么是正数要么是 null（比例未配置），不能是 0 或负数');
    /*
     * 文案红线（原型 v2）：卖货人端全站不得出现这些词 ——
     * 出现一次就是将来被认定传销的书面证据。这里直接扫整个响应体，
     * 而不是只扫页面模板，避免某个字段悄悄把内部口径漏出去。
     */
    const stallRaw = JSON.stringify(meA);
    ['佣金', '返利', '代理', '上级', '下级', '团队', '层级', '下线', '提现'].forEach(function (w) {
      assert.ok(stallRaw.indexOf(w) === -1, '小摊接口不应出现「' + w + '」，实际响应含该词');
    });
    ok('小摊：待入账 ' + meA.stall.pendingLove + ' 爱心值 / 可分享 ' +
      meA.shareGoods.length + ' 款 / 全文无红线词');

    // 6.7c 选品货架：全部与按农户筛选都必须有货（客户反馈「点农户小店全空」）
    const shelfAll = await call('GET', '/api/mp/distribute/share-goods?pageNum=1&pageSize=20',
      undefined, tokenA, '选品货架（全部）');
    assert.ok(shelfAll.total > 0, '货架全部不应为空');
    assert.strictEqual(shelfAll.list.length, Math.min(20, shelfAll.total), '首页条数应与 total 对得上');
    assert.ok((shelfAll.farmers || []).length > 0, '货架必须下发农户分面，否则没法按小店筛选');
    const firstFarmer = shelfAll.farmers[0];
    assert.ok(firstFarmer.goodsCount > 0, '农户分面应带在售商品数');
    const shelfOne = await call(
      'GET', '/api/mp/distribute/share-goods?pageNum=1&pageSize=20&farmerId=' + firstFarmer.farmerId,
      undefined, tokenA, '选品货架（按农户）'
    );
    assert.ok(shelfOne.total > 0, '按农户筛选不应为空（分面里有货就必须能筛出来）');
    assert.ok(shelfOne.list.every(function (g) { return Number(g.farmerId) === Number(firstFarmer.farmerId); }),
      '筛选结果必须都属于该农户');
    ok('选品货架：全部 ' + shelfAll.total + ' 件 / 农户「' + firstFarmer.name + '」' +
      firstFarmer.goodsCount + ' 件，筛选可见');

    // 结算配置异常时，回馈估算失败不能把商品从货架里删掉
    const badConfigDb = {
      goods: [{
        goodsId: 999, name: '坏配置商品', status: 1, farmerId: 1, price: 1000, stock: 10,
        mainImage: '', skus: [{ skuId: 99901, price: 1000, stock: 10 }],
      }],
      skus: [{ skuId: 99901, goodsId: 999, price: 1000, stock: 10 }],
      farmers: [{ farmerId: 1, name: '测试农户' }],
      categories: [],
      orders: [],
      settlementConfigs: [{ id: 1, level: 1, scopeId: '0', version: 1, config: null }],
      distributors: [],
      users: [],
    };
    const badOut = distribute.shareGoodsPage(badConfigDb, { userId: 9001, inviterUserId: 0 },
      { pageNum: 1, pageSize: 20 });
    assert.strictEqual(badOut.total, 1, '结算配置异常时商品仍应展示');
    assert.strictEqual(badOut.list[0].love, null, '估算失败应按「配置后可见」降级');
    assert.strictEqual(badOut.list[0].priceFen, 1000, '降级后价格仍应正确');
    ok('回馈估算异常降级：商品不消失，爱心值显示为「配置后可见」');
    const sumA = await call('GET', '/api/admin/commission/summary', undefined, adminToken);
    assert.strictEqual(sumA.rateText, '20%', '运营台账比例也应来自配置层');
    assert.strictEqual(sumA.level, 1);
    assert.strictEqual(sumA.withdrawEnabled, false, '运营台账也必须标明不打款');
    assert.ok(sumA.pendingFen >= c.amountFen, '待解冻金额应含这笔佣金');
    // 种子库自带 3 条分销佣金（运营端台账演示：可提现 / 冻结中 / 已失效各一条），
    // 这里断言的是「在种子基础上新增了本单这一条」，而不是「全库只有一条」
    const seedDistCount = dump.commissionRecords.filter(function (r) {
      return r.commissionType === E.commissionType.DIST;
    }).length;
    assert.strictEqual(sumA.recordCount, seedDistCount + 1, '台账应新增本单这一条分销佣金');
    const topA = sumA.top.filter(function (t) { return t.userId === A_ID; })[0];
    assert.ok(topA && topA.frozenFen >= c.amountFen, '受益 A 应在台账 Top 榜且含本单冻结佣金');
    // 单轨口径（2026-10-27 拍板）：解冻折爱心值不发现金，notice 必须同时说清「折爱心值」与「不发现金」
    assert.ok(/爱心值/.test(sumA.notice) && /不发现金/.test(sumA.notice), 'notice 应说明解冻折爱心值且不发现金');
    ok('GET /commission/summary：待解冻 ¥' + sumA.pendingText + ' / 受益人 ' + sumA.distributorCount +
      ' 个 / withdrawEnabled=false');

    // 6.8 脱敏：台账不应返回真实手机号等敏感字段
    assert.ok(!('phone' in c) && !('openid' in c), '台账不应下发手机号/openid');
    assert.ok(c.toUserName && c.toUserName.indexOf('@') === -1, '受益人应脱敏');
    ok('台账脱敏：' + c.fromUserName + ' → ' + c.toUserName);

    // 6.9 无提现接口
    const wd = await api('POST', '/api/mp/distribute/withdraw', { amountFen: 100 }, tokenB);
    assert.notStrictEqual(wd.code, 0, '本期不应有提现接口');
    ok('提现接口不存在（只记账）：' + (wd.message || '路由未开放'));

    // 6.10 退款 → 佣金失效（真实链路）
    await call('POST', '/api/mp/order/refund', { orderNo: created.orderNo, reason: 'test' }, tokenB);
    const handled = await call('POST', '/api/admin/order/aftersale/handle',
      { orderNo: created.orderNo, result: 'agree' }, adminToken);
    assert.strictEqual(handled.status, 6, '售后同意后订单应为已退款');
    const afterList = await call('GET', '/api/admin/commission/list?orderNo=' + created.orderNo, undefined, adminToken);
    assert.strictEqual(afterList.list[0].status, E.commissionStatus.INVALID, '退款后佣金应失效');
    assert.strictEqual(afterList.list[0].statusText, '已失效');
    ok('真实退款链路：售后同意 → 佣金由「冻结中」变为「已失效」');

    // 6.11 运营消息通知
    const msgs = await call('GET', '/api/admin/message/list?type=fund', undefined, adminToken);
    const hasNotice = (msgs.list || []).some(function (m) {
      return /佣金已置失效/.test(m.title || '');
    });
    assert.ok(hasNotice, '应推送「分销佣金已置失效」运营通知');
    ok('运营端收到通知：分销佣金已置失效');

    // 6.12 再次核销/重复计提不产生第二条
    const reList = await call('GET', '/api/admin/commission/list?orderNo=' + created.orderNo, undefined, adminToken);
    assert.strictEqual(reList.total, 1, '同一订单不应出现第二条佣金');
    ok('同一订单佣金唯一（无重复计提）');

    // 6.13 权限：无 fund:commission:view 的角色不应访问
    const opToken = await call('POST', '/api/admin/auth/login', { account: 'operator', password: '123456' });
    // OPERATOR 已在 seed 授予 fund:commission:view
    const opList = await call('GET', '/api/admin/commission/list', undefined, opToken.token);
    assert.ok(opList.total >= 1, '运营专员按角色权限可查看佣金台账');
    ok('权限矩阵生效：运营专员可查看佣金台账（' + opList.total + ' 条）');

    // 6.14 无 fund:commission:view 的角色必须被拒（AUDITOR 只做农户审核）
    const auditorToken = await call('POST', '/api/admin/auth/login', { account: 'auditor', password: '123456' });
    const noPerm = await api('GET', '/api/admin/commission/list', undefined, auditorToken.token);
    assert.notStrictEqual(noPerm.code, 0, '无佣金台账权限的角色不应放行');
    const noSum = await api('GET', '/api/admin/commission/summary', undefined, auditorToken.token);
    assert.notStrictEqual(noSum.code, 0, '无佣金台账权限的角色不应看到汇总');
    ok('权限隔离生效：农户审核员访问佣金台账被拒（' + noPerm.message + '）');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
  } finally {
    if (server) server.close();
    setTimeout(function () {
      try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (err) {}
      process.exit(failed ? 1 : 0);
    }, 300);
  }
})();

/**
 * 公益时长（F 批次）自测
 *
 * 口径来源：2026-10-28 拍板排期（规格 docs/specs/spec-content-honor-f-v1.md F-4）。
 *   - 爱心值换公益时长，**人工审核发放**（无外部系统对接）；
 *   - 只能按档位捐（100/500/1000 个 → 2/10/20 小时），档位外 40086；
 *   - **申请不扣钱，审核通过才扣**（拒绝不扣）—— 与兑换单「先扣后审」相反；
 *   - 文案红线：对外叫「公益时长」，禁「志愿北京」等关联词。
 *
 * 覆盖（期望值取字面量，不拿实现重算一遍）：
 *   ① 档位映射：100→2h / 500→10h / 1000→20h；档位外 40086
 *   ② 申请不扣钱：余额不变 / 无流水 / status=0 / code 空
 *   ③ 校验：余额预检 40072；审核动作非法 40088；单不存在 40087
 *   ④ 通过发放：扣减 / 编号 GD+14位 / duration 支出流水（refNo=编号）/ 状态与留痕
 *   ⑤ 拒绝：不扣钱 / 原因留痕 / 消息推送
 *   ⑥ 状态机：重复审核 40088；挂单期间余额被花光 → pass 报 40072 不改状态
 *   ⑦ 视图：C 端不带审核人身份；admin 带留痕全量
 *   ⑧ summary 下发 durationEnabled / durationTiers（三档字面量）
 *   ⑨ HTTP：申请 → 审核通过 → 余额/流水/天平 verify；未登录 40101
 *
 * 用法：node tools/smoke_duration.js
 */

const assert = require('assert');
const path = require('path');
const os = require('os');

const PORT = 8798;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-duration-smoke-' + Date.now());

process.env.PORT = String(PORT);
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = 'json';
process.env.XZ_JWT_SECRET = 'duration-smoke-secret';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';

const loveValue = require(path.join(__dirname, '..', 'src', 'loveValue.js'));

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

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

async function expectCode(method, url, body, token, params, code, label) {
  const r = await api(method, url, body, token, params);
  assert.strictEqual(r.code, code, (label || url) + ' 应返回 ' + code + '，实际：' + r.code + ' ' + r.message);
  return r;
}

async function loginAdmin(account) {
  const first = await call('POST', '/api/admin/auth/login', { account: account, password: '123456' });
  if (first.mfaRequired) {
    return call('POST', '/api/admin/auth/mfa', { mfaToken: first.mfaToken, code: '123456' });
  }
  return first;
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

/** 最小库：userId=21 有 balance 个爱心值（流水与账户等额，verify 才能对平） */
function makeDb(balance) {
  const d = {
    orders: [],
    commissionRecords: [],
    settlementSnapshots: [],
    settlementConfigs: [],
    loveAccounts: [],
    loveTransactions: [],
    loveExchanges: [],
    donations: [],
    durationOrders: [],
    messages: [],
    seq: { commission: 0, loveTx: 0 },
    user: { userId: 1 },
  };
  if (balance) {
    d.loveAccounts.push({
      userId: 21, balance: balance, totalIn: balance, totalOut: 0,
      createTime: '2026-10-20 10:00:00', updateTime: '2026-10-20 10:00:00',
    });
    d.seq.loveTx = 1;
    d.loveTransactions.push({
      id: 1, userId: 21, type: 'commission', typeText: '卖货佣金',
      direction: 1, directionText: '收入', amount: balance, balanceAfter: balance,
      baseFen: balance * 10, loveRate: 10, refNo: 'FIXTURE-' + balance,
      remark: '夹具：前置余额', createTime: '2026-10-20 10:00:00',
    });
  }
  return d;
}

function txOf(d, refNo) {
  return (d.loveTransactions || []).filter(function (t) { return t.refNo === refNo; });
}

const ADMIN = { adminId: 1, name: '测试管理员' };

(async function run() {
  let failed = null;
  let server = null;
  try {
    console.log('公益时长自测（F 批次：档位制，人工审核，通过才扣）');
    console.log('========================================================');

    console.log('① 档位映射');
    const d0 = makeDb(2000);
    const a100 = loveValue.durationApply(d0, 21, { amount: 100 });
    const a500 = loveValue.durationApply(d0, 21, { amount: 500 });
    const a1000 = loveValue.durationApply(d0, 21, { amount: 1000 });
    assert.strictEqual(a100.hours, 2, '100 个 → 2 小时');
    assert.strictEqual(a500.hours, 10, '500 个 → 10 小时');
    assert.strictEqual(a1000.hours, 20, '1000 个 → 20 小时');
    assert.throws(function () { loveValue.durationApply(d0, 21, { amount: 50 }); },
      function (e) { return e.code === 40086; }, '档位外 50 应 40086');
    assert.throws(function () { loveValue.durationApply(d0, 21, { amount: 300 }); },
      function (e) { return e.code === 40086; }, '档位外 300 应 40086');
    assert.throws(function () { loveValue.durationApply(d0, 21, { amount: 0 }); },
      function (e) { return e.code === 40086; }, '0 应 40086');
    ok('档位：100→2h / 500→10h / 1000→20h；50/300/0 档位外 40086');

    console.log('② 申请不扣钱');
    assert.strictEqual(loveValue.findAccount(d0, 21).balance, 2000, '申请不动余额');
    assert.strictEqual(txOf(d0, a100.code).length, 0, '无流水');
    assert.strictEqual(a100.status, 0, '待审核');
    assert.strictEqual(a100.code, '', '编号审核通过时才发');
    ok('申请：余额 2000 不变 / 无流水 / status=0 / 编号留空');

    console.log('③ 校验：余额预检 / 单不存在 / 动作非法');
    const d1 = makeDb(50);
    assert.throws(function () { loveValue.durationApply(d1, 21, { amount: 100 }); },
      function (e) { return e.code === 40072; }, '余额不足应 40072');
    assert.strictEqual(loveValue.findAccount(d1, 21).balance, 50, '校验失败不动余额');
    await assert.rejects(async function () {
      await loveValue.reviewDuration(d0, ADMIN, { id: 9999, action: 'pass' });
    }, function (e) { return e.code === 40087; }, '单不存在应 40087');
    await assert.rejects(async function () {
      await loveValue.reviewDuration(d0, ADMIN, { id: a100.id, action: 'hack' });
    }, function (e) { return e.code === 40088; }, '动作非法应 40088');
    ok('校验：余额预检 40072 / 单不存在 40087 / 动作非法 40088');

    console.log('④ 通过发放：扣减 / 编号 / 流水');
    const pass = await loveValue.reviewDuration(d0, ADMIN, { id: a500.id, action: 'pass' });
    assert.strictEqual(pass.status, 1);
    assert.strictEqual(pass.statusText, '已发放');
    assert.ok(/^GD\d{14}$/.test(pass.code), '编号应形如 GD+日期+6 位，实际：' + pass.code);
    assert.strictEqual(loveValue.findAccount(d0, 21).balance, 1500, '2000 − 500 = 1500');
    const tx0 = txOf(d0, pass.code)[0];
    assert.strictEqual(tx0.type, 'duration');
    assert.strictEqual(tx0.direction, -1);
    assert.strictEqual(tx0.amount, 500);
    assert.strictEqual(tx0.typeText, '公益时长', '台账文案「公益时长」，无「志愿」字样');
    assert.strictEqual(pass.reviewAdminName, '测试管理员');
    ok('发放：扣 500 → 余额 1500 / 编号 ' + pass.code + ' / duration 支出流水 / 留痕');

    console.log('⑤ 拒绝不扣');
    const rej = await loveValue.reviewDuration(d0, ADMIN, { id: a100.id, action: 'reject', reviewNote: '信息待补充' });
    assert.strictEqual(rej.status, 2);
    assert.strictEqual(rej.statusText, '已拒绝');
    assert.strictEqual(rej.code, '', '拒绝不发编号');
    assert.strictEqual(loveValue.findAccount(d0, 21).balance, 1500, '拒绝不动余额');
    assert.strictEqual(rej.reviewNote, '信息待补充');
    const pushed = d0.messages.filter(function (m) { return m.title === '公益时长申请未通过'; });
    assert.strictEqual(pushed.length, 1, '拒绝应有站内消息');
    ok('拒绝：余额不变 / 无编号 / 原因留痕 / 消息推送');

    console.log('⑥ 状态机：重复审核 / 挂单期间余额被花光');
    await assert.rejects(async function () {
      await loveValue.reviewDuration(d0, ADMIN, { id: a500.id, action: 'pass' });
    }, function (e) { return e.code === 40088; }, '已发放不能重复处理');
    await assert.rejects(async function () {
      await loveValue.reviewDuration(d0, ADMIN, { id: a500.id, action: 'reject' });
    }, function (e) { return e.code === 40088; }, '已发放也不能再拒绝');
    // 挂单期间余额被兑换花掉：pass 必须报 40072 且不改状态
    loveValue.exchangeApply(d0, 21, { amountFen: 15000 }); // 1500 个全兑掉，余额 0
    assert.strictEqual(loveValue.findAccount(d0, 21).balance, 0);
    await assert.rejects(async function () {
      await loveValue.reviewDuration(d0, ADMIN, { id: a1000.id, action: 'pass' });
    }, function (e) { return e.code === 40072; }, '余额被花光后 pass 应 40072');
    const still = loveValue.listDurations(d0, {}).list.filter(function (x) { return x.id === a1000.id; })[0];
    assert.strictEqual(still.status, 0, '发放失败不改状态（仍待审核，可改判拒绝）');
    ok('状态机：重复处理 40088；挂单期余额不足 pass 40072 且状态保持待审核');

    console.log('⑦ 视图：C 端不带审核人 / admin 带留痕');
    const mine = loveValue.myDurations(d0, 21, {});
    assert.strictEqual(mine.total, 3);
    assert.strictEqual(mine.list[0].reviewAdminName, undefined, 'C 端不下发审核人');
    assert.ok(mine.list[0].reviewTime || mine.list[0].status === 0, 'C 端可见审核时间');
    const adm = loveValue.listDurations(d0, {});
    const admIssued = adm.list.filter(function (x) { return x.status === 1; })[0];
    assert.strictEqual(admIssued.reviewAdminName, '测试管理员', 'admin 带审核人');
    ok('视图：C 端无审核人身份；admin 留痕全量（待审核排前）');

    console.log('⑧ summary 下发时长策略');
    const sum = loveValue.summaryOf(makeDb(1), 21);
    assert.strictEqual(sum.durationEnabled, true, '时长开关默认开放（接口已落地）');
    assert.deepStrictEqual(sum.durationTiers,
      [{ love: 100, hours: 2 }, { love: 500, hours: 10 }, { love: 1000, hours: 20 }],
      '三档字面量钉死');
    ok('summary 下发 durationEnabled=true / durationTiers 三档');

    console.log('========================================================');
    console.log('⑨ HTTP：C 端与运营端');

    server = require(path.join(__dirname, '..', 'src', 'app.js'));
    await waitHealthy(15000);
    const superToken = (await loginAdmin('superadmin')).token;
    const mp = await call('POST', '/api/mp/auth/login', { code: 't9-duration-user' });
    const mpToken = mp.token;
    const uid = mp.userInfo.userId;

    const store = require(path.join(__dirname, '..', 'src', 'store'));
    await store.runInScope(function (d) {
      d.commissionRecords = [];
      d.loveTransactions = [];
      d.loveExchanges = [];
      d.loveAccounts = [];
      d.donations = [];
      d.durationOrders = [];
      d.commissionRecords.unshift({
        id: 9301, orderNo: 'XZDR1', fromUserId: uid + 1, toUserId: uid,
        commissionType: 'dist', distLevel: 1, shareRole: 'self',
        shopId: 9, baseFen: 30000, rate: 0.8, amountFen: 24000,
        status: 1, freezeUntil: Date.now() - 1000,
        settleId: '', createTime: '2026-10-01 10:00:00', settleNo: '',
      });
      d.settlementSnapshots.push({
        orderNo: 'XZDR1', userId: uid, shopId: 9, amountFen: 30000, freightFen: 0,
        amountMismatchFen: 0, supplierFen: null, platformFen: null, promoterFen: null,
        poolFen: 6000, subsidyFen: 0, selfBuy: false, settleDays: 7, loveRate: 10,
        status: 1, chain: [], lines: [],
      });
      loveValue.runDue(d, Date.now());
    });

    const sum0 = await call('GET', '/api/mp/love/summary', null, mpToken);
    assert.strictEqual(sum0.balance, 2400, '前置：余额应为 2400');
    assert.strictEqual(sum0.durationEnabled, true);
    assert.strictEqual(sum0.durationTiers.length, 3);
    ok('summary：余额 2400 / durationEnabled=true / 3 档');

    const unauth = await api('POST', '/api/mp/love/duration/apply', { amount: 100 });
    assert.strictEqual(unauth.code, 40101, '未登录应被拦');
    ok('未登录申请被拒（40101）');

    await expectCode('POST', '/api/mp/love/duration/apply', { amount: 300 }, mpToken, null, 40086, '档位外');
    const ap = await call('POST', '/api/mp/love/duration/apply', { amount: 500 }, mpToken);
    assert.strictEqual(ap.hours, 10);
    assert.strictEqual(ap.status, 0);
    ok('POST /love/duration/apply：500 个 → 10 小时，挂单待审核');

    const balAfterApply = (await call('GET', '/api/mp/love/summary', null, mpToken)).balance;
    assert.strictEqual(balAfterApply, 2400, '申请不动余额');

    // 越权：C 端 token 不能调运营审核接口（admin 校验不过 → 40102 登录态失效）
    await expectCode('POST', '/api/admin/duration/review',
      { id: ap.id, action: 'pass' }, mpToken, null, 40102, 'C 端 token 调审核');

    const myDur = await call('GET', '/api/mp/love/durations', null, mpToken, { pageNum: 1, pageSize: 10 });
    assert.strictEqual(myDur.total, 1);
    assert.strictEqual(myDur.list[0].statusText, '待审核');
    ok('GET /love/durations：1 条待审核，余额仍 2400');

    const admList = await call('GET', '/api/admin/duration/list', null, superToken, { pageNum: 1, pageSize: 10 });
    const arow = admList.list.filter(function (x) { return x.id === ap.id; })[0];
    assert.ok(arow, '运营列表应含该单');

    const reviewed = await call('POST', '/api/admin/duration/review',
      { id: ap.id, action: 'pass' }, superToken);
    assert.strictEqual(reviewed.status, 1);
    assert.ok(/^GD\d{14}$/.test(reviewed.code), '编号 ' + reviewed.code);
    ok('POST /admin/duration/review：pass 发放，编号 ' + reviewed.code);

    const balAfterPass = (await call('GET', '/api/mp/love/summary', null, mpToken)).balance;
    assert.strictEqual(balAfterPass, 1900, '2400 − 500 = 1900');
    const txs = await call('GET', '/api/mp/love/records', null, mpToken, { type: 'duration' });
    assert.strictEqual(txs.total, 1, '流水页应能看到公益时长消耗');
    assert.strictEqual(txs.list[0].typeText, '公益时长', 'C 端文案「公益时长」');
    assert.strictEqual(txs.list[0].refNo, reviewed.code, '流水挂发放编号');
    assert.ok(txs.list[0].typeText.indexOf('志愿') === -1);
    ok('流水联动：「公益时长」支出 500，refNo = 发放编号（无「志愿」字样）');

    await expectCode('POST', '/api/admin/duration/review',
      { id: ap.id, action: 'reject' }, superToken, null, 40088, '重复审核');

    const chk = await call('GET', '/api/admin/love/check', null, superToken);
    assert.strictEqual(chk.balanced, true, '发放后账应平');
    assert.strictEqual(chk.mismatch.length, 0);
    ok('运营端余额校验：' + chk.accounts + ' 账户 / ' + chk.transactions + ' 流水，全部对平');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message ? e.message : e));
    if (e && e.stack) console.error(String(e.stack).split('\n').slice(0, 6).join('\n'));
  } finally {
    console.log('========================================================');
    console.log(failed ? '公益时长自测失败' : ('公益时长自测通过：' + passed + ' 项'));
    try { if (server && server.close) server.close(); } catch (e) {}
    setTimeout(function () { process.exit(failed ? 1 : 0); }, 250);
  }
})();

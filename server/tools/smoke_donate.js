process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * 爱心捐赠（F 批次）自测
 *
 * 口径来源：2026-10-23 会议「捐赠 20/80 拆分」+ 2026-10-28 拍板排期。
 *   10 爱心值 = 1 元；只捐整数个；平台 20% / 商家 80% 独立核算；不可撤回。
 *
 * 覆盖（期望值取字面量，不拿实现重算一遍）：
 *   ① 拆分：100 个 = 10 元 = 平台 200 分 + 商家 800 分（恒等式 platform+merchant ≡ amountFen）
 *   ② 提交：扣减余额 / 建台账 / 写 donate 支出流水（refNo = 捐赠编号）/ 汇率快照
 *   ③ 校验：非整数 / 0 / 负数 / 低于最小额（40084）/ 余额不足（40072）
 *   ④ 不可撤回：台账无状态机、无审核字段；重复读不改余额
 *   ⑤ 记录：我的捐赠（C 端不下发拆分）/ 运营端台账（带拆分两列）
 *   ⑥ summary 下发 donateEnabled / donateMinLove（C 端入口置灰用）
 *   ⑦ HTTP：C 端捐 / admin 台账 / 未登录拦截 / 天平 verify
 *
 * 用法：node tools/smoke_donate.js
 */

const assert = require('assert');
const path = require('path');
const os = require('os');

const PORT = 8797;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-donate-smoke-' + Date.now());

process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'donate-smoke-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';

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
  /*
   * 最小捐赠额显式写进 L1 配置（2026-12-04 修）。
   *
   * 2026-11-30 P0 已把 donateMinLove 的**代码默认值** 10 → 1，
   * 但本用例仍断言「低于最小额 10 应 40084」—— 默认值变 1 后，
   * amount=5 变成合法请求，assert.throws 自然抓不到异常，整段回归常年红。
   * 这里显式固定 minLove=10，让「最小额校验」这条分支真的被覆盖到；
   * 默认值 1 的行为由 smoke_love_guard 的 ⒠ 场景单独覆盖。
   */
  d.settlementConfigs.push({
    id: 100, level: 1, scopeId: '0', version: 1,
    config: { donateMinLove: 10 },
    operatorId: 0, operatorName: '夹具', createTime: '2026-10-20 10:00:00',
  });
  return d;
}

function txOf(d, refNo) {
  return (d.loveTransactions || []).filter(function (t) { return t.refNo === refNo; });
}

(async function run() {
  let failed = null;
  let server = null;
  try {
    console.log('爱心捐赠自测（F 批次：10 爱心值 = 1 元，平台 20% / 商家 80%，不可撤回）');
    console.log('========================================================');

    console.log('① 拆分：20/80 恒等式');
    const d0 = makeDb(1000);
    const r0 = loveValue.donateApply(d0, 21, { amount: 100, agreementAccepted: true });
    assert.strictEqual(r0.amountFen, 1000, '100 爱心值应折 10 元（1000 分）');
    // 拆分是台账口径：从 listDonations 读（donateApply 返回 C 端视图，不下发拆分）
    const led0 = loveValue.listDonations(d0, {}).list.filter(function (x) { return x.donationNo === r0.donationNo; })[0];
    assert.strictEqual(led0.platformFen, 200, '平台 20% = 200 分');
    assert.strictEqual(led0.merchantFen, 800, '商家 80% = 800 分');
    assert.strictEqual(led0.platformFen + led0.merchantFen, led0.amountFen, 'platform + merchant ≡ amountFen');
    // 量级换算用字面量钉：30 个 = 3 元 = 平台 60 + 商家 240
    const r0b = loveValue.donateApply(d0, 21, { amount: 30, agreementAccepted: true });
    assert.strictEqual(r0b.amountFen, 300);
    const led0b = loveValue.listDonations(d0, {}).list.filter(function (x) { return x.donationNo === r0b.donationNo; })[0];
    assert.strictEqual(led0b.platformFen, 60);
    assert.strictEqual(led0b.merchantFen, 240);
    ok('拆分：100 个 = 1000 分 = 平台 200 + 商家 800；30 个 = 300 分 = 60 + 240');

    // 通知：捐赠人一条 + 运营端一条（运营端台账是只读的，不主动刷新）
    assert.ok(d0.messages.some(function (m) {
      return Number(m.userId) === 21 && m.title === '爱心捐赠成功';
    }), '捐赠人应收到「爱心捐赠成功」站内信');
    assert.ok((d0.adminMessages || []).some(function (m) {
      return m.title === '收到爱心捐赠';
    }), '运营端应收到「收到爱心捐赠」消息');
    ok('通知：捐赠人收到成功消息，运营端收到捐赠台账提醒');

    console.log('② 提交：余额 / 台账 / 流水');
    assert.strictEqual(loveValue.findAccount(d0, 21).balance, 870, '1000 − 100 − 30 = 870');
    assert.strictEqual(txOf(d0, r0.donationNo).length, 1, '一张捐赠单一条支出流水');
    const tx0 = txOf(d0, r0.donationNo)[0];
    assert.strictEqual(tx0.type, 'donate');
    assert.strictEqual(tx0.direction, -1);
    assert.strictEqual(tx0.amount, 100);
    assert.strictEqual(tx0.typeText, '爱心捐赠', '台账文案「爱心捐赠」，无「佣金/提现」');
    assert.strictEqual(tx0.loveRate, 10, '汇率快照');
    ok('提交：余额 870 / 流水 type=donate 支出 / 汇率快照 10');

    console.log('③ 校验链');
    const d1 = makeDb(500);
    assert.throws(function () { loveValue.donateApply(d1, 21, { amount: 0 }); },
      function (e) { return e.code === 40084; }, '0 应 40084');
    assert.throws(function () { loveValue.donateApply(d1, 21, { amount: -5 }); },
      function (e) { return e.code === 40084; }, '负数应 40084');
    assert.throws(function () { loveValue.donateApply(d1, 21, { amount: 5 }); },
      function (e) { return e.code === 40084; }, '低于最小额 10 应 40084');
    assert.throws(function () { loveValue.donateApply(d1, 21, { amount: 501 }); },
      function (e) { return e.code === 40072; }, '余额不足应 40072');
    assert.strictEqual(loveValue.findAccount(d1, 21).balance, 500, '校验失败不动余额');
    ok('校验：0/负数/低于最小额 40084、余额不足 40072、失败不扣减');

    console.log('④ 不可撤回：无状态机、只读台账');
    assert.strictEqual(r0.status, undefined, '捐赠无状态机（即时生效，非先扣后付）');
    assert.strictEqual(r0.auditAdminName, undefined, '无审核字段');
    const adm0 = loveValue.listDonations(d0, {});
    const row0 = adm0.list.filter(function (x) { return x.donationNo === r0.donationNo; })[0];
    assert.ok(row0 && row0.platformFen === 200 && row0.merchantFen === 800, '运营台账带拆分两列');
    const before = loveValue.findAccount(d0, 21).balance;
    loveValue.listDonations(d0, { keyword: r0.donationNo });
    loveValue.myDonations(d0, 21, {});
    assert.strictEqual(loveValue.findAccount(d0, 21).balance, before, '读台账/记录不改余额');
    ok('不可撤回：无状态机/无审核字段；台账带 20/80 拆分；查询只读');

    console.log('⑤ 记录：我的捐赠不下发拆分');
    const mine = loveValue.myDonations(d0, 21, {});
    assert.strictEqual(mine.total, 2);
    assert.strictEqual(mine.list[0].amountText, '3.00', '30 个 = 3.00 元');
    assert.strictEqual(mine.list[0].platformFen, undefined, 'C 端不下发拆分（用户只看个数）');
    ok('我的捐赠：2 条，只下发个数与折算，无拆分列');

    console.log('⑥ summary 下发捐赠策略');
    const sum = loveValue.summaryOf(makeDb(1), 21);
    assert.strictEqual(sum.donateEnabled, true, '捐赠开关默认开放（接口已落地）');
    assert.strictEqual(sum.donateMinLove, 10, '最小捐赠 10 爱心值');
    ok('summary 下发 donateEnabled=true / donateMinLove=10');

    console.log('========================================================');
    console.log('⑦ HTTP：C 端与运营端');

    server = require(path.join(__dirname, '..', 'src', 'app.js'));
    await waitHealthy(15000);
    await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的数据污染断言
    const superToken = (await loginAdmin('superadmin')).token;
    const mp = await call('POST', '/api/mp/auth/login', { code: 't7-donate-user' });
    const mpToken = mp.token;
    const uid = mp.userInfo.userId;

    const store = require(path.join(__dirname, '..', 'src', 'store'));
    await store.runInScope(function (d) {
      d.commissionRecords = [];
      d.loveTransactions = [];
      d.loveExchanges = [];
      d.loveAccounts = [];
      d.donations = [];
      // 新口径只给「已完成」订单入账：补终态订单，否则佣金不会折爱心值
      d.orders.unshift({
        orderNo: 'XZDN1', userId: uid + 1, shopId: 9, status: 3,
        inviterUserId: uid, payAmount: 5000, freightAmount: 0,
        createTime: Date.now(), items: [],
      });
      d.commissionRecords.unshift({
        id: 9201, orderNo: 'XZDN1', fromUserId: uid + 1, toUserId: uid,
        commissionType: 1, distLevel: 1, shareRole: 'self',
        shopId: 9, baseFen: 5000, rate: 0.8, amountFen: 4000,
        status: 1, freezeUntil: Date.now() - 1000,
        settleId: '', createTime: '2026-10-01 10:00:00', settleNo: '',
      });
      d.settlementSnapshots.push({
        orderNo: 'XZDN1', userId: uid, shopId: 9, amountFen: 5000, freightFen: 0,
        amountMismatchFen: 0, supplierFen: null, platformFen: null, promoterFen: null,
        poolFen: 1000, subsidyFen: 0, selfBuy: false, settleDays: 7, loveRate: 10,
        status: 1, chain: [], lines: [],
      });
      loveValue.runDue(d, Date.now());
    });

    const sum0 = await call('GET', '/api/mp/love/summary', null, mpToken);
    assert.strictEqual(sum0.balance, 400, '前置：余额应为 400');
    assert.strictEqual(sum0.donateEnabled, true);
    ok('summary：余额 400 / donateEnabled=true');

    const unauth = await api('POST', '/api/mp/love/donate', { amount: 50 });
    assert.strictEqual(unauth.code, 40101, '未登录应被拦');
    ok('未登录提交捐赠被拒（40101）');

    /*
     * 2026-12-04：P0 已把 donateMinLove 默认值 10 → 1（持有少量签到积分的用户也能捐）。
     * 所以 amount=5 现在是**合法**请求（旧断言会误判成失败，整段回归常年红）。
     * 这里改成断言新口径：默认最小额 = 1，amount=0 仍被 40084 拒绝。
     * 「最小额 10 时拒 5」的分支由上面 makeDb 显式配置 minLove=10 的单测覆盖。
     */
    assert.strictEqual(sum0.donateMinLove, 1, '默认最小捐赠额应为 1（P0 口径）');
    await expectCode('POST', '/api/mp/love/donate', { amount: 0 }, mpToken, null, 40084, '0 个应 40084');
    const dn = await call('POST', '/api/mp/love/donate', { amount: 100, agreementAccepted: true }, mpToken);
    assert.strictEqual(dn.loveAmount, 100);
    assert.strictEqual(dn.amountText, '10.00');
    assert.strictEqual(dn.summary.balance, 300, '结果随单带回最新余额');
    ok('POST /love/donate：捐 100 个 = 10.00 元，余额 300');

    const myDn = await call('GET', '/api/mp/love/donations', null, mpToken, { pageNum: 1, pageSize: 10 });
    assert.strictEqual(myDn.total, 1);
    assert.strictEqual(myDn.list[0].donationNo, dn.donationNo);
    ok('GET /love/donations：我的捐赠 1 条');

    const admList = await call('GET', '/api/admin/donation/list', null, superToken, { pageNum: 1, pageSize: 10 });
    const arow = admList.list.filter(function (x) { return x.donationNo === dn.donationNo; })[0];
    assert.ok(arow, '运营台账应含该单');
    assert.strictEqual(arow.platformFen, 200, '台账平台 20% = 200 分');
    assert.strictEqual(arow.merchantFen, 800, '台账商家 80% = 800 分');
    ok('GET /admin/donation/list：拆分两列独立核算');

    const recs = await call('GET', '/api/mp/love/records', null, mpToken, { type: 'donate' });
    assert.strictEqual(recs.total, 1, '流水页应能看到捐赠消耗');
    assert.strictEqual(recs.list[0].typeText, '爱心捐赠', 'C 端文案「爱心捐赠」');
    assert.ok(recs.list[0].typeText.indexOf('提现') === -1);
    ok('流水页：出现「爱心捐赠」支出（合规文案）');

    // 捐赠联动发证（F-5）：同事务幂等，refNo = 捐赠编号
    assert.ok(dn.certNo, '捐赠结果应带回证书编号，实际：' + dn.certNo);
    assert.ok(/^CERT-\d{4}-\d{4}$/.test(dn.certNo), '联动证书编号格式 CERT-YYYY-XXXX');
    const certList = await call('GET', '/api/admin/cert/list', null, superToken);
    const dcert = certList.list.filter(function (x) { return x.refNo === dn.donationNo; })[0];
    assert.ok(dcert, '证书台账应含该捐赠联动证书');
    assert.strictEqual(dcert.typeText, '捐赠感谢卡');
    assert.strictEqual(dcert.brand.name, '乡善集', '落款品牌应为乡善集（不再出现第三方公益品牌）');
    assert.ok(/launch-logo\.png$/.test(dcert.brand.logo || ''), '证书 logo 用本产品 logo');
    assert.strictEqual(dcert.amountText, '10.00', '证书金额取捐赠单实付');
    assert.ok(dcert.partnerSeq >= 1, '第 N 位爱心伙伴序号');
    assert.ok(String(dcert.copy).indexOf('乡善集') > -1, '证书文案带品牌');
    assert.ok(dcert.photo, '证书应带配图');
    assert.strictEqual(dcert.status, 1);
    ok('捐赠联动发证：' + dn.certNo + '（捐赠感谢卡 / 第 ' + dcert.partnerSeq + ' 位 / 乡善集落款）');

    const chk = await call('GET', '/api/admin/love/check', null, superToken);
    assert.strictEqual(chk.balanced, true, '捐赠后账应平');
    assert.strictEqual(chk.mismatch.length, 0);
    ok('运营端余额校验：' + chk.accounts + ' 账户 / ' + chk.transactions + ' 流水，全部对平');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message ? e.message : e));
    if (e && e.stack) console.error(String(e.stack).split('\n').slice(0, 6).join('\n'));
  } finally {
    console.log('========================================================');
    console.log(failed ? '爱心捐赠自测失败' : ('爱心捐赠自测通过：' + passed + ' 项'));
    try { if (server && server.close) server.close(); } catch (e) {}
    await harness.close(); // 关连接池，否则 MySQL 模式下进程不退出（断言全绿却 exit=124）

    setTimeout(function () { process.exit(failed ? 1 : 0); }, 250);
  }
})();

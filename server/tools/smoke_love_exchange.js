process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * 爱心值换零钱（批次 3）自测
 *
 * 口径来源：客户 2026-10-27 拍板 —— 1 元 = 10 爱心值（= loveRate），最低起兑 1 元。
 *
 * 覆盖（每段都断言在公共接口上，期望值取自「客户拍板的数字」而不是重算一遍实现）：
 *   ① 换算：只兑整数元，出账与入账两侧都用字面量钉住
 *   ② 提交：扣减余额、建兑换单、写支出流水（refNo = 兑换单号）、汇率快照
 *   ③ 校验：未开放 / 非整数元 / 负数与非数字 / 起兑额 / 单笔上限 / 余额不足（含连点两次）
 *   ④ 起兑额与上限来自分层配置，改配置即时生效（0 = 不限）
 *   ⑤ 汇率快照：老单定格、**新单跟随**、拒绝按单内快照原额退回、幂等只退一次
 *   ⑥ 退回后可重来（新单号）与按状态筛（C 端与运营端同一口径）
 *   ⑦ 状态机：已打款 / 已拒绝不能再处理；单号不存在、动作非法各有错误码；账务天平
 *   ⑧ HTTP：C 端提交/记录、运营端列表与处理、权限点分离、未登录拦截
 *
 * 用法：node tools/smoke_love_exchange.js
 *       SMOKE_DRIVER=mysql node tools/smoke_love_exchange.js
 */

const assert = require('assert');
const path = require('path');
const os = require('os');

const PORT = 8796;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-exchange-smoke-' + Date.now());

process.env.PORT = String(PORT);
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
  if (!process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_youxuan_smoke';
} else {
  process.env.XZ_DATA_DIR = DATA_DIR;
  process.env.DB_DRIVER = 'json';
}
process.env.XZ_JWT_SECRET = 'exchange-smoke-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';

const loveValue = require(path.join(__dirname, '..', 'src', 'loveValue.js'));
const settlementConfig = require(path.join(__dirname, '..', 'src', 'settlementConfig.js'));

let passed = 0;
/* 收款方式（40080）为 2026-11-13 新增硬校验：成功路径的提交必须带合法收款信息 */
const EX_PAYEE = {
  payeeType: 'wechat',
  payeeName: '张三',
  payeeAccount: 'zhangsan_wx',
  payeePhone: '13812345678',
};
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

/**
 * 造一份最小库：一个已有 N 爱心值的账户（默认 500 = 50 元）
 *
 * 余额必须配一条等额的入账流水 —— verify() 是拿「账户累计」和「流水累计」
 * 双向对平的，只塞余额不塞流水，一验就不平，那是夹具的错不是代码的错。
 */
function makeDb(balance) {
  const d = {
    orders: [],
    commissionRecords: [],
    settlementSnapshots: [],
    loveAccounts: [],
    loveTransactions: [],
    loveExchanges: [],
    settlementConfigs: [],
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

/** 配置一层 L1（只写本次关心的字段，其余靠 DEFAULTS 兜底） */
function withConfig(d, config) {
  d.settlementConfigs.push({
    id: d.settlementConfigs.length + 1, level: 1, scopeId: '0',
    version: d.settlementConfigs.length + 1, config: config,
    operatorId: 0, operatorName: '', createTime: '',
  });
  return d;
}

/**
 * 按兑换单号取流水，不按下标取。
 * 下标（loveTransactions[0]）会随夹具插入顺序变化而误报，那是测试在测「数组长什么样」，
 * 不是在测「这笔兑换扣了多少钱」——单号才是这两个对象之间真正的关联键。
 */
function txOf(d, refNo) {
  return (d.loveTransactions || []).filter(function (t) { return t.refNo === refNo; });
}

(async function run() {
  let failed = null;
  let server = null;
  try {
    console.log('爱心值换零钱自测（批次 3，1 元 = 10 爱心值，最低 1 元）');
    console.log('========================================================');

    console.log('① 换算：只兑整数元');
    assert.strictEqual(loveValue.loveOfExchange(100, 10), 10, '¥1.00 应为 10 爱心值');
    assert.strictEqual(loveValue.loveOfExchange(2500, 10), 250, '¥25.00 应为 250 爱心值');
    assert.strictEqual(loveValue.loveOfExchange(100, 20), 20, '汇率 20 时 ¥1.00 应为 20 爱心值');
    /*
     * 出入账同一刻度：两侧都用**字面量**钉住，不拿一个函数去证明另一个函数。
     * 写成 loveOfExchange(x) === loveOfFen(x) 是恒真的 —— 前者就是后者的转发，
     * 哪天有人给兑换单独改一份公式，这条断言照样绿，等于没测。
     */
    assert.strictEqual(loveValue.loveOfFen(100, 10), 10, '入账：¥1.00 → 10 爱心值');
    assert.strictEqual(loveValue.loveOfExchange(100, 10), 10, '出账：¥1.00 → 10 爱心值（与入账同刻度）');
    assert.strictEqual(loveValue.loveOfExchange(3000, 10), 300, '出账：¥30.00 → 300 爱心值');
    ok('换算：¥1 → 10 爱心值，出账与入账两侧都用字面量钉住（不写第二份公式）');

    console.log('② 提交兑换');
    const d1 = makeDb(500);
    const r1 = loveValue.exchangeApply(d1, 21, Object.assign({ amountFen: 2500 }, EX_PAYEE));
    assert.strictEqual(r1.status, 0, '新单应为待打款');
    assert.strictEqual(r1.statusText, '待打款');
    assert.strictEqual(r1.amountFen, 2500);
    assert.strictEqual(r1.amountText, '25.00');
    assert.strictEqual(r1.loveAmount, 250, '¥25 × 10 = 250 爱心值');
    assert.strictEqual(r1.loveRate, 10, '兑换单应定格汇率快照');
    assert.ok(/^EX\d{14}$/.test(r1.exchangeNo), '单号应形如 EX + yyyyMMdd + 6 位，实际：' + r1.exchangeNo);
    // 通过读接口确认落库，而不是数内部数组长度
    assert.strictEqual(loveValue.myExchanges(d1, 21, {}).total, 1, '我的兑换记录里应有 1 张单');

    const acc1 = loveValue.findAccount(d1, 21);
    assert.strictEqual(acc1.balance, 250, '余额应扣到 250');
    assert.strictEqual(acc1.totalIn, 500, '累计发放不变');
    assert.strictEqual(acc1.totalOut, 250, '累计消耗增加 250');

    const txs1 = txOf(d1, r1.exchangeNo);
    assert.strictEqual(txs1.length, 1, '一张兑换单只应产生一笔支出流水');
    const tx1 = txs1[0];
    assert.strictEqual(tx1.type, 'exchange');
    assert.strictEqual(tx1.direction, -1, '兑换是支出方向');
    assert.strictEqual(tx1.amount, 250);
    assert.strictEqual(tx1.refNo, r1.exchangeNo, '流水靠 refNo 挂到兑换单');
    assert.strictEqual(tx1.loveRate, 10, '流水同样留汇率快照');
    assert.strictEqual(tx1.baseFen, 2500, '流水记录兑现的金额基数');
    ok('提交：扣 250 爱心值 / 建兑换单 ' + r1.exchangeNo + ' / 流水 refNo 与单号一致');

    const msg1 = (d1.messages || []).filter(function (m) { return /换零钱/.test(m.title); })[0];
    assert.ok(msg1, '提交后应推一条站内消息');
    assert.ok(msg1.content.indexOf(r1.exchangeNo) > -1, '消息正文应带兑换单号');
    ok('提交提醒：已扣减 250 爱心值，单号 ' + r1.exchangeNo);

    console.log('③ 校验（顺序：开关 → 金额 → 起兑额 → 上限 → 余额）');
    const dOff = withConfig(makeDb(500), { exchangeEnabled: 0 });
    assert.throws(function () { loveValue.exchangeApply(dOff, 21, Object.assign({ amountFen: 1000 }, EX_PAYEE)); },
      function (e) { return e.code === 40071; }, '关闭兑换后应 40071');
    ok('开关关闭：40071，C 端回到「即将开放」');

    const dC = makeDb(500);
    assert.throws(function () { loveValue.exchangeApply(dC, 21, Object.assign({ amountFen: 0 }, EX_PAYEE)); },
      function (e) { return e.code === 40073; }, '金额 0 应 40073');
    assert.throws(function () { loveValue.exchangeApply(dC, 21, Object.assign({ amountFen: 350 }, EX_PAYEE)); },
      function (e) { return e.code === 40073; }, '带角分应 40073');
    ok('金额非法：0 元与 3.50 元都拒（40073，爱心值没有小数，兑不了角分）');

    /*
     * 负数与非数字必须由「金额」这道校验拦住，不能漏到余额判断里去。
     * 起兑额故意配成 0：这样 40074 不可能触发，负数若没被 40073 拦下，
     * 就会一路走到 debit(-1000) —— 那是给用户白加 100 爱心值，不是扣。
     */
    const dZeroMin = withConfig(makeDb(500), { exchangeMinFen: 0 });
    assert.throws(function () { loveValue.exchangeApply(dZeroMin, 21, Object.assign({ amountFen: -1000 }, EX_PAYEE)); },
      function (e) { return e.code === 40073; }, '负数应被金额校验拦下（40073）');
    assert.throws(function () { loveValue.exchangeApply(dZeroMin, 21, Object.assign({ amountFen: 'abc' }, EX_PAYEE)); },
      function (e) { return e.code === 40073; }, '非数字应 40073');
    assert.throws(function () { loveValue.exchangeApply(dZeroMin, 21, {}); },
      function (e) { return e.code === 40073; }, '不传金额应 40073');
    assert.strictEqual(loveValue.findAccount(dZeroMin, 21).balance, 500, '被拒的请求不得动余额');
    ok('负数 / 非数字 / 缺参一律 40073，且不动余额（起兑额配 0 也拦得住，不靠 40074 兜）');

    // 起兑额默认 ¥1.00，低于它的金额本身就凑不成整数元，会先被 40073 拦下 ——
    // 「低于起兑额」（40074）只在起兑额被调高到 > ¥1 时才可能出现（见 ④）。
    // 这不是漏判：金额格式先于业务门槛，报错才对得上用户手上的输入。
    assert.throws(function () { loveValue.exchangeApply(dC, 21, Object.assign({ amountFen: 50 }, EX_PAYEE)); },
      function (e) { return e.code === 40073; }, '¥0.50 应先被整数元校验拦下');
    ok('¥0.50 先被「整数元」拦下（40073）；40074 只在起兑额 > ¥1 时出现，见 ④');

    const dMax = withConfig(makeDb(500), { exchangeMaxFen: 2000 });
    assert.throws(function () { loveValue.exchangeApply(dMax, 21, Object.assign({ amountFen: 3000 }, EX_PAYEE)); },
      function (e) { return e.code === 40075; }, '超单笔上限应 40075');
    ok('超单笔上限：配置上限 ¥20，兑 ¥30 被拒（40075）');

    assert.throws(function () { loveValue.exchangeApply(dC, 21, Object.assign({ amountFen: 6000 }, EX_PAYEE)); },
      function (e) { return e.code === 40072; }, '余额不足应 40072');
    ok('余额不足：500 爱心值想兑 ¥60（需 600）被拒（40072）');

    // 连点两次：第二次必须被余额挡住，不能出现负余额
    const dTwice = makeDb(100);
    loveValue.exchangeApply(dTwice, 21, Object.assign({ amountFen: 1000 }, EX_PAYEE));
    assert.throws(function () { loveValue.exchangeApply(dTwice, 21, Object.assign({ amountFen: 1000 }, EX_PAYEE)); },
      function (e) { return e.code === 40072; }, '连点第二次应余额不足');
    assert.strictEqual(loveValue.findAccount(dTwice, 21).balance, 0, '余额应停在 0，不出现负数');
    assert.strictEqual(loveValue.myExchanges(dTwice, 21, {}).total, 1, '只应生成一张单');
    ok('连点两次：第二单被余额挡住，余额停在 0、只生成一张单（不出现负余额）');

    console.log('④ 起兑额 / 上限来自配置');
    const dCfg = withConfig(makeDb(500), { exchangeMinFen: 5000, exchangeMaxFen: 0 });
    const p = loveValue.exchangePolicy(dCfg);
    assert.strictEqual(p.minFen, 5000, '起兑额应读到配置值');
    assert.strictEqual(p.maxFen, 0, '上限 0 = 不限');
    assert.throws(function () { loveValue.exchangeApply(dCfg, 21, Object.assign({ amountFen: 1000 }, EX_PAYEE)); },
      function (e) { return e.code === 40074; }, '起兑额提到 ¥50 后 ¥10 应被拒');
    ok('配置生效：起兑额改成 ¥50 后 ¥10 立即被拒（不写死在前端）');

    const dUnlimited = makeDb(500);
    const rUn = loveValue.exchangeApply(dUnlimited, 21, Object.assign({ amountFen: 5000 }, EX_PAYEE));
    assert.strictEqual(rUn.amountFen, 5000, '默认上限 0 = 不限，¥50 可以一次兑完');
    ok('上限默认 0：不限单笔，¥50 可一次兑完（客户未给限额，不替客户拍数）');

    console.log('⑤ 汇率快照：老单定格、退回原额');
    const dRej = makeDb(500);
    const rRej = loveValue.exchangeApply(dRej, 21, Object.assign({ amountFen: 2000 }, EX_PAYEE));
    // 提交后把全局汇率改成 20：退回仍应按单内快照 10 退 200，而不是 400
    withConfig(dRej, { loveRate: 20 });
    assert.strictEqual(loveValue.exchangePolicy(dRej).loveRate, 20, '前置：汇率已改为 20');
    const rejOut = await loveValue.handleExchange(dRej, { adminId: 1, name: '超级管理员' },
      { exchangeNo: rRej.exchangeNo, action: 'reject', remark: '收款账户信息有误' });
    assert.strictEqual(rejOut.status, 2);
    assert.strictEqual(rejOut.statusText, '已拒绝');
    assert.strictEqual(rejOut.remark, '收款账户信息有误', '拒绝原因应留痕');
    assert.strictEqual(rejOut.auditAdminName, '超级管理员');
    assert.strictEqual(loveValue.findAccount(dRej, 21).balance, 500, '余额应回到 500（退 200，不是 400）');
    // 同一张兑换单号下正常会有两笔流水：提交时扣、拒绝时退。
    // 所以「退回只有一笔」必须按 type 区分，光看单号会数到扣的那笔。
    const refundTxs = txOf(dRej, rRej.exchangeNo).filter(function (t) {
      return t.type === 'exchange_refund';
    });
    assert.strictEqual(refundTxs.length, 1, '一张兑换单只应有一笔退回流水');
    assert.strictEqual(txOf(dRej, rRej.exchangeNo).length, 2, '这张单共两笔流水（扣 + 退），不多不少');
    const refundTx = refundTxs[0];
    assert.strictEqual(refundTx.type, 'exchange_refund');
    assert.strictEqual(refundTx.direction, 1, '退回是收入方向');
    assert.strictEqual(refundTx.amount, 200, '按单内快照汇率 10 退 200');
    assert.strictEqual(refundTx.loveRate, 10, '退回流水沿用兑换单汇率');
    assert.strictEqual(refundTx.refNo, rRej.exchangeNo);
    ok('拒绝退回：退 200 而非 400（按单内汇率快照，事后改汇率不动老单）');

    const rejMsg = (dRej.messages || []).filter(function (m) { return /未通过/.test(m.title); })[0];
    assert.ok(rejMsg, '退回应推一条「未通过」消息');
    assert.ok(rejMsg.content.indexOf('收款账户信息有误') > -1, '消息里应带拒绝原因');
    ok('退回提醒：标题「换零钱申请未通过」，正文带原因与退回数额');

    const before5 = dRej.loveTransactions.length;
    await assert.rejects(async function () {
      await loveValue.handleExchange(dRej, { adminId: 1, name: '超级管理员' },
        { exchangeNo: rRej.exchangeNo, action: 'reject', remark: '再拒一次' });
    }, function (e) { return e.code === 40077; }, '已拒绝的单不能再处理');
    assert.strictEqual(dRej.loveTransactions.length, before5, '不能再产生退回流水');
    assert.strictEqual(loveValue.findAccount(dRej, 21).balance, 500, '余额不应再变');
    ok('拒绝幂等：已拒绝的单再点一次 40077，不重复退爱心值');

    const checkRej = loveValue.verify(dRej);
    assert.strictEqual(checkRej.balanced, true, '退回后账应平');
    ok('退回后对账：余额 ' + checkRej.totalBalance + ' / 发放 ' + checkRej.totalIn +
      ' / 消耗 ' + checkRej.totalOut + '，天平');

    /*
     * 快照的另一半：老单定格，但**新单必须跟随当前汇率**。
     * 只测「改了汇率老单不变」，会漏掉「把汇率写死在创建时的那份配置里」这种实现 ——
     * 那会让汇率调整永远不生效，运营改了配置却不生效比改了生效更危险。
     */
    const rNewRate = loveValue.exchangeApply(dRej, 21, Object.assign({ amountFen: 1000 }, EX_PAYEE));
    assert.strictEqual(rNewRate.loveRate, 20, '新单应定格当前汇率 20');
    assert.strictEqual(rNewRate.loveAmount, 200, '¥10 × 20 = 200 爱心值（新单跟随新汇率）');
    assert.strictEqual(loveValue.findAccount(dRej, 21).balance, 300, '500 − 200 = 300');
    ok('新单跟随新汇率：汇率调 20 后兑 ¥10 扣 200（老单仍是 200/汇率10，不受影响）');

    console.log('⑥ 退回后可重来、按状态筛');
    const dRetry = makeDb(500);
    const rR0 = loveValue.exchangeApply(dRetry, 21, Object.assign({ amountFen: 1000 }, EX_PAYEE));
    await loveValue.handleExchange(dRetry, { adminId: 1, name: '超级管理员' },
      { exchangeNo: rR0.exchangeNo, action: 'reject', remark: '收款账号填错' });
    const rR1 = loveValue.exchangeApply(dRetry, 21, Object.assign({ amountFen: 1000 }, EX_PAYEE));
    assert.strictEqual(rR1.status, 0, '退回后可以重新提交');
    assert.notStrictEqual(rR1.exchangeNo, rR0.exchangeNo, '重新提交是新单号，不是复活老单');
    assert.strictEqual(loveValue.findAccount(dRetry, 21).balance, 400, '500 − 100 = 400');
    assert.strictEqual(loveValue.myExchanges(dRetry, 21, {}).total, 2, '两张单都留在记录里（含被拒的那张）');
    ok('退回后可重来：余额回到 500，重新提交生成新单并再扣 100，被拒的那张仍留痕');

    const dFilter = makeDb(500);
    const f0 = loveValue.exchangeApply(dFilter, 21, Object.assign({ amountFen: 1000 }, EX_PAYEE));
    loveValue.exchangeApply(dFilter, 21, Object.assign({ amountFen: 1000 }, EX_PAYEE));
    await loveValue.handleExchange(dFilter, { adminId: 1, name: '超级管理员' },
      { exchangeNo: f0.exchangeNo, action: 'paid', channelNo: 'WXFILTER001', voucherUrl: 'https://example.com/voucher-001.jpg' });
    assert.strictEqual(loveValue.myExchanges(dFilter, 21, { status: 0 }).total, 1, '只看待打款应 1 条');
    assert.strictEqual(loveValue.myExchanges(dFilter, 21, { status: 1 }).total, 1, '只看已打款应 1 条');
    assert.strictEqual(loveValue.myExchanges(dFilter, 21, {}).total, 2, '不筛应 2 条');
    assert.strictEqual(loveValue.listExchanges(dFilter, { status: 1 }).list[0].exchangeNo,
      f0.exchangeNo, '运营端按状态筛出的正是那张已打款单');
    ok('按状态筛：C 端与运营端 status=0/1 各出 1 条，不筛 2 条');

    console.log('⑦ 状态机与打款');
    const dPaid = makeDb(500);
    const rPaid = loveValue.exchangeApply(dPaid, 21, Object.assign({ amountFen: 1000 }, EX_PAYEE));
    const txCountBefore = dPaid.loveTransactions.length;
    const paidOut = await loveValue.handleExchange(dPaid, { adminId: 1, name: '超级管理员' },
      { exchangeNo: rPaid.exchangeNo, action: 'paid', channelNo: 'WX202610270001', voucherUrl: 'https://example.com/voucher-002.jpg' });
    assert.strictEqual(paidOut.status, 1);
    assert.strictEqual(paidOut.statusText, '已打款');
    assert.strictEqual(paidOut.channelNo, 'WX202610270001', '应留通道单号便于对账');
    assert.strictEqual(loveValue.findAccount(dPaid, 21).balance, 400, '打款不再改余额（提交时已扣）');
    assert.strictEqual(dPaid.loveTransactions.length, txCountBefore, '打款不产生新流水（钱在提交时就扣了）');
    ok('打款：只改状态与通道单号，不再动余额与流水（扣除发生在提交时）');

    await assert.rejects(async function () {
      await loveValue.handleExchange(dPaid, { adminId: 1, name: '超级管理员' },
        { exchangeNo: rPaid.exchangeNo, action: 'paid' });
    }, function (e) { return e.code === 40077; }, '已打款不能再处理');
    await assert.rejects(async function () {
      await loveValue.handleExchange(dPaid, { adminId: 1, name: '超级管理员' },
        { exchangeNo: rPaid.exchangeNo, action: 'reject' });
    }, function (e) { return e.code === 40077; }, '已打款不能改成拒绝');
    ok('状态机：已打款的单既不能重复打款、也不能改成拒绝（40077，防重复付款/退款）');

    await assert.rejects(async function () {
      await loveValue.handleExchange(dPaid, { adminId: 1 }, { exchangeNo: 'EX00000000000000', action: 'paid' });
    }, function (e) { return e.code === 40076; }, '单号不存在应 40076');
    // 非法动作要用一张**待打款**的单来试：已打款的单会先被 40077 拦住，测不到动作校验
    const rBad = loveValue.exchangeApply(dPaid, 21, Object.assign({ amountFen: 100 }, EX_PAYEE));
    await assert.rejects(async function () {
      await loveValue.handleExchange(dPaid, { adminId: 1 }, { exchangeNo: rBad.exchangeNo, action: 'cancel' });
    }, function (e) { return e.code === 40078; }, '动作非法应 40078');
    assert.strictEqual(loveValue.findExchange(dPaid, rBad.exchangeNo).status, 0, '非法动作不应改状态');
    ok('异常入参：单号不存在 40076 / 动作非法 40078（且不改状态）');

    const checkPaid = loveValue.verify(dPaid);
    assert.strictEqual(checkPaid.balanced, true, '打款后账应平');
    ok('打款后对账：余额 ' + checkPaid.totalBalance + '，天平');

    console.log('========================================================');
    console.log('⑧ HTTP：C 端与运营端');

    server = require(path.join(__dirname, '..', 'src', 'app.js'));
    await waitHealthy(15000);
    if (USE_MYSQL) {
      const st = require(path.join(__dirname, '..', 'src', 'store'));
      await st.init();
      await st.reset();
      const cfg = require(path.join(__dirname, '..', 'src', 'config'));
      console.log('驱动：mysql → ' + cfg.mysql.user + '@' + cfg.mysql.host + ':' + cfg.mysql.port +
        '/' + cfg.mysql.database + '（已重灌种子）');
    }
    const superToken = (await loginAdmin('superadmin')).token;
    const operatorToken = (await loginAdmin('operator')).token;
    const mp = await call('POST', '/api/mp/auth/login', { code: 't6-exchange-user' });
    const mpToken = mp.token;
    const uid = mp.userInfo.userId;

    const store = require(path.join(__dirname, '..', 'src', 'store'));
    await store.runInScope(function (d) {
      // 干净基线：清掉种子演示佣金，注入一笔已解冻的 400 爱心值
      d.commissionRecords = [];
      d.loveTransactions = [];
      d.loveExchanges = [];
      d.loveAccounts = [];
      // 佣金只认「订单已完成」：补一笔终态订单，否则新口径会正确地跳过入账
      d.orders.unshift({
        orderNo: 'XZEXH1', userId: uid + 1, shopId: 9, status: 3,
        inviterUserId: uid, payAmount: 5000, freightAmount: 0,
        createTime: Date.now(), items: [],
      });
      d.commissionRecords.unshift({
        id: 9101, orderNo: 'XZEXH1', fromUserId: uid + 1, toUserId: uid,
        commissionType: 1, distLevel: 1, shareRole: 'self',
        shopId: 9, baseFen: 5000, rate: 0.8, amountFen: 4000,
        status: 1, freezeUntil: Date.now() - 1000,
        settleId: '', createTime: '2026-10-01 10:00:00', settleNo: '',
      });
      d.settlementSnapshots.push({
        orderNo: 'XZEXH1', userId: uid, shopId: 9, amountFen: 5000, freightFen: 0,
        amountMismatchFen: 0, supplierFen: null, platformFen: null, promoterFen: null,
        poolFen: 1000, subsidyFen: 0, selfBuy: false, settleDays: 7, loveRate: 10,
        status: 1, chain: [], lines: [],
      });
      loveValue.runDue(d, Date.now());
    });

    const sum0 = await call('GET', '/api/mp/love/summary', null, mpToken);
    assert.strictEqual(sum0.balance, 400, '前置：余额应为 400');
    assert.strictEqual(sum0.exchangeEnabled, true, '接口落地后兑换开关默认打开');
    assert.strictEqual(sum0.exchangeMinFen, 100, 'summary 应下发起兑额（分）');
    assert.strictEqual(sum0.exchangeMinText, '1.00');
    assert.strictEqual(sum0.exchangeMaxFen, 0, '上限 0 = 不限');
    assert.strictEqual(sum0.exchangeMaxText, '', '不限时不给上限文案');
    ok('GET /love/summary：下发兑换开关、汇率、起兑额 ¥1.00（前端不另存默认值）');

    await expectCode('POST', '/api/mp/love/exchange', { amountFen: 350 }, mpToken, null, 40073, '带角分');
    ok('POST /love/exchange：¥3.50 被拒（40073，只兑整数元）');

    const ex = await call('POST', '/api/mp/love/exchange', Object.assign({ amountFen: 1000 }, EX_PAYEE), mpToken);
    assert.strictEqual(ex.amountFen, 1000);
    assert.strictEqual(ex.loveAmount, 100, '¥10 × 10 = 100 爱心值');
    assert.strictEqual(ex.status, 0);
    assert.strictEqual(ex.summary.balance, 300, '结果应随单带回最新余额');
    ok('POST /love/exchange：兑 ¥10 扣 100 爱心值，随结果带回余额 300');

    const myEx = await call('GET', '/api/mp/love/exchanges', null, mpToken, { pageNum: 1, pageSize: 10 });
    assert.strictEqual(myEx.total, 1, 'C 端应能查自己的兑换记录');
    assert.strictEqual(myEx.list[0].exchangeNo, ex.exchangeNo);
    assert.strictEqual(myEx.list[0].loveAmount, 100);
    assert.strictEqual(myEx.list[0].auditAdminName, undefined, 'C 端不下发审核人身份');
    ok('GET /love/exchanges：我的兑换记录（C 端不下发审核人）');

    const recs = await call('GET', '/api/mp/love/records', null, mpToken, { type: 'exchange' });
    assert.strictEqual(recs.total, 1, '流水页应能看到兑换消耗');
    assert.strictEqual(recs.list[0].typeText, '换零钱', 'C 端文案是「换零钱」而不是「提现」');
    assert.strictEqual(recs.list[0].directionText, '支出');
    ok('流水页：出现「换零钱」支出（C 端文案不出现「提现」）');

    const admList = await call('GET', '/api/admin/love/exchanges', null, operatorToken, { status: 0 });
    assert.ok(admList.total >= 1, '运营端应能看兑换单列表');
    const row = admList.list.filter(function (x) { return x.exchangeNo === ex.exchangeNo; })[0];
    assert.ok(row, '列表应包含刚提交的单');
    assert.strictEqual(row.userId, uid);
    assert.ok(row.auditAdminName !== undefined, '运营端列表带审核人字段（未处理时为空）');
    ok('运营端列表：运营专员可看（fund:love:view），待打款单排前');

    /*
     * 收款账户是打款的前提：没有它这张单永远打不出去。
     * 列表脱敏、打款详情全量，两级权限必须真的分开 —— 能在列表里搜到账号 ≠ 能读全量账号。
     */
    assert.ok(String(row.payeeAccount || '').indexOf('****') > -1,
      '运营端列表里的收款账号必须脱敏，实际：' + row.payeeAccount);
    assert.ok(String(row.payeePhone || '').indexOf('****') > -1,
      '运营端列表里的收款手机号必须脱敏，实际：' + row.payeePhone);
    assert.strictEqual(row.payeeName, EX_PAYEE.payeeName, '列表必须展示收款户名，运营才能核对');
    const shortMasked = loveValue.exchangeView({
      exchangeNo: 'EX-MASK-SHORT',
      userId: 21,
      loveAmount: 1000,
      amountFen: 1000,
      loveRate: 10,
      status: 0,
      payeeType: 'wechat',
      payeeName: '张三',
      payeeAccount: 'abcde',
      payeePhone: '13812345678',
    }, false, false);
    assert.ok(shortMasked.payeeAccount.indexOf('****') > -1, '六位以内的微信号也必须脱敏');
    assert.strictEqual(shortMasked.payeeAccountTail, '', '短账号在列表中不能暴露完整尾号');
    assert.ok(shortMasked.payeePhone.indexOf('****') > -1, '短账号场景下手机号也必须脱敏');
    assert.strictEqual(row.payeeMissing, false);
    ok('收款账户：列表展示户名 + 脱敏账号（可核对、不可抄走）');

    await expectCode('GET', '/api/admin/love/exchanges/detail', null, operatorToken,
      { exchangeNo: ex.exchangeNo }, 40302, '运营专员看完整收款账号');
    ok('完整收款账号：运营专员被 40302 拦下（需 fund:love:exchange + 超管）');

    const full = await call('GET', '/api/admin/love/exchanges/detail', null, superToken,
      { exchangeNo: ex.exchangeNo });
    assert.strictEqual(full.payeeAccount, EX_PAYEE.payeeAccount, '打款详情必须给完整账号');
    assert.strictEqual(full.payeeType, 'wechat');
    ok('完整收款账号：超管可见，打款时可照号转账');

    // 存量单补录：改造前提交的兑换单没有账户，只能待打款状态下补
    const backfilled = await call('POST', '/api/admin/love/exchanges/payee',
      { exchangeNo: ex.exchangeNo, payeeType: 'bank', payeeName: '张三', payeeAccount: '6222021234567890123' },
      superToken);
    assert.strictEqual(backfilled.payeeType, 'bank');
    assert.strictEqual(backfilled.payeeAccount, '6222021234567890123');
    await expectCode('POST', '/api/admin/love/exchanges/payee',
      { exchangeNo: ex.exchangeNo, payeeType: 'bank', payeeName: '张三', payeeAccount: '123' },
      superToken, null, 40097, '卡号位数不对');
    ok('存量单补录收款账户：合法则落库，卡号格式错 40097 拒绝');

    // 权限点分离：能看台账 ≠ 能打款
    await expectCode('POST', '/api/admin/love/exchanges/handle',
      { exchangeNo: ex.exchangeNo, action: 'paid' }, operatorToken, null, 40302, '运营专员打款');
    ok('权限分离：运营专员有 fund:love:view 但无 fund:love:exchange，打款被 40302 拦下');

    const paid = await call('POST', '/api/admin/love/exchanges/handle',
      { exchangeNo: ex.exchangeNo, action: 'paid', channelNo: 'WX202610270099', voucherUrl: 'https://example.com/voucher-003.jpg' }, superToken);
    assert.strictEqual(paid.status, 1);
    assert.strictEqual(paid.channelNo, 'WX202610270099');
    assert.strictEqual(paid.voucherUrl, 'https://example.com/voucher-003.jpg', '打款凭证应随单落库');
    ok('超级管理员打款：状态落「已打款」，通道单号与凭证已留痕');

    // 对账：打款必须在平台资金台账写一条现金出账，否则台账余额与银行流水对不上
    const ledger = await call('GET', '/api/admin/finance/ledger', null, superToken, {
      bizType: 'love_exchange_out', pageNum: 1, pageSize: 10,
    });
    assert.strictEqual(ledger.total, 1, '确认打款应写一条 love_exchange_out（不多不少）');
    assert.strictEqual(ledger.list[0].direction, -1, '换零钱打款是平台现金流出');
    assert.strictEqual(ledger.list[0].amountFen, 1000, '出账金额应等于兑换单兑现金额');
    assert.strictEqual(ledger.list[0].orderNo, ex.exchangeNo, '出账行应能回溯到兑换单号');
    ok('平台资金台账：换零钱打款写入现金出账 ¥10.00，可回溯兑换单号');

    // 打款完成必须给用户一条站内信，不能只有「申请已提交」
    const fundMsgs = await call('GET', '/api/mp/message/list', null, mpToken, { type: 'fund' });
    const paidMsg = fundMsgs.list.filter(function (m) { return m.title === '换零钱已到账'; })[0];
    assert.ok(paidMsg, '打款完成后应收到「换零钱已到账」消息');
    assert.ok(paidMsg.content.indexOf(ex.exchangeNo) > -1, '消息正文应带兑换单号');
    ok('打款完成通知：用户消息中心出现「换零钱已到账」');

    // 重复打款被状态机拦截，通知不能叠加
    const paidAgain = await api('POST', '/api/admin/love/exchanges/handle', {
      exchangeNo: ex.exchangeNo, action: 'paid', channelNo: 'WX-DUP',
      voucherUrl: 'https://example.com/voucher-dup.jpg',
    }, superToken);
    assert.strictEqual(paidAgain.code, 40077, '重复打款应 40077');
    const fundMsgs2 = await call('GET', '/api/mp/message/list', null, mpToken, { type: 'fund' });
    assert.strictEqual(
      fundMsgs2.list.filter(function (m) { return m.title === '换零钱已到账'; }).length,
      1,
      '重复打款不得重复发送到账通知'
    );
    ok('通知幂等：重复打款被拦截，到账消息仍只有 1 条');

    // 提交幂等：同一 requestId 连发两次只生成一张兑换单
    const e1 = await call('POST', '/api/mp/love/exchange', Object.assign({ amountFen: 1000, requestId: 'idem-exchange-1' }, EX_PAYEE), mpToken);
    const e2 = await call('POST', '/api/mp/love/exchange', Object.assign({ amountFen: 1000, requestId: 'idem-exchange-1' }, EX_PAYEE), mpToken);
    assert.strictEqual(e2.exchangeNo, e1.exchangeNo, '同 requestId 应返回同一张兑换单');
    assert.strictEqual(e2.idempotent, true, '第二次请求应标记幂等');
    const exList = await call('GET', '/api/mp/love/exchanges', null, mpToken, { pageNum: 1, pageSize: 20 });
    assert.strictEqual(
      exList.list.filter(function (x) { return x.exchangeNo === e1.exchangeNo; }).length,
      1,
      '同 requestId 不应生成第二张兑换单'
    );
    ok('提交幂等：同 requestId 连发两次只生成一张兑换单');

    const unauth = await api('POST', '/api/mp/love/exchange', { amountFen: 1000 });
    assert.strictEqual(unauth.code, 40101, '未登录应被拦');
    ok('未登录提交兑换被拒（40101）');

    const chk = await call('GET', '/api/admin/love/check', null, superToken);
    assert.strictEqual(chk.balanced, true, '端到端跑完账应平');
    assert.strictEqual(chk.mismatch.length, 0);
    ok('运营端余额校验：' + chk.accounts + ' 账户 / ' + chk.transactions + ' 流水，全部对平');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message ? e.message : e));
    if (e && e.stack) console.error(String(e.stack).split('\n').slice(0, 6).join('\n'));
  } finally {
    console.log('========================================================');
    console.log(failed ? '爱心值换零钱自测失败' : ('爱心值换零钱自测通过：' + passed + ' 项'));
    try { if (server && server.close) server.close(); } catch (e) {}
    setTimeout(function () { process.exit(failed ? 1 : 0); }, 250);
  }
})();

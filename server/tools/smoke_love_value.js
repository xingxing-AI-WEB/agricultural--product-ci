process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * 爱心值账户与流水自测（T5）
 *
 * 覆盖：
 *   ① 10:1 换算（分 → 爱心值）
 *   ② 佣金冻结期满 → 按份额 ×10 计入；未到期不计入
 *   ③ 退款失效的佣金永不产生爱心值
 *   ④ 上级推荐奖励来源类型单列
 *   ⑤ 自购抵扣**不**折算爱心值（抵扣已用现金给过，同一份钱不重复发）
 *   ⑥ 买货赠送**已下线**（2026-11-02）：默认不发放，老配置残留系数也不发放
 *   ⑦ 签到积分分桶：不可换零钱，捐赠优先消耗签到积分
 *   ⑧ 幂等：重复跑不重复入账；到账提醒；余额 = 累计发放 − 累计消耗
 *   ⑨ 退款回收：已入账的原路收回、幂等、未解冻不回收、负余额算异常
 *   ⑩ HTTP：C 端余额/流水、运营端台账与余额校验、未登录拦截
 *
 * 用法：node tools/smoke_love_value.js
 */

const assert = require('assert');
const path = require('path');
const os = require('os');

const PORT = 8799;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-love-smoke-' + Date.now());

process.env.PORT = String(PORT);
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
  if (!process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_youxuan_smoke';
} else {
  process.env.XZ_DATA_DIR = DATA_DIR;
  process.env.DB_DRIVER = 'json';
}
process.env.XZ_JWT_SECRET = 'love-smoke-secret';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';

const loveValue = require(path.join(__dirname, '..', 'src', 'loveValue.js'));
const E = require(path.join(__dirname, '..', 'src', 'config.js')).BIZ.enums;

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
  assert.strictEqual(r.code, 0, url + ' 应成功，实际：' + r.message);
  return r.data;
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

const DAY = 24 * 3600 * 1000;

function makeDb() {
  return {
    orders: [],
    commissionRecords: [],
    settlementSnapshots: [],
    loveAccounts: [],
    loveTransactions: [],
    settlementConfigs: [],
    farmers: [{ farmerId: 1, userId: 9, certStatus: 1, name: '测试农户' }],
    seq: { commission: 0, loveTx: 0 },
    user: { userId: 1 },
  };
}

function mkCommission(no, toUserId, amountFen, opts) {
  const o = opts || {};
  return {
    id: 1,
    orderNo: no,
    fromUserId: o.fromUserId || 2,
    toUserId: toUserId,
    commissionType: E.commissionType.DIST,
    distLevel: 1,
    shareRole: o.shareRole || 'self',
    shopId: 9,
    baseFen: amountFen,
    rate: 0.8,
    amountFen: amountFen,
    status: o.status === undefined ? E.commissionStatus.FROZEN : o.status,
    freezeUntil: o.freezeUntil === undefined ? Date.now() - 1000 : o.freezeUntil,
    settleId: '',
    createTime: '2026-10-01 10:00:00',
    settleNo: '',
  };
}

function mkSnap(no, userId, opts) {
  const o = opts || {};
  return {
    orderNo: no,
    userId: userId,
    shopId: 9,
    amountFen: o.amountFen === undefined ? 10000 : o.amountFen,
    freightFen: 0,
    amountMismatchFen: 0,
    supplierFen: 7000,
    platformFen: 1000,
    promoterFen: 2000,
    poolFen: 2000,
    subsidyFen: o.subsidyFen || 0,
    selfBuy: !!o.selfBuy,
    settleDays: o.settleDays === undefined ? 7 : o.settleDays,
    loveRate: o.loveRate === undefined ? 10 : o.loveRate,
    status: 1,
    chain: [],
    lines: [],
  };
}

function mkOrder(no, userId, receiveDaysAgo) {
  const t = Date.now() - (receiveDaysAgo || 0) * DAY;
  return {
    orderNo: no,
    userId: userId,
    status: E.orderStatus.DONE,
    totalAmount: 10000,
    freightAmount: 0,
    payAmount: 10000,
    receiveTime: t,
    finishTime: t,
  };
}

(async function run() {
  let failed = null;
  let server = null;
  try {
    console.log('爱心值账户与流水自测（T5）');
    console.log('========================================================');
    console.log('① 10:1 换算');

    assert.strictEqual(loveValue.loveOfFen(1600, 10), 160, '¥16.00 × 10 = 160 爱心值');
    assert.strictEqual(loveValue.loveOfFen(2000, 20), 400, '¥20.00 × 20 = 400 爱心值');
    assert.strictEqual(loveValue.loveOfFen(8, 10), 0.8, '¥0.08 × 10 = 0.8 爱心值，不得取整丢失');
    assert.strictEqual(loveValue.loveOfFen(2, 10), 0.2, '¥0.02 × 10 = 0.2 爱心值，不得取整丢失');
    assert.strictEqual(loveValue.loveOfFen(0, 10), 0, '金额 0 不产生爱心值');
    assert.strictEqual(loveValue.loveOfFen(1600, 0), 0, '汇率为 0 不产生爱心值');
    const dFraction = makeDb();
    loveValue.credit(dFraction, {
      userId: 16, type: loveValue.TX_TYPE.COMMISSION,
      amount: 0.8, refNo: 'XZLV-FRACTION-SELF',
    });
    loveValue.credit(dFraction, {
      userId: 17, type: loveValue.TX_TYPE.REFERRAL,
      amount: 0.2, refNo: 'XZLV-FRACTION-UP',
    });
    assert.strictEqual(loveValue.summaryOf(dFraction, 16).balance, 0.8, '小额本人佣金应按 0.8 到账');
    assert.strictEqual(loveValue.summaryOf(dFraction, 17).balance, 0.2, '小额推荐奖励应按 0.2 到账');
    assert.strictEqual(loveValue.verify(dFraction).balanced, true, '小数爱心值账实必须平衡');
    ok('换算：分 × 汇率 ÷ 100，保留两位小数（¥16→160；¥0.08→0.8；¥0.02→0.2）');

    console.log('② 佣金冻结期满计入');
    const d1 = makeDb();
    d1.orders.push(mkOrder('XZLV01', 7, 1));
    d1.commissionRecords.push(mkCommission('XZLV01', 7, 1600));
    d1.settlementSnapshots.push(mkSnap('XZLV01', 7, { loveRate: 10 }));
    let r1 = loveValue.runDue(d1, Date.now());
    assert.strictEqual(r1.commission, 1, '应入账 1 条卖货佣金');
    const acc7 = loveValue.findAccount(d1, 7);
    assert.strictEqual(acc7.balance, 160, '余额应为 160 爱心值');
    assert.strictEqual(acc7.totalIn, 160, '累计发放应为 160');
    const tx1 = d1.loveTransactions[0];
    assert.strictEqual(tx1.type, 'commission');
    assert.strictEqual(tx1.typeText, '卖货佣金');
    assert.strictEqual(tx1.direction, 1);
    assert.strictEqual(tx1.balanceAfter, 160);
    assert.strictEqual(tx1.loveRate, 10, '流水应留换算快照');
    assert.strictEqual(tx1.refNo, 'XZLV01');
    ok('解冻计入：佣金 ¥16.00 → 160 爱心值（含汇率快照与关联单号）');

    console.log('③ 未到期 / 已失效');
    const d2 = makeDb();
    d2.orders.push(mkOrder('XZLV02', 8, 0));
    d2.commissionRecords.push(mkCommission('XZLV02', 8, 1600, { freezeUntil: Date.now() + DAY }));
    loveValue.runDue(d2, Date.now());
    assert.strictEqual(loveValue.findAccount(d2, 8), null, '未到解冻点不应建账户');
    ok('冻结期未满：不产生爱心值（与佣金同步解冻）');

    const d3 = makeDb();
    d3.orders.push(mkOrder('XZLV03', 9, 1));
    d3.commissionRecords.push(mkCommission('XZLV03', 9, 1600, { status: E.commissionStatus.INVALID }));
    loveValue.runDue(d3, Date.now());
    assert.strictEqual(loveValue.findAccount(d3, 9), null, '失效佣金不应产生爱心值');
    ok('退款置失效的佣金：永不产生爱心值');

    console.log('④ 上级推荐奖励来源');
    const d4 = makeDb();
    d4.orders.push(mkOrder('XZLV04', 11, 1));
    d4.commissionRecords.push(mkCommission('XZLV04', 10, 400, { shareRole: 'upline' }));
    d4.settlementSnapshots.push(mkSnap('XZLV04', 11, {}));
    loveValue.runDue(d4, Date.now());
    const tx4 = d4.loveTransactions[0];
    assert.strictEqual(tx4.type, 'referral', '上级份额来源类型应为 referral');
    assert.strictEqual(tx4.typeText, '推荐奖励');
    assert.strictEqual(tx4.amount, 40, '¥4.00 × 10 = 40 爱心值');
    ok('上级份额来源单列「推荐奖励」（¥4.00 → 40 爱心值）');

    /*
     * ⑤ 自购抵扣不再折算爱心值（2026-10-27 拍板）
     *
     * 抵扣额就是佣金池全额，下单时已经以「少付现金」的形式给过买家；
     * 解冻时再折算一遍等于同一份钱发两次（100 元自购单：付 80 又拿回 20，实打 4 折）。
     * 这里断言「不产生任何 self_deduct 流水」，防止有人后来又把这段加回来。
     */
    console.log('⑤ 自购抵扣不入账');
    const d5 = makeDb();
    d5.orders.push(mkOrder('XZLV05', 12, 8));
    d5.settlementSnapshots.push(mkSnap('XZLV05', 12, { selfBuy: true, subsidyFen: 512 }));
    const r5 = loveValue.runDue(d5, Date.now());
    assert.strictEqual(r5.selfDeduct, 0, '自购抵扣不入账（抵扣已用现金给过）');
    const txs5 = d5.loveTransactions.filter(function (x) { return x.type === 'self_deduct'; });
    assert.strictEqual(txs5.length, 0, '不应产生任何 self_deduct 流水（红线）');
    assert.strictEqual(loveValue.findAccount(d5, 12), null, '自购单不产生任何爱心值');
    ok('自购抵扣：只减现金不打折上折（红线保留），且不再有任何额外积分');

    /*
     * ⑥ 买货赠送已下线（2026-11-02 产品决定删除）
     *
     * 曾经默认 10000bp（实付 100% 返值），在 10:1 汇率下等于 100% 返现，
     * 可被「买→返→换零钱→再买」循环套利。现在即使老配置里还留着系数，也不再发放。
     */
    console.log('⑥ 买货赠送已下线');
    const d75 = makeDb();
    d75.orders.push(mkOrder('XZLV07B', 14, 8));
    d75.settlementSnapshots.push(mkSnap('XZLV07B', 14, { amountFen: 10000 }));
    const r75 = loveValue.runDue(d75, Date.now());
    assert.strictEqual(r75.buyBonus, 0, '默认不再产生买货赠送');
    assert.strictEqual(d75.loveTransactions.length, 0, '不产生任何 buy_bonus 流水');
    ok('买货赠送默认值：实付 ¥100 不再返任何爱心值');

    const d8 = makeDb();
    d8.orders.push(mkOrder('XZLV08', 15, 8));
    d8.settlementSnapshots.push(mkSnap('XZLV08', 15, { amountFen: 10000 }));
    d8.settlementConfigs.push({
      id: 1, level: 1, scopeId: '0', version: 1,
      config: { buyLoveRateBp: 5000 }, operatorId: 0, operatorName: '', createTime: '',
    });
    const r8 = loveValue.runDue(d8, Date.now());
    assert.strictEqual(r8.buyBonus, 0, '老配置残留 50% 系数也不发放');
    assert.strictEqual(loveValue.findAccount(d8, 15), null, '不建账户、不产生待入账');
    ok('买货赠送下线：历史配置残留系数也不发放（不再套利）');

    /*
     * ⑦ 签到积分分桶（2026-11-02）：只可捐赠/公益时长，不可换零钱
     */
    console.log('⑦ 签到积分不可换零钱');
    const dGift = makeDb();
    loveValue.credit(dGift, { userId: 1, type: loveValue.TX_TYPE.DAILY_STAY, amount: 100, refNo: 'STAY-1-2026-11-02' });
    loveValue.credit(dGift, { userId: 1, type: loveValue.TX_TYPE.COMMISSION, amount: 10, refNo: 'C-1' });
    let sum9 = loveValue.summaryOf(dGift, 1);
    assert.strictEqual(sum9.balance, 110);
    assert.strictEqual(sum9.giftBalance, 100, '签到积分单独记账');
    assert.strictEqual(sum9.exchangeableBalance, 10, '可兑部分只有佣金 10');
    let code9 = 0;
    try {
      // 收款方式校验（40080）已前置，这里必须带合法收款信息，才能测到分桶拦截 40090。
      loveValue.exchangeApply(dGift, 1, {
        amountFen: 500, payeeType: 'wechat', payeeName: '测试用户', payeeAccount: 'smoke-wechat-01',
      });
    } catch (e) { code9 = e.code; }
    assert.strictEqual(code9, 40090, '签到积分不可换零钱，应 40090');
    ok('兑换拦截：总余额 110，但签到积分 100 不可兑 → 40090');

    loveValue.donateApply(dGift, 1, { amount: 50, targetFarmerId: 1, agreementAccepted: true });
    sum9 = loveValue.summaryOf(dGift, 1);
    assert.strictEqual(sum9.balance, 60);
    assert.strictEqual(sum9.giftBalance, 50, '捐赠优先消耗签到积分');
    assert.strictEqual(sum9.exchangeableBalance, 10, '可兑部分不被捐赠动用');
    const farmerSum = loveValue.summaryOf(dGift, 9);
    assert.strictEqual(farmerSum.welfareBalance, 40, '签到来源捐赠按 80% 进农户公益桶');
    assert.strictEqual(farmerSum.exchangeableBalance, 0, '公益积分不可换零钱');
    ok('捐赠：优先扣签到积分（100→50），可兑部分保持 10；农户得 40 公益积分');

    // 收款账户是换零钱的硬前提：没账户的单运营打不出去，所以服务端必须拦
    const PAYEE = { payeeType: 'wechat', payeeName: '张三', payeeAccount: 'zhangsan_wx', payeePhone: '13800001111' };

    let noPayeeCode = 0;
    try { loveValue.exchangeApply(dGift, 1, { amountFen: 100 }); } catch (e) { noPayeeCode = e.code; }
    assert.strictEqual(noPayeeCode, 40095, '缺收款方式应拒绝，不能生成打不出去的死单');

    let badBankCode = 0;
    try {
      loveValue.exchangeApply(dGift, 1, { amountFen: 100, payeeType: 'bank', payeeName: '张三', payeeAccount: '123' });
    } catch (e) { badBankCode = e.code; }
    assert.strictEqual(badBankCode, 40097, '银行卡号位数不对应拒绝');
    ok('收款账户校验：缺方式 40095、卡号格式 40097');

    const applied = loveValue.exchangeApply(dGift, 1, Object.assign({ amountFen: 100 }, PAYEE));
    assert.strictEqual(applied.payeeName, '张三', '兑换单应带回收款人');
    assert.strictEqual(applied.payeeType, 'wechat');
    assert.ok(loveValue.findExchange(dGift, applied.exchangeNo).payeeAccount === 'zhangsan_wx', '收款账号必须落库');
    ok('收款账户随单落库：户名 / 方式 / 账号均可查');

    sum9 = loveValue.summaryOf(dGift, 1);
    assert.strictEqual(sum9.balance, 50);
    assert.strictEqual(sum9.giftBalance, 50);
    assert.strictEqual(sum9.exchangeableBalance, 0);
    assert.strictEqual(loveValue.verify(dGift).balanced, true, '分桶后账仍平');
    ok('兑换：只扣可兑部分 10，签到积分 50 原样保留，账实相符');

    // 运营端视图：列表脱敏、打款详情全量 —— 不能只靠前端自觉
    const listRow = loveValue.listExchanges(dGift, { status: 'all' }).list.filter(function (x) {
      return x.exchangeNo === applied.exchangeNo;
    })[0];
    assert.ok(listRow.payeeAccount.indexOf('****') > -1, '列表里的收款账号必须脱敏');
    assert.strictEqual(listRow.payeeMissing, false);
    const fullRow = loveValue.exchangeDetail(dGift, applied.exchangeNo);
    assert.strictEqual(fullRow.payeeAccount, 'zhangsan_wx', '打款详情必须给完整账号');
    ok('脱敏分级：列表脱敏、打款详情全量');

    console.log('⑧ 幂等、到账提醒与余额校验');

    // 到账提醒：解冻发生在定时扫描里，用户不会在看某个页面时"顺手发现"，
    // 所以每笔入账必须配一条站内消息，否则推广员永远不知道自己赚到了。
    const fundMsgs = (d1.messages || []).filter(function (m) { return m.type === 'fund'; });
    const inTxs = d1.loveTransactions.filter(function (t) { return t.direction === 1; });
    assert.ok(inTxs.length > 0, '本用例应已产生入账流水');
    assert.strictEqual(fundMsgs.length, inTxs.length, '每笔入账应有一条到账提醒');
    assert.ok(/爱心值 \+\d+/.test(fundMsgs[0].title), '提醒标题应形如「卖货佣金 爱心值 +585」，实际：' + fundMsgs[0].title);
    assert.ok(fundMsgs[0].content.indexOf('折算入账') > -1, '正文应说明折算口径');
    assert.strictEqual(fundMsgs[0].read, false, '新消息应为未读');
    assert.ok(fundMsgs[0].userId > 0, '消息应带收件人（受益推广员，不是当前登录用户）');
    ok('到账提醒：' + inTxs.length + ' 笔入账 → ' + fundMsgs.length + ' 条消息（「' + fundMsgs[0].title + '」）');

    const msgBefore = fundMsgs.length;
    const before = d1.loveTransactions.length;
    loveValue.runDue(d1, Date.now());
    loveValue.runDue(d1, Date.now());
    assert.strictEqual(d1.loveTransactions.length, before, '重复执行不应重复入账');
    assert.strictEqual(loveValue.findAccount(d1, 7).balance, 160, '余额不变');
    assert.strictEqual((d1.messages || []).filter(function (m) { return m.type === 'fund'; }).length,
      msgBefore, '幂等重跑不应重复推到账提醒');
    ok('幂等：重复跑扫描不重复入账、不重复推消息（userId + 来源 + 单号去重）');

    const check1 = loveValue.verify(d1);
    assert.strictEqual(check1.balanced, true, '正常数据应天平');
    assert.strictEqual(check1.mismatch.length, 0);
    ok('余额校验：账户数 ' + check1.accounts + ' / 流水 ' + check1.transactions + '，全部对平');

    // 人为制造不平，校验必须报出来
    d1.loveAccounts[0].balance += 999;
    const check2 = loveValue.verify(d1);
    assert.strictEqual(check2.balanced, false, '被篡改的余额应校验失败');
    assert.strictEqual(check2.mismatch.length, 1);
    assert.ok(check2.mismatch[0].reason, '不平项应带原因');
    d1.loveAccounts[0].balance -= 999;
    ok('不平可查出（余额被篡改时 mismatch 命中并带原因）');

    console.log('========================================================');
    console.log('⑨ 退款回收（客户 2026-10-26 拍板，取代旧「已发放不回冲」）');

    // 已解冻入账 → 退款 → 原路收回
    const d9 = makeDb();
    d9.orders.push(mkOrder('XZLV09', 16, 1));
    d9.commissionRecords.push(mkCommission('XZLV09', 16, 1600));
    loveValue.runDue(d9, Date.now());
    assert.strictEqual(loveValue.findAccount(d9, 16).balance, 160, '前置：应先入账 160');

    const rv9 = loveValue.revokeByOrder(d9, 'XZLV09');
    assert.strictEqual(rv9.count, 1, '应有 1 笔回收');
    assert.strictEqual(rv9.amount, 160, '回收金额应等于原入账额');
    const acc9 = loveValue.findAccount(d9, 16);
    assert.strictEqual(acc9.balance, 0, '回收后余额应回到 0');
    assert.strictEqual(acc9.totalIn, 160, '累计发放保持 160（入账记录不改）');
    assert.strictEqual(acc9.totalOut, 160, '累计消耗增加 160');

    const rt9 = d9.loveTransactions[0];
    assert.strictEqual(rt9.type, 'refund_reverse');
    assert.strictEqual(rt9.typeText, '退款回收');
    assert.strictEqual(rt9.direction, -1, '回收是支出方向');
    assert.strictEqual(rt9.amount, 160);
    assert.strictEqual(rt9.balanceAfter, 0);
    assert.strictEqual(rt9.loveRate, 10, '回收沿用原流水的汇率快照，不看今天的配置');
    assert.ok(rt9.remark.indexOf('XZLV09') > -1 && rt9.remark.indexOf('收回') > -1, '备注应写明单号与收回');
    assert.strictEqual(d9.loveTransactions.length, 2, '入账与回收各留一条（不抹掉历史）');
    ok('退款回收：160 爱心值原路收回，余额归 0（追加支出流水，历史不变）');

    const rv9b = loveValue.revokeByOrder(d9, 'XZLV09');
    assert.strictEqual(rv9b.count, 0, '重复回收应被幂等拦住');
    assert.strictEqual(loveValue.findAccount(d9, 16).balance, 0, '幂等重跑不应再扣');
    ok('回收幂等：(userId, refund_reverse, 单号:来源) 去重，重复调用不重复扣');

    const rmsg9 = (d9.messages || []).filter(function (m) { return /退款回收/.test(m.title); });
    assert.strictEqual(rmsg9.length, 1, '应推一条回收提醒');
    assert.ok(/爱心值 -160/.test(rmsg9[0].title), '提醒标题应形如「退款回收 爱心值 -160」，实际：' + rmsg9[0].title);
    ok('回收提醒已推送：' + rmsg9[0].title);

    const check9 = loveValue.verify(d9);
    assert.strictEqual(check9.balanced, true, '回收后账仍应对平');
    assert.strictEqual(check9.totalBalance, 0);
    ok('回收后对账：余额 0 / 发放 ' + check9.totalIn + ' / 消耗 ' + check9.totalOut + '，天平');

    // 未解冻就退款：没有流水可回收（佣金失效即永不产生）
    const d10 = makeDb();
    d10.orders.push(mkOrder('XZLV10', 17, 0));
    d10.commissionRecords.push(mkCommission('XZLV10', 17, 1600, { freezeUntil: Date.now() + DAY }));
    const rv10 = loveValue.revokeByOrder(d10, 'XZLV10');
    assert.strictEqual(rv10.count, 0, '未解冻的单没有流水，不应回收');
    assert.strictEqual(d10.loveTransactions.length, 0);
    ok('未解冻即退款：没有流水可回收（佣金置失效后永不产生）');

    // 一单多来源：买货赠送已下线，只剩佣金一条可回收
    const d11 = makeDb();
    d11.commissionRecords.push(mkCommission('XZLV11', 18, 1600));
    d11.orders.push(mkOrder('XZLV11', 18, 8));
    d11.settlementSnapshots.push(mkSnap('XZLV11', 18, { amountFen: 10000 }));
    loveValue.runDue(d11, Date.now());
    const rv11 = loveValue.revokeByOrder(d11, 'XZLV11');
    assert.strictEqual(rv11.count, 1, '买货赠送下线后只剩佣金 1 条可回收');
    assert.strictEqual(loveValue.findAccount(d11, 18).balance, 0, '佣金收回后余额归 0');
    ok('一单多来源（历史 buy_bonus 已下线）：佣金 160 回收一次，余额归 0');

    // 负余额要当异常报出来（扣成负数说明流水有问题，不能默默放过）
    const d12 = makeDb();
    d12.orders.push(mkOrder('XZLV12', 19, 1));
    d12.commissionRecords.push(mkCommission('XZLV12', 19, 1600));
    loveValue.runDue(d12, Date.now());
    loveValue.findAccount(d12, 19).balance -= 200; // 模拟「先花后撤」
    loveValue.findAccount(d12, 19).totalOut += 200;
    d12.seq.loveTx += 1;
    d12.loveTransactions.unshift({
      id: d12.seq.loveTx, userId: 19, type: 'exchange', typeText: '兑换消耗',
      direction: -1, directionText: '支出', amount: 200, balanceAfter: -40,
      baseFen: 0, loveRate: 0, refNo: '', remark: '测试：先兑后撤', createTime: '2026-10-26 10:00:00',
    });
    const rv12 = loveValue.revokeByOrder(d12, 'XZLV12');
    assert.strictEqual(rv12.overdraft.indexOf(19) > -1, true, '余额不足应记入 overdraft');
    const check12 = loveValue.verify(d12);
    assert.strictEqual(check12.balanced, false, '负余额应被判为异常');
    assert.ok(/余额为负/.test(check12.mismatch[0].reason), '原因应指出负余额，实际：' + check12.mismatch[0].reason);
    ok('负余额算异常：回收致透支时 verify 报「余额为负」，供运营人工核对');

    console.log('========================================================');
    console.log('⑩ HTTP：C 端与运营端');

    server = require(path.join(__dirname, '..', 'src', 'app.js'));
    await waitHealthy(15000);
    if (USE_MYSQL) {
      // 断言依赖种子事实，先重灌保证可重复（只在独立测试库上执行）
      const st = require(path.join(__dirname, '..', 'src', 'store'));
      await st.init();
      await st.reset();
      const cfg = require(path.join(__dirname, '..', 'src', 'config'));
      console.log('驱动：mysql → ' + cfg.mysql.user + '@' + cfg.mysql.host + ':' + cfg.mysql.port +
        '/' + cfg.mysql.database + '（已重灌种子）');
    }
    const superToken = (await loginAdmin('superadmin')).token;
    const operatorToken = (await loginAdmin('operator')).token;
    const mp = await call('POST', '/api/mp/auth/login', { code: 't5-love-user' });
    const mpToken = mp.token;
    const uid = mp.userInfo.userId;

    const store = require(path.join(__dirname, '..', 'src', 'store'));
    let credited = 0;
    await store.runInScope(function (d) {
      // 清掉种子里的演示佣金，保证本次断言只反映注入的两条
      d.commissionRecords = [];
      // 新口径只给「已完成」订单入账，补一笔终态订单
      d.orders.push({
        orderNo: 'XZLVH1', userId: uid, shopId: 9, status: E.orderStatus.DONE,
        payAmount: 5000, freightAmount: 0, receiveTime: Date.now(), createTime: Date.now(), items: [],
      });
      d.commissionRecords.unshift({
        id: 9001, orderNo: 'XZLVH1', fromUserId: uid + 1, toUserId: uid,
        commissionType: E.commissionType.DIST, distLevel: 1, shareRole: 'self',
        shopId: 9, baseFen: 5000, rate: 0.8, amountFen: 4000,
        status: E.commissionStatus.FROZEN, freezeUntil: Date.now() - 1000,
        settleId: '', createTime: '2026-10-01 10:00:00', settleNo: '',
      });
      d.commissionRecords.unshift({
        id: 9002, orderNo: 'XZLVH1', fromUserId: uid + 1, toUserId: uid + 2,
        commissionType: E.commissionType.DIST, distLevel: 1, shareRole: 'upline',
        shopId: 9, baseFen: 5000, rate: 0.2, amountFen: 1000,
        status: E.commissionStatus.INVALID, freezeUntil: Date.now() - 1000,
        settleId: '', createTime: '2026-10-01 10:00:00', settleNo: '',
      });
      d.settlementSnapshots.push({
        orderNo: 'XZLVH1', userId: uid, shopId: 9, amountFen: 5000, freightFen: 0,
        amountMismatchFen: 0, supplierFen: null, platformFen: null, promoterFen: null,
        poolFen: 1000, subsidyFen: 0, selfBuy: false, settleDays: 7, loveRate: 10,
        status: 1, chain: [], lines: [],
      });
      const r = loveValue.runDue(d, Date.now());
      credited = r.commission;
    });
    assert.strictEqual(credited, 1, '扫描应入账 1 条（失效那条跳过）');
    ok('扫描作业：入账 1 条，退款失效的上级份额被跳过');

    const sum = await call('GET', '/api/mp/love/summary', null, mpToken);
    assert.strictEqual(sum.balance, 400, '余额应为 ¥40.00 × 10 = 400');
    assert.strictEqual(sum.monthIn, 400, '本月累计应为 400');
    assert.strictEqual(sum.loveRate, 10, '应下发汇率');
    assert.strictEqual(sum.withdrawEnabled, false, '不开放提现（唯一出口是换零钱）');
    // L8（2026-12-15）：summary 必带有效期的展示字段（老字段不回归）
    assert.strictEqual(sum.loveExpireDays, 0, '默认不设有效期（0=永久）');
    assert.strictEqual(sum.expiringLove, 0, '未配置有效期时无临期提示');
    ok('GET /love/summary：余额 400 / 本月累计 400 / 汇率 10（提现关闭）');

    // 到账提醒必须真的能送到 C 端：解冻是扫描触发的，用户不会主动刷新爱心值页
    const msgs = await call('GET', '/api/mp/message/list', null, mpToken, { type: 'fund' });
    const hit = msgs.list.filter(function (m) { return m.title.indexOf('爱心值') > -1; })[0];
    assert.ok(hit, '消息中心应能读到爱心值到账提醒');
    assert.strictEqual(hit.read, false, '刚到账的提醒应为未读');
    assert.ok(msgs.unread >= 1, '未读计数应包含该提醒');
    ok('消息中心：fund 分类可见「' + hit.title + '」，未读 ' + msgs.unread + ' 条');

    const unauth = await api('GET', '/api/mp/love/summary');
    assert.strictEqual(unauth.code, 40101, '未登录应被拦（40101）');
    ok('未登录访问爱心值接口被拒（40101）');

    const recs = await call('GET', '/api/mp/love/records', null, mpToken, { pageNum: 1, pageSize: 10 });
    assert.strictEqual(recs.total, 1, '流水应 1 条');
    // C 端文案红线：不说「佣金」，同一笔流水在运营端台账仍是「卖货佣金」
    assert.strictEqual(recs.list[0].typeText, '卖货回馈');
    assert.ok(!/佣金/.test(recs.list[0].remark || ''), 'C 端备注不应出现「佣金」：' + recs.list[0].remark);
    assert.strictEqual(recs.list[0].directionText, '收入');
    const recsEmpty = await call('GET', '/api/mp/love/records', null, mpToken, { type: 'exchange' });
    assert.strictEqual(recsEmpty.total, 0, '按来源筛选应生效');
    // 前端流水页翻页时余额/累计不必再打一次 summary
    assert.ok(recs.summary, 'records 应随页返回 summary');
    assert.strictEqual(recs.summary.balance, 400, 'summary.balance 应与账户余额一致');
    assert.strictEqual(recs.summary.loveRate, 10);
    ok('GET /love/records：分页与来源筛选生效（随页返回 summary）');

    const accounts = await call('GET', '/api/admin/love/accounts', null, operatorToken, { pageNum: 1, pageSize: 20 });
    assert.ok(accounts.total >= 1, '运营端应能看账户列表');
    const mine = accounts.list.filter(function (a) { return a.userId === uid; })[0];
    assert.strictEqual(mine.balance, 400);
    assert.strictEqual(mine.balanced, true, '账户自身应天平');
    assert.ok(mine.nickname, '账户列表必须带昵称，运营才能把 ID 和人对上');
    ok('运营端账户列表（运营专员可看，账户标记已对平、带昵称）');

    // 发放弹窗选人：运营通常只知道昵称，必须能检索到对应的小程序用户 ID
    const userLookup = await call('GET', '/api/admin/love/users', null, operatorToken,
      { keyword: String(uid), pageNum: 1, pageSize: 20 });
    assert.ok((userLookup.list || []).some(function (u) { return u.userId === uid; }),
      '按用户 ID 检索应能找到该用户');
    assert.ok(userLookup.list[0].nickname, '检索结果应带昵称');
    assert.strictEqual(userLookup.list[0].openid, undefined, '不得向运营下发 openid');
    ok('运营端用户检索：发放弹窗可按 ID / 昵称选人，且不泄露 openid');

    /*
     * 打款详情是「列表脱敏、详情全量」里的全量那一半，权限比查看台账更严。
     * 这里只验证路由已挂 + 不存在单号如实报错（40076），
     * 避免路径写错时前端只能收到 40400 的「接口不存在」。
     */
    const detailRaw = await api('GET', '/api/admin/love/exchanges/detail', null, superToken,
      { exchangeNo: 'EX-NOT-EXIST' });
    assert.strictEqual(detailRaw.code, 40076,
      '打款详情接口必须已挂载且对不存在的单返回 40076，实际：' + detailRaw.code + ' ' + detailRaw.message);
    ok('打款详情接口已挂载（超管 + fund:love:exchange，单号不存在 → 40076）');

    const txs = await call('GET', '/api/admin/love/transactions', null, operatorToken, { userId: uid });
    assert.strictEqual(txs.total, 1, '运营端流水应可按用户筛选');
    ok('运营端全量流水（按用户筛选）');

    // 运营手动发放（测试造数 / 客服补偿）：仅超管，只增不减，流水与日志双留痕
    const grantPayload = {
      userId: uid, amount: 600, reason: '演示测试造数', requestNo: 'smoke-love-grant-1',
    };
    const granted = await call('POST', '/api/admin/love/grant', grantPayload, superToken);
    assert.strictEqual(granted.amount, 600);
    assert.strictEqual(granted.balance, 1000, '发放后余额应为 400 + 600');
    // 同一 requestNo 重试：返回原流水，不得重复发钱
    const grantedRetry = await call('POST', '/api/admin/love/grant', grantPayload, superToken);
    assert.strictEqual(grantedRetry.txId, granted.txId, '重试应命中同一条流水');
    assert.strictEqual(grantedRetry.balance, 1000, '重试不得让余额翻倍');
    const afterGrant = await call('GET', '/api/mp/love/summary', null, mpToken);
    assert.strictEqual(afterGrant.balance, 1000, 'C 端余额应与发放结果一致');
    // 我的爱心流水：最新在前（2026-11-13 客户反馈「时间从远到近」）
    const allRecs = await call('GET', '/api/mp/love/records', null, mpToken, { pageNum: 1, pageSize: 20 });
    assert.ok(allRecs.list.length >= 2, '应至少有佣金与发放两条流水');
    for (let i = 1; i < allRecs.list.length; i++) {
      assert.ok(Number(allRecs.list[i - 1].id) > Number(allRecs.list[i].id),
        '我的爱心流水必须按最新在前排序，实际 id 顺序：' + allRecs.list.map(function (x) { return x.id; }).join(','));
    }
    ok('我的爱心流水：最新一笔在最上面');
    const grantTx = await call('GET', '/api/mp/love/records', null, mpToken, { type: 'admin_grant' });
    assert.strictEqual(grantTx.total, 1, '流水应记录运营发放');
    assert.strictEqual(grantTx.list[0].typeText, '平台赠送');
    const grantDenied = await api('POST', '/api/admin/love/grant', {
      userId: uid, amount: 100, reason: '越权尝试',
    }, operatorToken);
    assert.notStrictEqual(grantDenied.code, 0, '无权限账号不能发放爱心值');
    const badGrant = await api('POST', '/api/admin/love/grant', {
      userId: uid, amount: 0, reason: '非法数量',
    }, superToken);
    assert.notStrictEqual(badGrant.code, 0, '0 或负数发放应被拦截');
    ok('运营端可给指定用户发放爱心值（仅超管，流水与余额同步）');

    const check = await call('GET', '/api/admin/love/check', null, operatorToken);
    assert.strictEqual(check.balanced, true, '余额校验应通过');
    assert.strictEqual(check.mismatch.length, 0);
    ok('运营端余额校验：' + check.accounts + ' 账户 / ' + check.transactions + ' 流水，全部对平');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message ? e.message : e));
    if (e && e.stack) console.error(String(e.stack).split('\n').slice(0, 6).join('\n'));
  } finally {
    console.log('========================================================');
    console.log(failed ? '爱心值账户与流水自测失败' : ('爱心值账户与流水自测通过：' + passed + ' 项'));
    try { if (server && server.close) server.close(); } catch (e) {}
    setTimeout(function () { process.exit(failed ? 1 : 0); }, 250);
  }
})();

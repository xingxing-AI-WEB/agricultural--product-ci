process.env.XZ_MFA_DEMO_CODE = '123456';
process.env.XZ_PAY_MODE = 'mock';
/**
 * 自动分账引擎自测（T6）
 *
 * 覆盖：
 *   ① 确认收货 + T+N 到期自动分账，台账金额与余额链正确
 *   ② 现金收款方恒为 2 个（供货方 + 平台），推广员科目不进现金
 *   ③ 未到期 / 售后中不分账；重复扫描幂等
 *   ④ 挂起快照在配置生效后补算，并当趟完成分账（不追溯优惠）
 *   ⑤ 异常订单挂起待人工审核（不落台账）
 *   ⑥ 退款回冲：已分账按快照反向冲正、未分账直接作废、重复回冲幂等
 *   ⑦ 台账借贷平衡不被破坏
 *   ⑧ HTTP：售后同意触发回冲、商家结算台账与快照详情可见
 *
 * 用法：node tools/smoke_settlement_engine.js
 */

const assert = require('assert');
const path = require('path');
const os = require('os');

const PORT = 8800;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-engine-smoke-' + Date.now());

process.env.PORT = String(PORT);
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
  if (!process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_youxuan_smoke';
} else {
  process.env.XZ_DATA_DIR = DATA_DIR;
  process.env.DB_DRIVER = 'json';
}
process.env.XZ_JWT_SECRET = 'engine-smoke-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';
process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD = 'true';

const engine = require(path.join(__dirname, '..', 'src', 'settlementEngine.js'));
const snapshot = require(path.join(__dirname, '..', 'src', 'settlementSnapshot.js'));
const merchantSettlement = require(path.join(__dirname, '..', 'src', 'merchantSettlement.js'));
const farmerIncome = require(path.join(__dirname, '..', 'src', 'farmerIncome.js'));
const E = require(path.join(__dirname, '..', 'src', 'config.js')).BIZ.enums;

// 读库内快照：MySQL 模式下没有 db.json，统一走 store.readScope()
// 注意不能叫 snapshot —— 本文件已有 settlementSnapshot 模块别名
const SCOPE = require(path.join(__dirname, '..', 'src', 'store'));
async function readData() {
  return (await SCOPE.readScope()).data;
}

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
    shops: [{ shopId: 9, name: '演示门店' }],
    orders: [],
    settlementSnapshots: [],
    platformLedger: [],
    merchantSettlements: [],
    settlementConfigs: [],
    commissionRecords: [],
    loveAccounts: [],
    loveTransactions: [],
    seq: { platformLedger: 0, loveTx: 0, commission: 0 },
  };
}

function mkOrder(no, opts) {
  const o = opts || {};
  const received = Date.now() - (o.daysAgo === undefined ? 8 : o.daysAgo) * DAY;
  return {
    orderNo: no,
    userId: 21,
    shopId: o.shopId === undefined ? 9 : o.shopId,
    status: o.status === undefined ? E.orderStatus.DONE : o.status,
    totalAmount: 10000,
    freightAmount: 0,
    payAmount: 10000,
    receiveTime: received,
    finishTime: received,
    inviterUserId: Number(o.inviterUserId || 0),
    items: [{
      goodsId: 1, skuId: 101, goodsName: '测试商品',
      price: 10000, qty: 1, farmerId: 1, farmerIncome: 7000,
    }],
  };
}

function mkSnap(no, opts) {
  const o = opts || {};
  const configured = o.status !== undefined && o.status === 0 ? false : true;
  return {
    orderNo: no,
    userId: 21,
    shopId: o.shopId === undefined ? 9 : o.shopId,
    amountFen: 10000,
    freightFen: 0,
    amountMismatchFen: o.mismatch || 0,
    supplierFen: configured ? (o.supplier === undefined ? 7000 : o.supplier) : null,
    platformFen: configured ? (o.platform === undefined ? 1000 : o.platform) : null,
    promoterFen: configured ? (o.promoter === undefined ? 2000 : o.promoter) : null,
    poolFen: configured ? 2000 : null,
    noReferrerOwner: o.noReferrerOwner === undefined ? 'platform' : o.noReferrerOwner,
    subsidyFen: 0,
    selfBuy: false,
    settleDays: configured ? 7 : null,
    loveRate: configured ? 10 : null,
    status: o.status === undefined ? 1 : o.status,
    chain: [],
    lines: [],
  };
}

/** 借贷平衡：sum(direction × amount) === 最后一行的 balanceFen */
function ledgerBalanced(d) {
  const sum = d.platformLedger.reduce(function (s, r) { return s + Number(r.direction) * Number(r.amountFen); }, 0);
  const last = d.platformLedger.length ? Number(d.platformLedger[d.platformLedger.length - 1].balanceFen) : 0;
  return sum === last;
}

(async function run() {
  let failed = null;
  let server = null;
  try {
    console.log('自动分账引擎自测（T6）');
    console.log('========================================================');
    console.log('① 到期自动分账');

    const d1 = makeDb();
    d1.distributors = [{ userId: 22, status: 1, isLocked: true }];
    d1.orders.push(mkOrder('XZEN01', { inviterUserId: 22 }));
    d1.settlementSnapshots.push(mkSnap('XZEN01'));
    const r1 = engine.runDue(d1, Date.now());
    assert.strictEqual(r1.settled, 1, '应分账 1 单');
    assert.strictEqual(d1.settlementSnapshots[0].status, snapshot.STATUS.SETTLED, '快照状态应置为已分账');
    assert.ok(d1.settlementSnapshots[0].settleTime, '应记录分账时间');
    ok('确认收货 + T+7 到期 → 自动分账并置快照为「已分账」');

    assert.strictEqual(d1.platformLedger.length, 3, '平台台账应写 3 行（收单/结算供货方/平台费）');
    const inRow = d1.platformLedger.filter(function (x) { return x.bizType === 'order_in'; })[0];
    const shopRow = d1.platformLedger.filter(function (x) { return x.bizType === 'shop_settle'; })[0];
    const feeRow = d1.platformLedger.filter(function (x) { return x.bizType === 'platform_fee'; })[0];
    assert.strictEqual(inRow.direction, 1);
    assert.strictEqual(inRow.amountFen, 10000, '收单入账应为实付 ¥100');
    assert.strictEqual(shopRow.direction, -1);
    assert.strictEqual(shopRow.amountFen, 7000, '结算供货方应为供货方科目 ¥70');
    assert.strictEqual(feeRow.amountFen, 1000, '平台技术服务费应为平台科目 ¥10');
    assert.strictEqual(inRow.balanceFen, 10000);
    assert.strictEqual(shopRow.balanceFen, 3000);
    assert.strictEqual(feeRow.balanceFen, 2000, '余下 ¥20 是推广员科目（待转爱心值，不出现金）');
    ok('台账三行正确：+¥100 / −¥70 / −¥10，余额 ¥20 为推广员科目留存');

    assert.strictEqual(ledgerBalanced(d1), true, '借贷平衡不能被破坏');
    ok('平台台账借贷平衡校验通过（sum(direction×amount) = 末行余额）');

    const receivers = engine.receiversOf(d1.settlementSnapshots[0]);
    assert.strictEqual(receivers.length, 2, '现金收款方必须恒为 2 个');
    assert.deepStrictEqual(receivers.map(function (x) { return x.role; }), ['supplier', 'platform']);
    assert.strictEqual(receivers.filter(function (x) { return x.role === 'promoter'; }).length, 0,
      '推广员不得成为现金收款方');
    ok('现金收款方恒为「供货方 + 平台」两个（满足服务商分账 ≤2 限制）');

    assert.strictEqual(d1.merchantSettlements.length, 1, '商家结算台账应写 1 行');
    const ms = d1.merchantSettlements[0];
    assert.strictEqual(ms.settlementNo, 'MSXZEN01');
    assert.strictEqual(ms.actualFen, 7000, '供货方应收 = 供货方科目');
    assert.strictEqual(ms.platformFeeFen, 1000);
    assert.strictEqual(ms.distFeeFen, 2000, '推广员科目在台账留痕但不进现金');
    assert.strictEqual(ms.payChannel, 'mock', '未走真实支付时标记为演示通道');
    assert.strictEqual(ms.status, 0, '结算单待确认');
    ok('商家结算台账：供货方应收 ¥70，演示支付通道');

    console.log('② 幂等与未到期');
    const r2 = engine.runDue(d1, Date.now());
    assert.strictEqual(r2.settled, 0, '重复扫描不应重复分账');
    assert.strictEqual(d1.platformLedger.length, 3, '台账行数不变');
    assert.strictEqual(d1.merchantSettlements.length, 1);
    ok('重复扫描幂等：不重复写台账');

    d1.distributors[0].status = 0;
    engine.reverse(d1, d1.orders[0]);
    const reversedFee = d1.platformLedger.filter(function (x) {
      return x.bizType === 'platform_fee' && x.direction === 1;
    })[0];
    assert.strictEqual(reversedFee.amountFen, 1000,
      '推广员结算后停用，退款仍按原平台费冲正，不得重新按无推荐人归属拆账');
    assert.strictEqual(ledgerBalanced(d1), true);
    ok('退款按原台账金额冲正：成交后推广员状态变化不影响历史科目');

    const d2 = makeDb();
    d2.orders.push(mkOrder('XZEN02', { daysAgo: 2 }));
    d2.settlementSnapshots.push(mkSnap('XZEN02'));
    assert.strictEqual(engine.runDue(d2, Date.now()).settled, 0, '未满 T+N 不应分账');
    assert.strictEqual(d2.settlementSnapshots[0].status, 1);
    ok('未满 T+N：不分账');

    const d3 = makeDb();
    d3.orders.push(mkOrder('XZEN03', { status: E.orderStatus.AFTER_SALE }));
    d3.settlementSnapshots.push(mkSnap('XZEN03'));
    assert.strictEqual(engine.runDue(d3, Date.now()).settled, 0, '售后中不应分账');
    ok('售后中订单：不分账（等售后结论）');

    const d3b = makeDb();
    const waitingOrder = mkOrder('XZEN03B', {
      status: E.orderStatus.TO_RECEIVE,
      inviterUserId: 22,
    });
    waitingOrder.receiveTime = 0;
    waitingOrder.finishTime = 0;
    d3b.orders.push(waitingOrder);
    d3b.distributors = [{ userId: 22, status: 1, isLocked: false }];
    d3b.settlementSnapshots.push(mkSnap('XZEN03B'));
    const r3b = engine.runDue(d3b, Date.now());
    assert.strictEqual(r3b.settled, 0);
    assert.strictEqual(r3b.held, 0, '未完成订单不应被当成资金异常挂起');
    assert.strictEqual(d3b.commissionRecords.length, 0, '未完成订单不得计佣');
    assert.strictEqual(d3b.settlementSnapshots[0].holdReason || '', '', '不得写入缺少收货时间假挂起');
    ok('未收货订单：不计佣、不挂起、不写异常原因');

    console.log('③ 挂起补算');
    const d4 = makeDb();
    d4.orders.push(mkOrder('XZEN04'));
    d4.settlementSnapshots.push(mkSnap('XZEN04', { status: 0 }));
    // 配置生效：三科目 + 佣金池 + T+N
    d4.settlementConfigs.push({
      id: 1, level: 1, scopeId: '0', version: 1,
      config: {
        supplierRateBp: 7000, platformRateBp: 1000, promoterRateBp: 2000,
        commissionPoolRateBp: 2000, techFeeMode: 'separate', settleDays: 7, loveRate: 10,
        selfShareRateBp: 8000, referrerRateBp: 2000, noReferrerOwner: 'platform',
      },
      operatorId: 0, operatorName: '', createTime: '',
    });
    const r4 = engine.runDue(d4, Date.now());
    assert.strictEqual(r4.recalc, 1, '挂起快照应被补算');
    assert.strictEqual(r4.settled, 1, '补算后同一趟完成分账');
    const snap4 = d4.settlementSnapshots[0];
    assert.strictEqual(snap4.status, snapshot.STATUS.SETTLED);
    assert.strictEqual(snap4.supplierFen, 7000, '补算应按当前配置填三科目');
    assert.strictEqual(snap4.subsidyFen, 0, '补算不追溯自购优惠（钱已按原价收）');
    assert.strictEqual(snap4.noReferrerOwner, 'platform', '补算应回填无推荐人归属快照');
    assert.ok(snap4.recalcAt, '应记录补算时间');
    ok('挂起快照补算后当趟分账（按当前配置，不追溯优惠）');

    console.log('④ 异常挂起');
    const d5 = makeDb();
    d5.orders.push(mkOrder('XZEN05', { inviterUserId: 22 }));
    d5.distributors = [{ userId: 22, status: 1, isLocked: false }];
    d5.settlementSnapshots.push(mkSnap('XZEN05', { supplier: 6000, platform: 1000, promoter: 2000 }));
    const r5 = engine.runDue(d5, Date.now());
    assert.strictEqual(r5.held, 1, '科目合计不符应挂起');
    assert.strictEqual(r5.settled, 0);
    assert.strictEqual(d5.settlementSnapshots[0].status, 1, '挂起不改状态，等人工审核');
    assert.ok(d5.settlementSnapshots[0].holdReason, '应记录挂起原因');
    assert.strictEqual(d5.platformLedger.length, 0, '挂起不落台账');
    assert.strictEqual(d5.commissionRecords.length, 0, '挂起不得先计提佣金');
    ok('异常订单挂起：科目合计≠实付 → 不落账，原因「' +
      snapshot.viewOf(d5.settlementSnapshots[0]).holdReason + '」，且不计佣');

    console.log('④b 无有效推广员时的佣金归属');
    function noReferrerDb(owner) {
      const db = makeDb();
      db.orders.push(mkOrder('XZNR-' + (owner || 'blank')));
      const snap = mkSnap('XZNR-' + (owner || 'blank'));
      snap.noReferrerOwner = owner;
      db.settlementSnapshots.push(snap);
      return db;
    }

    const dPlatform = noReferrerDb('platform');
    const rPlatform = engine.runDue(dPlatform, Date.now());
    assert.strictEqual(rPlatform.settled, 1);
    assert.strictEqual(dPlatform.platformLedger.filter(function (r) {
      return r.bizType === 'platform_fee';
    })[0].amountFen, 3000, '归平台时平台侧应拿平台费 + 无主佣金池');
    assert.strictEqual(dPlatform.merchantSettlements[0].actualFen, 7000);
    assert.strictEqual(dPlatform.commissionRecords.length, 0);
    engine.reverse(dPlatform, dPlatform.orders[0]);
    assert.strictEqual(ledgerBalanced(dPlatform), true, '归平台订单退款后台账仍闭合');
    ok('无推荐人归平台：供货方 7000 / 平台 3000，台账闭合');

    const dSupplier = noReferrerDb('supplier');
    engine.runDue(dSupplier, Date.now());
    assert.strictEqual(dSupplier.platformLedger.filter(function (r) {
      return r.bizType === 'shop_settle';
    })[0].amountFen, 9000, '归供货方时应增加供货方现金科目');
    assert.strictEqual(dSupplier.merchantSettlements[0].actualFen, 9000);
    assert.strictEqual(farmerIncome.totalOf(dSupplier, 1), 9000,
      '归供货方时农户收益账单必须与商家结算应收一致');
    assert.strictEqual(farmerIncome.settledAmountForOrder(dSupplier, dSupplier.orders[0].orderNo), 9000,
      '退款欠款应包含商品收益与无推荐人佣金池，不能只算普通商品行');
    assert.strictEqual(farmerIncome.settledRowsForOrder(dSupplier, dSupplier.orders[0].orderNo).length, 2,
      '无推荐人归供货方时应有商品收益与佣金池两条已结算原始行');
    engine.reverse(dSupplier, dSupplier.orders[0]);
    farmerIncome.reverseForOrder(dSupplier, dSupplier.orders[0].orderNo, 'TEST-NO-REF');
    assert.strictEqual(farmerIncome.totalOf(dSupplier, 1), 0,
      '归供货方的退款应同时冲回商品收益与无推荐人佣金池');
    assert.strictEqual(ledgerBalanced(dSupplier), true);
    ok('无推荐人归供货方：供货方 9000 / 台账闭合');

    const dCharity = noReferrerDb('charity');
    engine.runDue(dCharity, Date.now());
    assert.strictEqual(dCharity.platformLedger.filter(function (r) {
      return r.bizType === 'charity_pool';
    })[0].amountFen, 2000, '归公益池时应单独落公益池分录');
    assert.strictEqual(ledgerBalanced(dCharity), true);
    ok('无推荐人归公益池：佣金池 2000 单独入公益池分录');

    const dBlank = noReferrerDb('');
    const rBlank = engine.runDue(dBlank, Date.now());
    assert.strictEqual(rBlank.held, 1);
    assert.ok(dBlank.settlementSnapshots[0].holdReason.indexOf('未配置') > -1);
    assert.strictEqual(dBlank.platformLedger.length, 0);
    ok('无推荐人归属留空：挂起，不静默留在平台');

    console.log('⑤ 退款回冲');
    const d6 = makeDb();
    d6.orders.push(mkOrder('XZEN06'));
    d6.settlementSnapshots.push(mkSnap('XZEN06'));
    engine.runDue(d6, Date.now());
    const beforeBalance = d6.platformLedger[d6.platformLedger.length - 1].balanceFen;
    const rev = engine.reverse(d6, d6.orders[0]);
    assert.strictEqual(rev.reversed, true, '应回冲');
    assert.strictEqual(rev.cash, true, '已分账应产生现金冲正');
    assert.strictEqual(d6.settlementSnapshots[0].status, snapshot.STATUS.REVERSED);
    const refundRow = d6.platformLedger.filter(function (x) { return x.bizType === 'refund_out'; })[0];
    assert.ok(refundRow, '应写退款出账行');
    assert.strictEqual(refundRow.amountFen, 10000, '应冲回实付全额');
    assert.ok(refundRow.reverseOf > 0, '应指向被冲正的原行');
    assert.strictEqual(d6.platformLedger[d6.platformLedger.length - 1].balanceFen, 0,
      '三行反向冲正后余额应回到分账前的 0（分账前 ' + beforeBalance + ' 为推广员科目留存）');
    assert.strictEqual(ledgerBalanced(d6), true, '回冲后台账仍应借贷平衡');
    assert.strictEqual(d6.merchantSettlements.length, 2, '商家台账应有原单 + 冲正单两行');
    assert.ok(d6.merchantSettlements[1].settlementNo.indexOf('MSR') === 0, '冲正单号前缀 MSR');
    assert.strictEqual(d6.merchantSettlements[1].actualFen, -7000, '冲正单金额为负');
    assert.strictEqual(d6.merchantSettlements[0].status, 4, '退款后原结算单应置为「已回冲」，不能继续打款');
    // 已回冲的原单即使仍被前端点到「登记打款」，后端也必须拦住
    let payErr = null;
    try {
      await merchantSettlement.transition(
        { d: d6, admin: { adminId: 1, name: 'superadmin', roleCodes: ['SUPER_ADMIN'] } },
        d6.merchantSettlements[0].settlementNo, 2, { voucherUrl: 'https://example.com/v.jpg' }
      );
    } catch (e) { payErr = e; }
    assert.ok(payErr && Number(payErr.code) === 40906, '退款后原结算单不能再登记打款（40906）');
    ok('已分账退款：三行反向冲正 + 商家台账负数冲正行，原单作废且禁止继续打款');

    const revAgain = engine.reverse(d6, d6.orders[0]);
    assert.strictEqual(revAgain.reversed, false, '重复回冲应幂等');
    assert.strictEqual(d6.platformLedger.filter(function (x) { return x.bizType === 'refund_out'; }).length, 1);
    ok('重复回冲幂等：不重复写冲正行');

    const d7 = makeDb();
    d7.orders.push(mkOrder('XZEN07', { daysAgo: 1 }));
    d7.settlementSnapshots.push(mkSnap('XZEN07'));
    const rev2 = engine.reverse(d7, d7.orders[0]);
    assert.strictEqual(rev2.reversed, true);
    assert.strictEqual(rev2.cash, false, '未分账退款不应产生现金冲正');
    assert.strictEqual(d7.settlementSnapshots[0].status, snapshot.STATUS.REVERSED);
    assert.strictEqual(d7.platformLedger.length, 0, '未动过钱就不该有台账行');
    ok('未分账退款：直接作废快照，不产生任何台账行');

    console.log('========================================================');
    console.log('⑥ HTTP：售后同意触发回冲 + 台账可见');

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
    const mp = await call('POST', '/api/mp/auth/login', { code: 't6-engine-user' });
    const mpToken = mp.token;

    const dump = await readData();
    const shop = dump.shops.filter(function (s) { return Number(s.deliveryEnabled) === 1; })[0];
    const goods = dump.goods.filter(function (g) {
      return g.shopId === shop.shopId && g.status === 1 && g.skus[0].stock > 3;
    })[0];
    /*
     * 2026-12-04 补收货地址：快递下单必须有地址，否则 40003。
     * 本用例此前没建地址，只在「还没加地址校验」的旧版本能跑通，
     * 加校验后一直红（脚本漏更新，不是产品缺陷）。
     */
    const addr = await call('POST', '/api/mp/address/save', {
      name: '结算引擎冒烟收货人', phone: '13800001234',
      region: '湖南省长沙市岳麓区', detail: '麓谷大道 88 号 12F', isDefault: 1,
    }, mpToken);
    const created = await call('POST', '/api/mp/order/create', {
      fulfillType: 2, shopId: shop.shopId,
      items: [{ goodsId: goods.goodsId, skuId: goods.skus[0].skuId, qty: 1 }],
      addressId: addr.addressId,
    }, mpToken);
    await call('POST', '/api/mp/order/pay', { orderNo: created.orderNo }, mpToken);
    ok('HTTP 造单并支付成功 ' + created.orderNo);

    // 直接把订单推到「确认收货 + 8 天前」，并按已配置快照注入，然后跑扫描
    const store = require(path.join(__dirname, '..', 'src', 'store'));
    let ran = null;
    await store.runInScope(function (d) {
      const o = d.orders.filter(function (x) { return x.orderNo === created.orderNo; })[0];
      o.status = E.orderStatus.DONE;
      o.receiveTime = Date.now() - 8 * DAY;
      o.finishTime = o.receiveTime;
      const s = d.settlementSnapshots.filter(function (x) { return x.orderNo === created.orderNo; })[0];
      const goodsFen = o.payAmount - o.freightAmount;
      s.status = 1;
      s.amountFen = goodsFen;
      s.amountMismatchFen = 0;
      s.supplierFen = Math.round(goodsFen * 0.7);
      s.platformFen = Math.round(goodsFen * 0.1);
      s.promoterFen = Math.round(goodsFen * 0.2);
      s.poolFen = Math.round(goodsFen * 0.2);
      s.noReferrerOwner = 'platform';
      s.settleDays = 7;
      s.loveRate = 10;
      ran = engine.runDue(d, Date.now());
    });
    assert.strictEqual(ran.settled, 1, 'HTTP 单应被分账');
    ok('扫描作业把该单分账（settled=1）');

    const snapDetail = await call('GET', '/api/admin/settlement-snapshot/detail',
      null, superToken, { orderNo: created.orderNo });
    assert.strictEqual(snapDetail.status, 2);
    assert.strictEqual(snapDetail.statusText, '已分账');
    ok('GET /settlement-snapshot/detail：状态「已分账」');

    const merchants = await call('GET', '/api/admin/merchant-settlement/list',
      null, superToken, { keyword: created.orderNo });
    assert.strictEqual(merchants.total, 1, '商家结算台账应有这一单');
    assert.strictEqual(merchants.list[0].payChannel, 'mock', '演示支付通道标记正确');
    assert.ok(merchants.list[0].actualFen > 0, '供货方应收应大于 0');
    ok('GET /merchant-settlement/list：供货方应收 ¥' +
      (merchants.list[0].actualFen / 100).toFixed(2) + '（通道 ' + merchants.list[0].payChannel + '）');

    const mainSettlementNo = merchants.list[0].settlementNo;
    const confirmedMerchant = await call('POST', '/api/admin/settlement/confirm', {
      settlementNo: mainSettlementNo,
      status: 1,
      remark: '财务确认订单和售后窗口',
    }, superToken);
    assert.strictEqual(confirmedMerchant.status, 1);
    const skipStep = await api('POST', '/api/admin/settlement/confirm', {
      settlementNo: mainSettlementNo,
      status: 3,
    }, superToken);
    assert.strictEqual(skipStep.code, 40906, '不能越过打款直接结清');
    const noVoucher = await api('POST', '/api/admin/settlement/confirm', {
      settlementNo: mainSettlementNo,
      status: 2,
    }, superToken);
    assert.strictEqual(noVoucher.code, 40011, '登记打款必须带凭证');
    const paidMerchant = await call('POST', '/api/admin/settlement/confirm', {
      settlementNo: mainSettlementNo,
      status: 2,
      voucherUrl: 'https://example.com/receipt.png',
      remark: '微信平台分账回单 2026-11-06',
    }, superToken);
    assert.strictEqual(paidMerchant.status, 2);
    assert.ok(paidMerchant.paidTime);
    const closedMerchant = await call('POST', '/api/admin/settlement/confirm', {
      settlementNo: mainSettlementNo,
      status: 3,
      remark: '账期结清',
    }, superToken);
    assert.strictEqual(closedMerchant.status, 3);
    assert.ok(closedMerchant.settleTime);
    const settlementDetail = await call('GET', '/api/admin/settlement/detail',
      null, superToken, { settlementNo: mainSettlementNo });
    assert.strictEqual(settlementDetail.stateHistory.length, 4,
      '自动生成 + 确认 + 打款 + 结清共 4 条状态证据');
    assert.strictEqual(settlementDetail.orderNo, created.orderNo);
    ok('商家结算主账按确认→凭证打款→结清推进，跳级和无凭证均被拦截');

    const legacy = await call('GET', '/api/admin/settlement/legacy/list',
      null, superToken, { pageNum: 1, pageSize: 10 });
    assert.strictEqual(legacy.readOnly, true);
    assert.ok(legacy.list.length > 0, '历史农户结算仍可只读查询');
    const legacyGenerate = await api('POST', '/api/admin/settlement/generate', {}, superToken);
    assert.strictEqual(legacyGenerate.code, 40011, '旧结算生成已停用');
    ok('旧 settlements 只读保留，生成接口已停用');

    const blocked = await api('GET', '/api/admin/merchant-settlement/list');
    assert.strictEqual(blocked.code, 40102, '未登录应被拒（40102）');
    ok('未登录访问分账台账被拒（40102）');

    // 申请售后 → 运营同意 → 应触发回冲
    await store.runInScope(function (d) {
      const o = d.orders.filter(function (x) { return x.orderNo === created.orderNo; })[0];
      o.status = E.orderStatus.AFTER_SALE;
      o.refund = {
        refundNo: 'RF' + created.orderNo, reason: '质量问题', desc: '', images: [],
        amount: o.payAmount, status: 1, applyTime: '2026-10-26 10:00:00', applyAt: Date.now(),
      };
    });
    await call('POST', '/api/admin/order/aftersale/handle',
      { orderNo: created.orderNo, result: 'agree', remark: '同意退款' }, superToken);

    const afterRev = await call('GET', '/api/admin/settlement-snapshot/detail',
      null, superToken, { orderNo: created.orderNo });
    assert.strictEqual(afterRev.status, 3);
    assert.strictEqual(afterRev.statusText, '已回冲');
    ok('售后同意 → 快照自动置「已回冲」（挂在现有退款处理点）');

    const ledger = await call('GET', '/api/admin/finance/ledger', null, superToken,
      { orderNo: created.orderNo, pageNum: 1, pageSize: 50 });
    const refunds = ledger.list.filter(function (x) { return x.bizType === 'refund_out'; });
    assert.strictEqual(refunds.length, 1, '应有一条退款出账行');
    assert.strictEqual(ledger.summary.balanced, true, '回冲后全库台账仍应借贷平衡');
    ok('退款回冲写入平台台账，且全库借贷平衡未被破坏');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message ? e.message : e));
    if (e && e.stack) console.error(String(e.stack).split('\n').slice(0, 6).join('\n'));
  } finally {
    console.log('========================================================');
    console.log(failed ? '自动分账引擎自测失败' : ('自动分账引擎自测通过：' + passed + ' 项'));
    try { if (server && server.close) server.close(); } catch (e) {}
    setTimeout(function () { process.exit(failed ? 1 : 0); }, 250);
  }
})();

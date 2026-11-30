process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * 公益时长（2026-11-12 新口径）自测
 *
 * 业务口径：
 *   - 用户买商品自动获得：确认收货后，商品实付每满 ¥10 得 1 小时（运费不计，向下取整）；
 *   - 运营端可直接发放（`POST /api/admin/duration/grant`），必须写原因；
 *   - 订单退款时收回该单赠送的时长（未发放过则跳过，不会产生负余额）；
 *   - **不再由爱心值兑换**；历史待审核单仍可在运营端审核通过/拒绝；
 *   - 文案红线：对外一律叫「公益时长」，全站不出现「志愿」字样。
 *
 * 覆盖（期望值取字面量，不拿实现重算一遍）：
 *   ① 折算规则：扣运费后每满 ¥10 = 1 小时；不足 ¥10 / 非已完成订单不发
 *   ② 入账：来源 / 方向 / 编号 / 说明 / 站内信；同订单幂等
 *   ③ 退款收回：−N 小时 / 幂等 / 无入账不发负余额
 *   ④ 运营发放：正整数 + 原因校验 / 余额 / 留痕 / 站内信
 *   ⑤ 历史兑换：apply 固定 40085；存量单 pass 扣爱心值、reject 不扣
 *   ⑥ 视图：C 端不带审核人；admin 带；来源筛选与关键字
 *   ⑦ summary：durationEnabled / durationBalance / fenPerHour / 兑换关闭
 *   ⑧ 订单状态机联动：2→3 发放，3→5→6 收回
 *   ⑨ HTTP：未登录 / 越权 / 发放权限 / 参数校验 / 用户侧余额与明细 / 操作日志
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
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'duration-smoke-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';
process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD = 'true';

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
    users: [{ userId: 21, nickname: '测试用户', avatar: '', phone: '13800000021' }],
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
    farmerIncome: [],
    orderStatusLogs: [],
    auditLogs: [],
    seq: { commission: 0, loveTx: 0, orderStatusLog: 0, auditLog: 100, durationOrder: 0 },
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

function durationRowsOf(d, userId) {
  return (d.durationOrders || []).filter(function (x) { return Number(x.userId) === Number(userId); });
}

const ADMIN = { adminId: 1, name: '测试管理员' };

function orderFixture(no, userId, payAmount, freightAmount, status) {
  return {
    orderNo: no,
    userId: userId,
    status: status === undefined ? 3 : status,
    payAmount: payAmount,
    freightAmount: freightAmount,
    totalAmount: payAmount,
    items: [],
    version: 0,
    statusBeforeRefund: undefined,
  };
}

(async function run() {
  let failed = null;
  let server = null;
  try {
    console.log('公益时长自测（2026-11-12：购物自动发放 + 运营发放）');
    console.log('========================================================');

    console.log('① 折算规则');
    assert.strictEqual(loveValue.durationEarnHoursOfOrder({ payAmount: 1050, freightAmount: 50 }), 1,
      '¥10.50 − ¥0.50 运费 = ¥10 → 1 小时');
    assert.strictEqual(loveValue.durationEarnHoursOfOrder({ payAmount: 999, freightAmount: 0 }), 0,
      '不足 ¥10 不发');
    assert.strictEqual(loveValue.durationEarnHoursOfOrder({ payAmount: 3560, freightAmount: 560 }), 3,
      '¥35.60 − ¥5.60 = ¥30 → 3 小时');
    assert.strictEqual(loveValue.durationEarnHoursOfOrder({ payAmount: 1000, freightAmount: 1000 }), 0,
      '实付全是运费不发');
    assert.strictEqual(loveValue.durationEarnHoursOfOrder(null), 0, '空订单不发');
    ok('折算：扣运费后每满 ¥10 得 1 小时，向下取整；不足 ¥10 或全是运费不发');

    console.log('② 购物入账：字段 / 幂等 / 非完成态不发');
    const d0 = makeDb(0);
    assert.strictEqual(loveValue.earnDurationForOrder(d0, orderFixture('XZD001', 21, 2560, 560, 2)), null,
      '待收货（status=2）不得提前发放');
    const earned = loveValue.earnDurationForOrder(d0, orderFixture('XZD001', 21, 2560, 560, 3));
    assert.ok(earned, '确认收货应发放');
    assert.strictEqual(earned.hours, 2, '¥25.60 − ¥5.60 = ¥20 → 2 小时');
    assert.strictEqual(earned.status, 1, '已发放');
    assert.strictEqual(earned.source, 'order', '来源=购物获得');
    assert.strictEqual(earned.direction, 1, '入账');
    assert.strictEqual(earned.refNo, 'XZD001', '幂等键=订单号');
    assert.ok(/^GD\d{14}$/.test(earned.code), '编号 GD+14 位，实际：' + earned.code);
    assert.strictEqual(earned.remark, '购物实付 ¥20.00，得 2 小时');
    assert.strictEqual(loveValue.durationBalanceOf(d0, 21), 2, '余额 2 小时');
    assert.strictEqual(d0.messages.filter(function (m) {
      return m.title === '公益时长到账 +2 小时';
    }).length, 1, '应发一条到账站内信');
    assert.strictEqual(loveValue.earnDurationForOrder(d0, orderFixture('XZD001', 21, 2560, 560, 3)), null,
      '重复确认收货不得重复发放');
    assert.strictEqual(d0.durationOrders.length, 1, '账本只有一条');
    assert.strictEqual(loveValue.earnDurationForOrder(d0, orderFixture('XZD002', 21, 900, 0, 3)), null,
      '不足 ¥10 不产生记录');
    assert.strictEqual(d0.durationOrders.length, 1, '零小时订单不落账本');
    ok('入账：2 小时 / 来源方向编号说明齐全 / 站内信 1 条 / 重复确认与零小时均不落账');

    console.log('③ 退款收回：−N / 幂等 / 不发负余额');
    const refundOrder = orderFixture('XZD001', 21, 2560, 560, 6);
    const reversed = loveValue.reverseDurationForOrder(d0, refundOrder);
    assert.ok(reversed, '退款应收回');
    assert.strictEqual(reversed.hours, 2);
    assert.strictEqual(reversed.direction, -1, '出账');
    assert.strictEqual(reversed.source, 'order_refund', '来源=退款收回');
    assert.strictEqual(reversed.refNo, 'XZD001', '挂在同一订单号上');
    assert.strictEqual(loveValue.durationBalanceOf(d0, 21), 0, '收回后余额 0');
    assert.strictEqual(d0.messages.filter(function (m) {
      return m.title === '公益时长收回 -2 小时';
    }).length, 1, '应发一条收回站内信');
    assert.strictEqual(loveValue.reverseDurationForOrder(d0, refundOrder), null, '重复退款不得重复收回');
    assert.strictEqual(d0.durationOrders.length, 2, '一入一出两条，不抹历史');
    assert.strictEqual(loveValue.reverseDurationForOrder(d0, orderFixture('XZD002', 21, 900, 0, 6)), null,
      '从未发放过的订单退款跳过（不产生负余额）');
    assert.strictEqual(loveValue.durationBalanceOf(d0, 21), 0);
    ok('退款：−2 出账 / 幂等 / 未发放过不补负余额 / 历史两条都在');

    console.log('④ 运营发放：校验 / 余额 / 留痕 / 站内信');
    assert.throws(function () { loveValue.grantDuration(d0, ADMIN, { userId: 0, hours: 1, reason: 'x' }); },
      function (e) { return e.code === 40001; }, '缺用户 40001');
    assert.throws(function () { loveValue.grantDuration(d0, ADMIN, { userId: 21, hours: 0, reason: 'x' }); },
      function (e) { return e.code === 40093; }, '0 小时 40093');
    assert.throws(function () { loveValue.grantDuration(d0, ADMIN, { userId: 21, hours: 1.5, reason: 'x' }); },
      function (e) { return e.code === 40093; }, '小数小时 40093');
    assert.throws(function () { loveValue.grantDuration(d0, ADMIN, { userId: 21, hours: 10001, reason: 'x' }); },
      function (e) { return e.code === 40093; }, '超上限 40093');
    assert.throws(function () { loveValue.grantDuration(d0, ADMIN, { userId: 21, hours: 5, reason: '   ' }); },
      function (e) { return e.code === 40094; }, '缺原因 40094');
    const granted = loveValue.grantDuration(d0, ADMIN, { userId: 21, hours: 5, reason: '助残日公益活动' });
    assert.strictEqual(granted.hours, 5);
    assert.strictEqual(granted.status, 1);
    assert.strictEqual(granted.source, 'admin_grant');
    assert.strictEqual(granted.direction, 1);
    assert.strictEqual(granted.refNo, granted.code, '无订单号时 refNo=发放编号');
    assert.strictEqual(granted.remark, '助残日公益活动');
    assert.strictEqual(granted.reviewAdminName, '测试管理员', '运营端视图带留痕');
    assert.strictEqual(granted.balance, 5, '发放后余额 5');
    assert.strictEqual(loveValue.durationBalanceOf(d0, 21), 5);
    assert.strictEqual(d0.messages.filter(function (m) {
      return m.title === '公益时长发放 +5 小时';
    }).length, 1, '应发一条发放站内信');
    ok('发放：40001/40093/40094 校验；成功后 +5 小时、来源=平台发放、留痕与站内信齐全');

    console.log('⑤ 历史爱心值兑换：入口关闭，存量单仍可审核');
    const d1 = makeDb(2000);
    assert.throws(function () { loveValue.durationApply(d1, 21, { amount: 100 }); },
      function (e) { return e.code === 40085 && /购物自动发放/.test(e.message); },
      '历史兑换入口应 40085 并说明改为购物自动发放');
    assert.strictEqual(loveValue.findAccount(d1, 21).balance, 2000, '被拒后余额不动');

    if (USE_MYSQL) {
      /* ⑤ 用的是内存假库 makeDb()，但 reviewDuration 内部的 claim() 是驱动级 CAS
       * （UPDATE duration_orders SET status=? WHERE id=? AND status=0）。
       * 生产路径里这一行本来就在库里，所以这里把两张存量单补进真实库，等价于线上状态；
       * 否则 claim 抢不到行 → 40088「已被其他管理员处理」，是夹具问题不是业务缺陷。 */
      const storeMod = require(path.join(__dirname, '..', 'src', 'store'));
      const seedDur = async function (id, amount, hours, createTime) {
        await storeMod.query(
          'INSERT INTO `duration_orders` (`id`,`user_id`,`amount`,`hours`,`status`,`code`,' +
          '`review_note`,`review_time`,`review_admin_id`,`review_admin_name`,`create_time`,' +
          '`source`,`direction`,`ref_no`,`remark`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)' +
          ' ON DUPLICATE KEY UPDATE `status` = 0',
          [id, 21, amount, hours, 0, '', '', '', 0, '', createTime, 'love_exchange', 1, '', '']
        );
      };
      await seedDur(9001, 500, 10, '2026-10-27 10:00:00');
      await seedDur(9002, 100, 2, '2026-10-27 11:00:00');
    }
    // 存量待审核单（历史数据没有 source/refNo，靠默认值回落 love_exchange）
    d1.durationOrders.push({
      id: 9001, userId: 21, amount: 500, hours: 10, status: 0,
      code: '', reviewNote: '', reviewTime: '', reviewAdminId: 0, reviewAdminName: '',
      createTime: '2026-10-27 10:00:00',
    });
    d1.seq.durationOrder = 9001;
    const pass = await loveValue.reviewDuration(d1, ADMIN, { id: 9001, action: 'pass' });
    assert.strictEqual(pass.status, 1);
    assert.ok(/^GD\d{14}$/.test(pass.code), '通过才发编号');
    assert.strictEqual(pass.source, 'love_exchange', '存量单来源落为爱心值兑换');
    assert.strictEqual(pass.direction, 1);
    assert.strictEqual(pass.refNo, pass.code);
    assert.strictEqual(pass.remark, '爱心值兑换 10 小时');
    assert.strictEqual(pass.reviewAdminName, '测试管理员');
    assert.strictEqual(loveValue.findAccount(d1, 21).balance, 1500, '2000 − 500 = 1500');
    const legacyTx = txOf(d1, pass.code)[0];
    assert.ok(legacyTx, '通过时应写爱心值支出流水');
    assert.strictEqual(legacyTx.type, 'duration');
    assert.strictEqual(legacyTx.direction, -1);
    assert.strictEqual(legacyTx.amount, 500);
    assert.ok(!/志愿/.test(legacyTx.typeText), '台账文案不含「志愿」');
    assert.strictEqual(loveValue.durationBalanceOf(d1, 21), 10, '公益时长 +10 小时');

    d1.durationOrders.push({
      id: 9002, userId: 21, amount: 100, hours: 2, status: 0,
      code: '', reviewNote: '', reviewTime: '', reviewAdminId: 0, reviewAdminName: '',
      createTime: '2026-10-27 11:00:00',
    });
    const rej = await loveValue.reviewDuration(d1, ADMIN, { id: 9002, action: 'reject', reviewNote: '信息待补充' });
    assert.strictEqual(rej.status, 2);
    assert.strictEqual(rej.code, '', '拒绝不发编号');
    assert.strictEqual(rej.reviewNote, '信息待补充');
    assert.strictEqual(loveValue.findAccount(d1, 21).balance, 1500, '拒绝不动爱心值');
    assert.strictEqual(loveValue.durationBalanceOf(d1, 21), 10, '拒绝不增加公益时长');
    await assert.rejects(async function () {
      await loveValue.reviewDuration(d1, ADMIN, { id: 9999, action: 'pass' });
    }, function (e) { return e.code === 40087; }, '单不存在 40087');
    await assert.rejects(async function () {
      await loveValue.reviewDuration(d1, ADMIN, { id: 9001, action: 'pass' });
    }, function (e) { return e.code === 40088; }, '重复审核 40088');
    await assert.rejects(async function () {
      await loveValue.reviewDuration(d1, ADMIN, { id: 9002, action: 'hack' });
    }, function (e) { return e.code === 40088; }, '动作非法 40088');
    ok('历史兑换：apply 40085；存量 pass 扣 500 发 10 小时、reject 不扣；40087/40088 保留');

    console.log('⑥ 视图 / 筛选 / 分页');
    const mine = loveValue.myDurations(d0, 21, {});
    assert.strictEqual(mine.balance, 5, '明细页随页返回余额');
    assert.strictEqual(mine.fenPerHour, 1000, '明细页下发折算口径');
    assert.strictEqual(mine.list[0].reviewAdminName, undefined, 'C 端不下发审核人');
    assert.ok(mine.list.some(function (x) { return x.sourceText === '购物获得'; }));
    assert.ok(mine.list.some(function (x) { return x.sourceText === '退款收回' && x.signedHours === -2; }));
    assert.ok(mine.list.some(function (x) { return x.sourceText === '平台发放' && x.signedHours === 5; }));

    const adminAll = loveValue.listDurations(d0, {});
    assert.strictEqual(adminAll.list[0].reviewAdminName, '测试管理员', 'admin 视图带审核人');
    const adminGrant = loveValue.listDurations(d0, { source: 'admin_grant' });
    assert.strictEqual(adminGrant.total, 1, '来源筛选：平台发放 1 条');
    assert.strictEqual(adminGrant.list[0].source, 'admin_grant');
    const kw = loveValue.listDurations(d0, { keyword: '助残日' });
    assert.strictEqual(kw.total, 1, '关键字命中说明');
    const kwNo = loveValue.listDurations(d0, { keyword: 'XZD001' });
    assert.strictEqual(kwNo.total, 2, '关键字命中关联订单号（购物 + 退款收回）');
    assert.ok(!/志愿/.test(JSON.stringify(adminAll)), '台账视图不含「志愿」字样');
    ok('视图：C 端无审核人、余额/口径齐全；admin 带留痕；来源筛选与关键字可用');

    console.log('⑦ summary 下发时长口径');
    const sum = loveValue.summaryOf(d0, 21);
    assert.strictEqual(sum.durationEnabled, false, 'durationEnabled 保留旧语义：兑换入口关闭');
    assert.strictEqual(sum.durationVisible, true, '新客户端用 durationVisible 展示时长卡片');
    assert.strictEqual(sum.durationBalance, 5, '余额随 summary 下发');
    assert.strictEqual(sum.durationFenPerHour, 1000, '¥10 = 1 小时');
    assert.strictEqual(sum.durationExchangeEnabled, false, '爱心值兑换出口已关闭');
    assert.deepStrictEqual(sum.durationTiers,
      [{ love: 100, hours: 2 }, { love: 500, hours: 10 }, { love: 1000, hours: 20 }],
      '历史档位仅兼容展示');
    ok('summary：visible=true / enabled=false（旧兑换语义）/ balance=5 / 1000 分每小时 / 历史档位保留');

    console.log('⑧ 订单状态机联动（确认收货发、退款收回）');
    const d2 = makeDb(0);
    const orderState = require(path.join(__dirname, '..', 'src', 'orderState.js'));
    const o = orderFixture('XZD-MACHINE-1', 21, 3260, 260, 2);
    d2.orders.push(o);
    const ctx = { d: d2 };
    orderState.transition(ctx, o, 3, { triggerEnd: 'MP' });
    assert.strictEqual(loveValue.durationBalanceOf(d2, 21), 3, '2→3 自动发 3 小时');
    orderState.transition(ctx, o, 3, { triggerEnd: 'MP' });
    assert.strictEqual(d2.durationOrders.length, 1, '同状态重复提交不重复发放');
    orderState.transition(ctx, o, 5, { triggerEnd: 'MP' });
    orderState.transition(ctx, o, 6, { triggerEnd: 'OPS' });
    assert.strictEqual(loveValue.durationBalanceOf(d2, 21), 0, '退款后收回 3 小时');
    assert.strictEqual(d2.durationOrders.length, 2, '一入一出两条');
    const machineRows = durationRowsOf(d2, 21);
    assert.strictEqual(machineRows.filter(function (x) { return x.source === 'order_refund'; }).length, 1);
    ok('状态机：确认收货 +3 小时，售后退款 −3 小时，历史不覆盖');

    console.log('========================================================');
    console.log('⑨ HTTP：用户端与运营端');

    server = require(path.join(__dirname, '..', 'src', 'app.js'));
    await waitHealthy(15000);
    await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的数据污染断言
    const superToken = (await loginAdmin('superadmin')).token;
    const mp = await call('POST', '/api/mp/auth/login', { code: 't9-duration-user' });
    const mpToken = mp.token;
    const uid = mp.userInfo.userId;

    const sum0 = await call('GET', '/api/mp/love/summary', null, mpToken);
    assert.strictEqual(sum0.durationEnabled, false, '旧兑换开关关闭');
    assert.strictEqual(sum0.durationVisible, true, '时长卡片仍展示');
    assert.strictEqual(sum0.durationBalance, 0, '新用户初始 0 小时');
    assert.strictEqual(sum0.durationFenPerHour, 1000);
    assert.strictEqual(sum0.durationExchangeEnabled, false);
    ok('summary：新用户 0 小时，兑换关闭');

    const unauth = await api('POST', '/api/mp/love/duration/apply', { amount: 100 });
    assert.strictEqual(unauth.code, 40101, '未登录申请应被拦');
    ok('未登录申请被拒（40101）');

    const closed = await expectCode('POST', '/api/mp/love/duration/apply', { amount: 100 },
      mpToken, null, 40085, '历史兑换入口');
    assert.ok(/购物自动发放/.test(closed.message), '应说明改为购物自动发放：' + closed.message);
    ok('POST /love/duration/apply：40085，文案指向购物自动发放');

    // 越权：C 端 token 不能调运营发放（admin 校验不过 → 40102 登录态失效）
    await expectCode('POST', '/api/admin/duration/grant',
      { userId: uid, hours: 1, reason: 'x' }, mpToken, null, 40102, 'C 端 token 调发放');
    ok('C 端 token 调运营发放被拒（40102）');

    await expectCode('POST', '/api/admin/duration/grant',
      { userId: 999999, hours: 1, reason: 'x' }, superToken, null, 40007, '用户不存在');
    await expectCode('POST', '/api/admin/duration/grant',
      { userId: uid, hours: 0, reason: 'x' }, superToken, null, 40093, '小时数非法');
    await expectCode('POST', '/api/admin/duration/grant',
      { userId: uid, hours: 2, reason: '  ' }, superToken, null, 40094, '缺发放原因');
    ok('发放校验：用户不存在 40007 / 小时数 40093 / 缺原因 40094');

    const grantPayload = {
      userId: uid, hours: 3, reason: '新用户公益礼包', requestNo: 'smoke-duration-grant-1',
    };
    const grantedHttp = await call('POST', '/api/admin/duration/grant', grantPayload, superToken);
    assert.strictEqual(grantedHttp.hours, 3);
    assert.strictEqual(grantedHttp.balance, 3);
    assert.strictEqual(grantedHttp.source, 'admin_grant');
    // 同一 requestNo 重试（模拟响应超时后管理员再点一次）：返回原记录，不重复发放
    const grantedRetry = await call('POST', '/api/admin/duration/grant', grantPayload, superToken);
    assert.strictEqual(grantedRetry.id, grantedHttp.id, '重试应命中同一条发放记录');
    assert.strictEqual(grantedRetry.code, grantedHttp.code);
    assert.strictEqual(grantedRetry.balance, 3, '重试不得让余额翻倍');
    ok('POST /admin/duration/grant：+3 小时；同 requestNo 重试幂等');

    const sumAfter = await call('GET', '/api/mp/love/summary', null, mpToken);
    assert.strictEqual(sumAfter.durationBalance, 3, '用户端 summary 余额同步');
    const myDur = await call('GET', '/api/mp/love/durations', null, mpToken, { pageNum: 1, pageSize: 10 });
    assert.strictEqual(myDur.total, 1);
    assert.strictEqual(myDur.balance, 3);
    assert.strictEqual(myDur.list[0].sourceText, '平台发放');
    assert.strictEqual(myDur.list[0].remark, '新用户公益礼包');
    assert.strictEqual(myDur.list[0].reviewAdminName, undefined, 'C 端不下发审核人');
    ok('用户端：summary / 明细余额 3，来源与原因可见，无审核人身份');

    const msgs = await call('GET', '/api/mp/message/list', null, mpToken, { pageNum: 1, pageSize: 10 });
    const grantMsg = (msgs.list || []).filter(function (m) { return m.title === '公益时长发放 +3 小时'; })[0];
    assert.ok(grantMsg, '用户应看到发放站内信');
    ok('站内信：公益时长发放 +3 小时');

    const store = require(path.join(__dirname, '..', 'src', 'store'));

    // 工作台待办：历史兑换单（status=0）必须能在 durationOrders 里被发现
    await store.runInScope(function (d) {
      d.durationOrders.push({
        id: 999001, userId: uid, amount: 100, hours: 2, status: 0,
        source: 'love_exchange', direction: 1, refNo: '', remark: '',
        code: '', reviewNote: '', reviewTime: '', reviewAdminId: 0, reviewAdminName: '',
        createTime: '2026-11-01 10:00:00',
      });
    });
    const todo = await call('GET', '/api/admin/dashboard/todo', null, superToken);
    assert.ok(todo.some(function (t) {
      return t.type === 'duration' && /历史公益时长兑换待审核/.test(t.title);
    }), '工作台应出现历史公益时长待审待办');
    ok('工作台待办：历史兑换单进入 durationOrders 待审提醒');

    // D1：MySQL 下 d.auditLogs 读出来恒为空（审计表按量增长，读接口直接查库），必须走驱动级查询
    const opLog = USE_MYSQL
      ? ((await store.listOperationLogs({ pageNum: 1, pageSize: 20 })).list || [])[0]
      : await store.runInScope(function (d) { return (d.auditLogs || [])[0]; });
    assert.ok(opLog, '应写操作日志');
    assert.strictEqual(opLog.module, '公益时长');
    assert.strictEqual(opLog.action, '发放公益时长');
    assert.strictEqual(opLog.targetId, String(uid));
    assert.ok(/\+3 小时/.test(opLog.targetDesc), '描述含发放小时数：' + opLog.targetDesc);
    assert.ok(/"balance":0/.test(opLog.beforeJson), 'before 记录发放前余额');
    assert.ok(/"balance":3/.test(opLog.afterJson), 'after 记录发放后余额');
    assert.ok(/"reason":"新用户公益礼包"/.test(opLog.afterJson), 'after 记录原因');
    ok('操作日志：模块/动作/目标/前后余额/原因齐全');

    // 资质原图属于敏感材料：只有 farmer:material:view 能拿到 fileUrl
    const opToken = (await loginAdmin('operator')).token;
    await store.runInScope(function (d) {
      d.farmerQualifications.push({
        qualificationId: 999002, farmerId: 1, typeCode: 'food_business', certificateNo: 'JY-X',
        issuer: '', validFrom: '', validTo: '2099-12-31', fileName: 'smoke-license.jpg',
        fileUrl: '/uploads/qualification/smoke-license.jpg', status: 'approved', source: 'goods',
        reviewedBy: 0, reviewTime: '', createTime: '2026-11-01 10:00:00', updateTime: '2026-11-01 10:00:00',
      });
    });
    const supFarmer = await call('GET', '/api/admin/farmer/detail?farmerId=1', undefined, superToken);
    const opFarmer = await call('GET', '/api/admin/farmer/detail?farmerId=1', undefined, opToken);
    const supQual = supFarmer.qualifications.filter(function (x) { return x.qualificationId === 999002; })[0];
    const opQual = opFarmer.qualifications.filter(function (x) { return x.qualificationId === 999002; })[0];
    assert.strictEqual(supQual.fileUrl, '/uploads/qualification/smoke-license.jpg');
    assert.strictEqual(opQual.fileUrl, '', '运营专员无材料权限，不得下发资质原图');
    assert.strictEqual(opQual.fileUrlHidden, true);
    ok('农户详情：资质原图仅材料查看权限下发，运营专员只见元数据');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message ? e.message : e));
    if (e && e.stack) console.error(String(e.stack).split('\n').slice(0, 6).join('\n'));
  } finally {
    console.log('========================================================');
    console.log(failed ? '公益时长自测失败' : ('公益时长自测通过：' + passed + ' 项'));
    try { if (server && server.close) server.close(); } catch (e) {}
    await harness.close(); // 关连接池，否则 MySQL 模式下进程不退出（断言全绿却 exit=124）

    setTimeout(function () { process.exit(failed ? 1 : 0); }, 250);
  }
})();

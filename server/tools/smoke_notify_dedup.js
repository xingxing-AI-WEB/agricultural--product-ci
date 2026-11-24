/**
 * 支付回调幂等与原子性自测 —— M2
 *
 * 覆盖：
 *   ① 同一 eventId 重复推送 5 次 → 只入账一次，其余一律 HTTP 200 成功且不重复入账
 *      （重复路径可能是 idempotent:true 或 duplicate:true，见用例 ① 内注释）
 *   ② 业务校验失败（金额不符）后，事件**没有**落库；修正金额后同 eventId 能正常入账
 *      （这一条专门证明「判定与业务写在同一事务」，防止退化成「钱到单未付」）
 *   ③ tier=none 集合被读取时抛 50011，不会补空数组
 *
 * 用法：node tools/smoke_notify_dedup.js
 * MySQL 下的并发同 eventId（10 并发）见 tools/smoke_snapshot_tier_mysql.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8793;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-notify-dedup-' + Date.now());

const harness = require('./_smoke_harness');
process.env.PORT = String(PORT);
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'notify-dedup-smoke';
process.env.XZ_PAY_MODE = 'mock';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
/* 必须清空真实微信凭据，否则 demo code 会去连 code2session 而被判 40100 */
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';
/* 种子商户与用例账号共用同一店铺，放开自购拦截（同 smoke_payment_refund.js） */
process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD = 'true';

/* 服务在 require 时开始监听（与 smoke_payment_refund.js 一致） */
const server = require(path.join(__dirname, '..', 'src', 'app.js'));

const track = require(path.join(__dirname, '..', 'src', 'track.js'));

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health')
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (j.code === 0) return resolve(j.data);
          throw new Error('health 返回异常');
        })
        .catch(function (e) {
          if (Date.now() > deadline) return reject(new Error('服务启动超时：' + e.message));
          setTimeout(poll, 200);
        });
    })();
  });
}

async function request(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, {
    method: method,
    headers: headers,
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  return res.json();
}

async function call(method, url, body, token) {
  const json = await request(method, url, body, token);
  assert.strictEqual(json.code, 0, url + ' 应成功，实际：' + json.message + '（' + json.code + '）');
  return json.data;
}

(async function run() {
  try {
    await waitHealthy(15000);
    await harness.prepare();
    const store = require(path.join(__dirname, '..', 'src', 'store.js'));

    console.log('支付回调幂等与原子性自测');
    console.log('========================================================');

    const mp = await call('POST', '/api/mp/auth/login', { code: 'notify-dedup-smoke' });
    const mpToken = mp.token;

    /* ① 重复推送 5 次只入账一次 */
    const detail = await call('GET', '/api/mp/goods/detail?goodsId=1', null, null);
    const order = await call('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: detail.shopId,
      items: [{ goodsId: 1, skuId: detail.skus[0].skuId, qty: 1 }],
      idempotentKey: 'notify-dedup-' + Date.now(),
    }, mpToken);
    const prepared = await call('POST', '/api/mp/order/payment/prepare', { orderNo: order.orderNo }, mpToken);
    const eventId = 'DEDUP-' + prepared.outTradeNo;
    const notifyBody = {
      orderNo: order.orderNo,
      outTradeNo: prepared.outTradeNo,
      transactionId: 'TXDEDUP' + String(Date.now()).slice(-8),
      amountFen: order.payAmount,
      eventId: eventId,
    };
    const first = await call('POST', '/api/mp/payment/mock/notify', notifyBody, mpToken);
    assert.strictEqual(first.idempotent, false, '首次回调应真正入账');
    /*
     * 重复回调有两条合法路径，都要求「渠道方拿到成功且不入账」：
     *   a) 流水已 paid → completePayment 提前幂等返回 idempotent:true（主流路径）
     *   b) 流水未 paid 但事件已存在 → 事务内钩子判重 → 整事务回滚 → {duplicate:true}
     * 所以这里断言的是不变量（成功码 + 不重复入账），而不是某一个字段。
     */
    let idempotentCount = 0;
    let duplicateCount = 0;
    for (let i = 0; i < 4; i++) {
      const again = await request('POST', '/api/mp/payment/mock/notify', notifyBody, mpToken);
      assert.strictEqual(again.code, 0, '重复回调必须返回成功码，实际：' + again.message);
      if (again.data && again.data.duplicate === true) duplicateCount += 1;
      if (again.data && again.data.idempotent === true) idempotentCount += 1;
    }
    assert.strictEqual(idempotentCount + duplicateCount, 4,
      '后 4 次都必须命中幂等分支（idempotent=' + idempotentCount + ' duplicate=' + duplicateCount + '）');
    const events = await store.listNotifyEvents({ orderNo: order.orderNo });
    assert.strictEqual(events.length, 1, '同 eventId 只应有一行事件，实际 ' + events.length);
    ok('同一 eventId 推送 5 次 → 只入账一次，其余 200 成功且不重复入账');

    /* ② 业务校验失败后，事件未落库；修正后同 eventId 能入账 */
    const detail2 = await call('GET', '/api/mp/goods/detail?goodsId=1', null, null);
    const order2 = await call('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: detail2.shopId,
      items: [{ goodsId: 1, skuId: detail2.skus[0].skuId, qty: 1 }],
      idempotentKey: 'notify-dedup-atomic-' + Date.now(),
    }, mpToken);
    const prepared2 = await call('POST', '/api/mp/order/payment/prepare', { orderNo: order2.orderNo }, mpToken);
    const eventId2 = 'ATOMIC-' + prepared2.outTradeNo;
    const bad = await request('POST', '/api/mp/payment/mock/notify', {
      orderNo: order2.orderNo,
      outTradeNo: prepared2.outTradeNo,
      transactionId: 'TXATOMIC' + String(Date.now()).slice(-8),
      amountFen: Number(order2.payAmount) - 1,
      eventId: eventId2,
    }, mpToken);
    assert.strictEqual(bad.code, 40921, '金额不符应返回 40921，实际：' + bad.code);
    const eventsAfterFail = await store.listNotifyEvents({ orderNo: order2.orderNo });
    assert.strictEqual(eventsAfterFail.length, 0, '业务失败后事件绝不能落库（否则重试会被判重复）');
    const stateAfterFail = await store.runInScope(function (d) {
      const o = d.orders.filter(function (x) { return x.orderNo === order2.orderNo; })[0];
      return { status: Number(o.status), paymentStatus: o.paymentStatus };
    });
    assert.strictEqual(stateAfterFail.status, 0, '业务失败后订单不应被推进');
    const retryOk = await call('POST', '/api/mp/payment/mock/notify', {
      orderNo: order2.orderNo,
      outTradeNo: prepared2.outTradeNo,
      transactionId: 'TXATOMIC' + String(Date.now()).slice(-8),
      amountFen: order2.payAmount,
      eventId: eventId2,
    }, mpToken);
    assert.strictEqual(retryOk.idempotent, false, '修正后同 eventId 应能正常入账');
    const eventsFinal = await store.listNotifyEvents({ orderNo: order2.orderNo });
    assert.strictEqual(eventsFinal.length, 1, '修正后应恰好写一行事件');
    ok('业务失败后事件未落库，修正后同 eventId 可正常入账（原子性未被拆掉）');

    /* ③ tier=none 集合读取抛 50011 */
    const tracker = track.createTracker();
    const fake = track.wrapSnapshot({ orders: [] }, tracker, new Set(['paymentNotifyEvents']));
    let trapErr = null;
    try {
      if (!fake.paymentNotifyEvents) fake.paymentNotifyEvents = [];
    } catch (e) {
      trapErr = e;
    }
    assert.ok(trapErr, '读取 tier=none 集合必须抛错');
    assert.strictEqual(trapErr.code, 50011, '错误码应为 50011，实际：' + trapErr.code);
    ok('tier=none 集合被读取时抛 50011，不会补空数组');

    /*
     * ④ 事务内钩子判重路径（本地唯一能真正走到的 duplicate 分支）
     *
     * 场景构造：先让事件行落库（模拟"这条 eventId 已处理过"），再对一笔**未支付**订单
     * 推送同一 eventId。此时 completePayment 不会早退（流水还是 pending），
     * 会一路走到 recordEvent 登记钩子 → claimEvent 撞主键 → 抛 duplicate →
     * 整事务回滚 → app.js 返回 200 + {duplicate:true}，订单保持未支付。
     *
     * 这条断言能证伪"判定被搬到事务外"：若钩子提前在入口执行，事件与订单会分属两个事务，
     * 订单就会被推进（钱到单未付的反向形态）。
     */
    const detail3 = await call('GET', '/api/mp/goods/detail?goodsId=1', null, null);
    const order3 = await call('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: detail3.shopId,
      items: [{ goodsId: 1, skuId: detail3.skus[0].skuId, qty: 1 }],
      idempotentKey: 'notify-dedup-hook-' + Date.now(),
    }, mpToken);
    const prepared3 = await call('POST', '/api/mp/order/payment/prepare', { orderNo: order3.orderNo }, mpToken);
    const eventId3 = 'HOOKDUP-' + prepared3.outTradeNo;
    const seedScope = await store.readScope();
    seedScope.inTransaction(function (tx) {
      return require(path.join(__dirname, '..', 'src', 'idempotency.js')).claimEvent(tx, {
        eventId: eventId3,
        provider: 'mock',
        eventType: 'payment.success',
        orderNo: order3.orderNo,
        transactionId: 'SEED' + eventId3,
        amountFen: order3.payAmount,
      });
    });
    await seedScope.commit();
    const seededEvents = await store.listNotifyEvents({ orderNo: order3.orderNo });
    assert.strictEqual(seededEvents.length, 1, '前置：事件行应已落库');
    const dupResp = await request('POST', '/api/mp/payment/mock/notify', {
      orderNo: order3.orderNo,
      outTradeNo: prepared3.outTradeNo,
      transactionId: 'TXHOOKDUP' + String(Date.now()).slice(-8),
      amountFen: order3.payAmount,
      eventId: eventId3,
    }, mpToken);
    assert.strictEqual(dupResp.code, 0, '重复 eventId 必须返回成功码，实际：' + dupResp.message);
    assert.strictEqual(dupResp.data && dupResp.data.duplicate, true,
      '应返回 {duplicate:true}，实际：' + JSON.stringify(dupResp.data));
    const order3State = await store.runInScope(function (d) {
      const o = d.orders.filter(function (x) { return x.orderNo === order3.orderNo; })[0];
      return { status: Number(o.status), paymentStatus: o.paymentStatus };
    });
    assert.strictEqual(order3State.status, 0, '判重回滚后订单必须保持未支付（钱到单未付的反向形态）');
    const eventsAfterDup = await store.listNotifyEvents({ orderNo: order3.orderNo });
    assert.strictEqual(eventsAfterDup.length, 1, '重复回调不得多写事件行');
    ok('事务内钩子判重：重复 eventId 返回 {duplicate:true} 且整事务回滚');

    /*
     * R1 回归：只有主键冲突（1062）才算重复。
     * INSERT IGNORE 会把「event_id 超长被截断」「NOT NULL 违约」等一并降级成 warning，
     * affectedRows 变 0 → 被误判成 duplicate → 整事务回滚 + 200 {duplicate:true}，
     * 真实的数据错误被彻底吞掉。这里用假连接把两类错误各喂一次，断言分得清。
     */
    const idempotency = require(path.join(__dirname, '..', 'src', 'idempotency.js'));
    const fakeEvent = { eventId: 'ERRCLASSIFY-1', provider: 'mock', eventType: 'payment.success' };
    const fakeTx = function (err) {
      return {
        kind: 'mysql',
        conn: { query: function () { return Promise.reject(err); } },
      };
    };
    let dupErr = null;
    try {
      await idempotency.claimEvent(fakeTx({ errno: 1062, code: 'ER_DUP_ENTRY' }), fakeEvent);
    } catch (e) { dupErr = e; }
    assert.ok(dupErr && dupErr.duplicate === true, '1062 必须判为重复');
    assert.strictEqual(dupErr.code, 20000);
    const tooLong = { errno: 1406, code: 'ER_DATA_TOO_LONG', message: 'Data too long for column event_id' };
    let otherErr = null;
    try {
      await idempotency.claimEvent(fakeTx(tooLong), fakeEvent);
    } catch (e) { otherErr = e; }
    assert.strictEqual(otherErr, tooLong, '非 1062 的错误必须原样上抛，不能被改写成 duplicate');
    assert.ok(!otherErr.duplicate, '字段超长/约束错误不得被当成重复');
    ok('判重只认主键冲突 1062，字段超长等真实错误原样上抛（R1 回归）');

    /*
     * 静态防回归闸：paymentNotifyEvents 已退出快照（tier=none），
     * 业务层再直接读 ctx.d.paymentNotifyEvents 会抛 50011。
     *
     * 这个坑的可怕之处是「JSON 测试全绿、生产才炸」：JSON 驱动不做分级，
     * 集合一直在快照里，本地怎么写都能过。所以只能靠源码扫描拦。
     */
    const SRC = path.join(__dirname, '..', 'src');
    const ALLOW_PAYMENT_NOTIFY_READ = [
      'drivers/mysqlStore.js', // 负责按分级载入/写回
      'drivers/jsonStore.js',  // 同上（JSON 不做分级）
      'snapshotTiers.js',      // 分级定义本身
      'payment.js',            // recordEvent 的无钩子兜底分支，由 get 陷阱 fail-closed
      'idempotency.js',        // JSON 分支的内存判重，读的是钩子句柄的 data（全量快照）
      'track.js',              // 集合主键映射表（eventId），diff 用
      'seed.js',               // 种子数据里的空集合占位
    ];
    const offenders = [];
    (function walk(dir) {
      fs.readdirSync(dir, { withFileTypes: true }).forEach(function (ent) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) return walk(full);
        if (!ent.name.endsWith('.js')) return;
        const rel = path.relative(SRC, full).replace(/\\/g, '/');
        if (ALLOW_PAYMENT_NOTIFY_READ.indexOf(rel) > -1) return;
        if (/paymentNotifyEvents/.test(fs.readFileSync(full, 'utf8'))) offenders.push(rel);
      });
    })(SRC);
    assert.deepStrictEqual(offenders, [],
      '以下文件在业务层直接引用了 paymentNotifyEvents（该集合已 tier=none，' +
      '生产读取会抛 50011）：' + offenders.join('、') +
      '。请改用 store.listNotifyEvents()');
    ok('静态闸：业务层没有直接读已退出快照的 paymentNotifyEvents');

    console.log('========================================================');
    console.log('✅ 全部通过（' + passed + ' 项）');
    await harness.close();
    try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
    process.exit(0);
  } catch (e) {
    console.error('❌ 用例失败：', e && e.stack ? e.stack : e);
    await harness.close();
    try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e2) {}
    process.exit(1);
  }
})();

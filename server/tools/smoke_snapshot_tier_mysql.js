/**
 * 快照分级 + 并发幂等（MySQL 专项）—— M2
 *
 * 覆盖：
 *   ① payment_notify_events 不在快照里；读取抛 50011
 *   ② 10 并发同 eventId → DB 恰好 1 行，只入账一次
 *   ③ 只有钩子、业务数据无变更的请求也必须提交（commitScope 的 hasChanges 含 hooks）
 *
 * 用法：cd server && SMOKE_DRIVER=mysql node tools/smoke_snapshot_tier_mysql.js
 */

const assert = require('assert');
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();

if (!USE_MYSQL) {
  console.error('[REFUSE] 本用例只能在 MySQL 驱动下运行：SMOKE_DRIVER=mysql node tools/smoke_snapshot_tier_mysql.js');
  process.exit(1);
}

process.env.NODE_ENV = 'test';
const idempotency = require('../src/idempotency');

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

(async function run() {
  try {
    const store = require('../src/store');
    await store.init();
    await harness.prepare();

    console.log('快照分级 + 并发幂等（MySQL）');
    console.log('========================================================');

    /* ① 集合不在快照里，读取抛 50011 */
    const sc = await store.readScope({ cache: false });
    let trap = null;
    try { sc.data.paymentNotifyEvents; } catch (e) { trap = e; }
    assert.ok(trap, 'paymentNotifyEvents 必须不在快照里');
    assert.strictEqual(trap.code, 50011, '错误码应为 50011，实际：' + trap.code);
    ok('paymentNotifyEvents 已退出快照，读取抛 50011');

    /* ③ 只有钩子、无业务脏数据的提交必须生效 */
    const onlyHook = await store.readScope({ cache: false });
    const marker = 'HOOKONLY-' + Date.now();
    onlyHook.inTransaction(function (tx) {
      return idempotency.claimEvent(tx, {
        eventId: marker, provider: 'smoke', eventType: 'payment.success',
        orderNo: 'NONE', transactionId: marker, amountFen: 1,
      });
    });
    await onlyHook.commit();
    const rowsOne = await store.listNotifyEvents({ limit: 500 });
    assert.ok(rowsOne.some(function (r) { return r.eventId === marker; }),
      '只有钩子的请求也必须提交（commitScope 的 hasChanges 要把 hooks 算进去）');
    ok('只有钩子、无业务变更的请求也会提交');

    /* ①-b 重复登记 → duplicate，且 DB 仍只有一行 */
    const dupSc = await store.readScope({ cache: false });
    dupSc.inTransaction(function (tx) {
      return idempotency.claimEvent(tx, {
        eventId: marker, provider: 'smoke', eventType: 'payment.success',
        orderNo: 'NONE', transactionId: marker, amountFen: 1,
      });
    });
    let dupErr = null;
    try { await dupSc.commit(); } catch (e) { dupErr = e; }
    assert.ok(dupErr && dupErr.duplicate === true, '重复 eventId 应抛 duplicate，实际：' + (dupErr && dupErr.message));
    const rowsTwo = await store.listNotifyEvents({ limit: 500 });
    assert.strictEqual(
      rowsTwo.filter(function (r) { return r.eventId === marker; }).length, 1,
      '重复登记后 DB 仍应只有一行'
    );
    ok('重复 eventId 抛 duplicate 并整事务回滚，DB 只有一行');

    /* ② 10 并发同 eventId */
    const concurrentId = 'CONC-' + Date.now();
    const results = await Promise.all(Array.from({ length: 10 }, function () {
      return (async function () {
        const s = await store.readScope({ cache: false });
        s.inTransaction(function (tx) {
          return idempotency.claimEvent(tx, {
            eventId: concurrentId, provider: 'smoke', eventType: 'payment.success',
            orderNo: 'NONE', transactionId: concurrentId, amountFen: 1,
          });
        });
        try {
          await s.commit();
          return 'ok';
        } catch (e) {
          return (e && e.duplicate) ? 'dup' : ('err:' + (e && e.message));
        }
      })();
    }));
    const okCount = results.filter(function (r) { return r === 'ok'; }).length;
    const dupCount = results.filter(function (r) { return r === 'dup'; }).length;
    assert.strictEqual(okCount, 1, '并发下应恰好 1 个成功，实际 ok=' + okCount + ' results=' + JSON.stringify(results));
    assert.strictEqual(dupCount, 9, '其余 9 个应为 duplicate，实际 dup=' + dupCount + ' results=' + JSON.stringify(results));
    ok('10 并发同 eventId → 恰好 1 行、1 次成功（InnoDB 主键唯一约束兜底）');

    console.log('========================================================');
    console.log('✅ 全部通过（' + passed + ' 项）');
    await harness.close();
    process.exit(0);
  } catch (e) {
    console.error('❌ 用例失败：', e && e.stack ? e.stack : e);
    await harness.close();
    process.exit(1);
  }
})();

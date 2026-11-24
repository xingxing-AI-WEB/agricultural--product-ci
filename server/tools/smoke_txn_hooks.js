/**
 * 事务内钩子（scope.inTransaction）语义自测 —— M1
 *
 * 覆盖：
 *   ① 钩子在提交内执行，且能改到即将落盘的数据
 *   ② 钩子抛错 → 整次提交不生效（数据未落盘）
 *   ③ 未登记钩子时，普通提交流程与以前一致（无回归）
 *   ④ 流水 ID 以 seq 为真源，内存历史仅兜底
 *   ⑤ 钩子失败后重试：不能静默变成空操作
 *   ⑥ 只登记钩子、业务数据零变更时，钩子仍必须执行
 *
 * 用法：node tools/smoke_txn_hooks.js
 * 真事务/真回滚（InnoDB 下的钩子位置、并发同 eventId）由 M2 的 MySQL 专项用例覆盖，
 * 见 docs/specs/plans/2026-11-24-arch-m1m2.md 任务 16。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_DIR = path.join(os.tmpdir(), 'xz-txn-hooks-' + Date.now() + '-' + process.pid);
process.env.DB_DRIVER = 'json';
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.NODE_ENV = 'test';

const store = require(path.join(__dirname, '..', 'src', 'store.js'));
const orderState = require(path.join(__dirname, '..', 'src', 'orderState.js'));

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

(async function run() {
  try {
    await store.init();
    await store.reset();

    console.log('事务内钩子自测');
    console.log('========================================================');

    /* ① 钩子在提交内执行 */
    const sc1 = await store.readScope();
    let hookRan = 0;
    let hookKind = '';
    sc1.inTransaction(function (tx) {
      hookRan += 1;
      hookKind = tx.kind;
      tx.data.donations = tx.data.donations || [];
      tx.data.donations.push({ donationId: 990001, amountFen: 100, source: 'hook' });
      return Promise.resolve();
    });
    await sc1.commit();
    assert.strictEqual(hookRan, 1, '钩子应执行恰好一次');
    assert.strictEqual(hookKind, 'json', 'JSON 驱动钩子应拿到 kind=json');
    const after1 = await store.readScope();
    assert.ok(
      (after1.data.donations || []).some(function (x) { return x.donationId === 990001; }),
      '钩子内的写入应随提交生效'
    );
    ok('钩子在提交内执行，写入随提交生效');

    /* ② 钩子抛错 → 数据未落盘 */
    const sc2 = await store.readScope();
    sc2.data.donations.push({ donationId: 990002, amountFen: 200, source: 'must-not-persist' });
    sc2.inTransaction(function () {
      const err = new Error('重复的支付通知');
      err.duplicate = true;
      throw err;
    });
    await assert.rejects(sc2.commit(), /重复的支付通知/);
    const after2 = await store.readScope();
    assert.ok(
      !(after2.data.donations || []).some(function (x) { return x.donationId === 990002; }),
      '钩子抛错时，本次请求的所有改动都不能落盘'
    );
    ok('钩子抛错 → 整次提交不生效（原子性）');

    /* ③ 无钩子的普通提交不回归 */
    const sc3 = await store.readScope();
    sc3.data.donations.push({ donationId: 990003, amountFen: 300, source: 'plain' });
    await sc3.commit();
    const after3 = await store.readScope();
    assert.ok(
      (after3.data.donations || []).some(function (x) { return x.donationId === 990003; }),
      '未登记钩子时普通提交仍应生效'
    );
    ok('未登记钩子时普通提交流程不回归');

    /* ④ 流水 ID 真源 */
    const d1 = { seq: { orderStatusLog: 100 }, orderStatusLogs: [{ id: 3 }] };
    assert.strictEqual(orderState.appendLog(d1, { orderNo: 'T1', fromStatus: -1, toStatus: 0 }).id, 101,
      'seq 应主导流水 ID（100 → 101）');
    const d2 = { seq: {}, orderStatusLogs: [{ id: 7 }] };
    assert.strictEqual(orderState.appendLog(d2, { orderNo: 'T2', fromStatus: -1, toStatus: 0 }).id, 8,
      'seq 缺失时应用内存 max 兜底（7 → 8）');
    ok('流水 ID 以 seq 为真源、内存历史仅兜底');

    /* ⑤ 钩子失败后重试，不能静默变成空操作 */
    const sc4 = await store.readScope();
    let attempts = 0;
    sc4.inTransaction(function (tx) {
      attempts += 1;
      if (attempts === 1) {
        const err = new Error('第一次提交失败');
        err.duplicate = true;
        throw err;
      }
      tx.data.donations.push({ donationId: 990005, amountFen: 500, source: 'retry' });
      return Promise.resolve();
    });
    await assert.rejects(sc4.commit(), /第一次提交失败/);
    await sc4.commit();
    assert.strictEqual(attempts, 2, '重试必须真的重跑钩子（实际执行 ' + attempts + ' 次）');
    const after5 = await store.readScope();
    assert.ok(
      (after5.data.donations || []).some(function (x) { return x.donationId === 990005; }),
      '重试提交必须真正落盘，不能是静默空操作'
    );
    ok('钩子失败后重试会重跑钩子并真正落盘');

    /* ⑥ 只登记钩子、业务数据零变更 → 钩子仍必须执行 */
    const sc6 = await store.readScope();
    let hookOnlyRan = 0;
    sc6.inTransaction(function (tx) {
      hookOnlyRan += 1;
      tx.data.donations.push({ donationId: 990006, amountFen: 600, source: 'hook-only' });
      return Promise.resolve();
    });
    await sc6.commit();
    assert.strictEqual(hookOnlyRan, 1, '无业务脏数据时钩子也必须执行恰好一次');
    const after6 = await store.readScope();
    assert.ok(
      (after6.data.donations || []).some(function (x) { return x.donationId === 990006; }),
      '只有钩子的提交也必须落盘（MySQL 下对应 commitScope 的 hasChanges 要把 hooks 算进去）'
    );
    ok('只登记钩子、零业务变更时仍会提交并落盘');

    /* ⑦ 提交成功后再次 commit()：钩子不得重跑 */
    const sc7 = await store.readScope();
    let once7 = 0;
    sc7.inTransaction(function () { once7 += 1; return Promise.resolve(); });
    await sc7.commit();
    await sc7.commit();
    assert.strictEqual(once7, 1, '成功后重复 commit() 不能让钩子重跑（实际 ' + once7 + ' 次）');
    ok('提交成功后重复 commit() 不重跑钩子');

    /* ⑧ 并发 commit()：共用同一次提交，钩子只跑一次 */
    const sc8 = await store.readScope();
    let once8 = 0;
    sc8.inTransaction(function () { once8 += 1; return Promise.resolve(); });
    await Promise.all([sc8.commit(), sc8.commit()]);
    assert.strictEqual(once8, 1, '并发 commit() 应共用一次提交（钩子实际执行 ' + once8 + ' 次）');
    ok('并发 commit() 共用一次提交，钩子只跑一次');

    /* ⑨ inTransaction 入参校验 */
    const sc9 = await store.readScope();
    assert.throws(function () { sc9.inTransaction(123); }, /inTransaction 需要函数/);
    ok('inTransaction 传入非函数立即抛错');

    console.log('========================================================');
    console.log('✅ 全部通过（' + passed + ' 项）');
    try {
      fs.rmSync(DATA_DIR, { recursive: true, force: true });
    } catch (e) {}
    process.exit(0);
  } catch (e) {
    console.error('❌ 用例失败：', e && e.stack ? e.stack : e);
    try {
      fs.rmSync(DATA_DIR, { recursive: true, force: true });
    } catch (e2) {}
    process.exit(1);
  }
})();

/**
 * 状态流水窗口化（MySQL 专项）—— M3
 *
 * 覆盖：
 *   ① 快照只载入最近 N 行（XZ_SNAPSHOT_WINDOW_ROWS 生效）
 *   ② 窗口外的老订单流水仍能完整取回（快照 ∪ 查库的并集，spec §6.4 的核心验收）
 *   ③ 窗口内的新订单流水完整，且不与查库结果重复（自然键去重）
 *   ④ 本请求尚未提交的写入对 statusLogsOf 可见（商家审核退款后立刻看详情）
 *   ⑤ 窗口化后新写流水的 id 不与已有行冲突（seq 真源 + MAX(id) 兜底）
 *
 * 为什么必须真库：窗口化是 mysqlStore 专属行为，JSON 驱动全量在内存，
 * 在这上面测「窗口」只会得到恒真断言（假绿）。
 *
 * 用法：SMOKE_DRIVER=mysql XZ_SNAPSHOT_WINDOW_ROWS=5 node tools/smoke_snapshot_window_mysql.js
 */

const assert = require('assert');
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();

if (!USE_MYSQL) {
  console.error('[REFUSE] 本用例只能在 MySQL 驱动下运行：SMOKE_DRIVER=mysql node tools/smoke_snapshot_window_mysql.js');
  process.exit(1);
}

process.env.NODE_ENV = 'test';
/* 窗口压到 5 行，让"造 20 行"就能稳定复现窗口外场景，不依赖大数据量 */
process.env.XZ_SNAPSHOT_WINDOW_ROWS = '5';

const WIN = 5;

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

(async function run() {
  try {
    const store = require('../src/store');
    const orderState = require('../src/orderState');
    const orderStatusQuery = require('../src/orderStatusQuery');
    const mysqlStore = require('../src/drivers/mysqlStore');

    await store.init();
    await harness.prepare();

    console.log('状态流水窗口化（MySQL，窗口=' + WIN + ' 行）');
    console.log('========================================================');

    /* ---------- 造数：老订单在窗口外，新订单在窗口内 ---------- */
    const stamp = Date.now();
    const oldOrderNo = 'WIN-OLD-' + stamp;
    const newOrderNo = 'WIN-NEW-' + stamp;
    const fillerNo = 'WIN-FILL-' + stamp;

    const sc0 = await mysqlStore.readScope({ cache: false });
    const conn = await mysqlStore.getPool().getConnection();
    try {
      /*
       * 先写老订单的 3 条（id 最小），再写 15 条填充，最后写新订单的 2 条。
       * 窗口取 id 最大的 5 条 → 老订单 3 条必然落在窗口外。
       */
      async function insertLog(orderNo, from, to, remark) {
        await conn.query(
          'INSERT INTO `order_status_log` (`order_no`,`from_status`,`to_status`,`trigger_end`,' +
            '`operator_id`,`biz_seq`,`remark`,`created_at`) VALUES (?,?,?,?,?,?,?,?)',
          [orderNo, from, to, 'SYSTEM', 0, '', remark, new Date().toISOString().slice(0, 19).replace('T', ' ')]
        );
      }
      for (let i = 0; i < 3; i++) await insertLog(oldOrderNo, i, i + 1, 'old-' + i);
      for (let i = 0; i < 15; i++) await insertLog(fillerNo, 0, 1, 'fill-' + i);
      for (let i = 0; i < 2; i++) await insertLog(newOrderNo, i, i + 1, 'new-' + i);
    } finally {
      conn.release();
    }

    /* ---------- ① 窗口生效 ---------- */
    const sc = await mysqlStore.readScope({ cache: false });
    const snapLogs = sc.data.orderStatusLogs || [];
    assert.strictEqual(snapLogs.length, WIN,
      '快照应只载入最近 ' + WIN + ' 行，实际 ' + snapLogs.length);
    ok('快照只载入最近 ' + WIN + ' 行（窗口化生效）');

    /* ---------- ② 老订单流水从库里补回 ---------- */
    const snapshotHasOld = snapLogs.some(function (l) { return String(l.orderNo) === oldOrderNo; });
    assert.ok(!snapshotHasOld, '前提失效：老订单流水本应被挤出窗口，却还在快照里');

    const oldLogs = await orderStatusQuery.statusLogsOf({ d: sc.data }, oldOrderNo);
    assert.strictEqual(oldLogs.length, 3,
      '窗口外老订单流水应完整取回 3 条，实际 ' + oldLogs.length);
    assert.deepStrictEqual(
      oldLogs.map(function (l) { return l.fromStatus + '->' + l.toStatus; }),
      ['0->1', '1->2', '2->3'],
      '老订单流水顺序应为状态正序'
    );
    ok('窗口外的老订单流水仍完整（快照 ∪ 查库并集生效）');

    /* ---------- ③ 新订单完整且不重复 ---------- */
    const snapshotHasNew = snapLogs.filter(function (l) { return String(l.orderNo) === newOrderNo; });
    assert.strictEqual(snapshotHasNew.length, 2, '前提失效：新订单 2 条流水本应在窗口内');

    const newLogs = await orderStatusQuery.statusLogsOf({ d: sc.data }, newOrderNo);
    assert.strictEqual(newLogs.length, 2,
      '窗口内新订单流水应为 2 条（快照与查库同一批记录必须去重），实际 ' + newLogs.length);
    ok('窗口内流水不因「快照 + 查库」而重复（自然键去重生效）');

    /* ---------- ④ 未提交写入可见 ---------- */
    const pendingNo = 'WIN-PENDING-' + stamp;
    orderState.appendLog(sc.data, {
      orderNo: pendingNo, fromStatus: -1, toStatus: 0, triggerEnd: 'MP', remark: '未提交',
    });
    const pendingLogs = await orderStatusQuery.statusLogsOf({ d: sc.data }, pendingNo);
    assert.strictEqual(pendingLogs.length, 1,
      '本请求未提交的流水必须对详情可见（否则商家审核退款后立刻看详情会少一条）');
    ok('未提交的流水对订单详情可见（不依赖 DB 事务）');

    /* ---------- ⑤ 窗口化后新写流水 id 不冲突 ---------- */
    const dbMax = await new Promise(function (resolve, reject) {
      mysqlStore.getPool().query('SELECT COALESCE(MAX(`id`),0) AS m FROM `order_status_log`')
        .then(function (r) { resolve(Number(r[0][0].m)); }, reject);
    });
    assert.ok(Number(sc.data.seq.orderStatusLog) >= dbMax,
      '快照 seq(' + sc.data.seq.orderStatusLog + ') 必须 >= DB MAX(id)(' + dbMax + ')，' +
        '否则窗口化后新流水会撞主键');

    /*
     * 真正要验证的是"写回后这条流水完整存在且没覆盖别人"，
     * 而不是某个内部函数返回值。所以用 appendLog 拿预分配 id，
     * 提交后从库里按订单号查回，断言恰好 1 条。
     */
    const idCheckNo = 'WIN-ID-' + stamp;
    const assigned = orderState.appendLog(sc.data, {
      orderNo: idCheckNo, fromStatus: -1, toStatus: 1, triggerEnd: 'SYSTEM', remark: 'id-check',
    });
    assert.ok(Number(assigned.id) > dbMax,
      '预分配 id(' + assigned.id + ') 必须大于 DB 现有 MAX(id)(' + dbMax + ')');

    await sc.commit();

    const landed = await orderStatusQuery.statusLogsOf({ d: { orderStatusLogs: [] } }, idCheckNo);
    assert.strictEqual(landed.length, 1,
      '写回后该订单应恰好 1 条流水（id 未撞已有行、未被覆盖），实际 ' + landed.length);
    assert.strictEqual(landed[0].toStatus, 1, '写回的流水内容应完整');
    ok('窗口化后新流水 id 不与已有行冲突（seq 取 DB MAX 兜底）');

    console.log('========================================================');
    console.log('✅ 全部通过（' + passed + ' 项）');
    await harness.close();
    process.exit(0);
  } catch (e) {
    console.error('\n[FAIL] ' + ((e && e.message) || e));
    if (e && e.stack) console.error(e.stack.split('\n').slice(1, 4).join('\n'));
    try { await harness.close(); } catch (_) { /* ignore */ }
    process.exit(1);
  }
})();

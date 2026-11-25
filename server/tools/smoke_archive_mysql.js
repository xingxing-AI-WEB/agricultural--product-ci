/**
 * 归档能力验收（MySQL 专项）—— M5
 *
 * 覆盖：
 *   ① 超过保留期的行被搬走，在线表行数下降、归档表行数上升，且**总量守恒**
 *   ② 归档后老订单的状态流水仍能查到（读路径 UNION 归档表，「归档 ≠ 删除」）
 *   ③ 归档后老的支付回调事件仍能查到（审计追查半年以上的回调）
 *   ④ --restore 能把归档数据灌回在线表（M5 专属回滚路径）
 *
 * 为什么必须真库：归档是纯 SQL 搬数 + DDL，JSON 驱动没有这个概念。
 *
 * 用法：SMOKE_DRIVER=mysql node tools/smoke_archive_mysql.js
 */

const assert = require('assert');
const path = require('path');
const { execFileSync } = require('child_process');

const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();

if (!USE_MYSQL) {
  console.error('[REFUSE] 归档验收只能在 MySQL 驱动下运行：SMOKE_DRIVER=mysql node tools/smoke_archive_mysql.js');
  process.exit(1);
}

process.env.NODE_ENV = 'test';

const OLD_ORDER = 'ARCH-OLD-' + Date.now();
const OLD_EVENT_A = 'ARCH-EVT-A-' + Date.now();
const OLD_EVENT_B = 'ARCH-EVT-B-' + Date.now();
const RECENT_ORDER = 'ARCH-NEW-' + Date.now();

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

function runArchive(args) {
  return execFileSync(process.execPath, [path.join(__dirname, 'archive_logs.js')].concat(args), {
    env: process.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function pad(n) { return String(n).padStart(2, '0'); }
function fmt(d) {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
    pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

(async function run() {
  try {
    const store = require('../src/store');
    const mysqlStore = require('../src/drivers/mysqlStore');

    await store.init();
    await harness.prepare();

    console.log('归档能力验收（MySQL）');
    console.log('========================================================');

    const pool = mysqlStore.getPool();
    const conn = await pool.getConnection();

    /* 两年前 / 一天前：确保分别落在 12 个月与 6 个月的保留期外/内 */
    const twoYearsAgo = new Date();
    twoYearsAgo.setFullYear(twoYearsAgo.getFullYear() - 2);
    const twoYearsAgoMs = twoYearsAgo.getTime();
    const oneDayAgoMs = Date.now() - 24 * 3600 * 1000;

    try {
      /* 重灌种子后归档表可能还留着上一轮的残留，先清空保证守恒断言准确 */
      await conn.query('DELETE FROM `order_status_log_archive`');
      await conn.query('DELETE FROM `payment_notify_events_archive`');

      /* 老订单 3 条流水 + 新订单 1 条流水（应保留） */
      for (let i = 0; i < 3; i++) {
        await conn.query(
          'INSERT INTO `order_status_log` (`order_no`,`from_status`,`to_status`,`trigger_end`,' +
            '`operator_id`,`biz_seq`,`remark`,`created_at`) VALUES (?,?,?,?,?,?,?,?)',
          [OLD_ORDER, i, i + 1, 'SYSTEM', 0, '', 'old-' + i, fmt(twoYearsAgo)]
        );
      }
      await conn.query(
        'INSERT INTO `order_status_log` (`order_no`,`from_status`,`to_status`,`trigger_end`,' +
          '`operator_id`,`biz_seq`,`remark`,`created_at`) VALUES (?,?,?,?,?,?,?,?)',
        [RECENT_ORDER, -1, 1, 'MP', 0, '', 'recent', fmt(new Date())]
      );

      /* 老事件 2 条（搬走）+ 新事件 1 条（保留） */
      for (const ev of [OLD_EVENT_A, OLD_EVENT_B]) {
        await conn.query(
          'INSERT INTO `payment_notify_events` (`event_id`,`provider`,`event_type`,`order_no`,' +
            '`transaction_id`,`amount_fen`,`status`,`message`,`create_time`,`process_time`) ' +
            'VALUES (?,?,?,?,?,?,?,?,?,?)',
          [ev, 'mock', 'payment.success', OLD_ORDER, 'TX-' + ev, 10000, 'processed', '', twoYearsAgoMs, twoYearsAgoMs]
        );
      }
      await conn.query(
        'INSERT INTO `payment_notify_events` (`event_id`,`provider`,`event_type`,`order_no`,' +
          '`transaction_id`,`amount_fen`,`status`,`message`,`create_time`,`process_time`) ' +
          'VALUES (?,?,?,?,?,?,?,?,?,?)',
        ['ARCH-EVT-NEW-' + Date.now(), 'mock', 'payment.success', RECENT_ORDER, 'TX-NEW', 100,
          'processed', '', oneDayAgoMs, oneDayAgoMs]
      );
    } finally {
      conn.release();
    }

    const countOf = async function (table) {
      const [r] = await pool.query('SELECT COUNT(*) AS n FROM `' + table + '`');
      return Number(r[0].n || 0);
    };

    const beforeOnlineLog = await countOf('order_status_log');
    const beforeArcLog = await countOf('order_status_log_archive');
    const beforeOnlineEvt = await countOf('payment_notify_events');
    const beforeArcEvt = await countOf('payment_notify_events_archive');

    /* ---------- ① 执行归档 ---------- */
    runArchive(['--execute']);

    const afterOnlineLog = await countOf('order_status_log');
    const afterArcLog = await countOf('order_status_log_archive');
    const afterOnlineEvt = await countOf('payment_notify_events');
    const afterArcEvt = await countOf('payment_notify_events_archive');

    assert.ok(afterOnlineLog < beforeOnlineLog,
      '在线流水表应减少（' + beforeOnlineLog + ' → ' + afterOnlineLog + '）');
    assert.strictEqual(afterOnlineLog - beforeOnlineLog, -(afterArcLog - beforeArcLog),
      '流水表守恒：在线减少量必须等于归档增加量');
    assert.strictEqual(beforeOnlineLog - afterOnlineLog, 3, '应恰好搬走 3 条老流水');
    ok('状态流水：在线减少 3 条、归档增加 3 条，总量守恒');

    assert.strictEqual(beforeOnlineEvt - afterOnlineEvt, 2, '应恰好搬走 2 条老事件');
    assert.strictEqual(afterOnlineEvt - beforeOnlineEvt, -(afterArcEvt - beforeArcEvt),
      '事件表守恒：在线减少量必须等于归档增加量');
    ok('支付回调事件：在线减少 2 条、归档增加 2 条，总量守恒');

    /* ---------- ② 归档后老订单流水仍可查（UNION 生效） ---------- */
    const logs = await mysqlStore.listOrderStatusLogs({ orderNo: OLD_ORDER, limit: 200 });
    assert.strictEqual(logs.length, 3,
      '归档后老订单流水仍应查到 3 条（读路径 UNION 归档表），实际 ' + logs.length);
    assert.deepStrictEqual(
      logs.map(function (l) { return l.fromStatus + '->' + l.toStatus; }),
      ['0->1', '1->2', '2->3'],
      '流水顺序应为 id 正序'
    );
    ok('归档后老订单流水仍完整可查（「归档 ≠ 删除」契约成立）');

    /* ---------- ③ 归档后老回调事件仍可查 ---------- */
    const events = await mysqlStore.listNotifyEvents({ orderNo: OLD_ORDER, limit: 100 });
    const ids = events.map(function (e) { return e.eventId; });
    assert.ok(ids.indexOf(OLD_EVENT_A) > -1 && ids.indexOf(OLD_EVENT_B) > -1,
      '归档后老回调事件仍应查到（审计追查半年以上的回调）');
    ok('归档后老回调事件仍可查（审计证据链不断）');

    /* ---------- ④ 回滚：回灌 ---------- */
    const beforeRestoreOnline = await countOf('order_status_log');
    runArchive(['--restore']);
    const afterRestoreOnline = await countOf('order_status_log');
    assert.ok(afterRestoreOnline > beforeRestoreOnline,
      '回灌后在线流水表应恢复（' + beforeRestoreOnline + ' → ' + afterRestoreOnline + '）');
    assert.strictEqual(afterRestoreOnline - beforeRestoreOnline, 3, '应回灌 3 条老流水');
    ok('--restore 能把归档数据灌回在线表（M5 专属回滚路径可用）');

    console.log('========================================================');
    console.log('✅ 全部通过（' + passed + ' 项）');
    await harness.close();
    process.exit(0);
  } catch (e) {
    console.error('\n[FAIL] ' + ((e && e.message) || e));
    if (e && e.stdout) console.error(String(e.stdout).slice(-800));
    if (e && e.stderr) console.error(String(e.stderr).slice(-800));
    if (e && e.stack) console.error(e.stack.split('\n').slice(1, 4).join('\n'));
    try { await harness.close(); } catch (_) { /* ignore */ }
    process.exit(1);
  }
})();

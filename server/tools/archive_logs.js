/**
 * 只增表归档（M5，2026-11-24）
 *
 * 归档 ≠ 删除：数据从在线表搬到归档表，总额守恒，对账/审计仍可查（读路径已 UNION）。
 *
 * 归档对象与保留期（spec §6.6）
 * ----------------------------
 *   order_status_log        在线保留 12 个月（XZ_ARCHIVE_ORDER_LOG_MONTHS）
 *   payment_notify_events   在线保留  6 个月（XZ_ARCHIVE_NOTIFY_MONTHS）
 *   refund_transactions / platform_ledger  不归档（资金凭证须全量可查）
 *
 * 为什么两张表的时间比较写法不同
 * ----------------------------
 *   order_status_log.created_at   VARCHAR(32) 'YYYY-MM-DD HH:mm:ss' → 字符串比较
 *   payment_notify_events.create_time  BIGINT epoch ms             → 数字比较
 * 这正是 spec 说的「四表时间列三种类型」，所以不能写成一套通用逻辑。
 *
 * 用法
 * ----
 *   # 预演（默认，只报数不动数据）
 *   SMOKE_DRIVER=mysql node tools/archive_logs.js
 *
 *   # 真搬
 *   SMOKE_DRIVER=mysql node tools/archive_logs.js --execute
 *
 *   # 回滚：把归档表数据灌回在线表（不删归档，可重复执行）
 *   SMOKE_DRIVER=mysql node tools/archive_logs.js --restore
 *
 *   # 调整保留期 / 批大小
 *   ... --order-months=24 --notify-months=3 --batch=500
 *
 * 安全设计
 * --------
 * - 默认 dry-run，必须显式 --execute 才动数据
 * - 每批在一个事务里「搬 + 删」，要么都成要么都不成，不会出现「归档有、在线没删」的半截状态
 * - 归档表用 CREATE TABLE IF NOT EXISTS ... LIKE 在线表：列与索引永远同步，不会因手写 DDL 漂移
 * - 时间字段为空/0 的行**不搬**（时间未知，保守留在在线表）
 */

const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();

if (!USE_MYSQL) {
  console.error('[REFUSE] 归档只能对 MySQL 执行（JSON 驱动没有大表归档需求）：');
  console.error('  SMOKE_DRIVER=mysql node tools/archive_logs.js [--execute]');
  process.exit(1);
}

process.env.NODE_ENV = process.env.NODE_ENV || 'test';

function argOf(name, fallback) {
  const hit = process.argv.slice(2).filter(function (a) { return a.indexOf('--' + name) === 0; })[0];
  if (!hit) return fallback;
  const eq = hit.indexOf('=');
  return eq > -1 ? hit.slice(eq + 1) : true;
}

const EXECUTE = argOf('execute', false) === true;
const RESTORE = argOf('restore', false) === true;
const ORDER_MONTHS = Number(argOf('order-months', process.env.XZ_ARCHIVE_ORDER_LOG_MONTHS || 12));
const NOTIFY_MONTHS = Number(argOf('notify-months', process.env.XZ_ARCHIVE_NOTIFY_MONTHS || 6));
const BATCH = Math.max(10, Number(argOf('batch', 1000)));

const ARCHIVE_DDL = [
  'CREATE TABLE IF NOT EXISTS `order_status_log_archive` LIKE `order_status_log`',
  'CREATE TABLE IF NOT EXISTS `payment_notify_events_archive` LIKE `payment_notify_events`',
];

function pad(n) { return String(n).padStart(2, '0'); }

/** epoch ms → 'YYYY-MM-DD HH:mm:ss'（本地时区，与 orderStatusLog.createdAt 写入格式一致） */
function fmtDateTime(ms) {
  const d = new Date(ms);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
    pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function monthsAgo(months) {
  const d = new Date();
  d.setMonth(d.getMonth() - months);
  return d.getTime();
}

async function ensureArchiveTables(conn) {
  for (const sql of ARCHIVE_DDL) {
    await conn.query(sql);
  }
}

async function tableCount(conn, table) {
  const [rows] = await conn.query('SELECT COUNT(*) AS n FROM `' + table + '`');
  return Number((rows[0] && rows[0].n) || 0);
}

/**
 * 按批搬数：每批一个事务，搬成功才删。
 * @returns {{moved:number, batches:number}}
 */
async function migrateInBatches(conn, cfg) {
  let moved = 0;
  let batches = 0;
  for (;;) {
    let picked;
    if (cfg.keyColumn === 'id') {
      /* order_status_log：主键自增，按 id 取批，稳定且不重复 */
      const [rows] = await conn.query(
        'SELECT `id` FROM `' + cfg.online + '` WHERE ' + cfg.where + ' ORDER BY `id` LIMIT ?',
        cfg.params.concat([BATCH])
      );
      picked = rows.map(function (r) { return r.id; });
    } else {
      /* payment_notify_events：主键是 event_id，按时间取批 */
      const [rows] = await conn.query(
        'SELECT `event_id` FROM `' + cfg.online + '` WHERE ' + cfg.where +
          ' ORDER BY `create_time` LIMIT ?',
        cfg.params.concat([BATCH])
      );
      picked = rows.map(function (r) { return r.event_id; });
    }
    if (!picked.length) break;

    await conn.beginTransaction();
    try {
      await conn.query(
        'INSERT IGNORE INTO `' + cfg.archive + '` SELECT * FROM `' + cfg.online + '` WHERE `' +
          cfg.keyColumn + '` IN (?)',
        [picked]
      );
      const [del] = await conn.query(
        'DELETE FROM `' + cfg.online + '` WHERE `' + cfg.keyColumn + '` IN (?)',
        [picked]
      );
      await conn.commit();
      moved += (del && del.affectedRows) || picked.length;
      batches += 1;
    } catch (e) {
      await conn.rollback();
      throw e;
    }
    if (picked.length < BATCH) break;
  }
  return { moved: moved, batches: batches };
}

async function restoreTable(conn, online, archive, keyColumn) {
  const [rows] = await conn.query(
    'SELECT `' + keyColumn + '` FROM `' + archive + '`'
  );
  if (!rows.length) return 0;
  const keys = rows.map(function (r) { return r[keyColumn]; });
  let restored = 0;
  for (let i = 0; i < keys.length; i += BATCH) {
    const chunk = keys.slice(i, i + BATCH);
    const [res] = await conn.query(
      'INSERT IGNORE INTO `' + online + '` SELECT * FROM `' + archive + '` WHERE `' +
        keyColumn + '` IN (?)',
      [chunk]
    );
    restored += (res && res.affectedRows) || 0;
  }
  return restored;
}

(async function run() {
  const store = require('../src/store');
  const mysqlStore = require('../src/drivers/mysqlStore');
  let conn = null;
  try {
    await store.init();
    conn = await mysqlStore.getPool().getConnection();
    await ensureArchiveTables(conn);

    const orderCutMs = monthsAgo(ORDER_MONTHS);
    const notifyCutMs = monthsAgo(NOTIFY_MONTHS);
    const orderCutText = fmtDateTime(orderCutMs);
    const notifyCutMsNum = notifyCutMs;

    if (RESTORE) {
      console.log('回灌：归档表 → 在线表（不删归档，可重复执行）');
      console.log('========================================================');
      const r1 = await restoreTable(conn, 'order_status_log', 'order_status_log_archive', 'id');
      const r2 = await restoreTable(conn, 'payment_notify_events', 'payment_notify_events_archive', 'event_id');
      console.log('  order_status_log        回灌 ' + r1 + ' 行');
      console.log('  payment_notify_events   回灌 ' + r2 + ' 行');
      console.log('在线表现有：order_status_log=' + await tableCount(conn, 'order_status_log') +
        ' / payment_notify_events=' + await tableCount(conn, 'payment_notify_events'));
      console.log('========================================================');
      console.log('✅ 回灌完成（归档表保留原数据，可核对后再决定是否清空）');
      conn.release();
      await harness.close();
      process.exit(0);
    }

    console.log('归档' + (EXECUTE ? '（**执行**）' : '（预演，不改数据；加 --execute 才真搬）'));
    console.log('========================================================');
    console.log('  保留期：order_status_log ' + ORDER_MONTHS + ' 个月（早于 ' + orderCutText + ' 的搬走）');
    console.log('          payment_notify_events ' + NOTIFY_MONTHS + ' 个月（早于 ' +
      fmtDateTime(notifyCutMsNum) + ' 的搬走）');
    console.log('  批大小：' + BATCH);

    const beforeOrder = await tableCount(conn, 'order_status_log');
    const beforeNotify = await tableCount(conn, 'payment_notify_events');
    const beforeOrderArc = await tableCount(conn, 'order_status_log_archive');
    const beforeNotifyArc = await tableCount(conn, 'payment_notify_events_archive');

    if (!EXECUTE) {
      /* 预演用 COUNT 直接算可搬数量，比逐批取更准也更快 */
      const [oc] = await conn.query(
        'SELECT COUNT(*) AS n FROM `order_status_log` WHERE `created_at` <> \'\' AND `created_at` < ?',
        [orderCutText]
      );
      const [nc] = await conn.query(
        'SELECT COUNT(*) AS n FROM `payment_notify_events` WHERE `create_time` > 0 AND `create_time` < ?',
        [notifyCutMsNum]
      );
      console.log('\n可归档：order_status_log ' + oc[0].n + ' 行 / payment_notify_events ' + nc[0].n + ' 行');
      console.log('在线现状：order_status_log=' + beforeOrder + ' / payment_notify_events=' + beforeNotify);
      conn.release();
      await harness.close();
      process.exit(0);
    }

    const r1 = await migrateInBatches(conn, {
      online: 'order_status_log',
      archive: 'order_status_log_archive',
      keyColumn: 'id',
      where: '`created_at` <> \'\' AND `created_at` < ?',
      params: [orderCutText],
    });
    const r2 = await migrateInBatches(conn, {
      online: 'payment_notify_events',
      archive: 'payment_notify_events_archive',
      keyColumn: 'event_id',
      where: '`create_time` > 0 AND `create_time` < ?',
      params: [notifyCutMsNum],
    });

    const afterOrder = await tableCount(conn, 'order_status_log');
    const afterNotify = await tableCount(conn, 'payment_notify_events');
    const afterOrderArc = await tableCount(conn, 'order_status_log_archive');
    const afterNotifyArc = await tableCount(conn, 'payment_notify_events_archive');

    console.log('\n  order_status_log       : 在线 ' + beforeOrder + ' → ' + afterOrder +
      '（搬走 ' + r1.moved + '，' + r1.batches + ' 批）');
    console.log('    归档表 ' + beforeOrderArc + ' → ' + afterOrderArc);
    console.log('  payment_notify_events  : 在线 ' + beforeNotify + ' → ' + afterNotify +
      '（搬走 ' + r2.moved + '，' + r2.batches + ' 批）');
    console.log('    归档表 ' + beforeNotifyArc + ' → ' + afterNotifyArc);

    /*
     * 守恒校验：在线减少量 = 归档增加量 = 搬走量。
     * 不相等说明有行在归档表里已存在（INSERT IGNORE 跳过）或有并发写入，
     * 必须人工核对后再继续，不能当成功。
     */
    const orderBalanced = (beforeOrder - afterOrder) === (afterOrderArc - beforeOrderArc);
    const notifyBalanced = (beforeNotify - afterNotify) === (afterNotifyArc - beforeNotifyArc);
    console.log('\n  守恒校验：order_status_log ' + (orderBalanced ? '✅ 通过' : '❌ 不守恒') +
      ' / payment_notify_events ' + (notifyBalanced ? '✅ 通过' : '❌ 不守恒'));

    conn.release();
    await harness.close();
    if (!orderBalanced || !notifyBalanced) {
      console.error('\n[FAIL] 归档前后总量不守恒，请核对（可能是归档表已有同主键行）');
      process.exit(1);
    }
    console.log('========================================================');
    console.log('✅ 归档完成');
    process.exit(0);
  } catch (e) {
    console.error('\n[FAIL] ' + ((e && e.message) || e));
    if (e && e.stack) console.error(e.stack.split('\n').slice(1, 5).join('\n'));
    if (conn) { try { conn.release(); } catch (_) { /* ignore */ } }
    try { await harness.close(); } catch (_) { /* ignore */ }
    process.exit(1);
  }
})();

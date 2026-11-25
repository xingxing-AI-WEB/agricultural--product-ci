/**
 * 规模造数 + 快照性能实测（M3 验收，2026-11-24）
 *
 * 为什么需要它
 * ------------
 * spec §1.3 的成功标准是按规模分档的硬指标：
 *   1 万单：snapshot.rows 降 ≥25%，buildMs < 200ms，cloneMs < 80ms
 *   5 万单：snapshot.rows 降 ≥45%，buildMs < 400ms
 * 仓库原先没有任何造数能力，本地只能造 demo 数据（十几单），
 * 窗口化的收益根本测不出来。
 *
 * 做法
 * ----
 * 直接往 MySQL 批量插四张快照大头的表（绕过业务层，只为撑起体量）：
 *   orders / order_items / order_status_log / platform_ledger
 * 然后在同一个进程里切换 tier（live ↔ window）各量一次，对比同一批数据下的
 * rows / buildMs / cloneMs —— 两档数据同源，差异只归因于窗口化。
 *
 * 用法
 * ----
 *   SMOKE_DRIVER=mysql node tools/seed_scale.js --orders=10000
 *   SMOKE_DRIVER=mysql node tools/seed_scale.js --orders=50000 --assert=5w
 *   SMOKE_DRIVER=mysql node tools/seed_scale.js --orders=10000 --reset
 *
 * 只灌数不测量：--only-seed
 * 断言档位：--assert=1w | --assert=5w
 */

const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();

if (!USE_MYSQL) {
  console.error('[REFUSE] 造数只能在 MySQL 驱动下运行（JSON 驱动没有真实快照查询）：');
  console.error('  SMOKE_DRIVER=mysql node tools/seed_scale.js --orders=10000');
  process.exit(1);
}

/*
 * P3-3（2026-11-25）：库名守卫。
 * 本脚本会 `DELETE ... WHERE order_no LIKE 'SCALE-%'` 并批量插数，
 * 误连生产库时后果不可逆（哪怕是极小概率）。复用冒烟脚本同一套断言：
 * DB_NAME 必须含 `_smoke`，否则直接拒绝启动。
 */
require('./smoke_database_guard').requireSafeMysqlDatabase(require('../src/config'));

process.env.NODE_ENV = 'test';

function argOf(name, fallback) {
  const hit = process.argv.slice(2).filter(function (a) { return a.indexOf('--' + name) === 0; })[0];
  if (!hit) return fallback;
  const eq = hit.indexOf('=');
  return eq > -1 ? hit.slice(eq + 1) : true;
}

const ORDERS = Math.max(1, Number(argOf('orders', 10000)));
const RESET = argOf('reset', false) === true;
const ONLY_SEED = argOf('only-seed', false) === true;
const ASSERT_TIER = argOf('assert', '');
const BATCH = 500;

/* 造数用独立订单号前缀，便于清理与识别，不会与真实/种子订单混一起 */
const PREFIX = 'SCALE';

function nowSec(i) {
  /* 稀疏拉开时间：每单间隔 10 秒，5 万单覆盖约 6 天，时间轴有区分度 */
  return Date.now() - (ORDERS - i) * 10000;
}

async function insertBatched(conn, sqlHead, rows, colsPerRow) {
  for (let start = 0; start < rows.length; start += BATCH) {
    const chunk = rows.slice(start, start + BATCH);
    const placeholders = chunk.map(function () {
      return '(' + new Array(colsPerRow).fill('?').join(',') + ')';
    }).join(',');
    const flat = [];
    chunk.forEach(function (r) { r.forEach(function (v) { flat.push(v); }); });
    await conn.query(sqlHead + ' VALUES ' + placeholders, flat);
  }
}

(async function run() {
  const store = require('../src/store');
  const mysqlStore = require('../src/drivers/mysqlStore');
  let conn = null;
  try {
    await store.init();
    if (RESET) {
      await harness.prepare();
      console.log('库已重置为种子状态');
    }

    conn = await mysqlStore.getPool().getConnection();

    /*
     * 幂等：先清掉上一轮的造数（SCALE- 前缀）。
     * 不清的话第二次运行会在 orders 主键上撞车；种子数据的 id 段也可能已被占用。
     */
    const cleaned = await (async function () {
      const counts = [];
      for (const t of ['order_items', 'order_status_log', 'platform_ledger', 'orders']) {
        const [r] = await conn.query('DELETE FROM `' + t + '` WHERE `order_no` LIKE ?', [PREFIX + '-%']);
        counts.push(t + '=' + (r.affectedRows || 0));
      }
      return counts.join(' ');
    })();
    console.log('清理上一轮造数：' + cleaned);

    console.log('造数：' + ORDERS + ' 单（orders / order_items / order_status_log / platform_ledger）');
    const seedStart = Date.now();

    /* ---- 1) orders ---- */
    const orderRows = [];
    for (let i = 0; i < ORDERS; i++) {
      const ts = nowSec(i);
      orderRows.push([
        PREFIX + '-' + i, 1, 3, ts, ts, ts + 1000, ts + 2000, ts + 3000,
        10000, 0, 10000, 'mock', 'paid',
        '规模测试收货人', '13800000000', '规模测试地址',
      ]);
    }
    await insertBatched(conn,
      'INSERT INTO `orders` (`order_no`,`user_id`,`status`,`create_time`,`pay_time`,`ship_time`,' +
        '`receive_time`,`finish_time`,`total_amount`,`freight_amount`,`pay_amount`,`payment_mode`,' +
        '`payment_status`,`receiver_name`,`receiver_phone`,`receiver_address`)',
      orderRows, 16);
    console.log('  orders: ' + ORDERS);

    /* ---- 2) order_items（有外键，必须在 orders 之后） ---- */
    const itemRows = [];
    for (let i = 0; i < ORDERS; i++) {
      for (let k = 0; k < 2; k++) {
        itemRows.push([
          PREFIX + '-' + i, 1, 1, '规模测试商品' + k, '规格', '', 5000, 1, 1, '规模农户', 4500, 0,
        ]);
      }
    }
    await insertBatched(conn,
      'INSERT INTO `order_items` (`order_no`,`goods_id`,`sku_id`,`goods_name`,`spec`,`image`,' +
        '`price`,`qty`,`farmer_id`,`farmer_name`,`farmer_income`,`shop_id`)',
      itemRows, 12);
    console.log('  order_items: ' + itemRows.length);

    /*
     * 每单 4 条流水，对齐真实订单生命周期：
     *   -1→0 下单 / 0→1 支付 / 1→2 发货 / 2→3 收货完成
     * 用 3 条（漏掉收货）会系统性低估流水占比，让窗口化的收益看起来比实际小。
     */
    const logRows = [];
    for (let i = 0; i < ORDERS; i++) {
      const ts = nowSec(i);
      logRows.push([PREFIX + '-' + i, -1, 0, 'MP', 0, '', '下单', fmt(ts)]);
      logRows.push([PREFIX + '-' + i, 0, 1, 'SYSTEM', 0, '', '支付成功', fmt(ts + 1000)]);
      logRows.push([PREFIX + '-' + i, 1, 2, 'MERCHANT', 0, '', '商家发货', fmt(ts + 2000)]);
      logRows.push([PREFIX + '-' + i, 2, 3, 'MP', 0, '', '确认收货', fmt(ts + 3000)]);
    }
    await insertBatched(conn,
      'INSERT INTO `order_status_log` (`order_no`,`from_status`,`to_status`,`trigger_end`,' +
        '`operator_id`,`biz_seq`,`remark`,`created_at`)',
      logRows, 8);
    console.log('  order_status_log: ' + logRows.length);

    /* ---- 4) platform_ledger（每单 1 条 order_in；id 由应用侧生成，这里显式给） ---- */
    const [ledgerMaxRows] = await conn.query('SELECT COALESCE(MAX(`id`),0) AS m FROM `platform_ledger`');
    const ledgerBase = Number((ledgerMaxRows[0] && ledgerMaxRows[0].m) || 0);
    const ledgerRows = [];
    for (let i = 0; i < ORDERS; i++) {
      const ts = nowSec(i);
      ledgerRows.push([
        ledgerBase + i + 1, 'order_in', PREFIX + '-' + i, 0, 1, 1, 10000, ((i + 1) * 10000), 0,
        'pending', '订单收款', fmt(ts),
      ]);
    }
    await insertBatched(conn,
      'INSERT INTO `platform_ledger` (`id`,`biz_type`,`order_no`,`shop_id`,`user_id`,`direction`,' +
        '`amount_fen`,`balance_fen`,`reverse_of`,`pay_channel`,`remark`,`create_time`)',
      ledgerRows, 12);
    console.log('  platform_ledger: ' + ledgerRows.length);

    /* ---- 5) 序列对齐，避免后续业务写入撞主键 ---- */
    const [logMaxRows] = await conn.query('SELECT COALESCE(MAX(`id`),0) AS m FROM `order_status_log`');
    const logMax = Number((logMaxRows[0] && logMaxRows[0].m) || 0);
    await conn.query(
      'INSERT INTO `sequences` (`name`,`value`) VALUES (?,?) ' +
        'ON DUPLICATE KEY UPDATE `value` = GREATEST(`value`, VALUES(`value`))',
      ['orderStatusLog', logMax]
    );
    await conn.query(
      'INSERT INTO `sequences` (`name`,`value`) VALUES (?,?) ' +
        'ON DUPLICATE KEY UPDATE `value` = GREATEST(`value`, VALUES(`value`))',
      ['platformLedger', ledgerBase + ORDERS]
    );
    console.log('  序列对齐完成（orderStatusLog=' + logMax + ' platformLedger=' + (ledgerBase + ORDERS) + '）');

    conn.release();
    conn = null;
    console.log('造数耗时：' + ((Date.now() - seedStart) / 1000).toFixed(1) + 's');

    if (ONLY_SEED) {
      console.log('（--only-seed：跳过测量）');
      await harness.close();
      process.exit(0);
    }

    /* ---------------- 测量：同一批数据，只切 tier ---------------- */
    async function measure(label) {
      /* cache:false 强制重建快照；紧接着读指标就是这次构建/克隆的耗时 */
      await store.readScope({ cache: false });
      const s = store.cacheStats().snapshot;
      return {
        label: label,
        rows: s.rows,
        tables: s.tables,
        buildMs: s.buildMs,
        cloneMs: s.cloneMs,
      };
    }

    console.log('\n实测（同一批数据，仅切换 orderStatusLogs 的 tier）');
    console.log('========================================================');

    /*
     * 每档都先热身一次再取数：首次构建含连接池建立、查询计划缓存、
     * V8 内联缓存预热，拿来对比会把"预热成本"算到先跑的那一档头上。
     */
    process.env.XZ_SNAPSHOT_TIER_ORDER_STATUS_LOGS = 'live';
    await measure('live-warmup');
    const live = await measure('live');

    delete process.env.XZ_SNAPSHOT_TIER_ORDER_STATUS_LOGS;
    await measure('window-warmup');
    const win = await measure('window');

    const rowDropPct = live.rows > 0 ? ((live.rows - win.rows) / live.rows) * 100 : 0;

    console.log('  tier=live   : rows=' + live.rows + '  tables=' + live.tables +
      '  buildMs=' + live.buildMs + '  cloneMs=' + live.cloneMs);
    console.log('  tier=window : rows=' + win.rows + '  tables=' + win.tables +
      '  buildMs=' + win.buildMs + '  cloneMs=' + win.cloneMs);
    console.log('  rows 降幅   : ' + rowDropPct.toFixed(1) + '%');
    console.log('  时延改善    : buildMs ' + (live.buildMs - win.buildMs) + 'ms, ' +
      'cloneMs ' + (live.cloneMs - win.cloneMs) + 'ms');

    /* ---------------- 断言档位 ---------------- */
    if (ASSERT_TIER) {
      const rules = {
        '1w': { dropPct: 25, buildMs: 200, cloneMs: 80, orders: 10000 },
        '5w': { dropPct: 45, buildMs: 400, cloneMs: null, orders: 50000 },
      }[ASSERT_TIER];
      if (!rules) {
        console.error('\n[FAIL] 未知断言档位：' + ASSERT_TIER + '（支持 1w / 5w）');
        await harness.close();
        process.exit(1);
      }
      const fails = [];
      if (rowDropPct < rules.dropPct) {
        fails.push('rows 降幅 ' + rowDropPct.toFixed(1) + '% < 目标 ' + rules.dropPct + '%');
      }
      if (win.buildMs >= rules.buildMs) {
        fails.push('buildMs ' + win.buildMs + 'ms >= 目标 ' + rules.buildMs + 'ms');
      }
      if (rules.cloneMs !== null && win.cloneMs >= rules.cloneMs) {
        fails.push('cloneMs ' + win.cloneMs + 'ms >= 目标 ' + rules.cloneMs + 'ms');
      }
      if (fails.length) {
        console.error('\n[FAIL] ' + ASSERT_TIER + ' 档未达标：');
        fails.forEach(function (f) { console.error('  - ' + f); });
        await harness.close();
        process.exit(1);
      }
      console.log('\n✅ ' + ASSERT_TIER + ' 档验收通过（rows↓' + rules.dropPct + '%、' +
        'buildMs<' + rules.buildMs + 'ms' + (rules.cloneMs ? '、cloneMs<' + rules.cloneMs + 'ms' : '') + '）');
    }

    await harness.close();
    process.exit(0);
  } catch (e) {
    console.error('\n[FAIL] ' + ((e && e.message) || e));
    if (e && e.stack) console.error(e.stack.split('\n').slice(1, 5).join('\n'));
    if (conn) { try { conn.release(); } catch (_) { /* ignore */ } }
    try { await harness.close(); } catch (_) { /* ignore */ }
    process.exit(1);
  }
})();

function fmt(ts) {
  const d = new Date(ts);
  const p = function (n) { return String(n).padStart(2, '0'); };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

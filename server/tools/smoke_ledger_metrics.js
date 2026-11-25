/**
 * 台账聚合对拍（MySQL 专项）—— M4
 *
 * 核心断言：同一批数据下，
 *   mysqlStore.ledgerMetrics()        （SQL 聚合）
 *   与 ledgerMetrics.fromRows()        （内存遍历）
 * 的**每一个字段**都必须相等。
 *
 * 为什么必须对拍而不能各测各的
 * ---------------------------
 * 这两份实现是独立写出来的（一份 SQL CASE WHEN，一份 JS 遍历），
 * 任何一个分支漏条件都会「不报错、只算错」。而这是资金余额口径 ——
 * 算错的后果是运营按错误的可提现余额去提款。spec §11 把这个风险列为
 * 「可能性低、影响极高」，唯一可行的防线就是逐字段对拍。
 *
 * 用法：SMOKE_DRIVER=mysql node tools/smoke_ledger_metrics.js
 */

const assert = require('assert');
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();

if (!USE_MYSQL) {
  console.error('[REFUSE] 对拍必须有真 SQL 实现才有意义：SMOKE_DRIVER=mysql node tools/smoke_ledger_metrics.js');
  process.exit(1);
}

process.env.NODE_ENV = 'test';

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

/* 金额分项都必须被非零值覆盖，否则分支漏条件也对比不出来 */
const LEDGER_ROWS = [
  /* id, biz_type, direction, amount_fen, balance_fen */
  [1, 'order_in', 1, 10000, 10000],
  [2, 'order_in', 1, 5000, 15000],
  [3, 'refund_out', -1, 3000, 12000],
  [4, 'platform_fee', -1, 500, 11500],
  [5, 'platform_fee', 1, 200, 11700],      // 服务费冲回
  [6, 'shop_settle', -1, 8000, 3700],
  [7, 'love_exchange_out', -1, 100, 3600],
  [8, 'withdraw', -1, 600, 3000],
  [9, 'dist_commission', -1, 400, 2600],
  [10, 'adjust', 1, 1000, 3600],           // 更正入账
  [11, 'adjust', -1, 300, 3300],           // 更正出账
  [12, 'order_in', 1, 700, 4000],
];

const SETTLEMENT_ROWS = [
  /* settlement_no, source_type, status, actual_fen */
  ['ST-1', 'income', 2, 1000],   // 计入
  ['ST-2', 'income', 3, 500],    // 计入
  ['ST-3', 'income', 1, 9999],   // 未打款，不计
  ['ST-4', 'refund', 2, 8888],   // 非 income，不计
  ['ST-5', '', 2, 250],          // source_type 空串 → 不算 income（与内存版 (row.sourceType || 'income') 不同，专门验口径）
];

(async function run() {
  try {
    const store = require('../src/store');
    const mysqlStore = require('../src/drivers/mysqlStore');
    const ledgerMetrics = require('../src/ledgerMetrics');

    await store.init();
    await harness.prepare();

    console.log('台账聚合对拍：SQL 版 vs 内存版');
    console.log('========================================================');

    const pool = mysqlStore.getPool();
    const conn = await pool.getConnection();
    try {
      /* 清空后插入受控数据，避免种子数据掩盖分支差异 */
      await conn.query('DELETE FROM `platform_ledger`');
      await conn.query('DELETE FROM `merchant_settlements`');

      for (const r of LEDGER_ROWS) {
        await conn.query(
          'INSERT INTO `platform_ledger` (`id`,`biz_type`,`order_no`,`direction`,' +
            '`amount_fen`,`balance_fen`,`create_time`) VALUES (?,?,?,?,?,?,?)',
          [r[0], r[1], '', r[2], r[3], r[4], '2026-11-24 10:00:00']
        );
      }
      for (const s of SETTLEMENT_ROWS) {
        await conn.query(
          'INSERT INTO `merchant_settlements` (`settlement_no`,`shop_id`,`source_type`,' +
            '`status`,`actual_fen`) VALUES (?,?,?,?,?)',
          [s[0], 1, s[1], s[2], s[3]]
        );
      }
    } finally {
      conn.release();
    }

    /* DB 版 */
    const dbVersion = await mysqlStore.ledgerMetrics();

    /* 内存版：取一份新快照，用它的集合算 */
    const sc = await mysqlStore.readScope({ cache: false });
    const memVersion = ledgerMetrics.fromRows(
      sc.data.platformLedger || [],
      sc.data.merchantSettlements || []
    );

    /* 逐字段对拍：任何一个字段不等都要红，并指出是哪个 */
    const fields = Object.keys(memVersion).filter(function (k) { return k !== 'live'; });
    const diffs = [];
    fields.forEach(function (k) {
      if (memVersion[k] !== dbVersion[k]) {
        diffs.push(k + ': 内存=' + memVersion[k] + ' / SQL=' + dbVersion[k]);
      }
    });
    if (diffs.length) {
      console.error('  [FAIL] 逐字段对拍不一致：');
      diffs.forEach(function (x) { console.error('    - ' + x); });
      throw new Error('SQL 版与内存版口径不一致（' + diffs.length + ' 个字段）');
    }
    ok('全部 ' + fields.length + ' 个字段逐一相等（SQL 版 ≡ 内存版）');

    /* 再钉住几个关键绝对值，防止两边一起算错还"一致" */
    assert.strictEqual(memVersion.orderInFen, 15700, '累计收款应为 10000+5000+700');
    assert.strictEqual(memVersion.refundOutFen, 3000, '累计退款应为 3000');
    assert.strictEqual(memVersion.platformFeeNetFen, 300, '平台服务费净额应为 500-200');
    assert.strictEqual(memVersion.otherCashOutFen, 1400, '其他出账应为 100+600+400+300(adjust)');
    assert.strictEqual(memVersion.otherCashInFen, 1000, '更正入账应为 1000');
    assert.strictEqual(memVersion.merchantPaidFen, 1750,
      '已打款应为 1000+500+250（source_type 空串按内存版 (|| "income") 口径计入 income）');
    assert.strictEqual(memVersion.formulaBalanceFen, 15700 - 3000 - 1750 - 1400 + 1000,
      '可提现余额应等于公式值');
    assert.strictEqual(memVersion.ledgerBalanceFen, 4000, '余额链末条应取最大 id 的 balanceFen');
    assert.strictEqual(memVersion.chainBalanced, true, '借贷链应闭合（Σdirection×amount = 末条余额）');
    ok('关键绝对值符合预期（收款/退款/服务费净额/其他出账/已打款/余额链）');

    /*
     * 服务费不扣减：这是 2026-11-13 客户反馈后定下的口径，
     * 改了就是"平台把自己的收入算成支出"，必须单独钉住。
     */
    assert.strictEqual(memVersion.cashBalanceFen, memVersion.formulaBalanceFen,
      '可提现余额不应因平台服务费而减少');
    ok('平台服务费不参与可提现余额扣减（口径回归）');

    /*
     * 脏数据收敛：direction 列没有 CHECK 约束，一旦有人手工写入 0 或 2，
     * 内存版是 `Number(r.direction) === -1 ? -1 : 1`（非 -1 一律当 1），
     * 而「SUM(direction * amount_fen)」会按原值算 —— 两版立刻分叉，
     * 「余额链是否平衡」这个审计结论就随驱动不同而不同。
     * 这条用例专门钉住 SQL 侧必须用同样的收敛口径。
     */
    {
      const conn2 = await pool.getConnection();
      try {
        await conn2.query(
          'INSERT INTO `platform_ledger` (`id`,`biz_type`,`order_no`,`direction`,' +
            '`amount_fen`,`balance_fen`,`create_time`) VALUES (?,?,?,?,?,?,?)',
          [99, 'order_in', '', 0, 500, 4500, '2026-11-24 10:00:00']
        );
      } finally {
        conn2.release();
      }
      const dbDirty = await mysqlStore.ledgerMetrics();
      const sc2 = await mysqlStore.readScope({ cache: false });
      const memDirty = ledgerMetrics.fromRows(
        sc2.data.platformLedger || [], sc2.data.merchantSettlements || []
      );
      const dirtyFields = Object.keys(memDirty).filter(function (k) { return k !== 'live'; });
      const dirtyDiffs = dirtyFields.filter(function (k) { return memDirty[k] !== dbDirty[k]; });
      if (dirtyDiffs.length) {
        dirtyDiffs.forEach(function (k) {
          console.error('    - ' + k + ': 内存=' + memDirty[k] + ' / SQL=' + dbDirty[k]);
        });
        throw new Error('direction 非 ±1 的脏数据导致两版分叉（' + dirtyDiffs.join(',') + '）');
      }
      assert.strictEqual(memDirty.orderInFen, 16200, 'direction=0 的 order_in 应被当成入账 +500');
      assert.strictEqual(memDirty.chainBalanced, true, '收敛后余额链仍应闭合');
      ok('direction 非 ±1 的脏数据下两版仍一致（收敛口径已对齐）');

      const conn3 = await pool.getConnection();
      try {
        await conn3.query('DELETE FROM `platform_ledger` WHERE `id` = 99');
      } finally {
        conn3.release();
      }
    }

    /*
     * P2-1（2026-11-25）：maxId 上界。
     *
     * 财务页同一个响应里既有「可提现余额」（实时查库）又有「累计收款/明细」
     * （内存快照，GET 最多缓存 1s）。为了让两者同一口径，调用方会把快照的
     * 最大 id 传进来截断。台账只增不删，所以「id <= maxId」应当与
     * 「内存版只取到该 id 为止」逐字段相等。
     */
    {
      const conn4 = await pool.getConnection();
      try {
        // 追加一行「快照之后才写入」的流水：带 maxId 时应被排除
        await conn4.query(
          'INSERT INTO `platform_ledger` (`id`,`biz_type`,`order_no`,`direction`,' +
            '`amount_fen`,`balance_fen`,`create_time`) VALUES (?,?,?,?,?,?,?)',
          [100, 'order_in', '', 1, 25000, 29000, '2026-11-25 10:00:00']
        );
      } finally {
        conn4.release();
      }
      const capId = 12; // LEDGER_ROWS 的最大 id
      const capped = await mysqlStore.ledgerMetrics(capId);
      const sc3 = await mysqlStore.readScope({ cache: false });
      const memCapped = ledgerMetrics.fromRows(
        (sc3.data.platformLedger || []).filter(function (r) { return Number(r.id) <= capId; }),
        sc3.data.merchantSettlements || []
      );
      const capFields = Object.keys(memCapped).filter(function (k) { return k !== 'live'; });
      const capDiffs = capFields.filter(function (k) { return memCapped[k] !== capped[k]; });
      if (capDiffs.length) {
        capDiffs.forEach(function (k) {
          console.error('    - ' + k + ': 内存=' + memCapped[k] + ' / SQL=' + capped[k]);
        });
        throw new Error('maxId 上界下两版分叉（' + capDiffs.join(',') + '）');
      }
      const uncapped = await mysqlStore.ledgerMetrics();
      assert.strictEqual(capped.orderInFen, 15700, '带 maxId 时必须排除 id>maxId 的流水');
      assert.strictEqual(uncapped.orderInFen, 40700, '不带 maxId 时统计全量（向后兼容）');
      assert.strictEqual(capped.ledgerBalanceFen, 4000, '末条余额也要受 maxId 约束，否则 = 29000');
      ok('maxId 上界：SQL 与内存同口径，且缺省行为不变');

      const conn5 = await pool.getConnection();
      try {
        await conn5.query('DELETE FROM `platform_ledger` WHERE `id` = 100');
      } finally {
        conn5.release();
      }
    }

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

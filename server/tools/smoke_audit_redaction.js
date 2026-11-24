const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const dataDir = path.join(os.tmpdir(), 'xz-audit-redaction-' + Date.now());

// 驱动切换 + MySQL 连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';

const store = require('../src/store');

const LOG_ID = 1000;
const PLAIN_PHONE = '19331275663';
const MASKED_PHONE = '193****5663';

(async function run() {
  await store.init();
  await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的日志干扰「已脱敏 1 条」

  if (USE_MYSQL) {
    /* MySQL 下 d.auditLogs 读出来恒为空（数据量大，读接口直接查库），
     * 而写入走 commit 时批量 INSERT。这里要的是一条「存量脏数据」，
     * 直接用 SQL 造，才和运维真实跑 cleanup_audit_pii.js 的场景一致。
     * store.reset() 不清 operation_log_redactions（脱敏是追加式审计痕迹），
     * 所以先删掉本用例上次留下的固定 ID，否则第二次跑会因为「已脱敏」而 0 命中。 */
    await store.query('DELETE FROM `operation_log_redactions` WHERE `log_id` = ?', [LOG_ID]);
    await store.query('DELETE FROM `operation_logs` WHERE `id` = ?', [LOG_ID]);
    await store.query(
      'INSERT INTO `operation_logs` (`id`,`admin_id`,`admin_name`,`module`,`action`,`target_id`,' +
      '`target_desc`,`before_json`,`after_json`,`ip`,`location`,`create_time`,`ts`)' +
      ' VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [LOG_ID, 1, '审计测试', '订单管理', '查看完整收件信息', '1',
        '梁云涛 ' + PLAIN_PHONE, JSON.stringify({ receiverPhone: PLAIN_PHONE }), '{}',
        '127.0.0.1', '内网', '2026-11-16 14:15:11', Date.now()]
    );
  } else {
    await store.runInScope(function (d) {
      d.seq = d.seq || {};
      d.seq.auditLog = Math.max(Number(d.seq.auditLog || 0), 999);
      d.auditLogs.unshift({
        id: LOG_ID,
        logId: LOG_ID,
        adminId: 1,
        adminName: '审计测试',
        module: '订单管理',
        action: '查看完整收件信息',
        targetId: '1',
        targetDesc: '梁云涛 ' + PLAIN_PHONE,
        beforeJson: JSON.stringify({ receiverPhone: PLAIN_PHONE }),
        afterJson: '{}',
        ip: '127.0.0.1',
        location: '内网',
        createTime: '2026-11-16 14:15:11',
        ts: Date.now(),
      });
    });
    // JSON 驱动必须先把快照刷盘，子进程才读得到；MySQL 下数据已在库里，父进程连接池留着做断言
    await store.close();
  }

  const childEnv = Object.assign({}, process.env);
  if (!USE_MYSQL) {
    childEnv.DB_DRIVER = 'json';
    childEnv.XZ_DATA_DIR = dataDir;
  }
  const child = spawnSync(process.execPath, [path.join(__dirname, 'cleanup_audit_pii.js'), '--apply'], {
    cwd: path.join(__dirname, '..'),
    env: childEnv,
    encoding: 'utf8',
  });
  assert.strictEqual(child.status, 0, child.stderr || child.stdout);
  assert.ok(child.stdout.indexOf('已脱敏 1 条') > -1, child.stdout);

  let original;
  let overlay;
  if (USE_MYSQL) {
    const logs = await store.query(
      'SELECT `id`, `target_desc` FROM `operation_logs` WHERE `id` = ?', [LOG_ID]
    );
    original = logs[0];
    const overlays = await store.query(
      'SELECT `target_desc` FROM `operation_log_redactions` WHERE `log_id` = ? ORDER BY `id` DESC', [LOG_ID]
    );
    overlay = overlays[0];
  } else {
    const db = JSON.parse(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8'));
    original = (db.auditLogs || []).filter(function (row) { return row.id === LOG_ID; })[0];
    overlay = (db.auditLogRedactions || []).filter(function (row) { return row.logId === LOG_ID; })[0];
  }

  assert.ok(original, '原审计记录必须存在');
  const originalText = USE_MYSQL ? String(original.target_desc) : String(original.targetDesc);
  const overlayText = USE_MYSQL ? String(overlay && overlay.target_desc) : String(overlay && overlay.targetDesc);
  assert.ok(originalText.indexOf(PLAIN_PHONE) > -1, '原审计记录必须保持不变');
  assert.ok(overlay, '应追加一条脱敏覆盖记录');
  assert.ok(overlayText.indexOf(PLAIN_PHONE) === -1, '覆盖层不得保存明文手机号');
  assert.ok(overlayText.indexOf(MASKED_PHONE) > -1, '覆盖层应保存脱敏手机号');

  console.log('[PASS] 历史审计脱敏使用追加覆盖层，原记录未被 UPDATE');
  await harness.close();
})().catch(async function (error) {
  console.error(error.stack || error.message);
  await harness.close();
  process.exit(1);
});

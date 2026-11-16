const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const dataDir = path.join(os.tmpdir(), 'xz-audit-redaction-' + Date.now());
process.env.DB_DRIVER = 'json';
process.env.XZ_DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';

const store = require('../src/store');

(async function run() {
  await store.init();
  await store.runInScope(function (d) {
    d.seq = d.seq || {};
    d.seq.auditLog = Math.max(Number(d.seq.auditLog || 0), 999);
    d.auditLogs.unshift({
      id: 1000,
      logId: 1000,
      adminId: 1,
      adminName: '审计测试',
      module: '订单管理',
      action: '查看完整收件信息',
      targetId: '1',
      targetDesc: '梁云涛 19331275663',
      beforeJson: JSON.stringify({ receiverPhone: '19331275663' }),
      afterJson: '{}',
      ip: '127.0.0.1',
      location: '内网',
      createTime: '2026-11-16 14:15:11',
      ts: Date.now(),
    });
  });
  await store.close();

  const child = spawnSync(process.execPath, [path.join(__dirname, 'cleanup_audit_pii.js'), '--apply'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, { DB_DRIVER: 'json', XZ_DATA_DIR: dataDir }),
    encoding: 'utf8',
  });
  assert.strictEqual(child.status, 0, child.stderr || child.stdout);
  assert.ok(child.stdout.indexOf('已脱敏 1 条') > -1, child.stdout);

  const db = JSON.parse(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8'));
  const original = (db.auditLogs || []).filter(function (row) { return row.id === 1000; })[0];
  const overlay = (db.auditLogRedactions || []).filter(function (row) { return row.logId === 1000; })[0];
  assert.ok(original.targetDesc.indexOf('19331275663') > -1, '原审计记录必须保持不变');
  assert.ok(overlay, '应追加一条脱敏覆盖记录');
  assert.ok(overlay.targetDesc.indexOf('19331275663') === -1, '覆盖层不得保存明文手机号');
  assert.ok(overlay.targetDesc.indexOf('193****5663') > -1, '覆盖层应保存脱敏手机号');
  console.log('[PASS] 历史审计脱敏使用追加覆盖层，原记录未被 UPDATE');
})().catch(function (error) {
  console.error(error.stack || error.message);
  process.exit(1);
});

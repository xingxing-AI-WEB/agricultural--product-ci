/**
 * 审计日志历史数据脱敏（一次性运维工具）
 *
 * 背景（2026-11-16）：操作日志里出现明文手机号（查看完整收件信息）。
 * 新日志已在 adminRules.writeOperationLog 写库前统一脱敏；本工具清洗存量。
 *
 * 用法：
 *   node tools/cleanup_audit_pii.js            # 干跑，只统计会改多少条
 *   node tools/cleanup_audit_pii.js --apply    # 真正写回
 */

const store = require('../src/store');
const adminRules = require('../src/adminRules');

const APPLY = process.argv.indexOf('--apply') > -1;

function changedText(value) {
  const before = String(value == null ? '' : value);
  const after = adminRules.maskSensitiveText(before);
  return before === after ? null : after;
}

function changedJson(raw) {
  const text = String(raw == null ? '' : raw);
  if (!text) return null;
  let parsed;
  try { parsed = JSON.parse(text); } catch (e) { return changedText(text); }
  const out = JSON.stringify(adminRules.sanitizeSensitive(parsed));
  return out === text ? null : out;
}

async function runMysql() {
  /*
   * 取「生效值」：有覆盖层用覆盖层，否则用原始日志。
   * 2026-11-23 修复：此前只 SELECT 了 rr.*（覆盖层），没有覆盖层时三列全是 NULL，
   * changedText('') 恒等于 ''，于是本工具在 MySQL 下永远报「已脱敏 0 条」——
   * 运维以为存量 PII 已清，实际明文还在 operation_logs 里。
   */
  const rows = await store.query(
    'SELECT o.`id`,' +
    ' COALESCE(rr.`target_desc`, o.`target_desc`) AS `target_desc`,' +
    ' COALESCE(rr.`before_json`, o.`before_json`) AS `before_json`,' +
    ' COALESCE(rr.`after_json`, o.`after_json`) AS `after_json`' +
    ' FROM `operation_logs` o LEFT JOIN `operation_log_redactions` rr ON rr.`id` = (' +
    'SELECT MAX(r.`id`) FROM `operation_log_redactions` r WHERE r.`log_id` = o.`id`)'
  );
  let hits = 0;
  for (const row of rows) {
    const targetDesc = changedText(row.target_desc);
    const beforeJson = changedJson(row.before_json);
    const afterJson = changedJson(row.after_json);
    if (targetDesc === null && beforeJson === null && afterJson === null) continue;
    hits += 1;
    if (!APPLY) continue;
    await store.query(
      'INSERT INTO `operation_log_redactions`' +
      ' (`log_id`,`target_desc`,`before_json`,`after_json`,`reason`,`created_by`,`create_time`) VALUES (?,?,?,?,?,?,?)',
      [row.id,
        targetDesc === null ? row.target_desc : targetDesc,
        beforeJson === null ? row.before_json : beforeJson,
        afterJson === null ? row.after_json : afterJson,
        '历史审计日志 PII 脱敏',
        'cleanup_audit_pii',
        new Date().toISOString().slice(0, 19).replace('T', ' ')]
    );
  }
  console.log((APPLY ? '已脱敏 ' : '待脱敏 ') + hits + ' 条（MySQL operation_logs）');
}

async function runJson() {
  let hits = 0;
  await store.runInScope(function (d) {
    const latest = {};
    (d.auditLogRedactions || []).forEach(function (row) {
      const key = String(row.logId || 0);
      if (!latest[key] || Number(row.id || 0) > Number(latest[key].id || 0)) latest[key] = row;
    });
    (d.auditLogs || []).forEach(function (log) {
      const overlay = latest[String(log.id || log.logId || 0)];
      const effective = overlay ? Object.assign({}, log, {
        targetDesc: overlay.targetDesc,
        beforeJson: overlay.beforeJson,
        afterJson: overlay.afterJson,
      }) : log;
      const targetDesc = changedText(effective.targetDesc);
      const beforeJson = changedJson(effective.beforeJson);
      const afterJson = changedJson(effective.afterJson);
      if (targetDesc === null && beforeJson === null && afterJson === null) return;
      hits += 1;
      if (!APPLY) return;
      if (!d.auditLogRedactions) d.auditLogRedactions = [];
      const maxId = d.auditLogRedactions.reduce(function (max, row) {
        return Math.max(max, Number(row.id || 0));
      }, 0);
      d.auditLogRedactions.push({
        id: maxId + 1,
        logId: Number(log.id || log.logId || 0),
        targetDesc: targetDesc === null ? String(effective.targetDesc || '') : targetDesc,
        beforeJson: beforeJson === null ? String(effective.beforeJson || '') : beforeJson,
        afterJson: afterJson === null ? String(effective.afterJson || '') : afterJson,
        reason: '历史审计日志 PII 脱敏',
        createdBy: 'cleanup_audit_pii',
        createTime: new Date().toISOString().slice(0, 19).replace('T', ' '),
      });
    });
  });
  console.log((APPLY ? '已脱敏 ' : '待脱敏 ') + hits + ' 条（JSON auditLogs）');
}

(async function main() {
  try {
    await store.init();
    if (store.driverName === 'mysql') await runMysql();
    else await runJson();
    if (!APPLY) console.log('提示：加 --apply 才会真正写回。');
    await store.close();
  } catch (e) {
    console.error('[cleanup_audit_pii] 失败：' + (e && e.message));
    process.exit(1);
  }
})();

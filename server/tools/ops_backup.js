/**
 * 运维备份调度（P0-7）
 *
 * 已有的 tools/backup_db.js 负责「单次导出」（mysqldump 优先，JS 回退，保留 N 份）。
 * 本脚本补上它缺的三件事：定时调度、产物校验与清单、异地同步 + 失败告警。
 *
 * 用法：
 *   node tools/ops_backup.js --once              # 立即备份一次（可接 CI / 计划任务）
 *   node tools/ops_backup.js --daemon            # 常驻，按 XZ_BACKUP_CRON 定时
 *   node tools/ops_backup.js --list              # 查看备份清单
 *   node tools/ops_backup.js --verify <文件>     # 校验某份备份的 SHA256 与清单一致
 *   node tools/ops_backup.js                    # 同 --once
 *
 * 环境变量：
 *   XZ_BACKUP_DIR           默认 server/backups
 *   XZ_BACKUP_KEEP          默认 14（交给 backup_db.js 清理）
 *   XZ_BACKUP_CRON          默认 "0 3 * * *"（每天 03:00；只解析「分 时」，其余位忽略）
 *   XZ_BACKUP_INTERVAL_HOURS  与 cron 二选一：设了就按固定小时间隔（优先级更高）
 *   XZ_BACKUP_MIN_SIZE      默认 1024 字节，小于即判失败
 *   XZ_BACKUP_REMOTE_CMD    异地同步命令模板，{file} 会被替换为备份文件绝对路径。
 *                          例：rclone copy {file} remote:xiangzhu/backups/
 *                          例：scp {file} backup@host:/bak/
 *   XZ_BACKUP_REDACT        true = 导「脱敏备份」（--redact，S0-3）；仅用于异地/外包/审计留存，
 *                          不可作为整库恢复的唯一来源。默认 false（完整备份，可恢复）。
 *   XZ_ALERT_WEBHOOK        失败告警（复用 ops_monitor，未配置则只打印）
 *
 * 恢复演练见 docs/运维手册.md；生产环境**至少每季度演练一次**。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync, execSync } = require('child_process');
const { sendAlert } = require('./ops_monitor');

const DIR = process.env.XZ_BACKUP_DIR || path.join(__dirname, '..', 'backups');
const KEEP = Number(process.env.XZ_BACKUP_KEEP || 14);
const CRON = process.env.XZ_BACKUP_CRON || '0 3 * * *';
const INTERVAL_HOURS = Number(process.env.XZ_BACKUP_INTERVAL_HOURS || 0);
const REMOTE_CMD = process.env.XZ_BACKUP_REMOTE_CMD || '';
const MIN_SIZE = Number(process.env.XZ_BACKUP_MIN_SIZE || 1024);
const REDACT = String(process.env.XZ_BACKUP_REDACT || '').toLowerCase() === 'true';
const MANIFEST = path.join(DIR, 'manifest.jsonl');

function log(msg) { console.log('[' + new Date().toLocaleString('zh-CN') + '] ' + msg); }

function backupFiles() {
  try {
    return fs.readdirSync(DIR)
      .filter(function (f) { return /^.+\-\d{8}-\d{6}(-redacted)?\.sql$/i.test(f); })
      .sort();
  } catch (e) { return []; }
}

/** 清单日志里标注脱敏与否，防止把脱敏件当完整恢复源 */
function kindOf(file) {
  return /-redacted\.sql$/i.test(String(file || '')) ? '脱敏·不可整库恢复' : '完整';
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function manifestRows() {
  try {
    return fs.readFileSync(MANIFEST, 'utf8').trim().split('\n').filter(Boolean)
      .map(function (l) { try { return JSON.parse(l); } catch (e) { return null; } })
      .filter(Boolean);
  } catch (e) { return []; }
}

/** 跑一次指定模式：完整/脱敏；返回 manifest 行 */
function runOneBackup(redactMode) {
  const before = backupFiles();
  const script = path.join(__dirname, 'backup_db.js');
  log('开始备份' + (redactMode ? '（脱敏副本）' : '（完整）') + ' → ' + DIR);
  const r = spawnSync(process.execPath,
    [script, '--out', DIR, '--keep', String(KEEP)].concat(redactMode ? ['--redact'] : []),
    { cwd: path.join(__dirname, '..'), encoding: 'utf8', timeout: 15 * 60 * 1000 });

  if (r.error) throw new Error('备份进程启动失败：' + r.error.message);
  if (r.status !== 0) {
    throw new Error('backup_db.js 退出码 ' + r.status + '：' +
      String(r.stderr || r.stdout || '').slice(-600));
  }
  const created = backupFiles().filter(function (f) { return before.indexOf(f) < 0; });
  if (!created.length) throw new Error('未检测到新备份文件（可能导出被跳过）');

  const name = created.filter(function (f) {
    return /-redacted\.sql$/i.test(f) === !!redactMode;
  }).pop() || created[created.length - 1];
  const file = path.join(DIR, name);
  const size = fs.statSync(file).size;
  if (size < MIN_SIZE) {
    throw new Error('备份文件异常过小：' + name + ' 仅 ' + size + ' 字节（阈值 ' + MIN_SIZE + '）');
  }
  const hash = sha256(file);
  const row = {
    file: name, absPath: file, size: size, sha256: hash,
    at: new Date().toISOString(), remote: false,
    redacted: !!redactMode,
  };

  /*
   * 异地同步默认只送脱敏件；完整件留在本地作为恢复源。
   * 未开启脱敏时，完整件照旧是唯一产物，也照旧可以异地同步。
   */
  if (REMOTE_CMD && (redactMode || !REDACT)) {
    const cmd = REMOTE_CMD.replace(/\{file\}/g, JSON.stringify(file));
    try {
      log('异地同步：' + cmd);
      execSync(cmd, { stdio: 'inherit', timeout: 10 * 60 * 1000 });
      row.remote = true;
    } catch (e) {
      throw new Error('本地备份已成功，但异地同步失败：' + e.message +
        '（本地文件仍在 ' + file + '，请人工补传）');
    }
  }

  fs.appendFileSync(MANIFEST, JSON.stringify(row) + '\n');
  log('备份完成：' + name + ' · ' + (size / 1024).toFixed(1) + ' KB · sha256 ' + hash.slice(0, 16) + '…');
  return row;
}

/** 真正跑一次：完整备份必需；开启脱敏时额外生成脱敏副本 */
function runBackup() {
  fs.mkdirSync(DIR, { recursive: true });
  const modes = REDACT ? [false, true] : [false];
  const rows = [];
  for (let i = 0; i < modes.length; i += 1) {
    rows.push(runOneBackup(modes[i]));
  }
  return rows;
}

async function once() {
  try {
    runBackup();
    process.exitCode = 0;
  } catch (e) {
    log('备份失败：' + e.message);
    await sendAlert('数据库备份失败', e.message, 'critical');
    process.exitCode = 1;
  }
}

/** cron 只解析「分 时」，其余位忽略；算不出就回退固定间隔 */
function nextDelayMs() {
  if (INTERVAL_HOURS > 0) return INTERVAL_HOURS * 3600 * 1000;
  const m = /^\s*(\d{1,2})\s+(\d{1,2})\s+/.exec(CRON);
  if (m) {
    const now = new Date();
    const target = new Date(now);
    target.setHours(Number(m[2]), Number(m[1]), 0, 0);
    if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
    return target.getTime() - now.getTime();
  }
  return 24 * 3600 * 1000;
}

function daemon() {
  const daemonLock = require('./daemon_lock').acquire('ops_backup.daemon');
  process.on('exit', daemonLock.release);
  log('备份调度常驻启动：cron=' + CRON + ' · 间隔=' +
    (INTERVAL_HOURS > 0 ? INTERVAL_HOURS + 'h' : '按 cron') +
    ' · 异地=' + (REMOTE_CMD ? '已配置' : '未配置'));
  (function loop() {
    const delay = nextDelayMs();
    log('下次备份在 ' + (delay / 60000).toFixed(1) + ' 分钟后');
    setTimeout(async function () {
      try { runBackup(); }
      catch (e) {
        log('备份失败：' + e.message);
        await sendAlert('数据库备份失败', e.message, 'critical');
      }
      loop();
    }, delay);
  })();
}

function list() {
  const rows = manifestRows();
  if (!rows.length) { console.log('暂无备份清单：' + MANIFEST); return; }
  console.log('备份清单（' + rows.length + ' 条，最新在后）：');
  rows.slice(-20).forEach(function (r) {
    console.log('  ' + r.at + '  ' + r.file + '  ' +
      (r.size / 1024).toFixed(1) + ' KB  sha=' + String(r.sha256).slice(0, 12) +
      '  remote=' + r.remote + '  ' + kindOf(r.file));
  });
}

function verify(target) {
  const name = path.basename(target);
  const file = path.isAbsolute(target) ? target : path.join(DIR, target);
  if (!fs.existsSync(file)) { console.error('文件不存在：' + file); process.exitCode = 1; return; }
  const row = manifestRows().filter(function (r) { return r.file === name; }).pop();
  const actual = sha256(file);
  if (!row) {
    console.error('❌ 校验失败：清单里没有记录，不能证明这是一份受控备份。sha256=' + actual);
    console.error('  请通过 ops_backup.js --once 重新生成，或先人工确认来源并补录清单。');
    process.exitCode = 1;
    return;
  }
  const ok = row.sha256 === actual;
  console.log((ok ? '✅ 校验通过' : '❌ 校验失败') + '：' + name);
  console.log('  清单 sha256 ' + row.sha256);
  console.log('  实际 sha256 ' + actual);
  console.log('  大小 清单 ' + row.size + ' / 实际 ' + fs.statSync(file).size);
  process.exitCode = ok ? 0 : 1;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  if (argv.indexOf('--list') > -1) list();
  else if (argv.indexOf('--verify') > -1) verify(argv[argv.indexOf('--verify') + 1] || '');
  else if (argv.indexOf('--daemon') > -1) daemon();
  else once();
}

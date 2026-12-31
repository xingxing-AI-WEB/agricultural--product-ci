// 数据库备份：优先用 mysqldump（完整 SQL），找不到则回退纯 JS 导出（INSERT 语句）
//
// 用法：
//   node tools/backup_db.js                  # 备份到 server/backups/，保留最近 14 份
//   node tools/backup_db.js --keep 30        # 保留 30 份
//   node tools/backup_db.js --out D:\bak     # 指定目录
//   node tools/backup_db.js --redact         # 脱敏备份（S0-3）：身份证/手机/姓名/地址/收款账号等掩码
//   XZ_MYSQLDUMP=D:\mysql\bin\mysqldump.exe  # 指定 mysqldump 路径
//
// 两种备份的边界（重要）：
//   - 默认 = 完整备份，可整库恢复；含明文 PII，不得外发/长期异地明文留存。
//   - --redact = 脱敏备份，**不能作为整库恢复的唯一来源**（掩码字段不可用），
//     用于审计 / 外包 / 异地留存。脱敏按「表+列」精确掩码，不做全文正则。

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const mysql = require('mysql2/promise');
const config = require('../src/config');
const backupRedact = require('../src/backupRedact');

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : def;
}

const OUT_DIR = arg('--out', path.join(__dirname, '..', 'backups'));
const KEEP = parseInt(arg('--keep', '14'), 10);
/** --redact：脱敏备份（S0-3）。写在文件名里，防止运维把脱敏件当完整恢复源用。 */
const REDACT = process.argv.indexOf('--redact') > -1;

function stamp() {
  const d = new Date();
  const p = function (n) { return n < 10 ? '0' + n : '' + n; };
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function findMysqldump() {
  if (process.env.XZ_MYSQLDUMP && fs.existsSync(process.env.XZ_MYSQLDUMP)) return process.env.XZ_MYSQLDUMP;
  const candidates = [
    'C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysqldump.exe',
    'C:\\Program Files\\MySQL\\MySQL Server 8.4\\bin\\mysqldump.exe',
    '/usr/bin/mysqldump',
    '/usr/local/bin/mysqldump',
  ];
  const hit = candidates.filter(function (p) { return fs.existsSync(p); })[0];
  if (hit) return hit;
  /*
   * 再按 PATH 找一次。
   *
   * 为什么必须补这一步：Windows 上 MySQL 经常装在非默认目录（本机就是
   * D:\MySQL Server 8.0），既不在上面几个硬编码路径里、又没加进 PATH ——
   * 于是每次备份都静默退化到「仅数据」的 JS 导出，而运维看到的是「备份成功」。
   * 等到真要回滚才发现这份备份根本恢复不出结构。
   */
  try {
    const { execFileSync } = require('child_process');
    const which = process.platform === 'win32' ? 'where' : 'which';
    const found = String(execFileSync(which, ['mysqldump'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) || '')
      .split(/\r?\n/)[0]
      .trim();
    if (found && fs.existsSync(found)) return found;
  } catch (e) { /* 没装就是没有，走 JS 导出 */ }
  return '';
}

/**
 * 转义 SQL 值（JS 回退导出用）。
 *
 * 2026-11-20 实测修的三类静默丢数据（都曾让「备份成功」变成假备份）：
 *   1. **JSON 列**：mysql2 会把 JSON 列读成已解析的对象/数组。旧实现直接 `String(v)`，
 *      数组变成 `''`、对象变成 `'[object Object]'` —— 导出的文件导入时报
 *      `Invalid JSON text: The document is empty`（实测 23 个 JSON 列全中）。
 *      现在统一先 JSON.stringify 再按字符串转义。
 *   2. **DATETIME 列**：驱动返回 Date 对象，旧实现同样会 String 成
 *      `Wed Nov 20 2026 ...`，导入直接语法错。现在按本地时区格式化成
 *      `YYYY-MM-DD HH:mm:ss`（不能用 toISOString，它会把本地时间转成 UTC 造成偏移）。
 *   3. **二进制列**：Buffer 走十六进制字面量，避免编码破坏。
 */
function esc(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (Buffer.isBuffer(v)) return "X'" + v.toString('hex') + "'";
  if (v instanceof Date) {
    const p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return "'" + v.getFullYear() + '-' + p(v.getMonth() + 1) + '-' + p(v.getDate()) + ' ' +
      p(v.getHours()) + ':' + p(v.getMinutes()) + ':' + p(v.getSeconds()) + "'";
  }
  // JSON 列：驱动已解析成对象/数组，必须先序列化，否则内容会整个丢失
  if (typeof v === 'object') return esc(JSON.stringify(v));
  const s = String(v)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');
  return "'" + s + "'";
}

/**
 * JS 回退导出：**必须同时导出结构**。
 *
 * 历史坑（2026-11-20 实测）：早期版本只导数据，文件里 0 条 CREATE TABLE。
 * 结果是「备份成功」但回滚路径不成立 —— 整库恢复到空库时第一条 INSERT 就报
 * `Table 'xxx.addresses' doesn't exist`。备份文件不包含结构，等于没有备份。
 *
 * 现在按「先全部建表、再逐表覆盖数据」两趟写：
 *   - 第一趟 `SHOW CREATE TABLE`，统一改写成 CREATE TABLE IF NOT EXISTS；
 *   - 第二趟 DELETE + INSERT，保证可重入（导入已有库也能覆盖回快照）。
 * 建表统一前置，避免外键表依赖顺序问题（文件头已关 FOREIGN_KEY_CHECKS）。
 */
async function exportByJs(conn, file) {
  const [tables] = await conn.query(
    'SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name',
    [config.mysql.database]
  );
  const out = [];
  out.push('-- 乡善集 · 数据库备份（JS 导出，无 mysqldump 环境使用）');
  out.push('-- 库：' + config.mysql.database);
  out.push('-- 时间：' + new Date().toISOString());
  out.push('-- 说明：本文件自包含「结构 + 数据」，可直接导入空库；逐表 DELETE 后重灌，可重入。');
  if (REDACT) out.push(backupRedact.banner());
  out.push('SET NAMES utf8mb4;');
  out.push('SET FOREIGN_KEY_CHECKS=0;');
  out.push('');

  // 第一趟：结构
  let ddlCount = 0;
  const ddls = [];
  for (let i = 0; i < tables.length; i++) {
    const t = tables[i].t;
    const [ddlRows] = await conn.query('SHOW CREATE TABLE `' + t + '`');
    const row = ddlRows[0] || {};
    let ddl = String(row['Create Table'] || '');
    if (!ddl) continue; // 视图等非建表对象跳过
    ddl = ddl.replace(/^CREATE TABLE `/, 'CREATE TABLE IF NOT EXISTS `');
    ddls.push('-- ---------- ' + t + ' 结构 ----------');
    ddls.push(ddl + ';');
    ddls.push('');
    ddlCount += 1;
  }
  out.push.apply(out, ddls);

  // 第二趟：数据
  let rowCount = 0;
  let redactedRows = 0;
  for (let i = 0; i < tables.length; i++) {
    const t = tables[i].t;
    const [rows] = await conn.query('SELECT * FROM `' + t + '`');
    rowCount += rows.length;
    // 脱敏备份（S0-3）：按表+列掩码，不破坏其它字段（JSON 列里的姓名/地址也不漏）
    const outRows = REDACT ? backupRedact.redactRows(t, rows) : rows;
    if (REDACT) redactedRows += outRows.length;
    out.push('-- ---------- ' + t + ' 数据 (' + outRows.length + ' 行) ----------');
    out.push('DELETE FROM `' + t + '`;');
    outRows.forEach(function (r) {
      const cols = Object.keys(r);
      out.push('INSERT INTO `' + t + '` (`' + cols.join('`,`') + '`) VALUES (' +
        cols.map(function (c) { return esc(r[c]); }).join(',') + ');');
    });
    out.push('');
  }
  out.push('SET FOREIGN_KEY_CHECKS=1;');
  fs.writeFileSync(file, out.join('\n'), 'utf8');
  return { tables: tables.length, ddl: ddlCount, rows: rowCount, redactedRows: REDACT ? redactedRows : 0 };
}

function prune() {
  try {
    /*
     * 文件名前缀是**实际库名**（见下方 file 的拼法），所以这里按通用时间戳形状匹配，
     * 不写死 xiangzhu_youxuan —— 否则换库名之后旧备份永远不会被轮转清理。
     */
    const files = fs.readdirSync(OUT_DIR)
      .filter(function (f) { return /^.+\-\d{8}-\d{6}(-redacted)?\.sql$/.test(f); })
      .map(function (f) { return { f: f, t: fs.statSync(path.join(OUT_DIR, f)).mtimeMs }; })
      .sort(function (a, b) { return b.t - a.t; });
    files.slice(KEEP).forEach(function (x) {
      fs.unlinkSync(path.join(OUT_DIR, x.f));
      console.log('  清理旧备份：' + x.f);
    });
  } catch (e) {}
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  /*
   * 文件名用**实际库名**而不是写死的 xiangzhu_youxuan。
   * 写死会导致：生产库叫别的名字时，运维看着 xiangzhu_youxuan-xxx.sql 去恢复，
   * 分不清这份到底是哪个库的，多环境（预发/生产/演练）下极易灌错。
   */
  const file = path.join(OUT_DIR, config.mysql.database + '-' + stamp() +
    (REDACT ? '-redacted' : '') + '.sql');
  console.log('数据库备份' + (REDACT ? '（脱敏模式 S0-3）' : ''));
  console.log('  库：' + config.mysql.user + '@' + config.mysql.host + ':' + config.mysql.port + '/' + config.mysql.database);

  /*
   * 脱敏模式强制走 JS 导出：掩码必须按「表+列」做，mysqldump 的 INSERT 文本
   * 无法安全地按列改写（整文件正则会把订单号里的 11 位数字也截断）。
   * 这也是脱敏备份只用于审计/省外留存的原因之一。
   */
  const dump = REDACT ? '' : findMysqldump();
  let mode = 'mysqldump';
  if (dump) {
    try {
      const args = [
        '-h', config.mysql.host, '-P', String(config.mysql.port), '-u', config.mysql.user,
        '--single-transaction', '--default-character-set=utf8mb4', '--databases', config.mysql.database,
      ];
      const env = Object.assign({}, process.env);
      if (config.mysql.password) env.MYSQL_PWD = config.mysql.password;
      const sql = execFileSync(dump, args, {
        encoding: 'utf8',
        maxBuffer: 512 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: env,
      });
      fs.writeFileSync(file, sql, 'utf8');
    } catch (e) {
      console.log('  mysqldump 调用失败（' + e.message.split('\n')[0] + '），改用 JS 导出');
      mode = 'js';
    }
  } else {
    console.log(REDACT ? '  脱敏模式：强制 JS 导出（按列掩码）' : '  未找到 mysqldump，使用 JS 导出');
    mode = 'js';
  }

  if (mode === 'js') {
    const conn = await mysql.createConnection(config.mysql);
    let stat = null;
    try {
      stat = await exportByJs(conn, file);
      console.log('  已导出 ' + stat.tables + ' 张表（结构 ' + stat.ddl + ' / 数据 ' + stat.rows + ' 行）');
      if (REDACT) {
        console.log('  已脱敏 ' + stat.redactedRows + ' 行（' +
          backupRedact.planSummary().tables + ' 张表 / ' +
          backupRedact.planSummary().columns + ' 列）');
      }
    } finally {
      await conn.end();
    }
    if (stat && stat.ddl !== stat.tables) {
      console.log('  ⚠️ 有 ' + (stat.tables - stat.ddl) + ' 张表未取到建表语句（视图/异常对象），恢复前请确认');
    }
  }

  /*
   * 落盘后自检（两种模式都过一遍）：备份文件里没有建表语句 = 回滚路径不成立。
   * 宁可这里报失败，也不要让运维以为手里有一份能用的备份。
   * 之所以覆盖 mysqldump 分支：XZ_MYSQLDUMP 指错程序时 mysqldump 可能「成功退出但输出为空」，
   * 只看退出码会写出一份 0 字节备份还报成功。
   */
  const written = fs.readFileSync(file, 'utf8');
  if (written.indexOf('CREATE TABLE') === -1) {
    throw new Error('备份文件不含建表语句（大小 ' + written.length + ' 字节），无法用于整库恢复；' +
      '请检查 XZ_MYSQLDUMP 是否指向真正的 mysqldump');
  }

  const size = (fs.statSync(file).size / 1024).toFixed(1);
  console.log('  方式：' + (mode === 'mysqldump' ? 'mysqldump' : 'JS 导出') +
    (REDACT ? '（脱敏副本，不可整库恢复）' : '（结构 + 数据，可直接恢复）'));
  if (REDACT) console.log('  ⚠️ 脱敏备份：不可作为整库恢复的唯一来源（掩码字段不可用）');
  console.log('  文件：' + file + '（' + size + ' KB）');
  prune();
  console.log('  保留最近 ' + KEEP + ' 份');
  if (REDACT) {
    console.log('  脱敏副本仅供审计/外发，不能用于整库恢复；恢复请使用完整备份');
  } else {
    console.log('恢复：mysql -u <user> -p < "' + file + '"');
  }
}

if (require.main === module) {
  main().catch(function (e) {
    console.error('备份失败：' + e.message);
    process.exit(1);
  });
}

/*
 * 导出转义函数供 tools/smoke_backup_export.js 断言。
 * 这不是为了「测私有实现」，而是因为这里的三个分支（JSON / Date / Buffer）各自
 * 对应一次真实的数据丢失事故，必须有东西把它钉住 —— 光跑备份成功是看不出来的。
 */
module.exports = { esc: esc, exportByJs: exportByJs, redactRows: backupRedact.redactRows, REDACT: REDACT };

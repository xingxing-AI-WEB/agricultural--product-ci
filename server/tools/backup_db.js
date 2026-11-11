// 数据库备份：优先用 mysqldump（完整 SQL），找不到则回退纯 JS 导出（INSERT 语句）
//
// 用法：
//   node tools/backup_db.js                  # 备份到 server/backups/，保留最近 14 份
//   node tools/backup_db.js --keep 30        # 保留 30 份
//   node tools/backup_db.js --out D:\bak     # 指定目录
//   XZ_MYSQLDUMP=D:\mysql\bin\mysqldump.exe  # 指定 mysqldump 路径

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const mysql = require('mysql2/promise');
const config = require('../src/config');

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : def;
}

const OUT_DIR = arg('--out', path.join(__dirname, '..', 'backups'));
const KEEP = parseInt(arg('--keep', '14'), 10);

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
  return candidates.filter(function (p) { return fs.existsSync(p); })[0] || '';
}

/** 转义 SQL 值（JS 回退导出用） */
function esc(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? '1' : '0';
  const s = String(v)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');
  return "'" + s + "'";
}

async function exportByJs(conn, file) {
  const [tables] = await conn.query(
    'SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name',
    [config.mysql.database]
  );
  const out = [];
  out.push('-- 乡善集 · 数据备份（JS 导出，无 mysqldump 环境使用）');
  out.push('-- 时间：' + new Date().toISOString());
  out.push('SET NAMES utf8mb4;');
  out.push('SET FOREIGN_KEY_CHECKS=0;');
  out.push('');
  for (let i = 0; i < tables.length; i++) {
    const t = tables[i].t;
    const [rows] = await conn.query('SELECT * FROM `' + t + '`');
    out.push('-- ---------- ' + t + ' (' + rows.length + ' 行) ----------');
    out.push('DELETE FROM `' + t + '`;');
    rows.forEach(function (r) {
      const cols = Object.keys(r);
      out.push('INSERT INTO `' + t + '` (`' + cols.join('`,`') + '`) VALUES (' +
        cols.map(function (c) { return esc(r[c]); }).join(',') + ');');
    });
    out.push('');
  }
  out.push('SET FOREIGN_KEY_CHECKS=1;');
  fs.writeFileSync(file, out.join('\n'), 'utf8');
  return tables.length;
}

function prune() {
  try {
    const files = fs.readdirSync(OUT_DIR)
      .filter(function (f) { return /^xiangzhu_youxuan-.*\.sql$/.test(f); })
      .map(function (f) { return { f: f, t: fs.statSync(path.join(OUT_DIR, f)).mtimeMs }; })
      .sort(function (a, b) { return b.t - a.t; });
    files.slice(KEEP).forEach(function (x) {
      fs.unlinkSync(path.join(OUT_DIR, x.f));
      console.log('  清理旧备份：' + x.f);
    });
  } catch (e) {}
}

(async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, 'xiangzhu_youxuan-' + stamp() + '.sql');
  console.log('数据库备份');
  console.log('  库：' + config.mysql.user + '@' + config.mysql.host + ':' + config.mysql.port + '/' + config.mysql.database);

  const dump = findMysqldump();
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
    console.log('  未找到 mysqldump，使用 JS 导出');
    mode = 'js';
  }

  if (mode === 'js') {
    const conn = await mysql.createConnection(config.mysql);
    try {
      const n = await exportByJs(conn, file);
      console.log('  已导出 ' + n + ' 张表');
    } finally {
      await conn.end();
    }
  }

  const size = (fs.statSync(file).size / 1024).toFixed(1);
  console.log('  方式：' + (mode === 'mysqldump' ? 'mysqldump（含建表语句，可直接恢复）' : 'JS 导出（仅数据）'));
  console.log('  文件：' + file + '（' + size + ' KB）');
  prune();
  console.log('  保留最近 ' + KEEP + ' 份');
  console.log('恢复：mysql -u <user> -p < "' + file + '"');
})().catch(function (e) {
  console.error('备份失败：' + e.message);
  process.exit(1);
});

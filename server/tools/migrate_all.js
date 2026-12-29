/**
 * 统一数据库迁移执行器（只读扫描 + 显式 --apply）。
 * 用法：
 *   node tools/migrate_all.js --dry-run
 *   node tools/migrate_all.js --apply
 *   node tools/migrate_all.js --baseline   # 老库：把当前全部迁移标记为已执行，不执行 SQL
 */
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const config = require('../src/config');

const DIR = path.join(__dirname, '..', 'sql');
const APPLY = process.argv.indexOf('--apply') > -1;
const BASELINE = process.argv.indexOf('--baseline') > -1;
const dryRun = !APPLY && !BASELINE;

function files() {
  return fs.readdirSync(DIR)
    .filter(function (f) { return /^migrate_.*\.sql$/i.test(f); })
    .sort();
}

async function main() {
  const conn = await mysql.createConnection(Object.assign({}, config.mysql, { multipleStatements: true }));
  try {
    await conn.query(
      'CREATE TABLE IF NOT EXISTS `schema_migrations` (' +
      '`version` VARCHAR(128) NOT NULL, `applied_at` BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (`version`)' +
      ') ENGINE=InnoDB'
    );
    const [rows] = await conn.query('SELECT version FROM `schema_migrations`');
    const done = new Set(rows.map(function (r) { return String(r.version); }));
    const pending = files().filter(function (f) { return !done.has(f); });
    if (dryRun) {
      console.log('待执行迁移 ' + pending.length + ' 个：' + (pending.length ? pending.join(', ') : '无'));
      return;
    }
    if (BASELINE) {
      for (const f of pending) {
        await conn.query('INSERT IGNORE INTO `schema_migrations` (`version`, `applied_at`) VALUES (?, ?)', [f, Date.now()]);
      }
      console.log('已把 ' + pending.length + ' 个迁移标记为已执行（基线命令，不执行 SQL）');
      return;
    }
    for (const f of pending) {
      // 老迁移里可能写死 USE xiangzhu_youxuan；执行器已连到目标库，必须剥离，否则会把后续语句切到错误库
      const sql = fs.readFileSync(path.join(DIR, f), 'utf8')
        .replace(/^\s*USE\s+`?[^;]+`?\s*;\s*$/gim, '');
      try {
        await conn.query(sql);
      } catch (e) {
        // 旧库已经由 schema.sql / ensureColumns 建过的结构，重复 ADD 视为已执行
        if (['ER_DUP_FIELDNAME', 'ER_DUP_KEYNAME', 'ER_TABLE_EXISTS_ERROR'].indexOf(e.code) > -1) {
          console.warn('迁移结构已存在，标记为已执行：' + f + '（' + e.code + '）');
        } else {
          throw e;
        }
      }
      await conn.query('INSERT IGNORE INTO `schema_migrations` (`version`, `applied_at`) VALUES (?, ?)', [f, Date.now()]);
      console.log('已执行迁移：' + f);
    }
    console.log('迁移完成，本次执行 ' + pending.length + ' 个');
  } finally {
    await conn.end();
  }
}

main().catch(function (e) {
  console.error('迁移失败：' + (e && e.message ? e.message : e));
  process.exit(1);
});

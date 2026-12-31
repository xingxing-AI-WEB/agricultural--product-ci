/**
 * 备份恢复演练（P2-19）：把完整备份导入临时库，校验表/种子存在后清理临时库。
 * 用法：node tools/verify_backup_restore.js --file <完整备份.sql>
 * 拒绝加载 *-redacted.sql；只操作本次新建的临时库。
 */
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const config = require('../src/config');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : '';
}

(async function main() {
  const file = arg('--file');
  if (!file) throw new Error('缺少 --file <完整备份.sql>');
  if (/-redacted\.sql$/i.test(file)) throw new Error('脱敏备份不能作为整库恢复演练来源');
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) throw new Error('备份文件不存在：' + abs);
  const rawSql = fs.readFileSync(abs, 'utf8');
  if (rawSql.indexOf('CREATE TABLE') === -1) throw new Error('备份不含建表语句');
  // mysqldump --databases 自带 CREATE DATABASE/USE 指向源库；恢复演练必须导入临时库，
  // 否则会写回源库且临时库表数为 0。剥离库级语句，保留全部表结构与数据。
  const sql = rawSql.replace(/^\s*(?:CREATE\s+DATABASE|DROP\s+DATABASE|USE)\b[^\n]*;\s*$/gmi, '');

  const dbName = 'xz_restore_' + Date.now();
  const root = await mysql.createConnection(Object.assign({}, config.mysql, {
    database: undefined,
    multipleStatements: true,
  }));
  let target = null;
  try {
    await root.query('CREATE DATABASE `' + dbName + '` DEFAULT CHARACTER SET utf8mb4');
    target = await mysql.createConnection(Object.assign({}, config.mysql, {
      database: dbName,
      multipleStatements: true,
    }));
    await target.query(sql);
    const [tables] = await target.query(
      'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ?', [dbName]
    );
    const [admins] = await target.query('SELECT COUNT(*) AS n FROM `admin_users`');
    const [goods] = await target.query('SELECT COUNT(*) AS n FROM `goods`');
    if (!Number(tables[0].n) || !Number(admins[0].n) || !Number(goods[0].n)) {
      throw new Error('恢复后表/管理员/商品为空：tables=' + tables[0].n + ' admins=' + admins[0].n + ' goods=' + goods[0].n);
    }
    console.log('恢复演练通过：' + dbName + ' 表=' + tables[0].n +
      ' 管理员=' + admins[0].n + ' 商品=' + goods[0].n);
  } finally {
    if (target) await target.end().catch(function () {});
    try { await root.query('DROP DATABASE IF EXISTS `' + dbName + '`'); } catch (e) {}
    await root.end();
  }
})().catch(function (e) {
  console.error('恢复演练失败：' + (e && e.message ? e.message : e));
  process.exit(1);
});

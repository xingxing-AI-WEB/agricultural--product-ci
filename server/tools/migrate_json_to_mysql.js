/**
 * 把现有 JSON 数据（server/data/db.json）迁移进 MySQL
 *
 * 用法：node tools/migrate_json_to_mysql.js [--file <db.json>]
 * 前置：已执行 node tools/setup_mysql.js 建库建表
 */

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const config = require('../src/config');

const fileArgIndex = process.argv.indexOf('--file');
const JSON_FILE = fileArgIndex > -1
  ? process.argv[fileArgIndex + 1]
  : path.join(__dirname, '..', 'data', 'db.json');

async function main() {
  if (!fs.existsSync(JSON_FILE)) {
    console.error('找不到 JSON 数据文件：' + JSON_FILE);
    console.error('（如果你还没有历史数据，直接跑 node tools/setup_mysql.js 灌种子即可）');
    process.exit(1);
  }
  const data = JSON.parse(fs.readFileSync(JSON_FILE, 'utf8'));
  console.log('读取 JSON：' + JSON_FILE);
  console.log('  商品 ' + (data.goods || []).length + ' / 农户 ' + (data.farmers || []).length +
    ' / 订单 ' + (data.orders || []).length);

  const conn = await mysql.createConnection(config.mysql);
  try {
    const [tables] = await conn.query(
      'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ?',
      [config.mysql.database]
    );
    if (!Number(tables[0].n)) {
      throw new Error('库 ' + config.mysql.database + ' 还没有表，请先执行 node tools/setup_mysql.js');
    }
  } finally {
    await conn.end();
  }

  process.env.DB_DRIVER = 'mysql';
  const mysqlStore = require('../src/drivers/mysqlStore');
  const { buildSeed } = require('../src/seed');
  // 缺失的集合用种子补齐，保证写入结构与业务代码一致
  const merged = Object.assign(buildSeed(), data);
  await mysqlStore.importSnapshot(merged);
  await mysqlStore.close();
  console.log('迁移完成：数据已写入 MySQL（库 ' + config.mysql.database + '）');
}

main().catch(function (e) {
  console.error('\n迁移失败：' + e.message);
  process.exit(1);
});

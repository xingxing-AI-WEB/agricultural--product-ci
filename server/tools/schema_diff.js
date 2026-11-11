/**
 * MySQL 结构差异审计（只读）。
 *
 * 用 schema.sql 作为当前代码的期望结构，检查目标库是否缺少表或列。
 * 用于生产回归和上线前检查；不会创建、修改或删除任何数据。
 */

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const config = require('../src/config');

const SCHEMA_FILE = path.join(__dirname, '..', 'sql', 'schema.sql');

function expectedSchema() {
  const sql = fs.readFileSync(SCHEMA_FILE, 'utf8');
  const result = {};
  const tableRe = /CREATE TABLE IF NOT EXISTS `([^`]+)` \(([\s\S]*?)\n\) ENGINE=/g;
  let match;
  while ((match = tableRe.exec(sql))) {
    const table = match[1];
    const columns = [];
    const columnRe = /^\s*`([a-zA-Z0-9_]+)`\s+/gm;
    let columnMatch;
    while ((columnMatch = columnRe.exec(match[2]))) columns.push(columnMatch[1]);
    result[table] = columns;
  }
  return result;
}

async function main() {
  if (config.driver !== 'mysql') {
    throw new Error('schema_diff 需要 DB_DRIVER=mysql');
  }
  const expected = expectedSchema();
  const conn = await mysql.createConnection(config.mysql);
  try {
    const [rows] = await conn.query(
      'SELECT table_name AS tableName, column_name AS columnName ' +
      'FROM information_schema.columns WHERE table_schema = ? ORDER BY table_name, ordinal_position',
      [config.mysql.database]
    );
    const actual = {};
    rows.forEach(function (row) {
      (actual[row.tableName] = actual[row.tableName] || []).push(row.columnName);
    });

    const missingTables = [];
    const missingColumns = [];
    Object.keys(expected).forEach(function (table) {
      if (!actual[table]) {
        missingTables.push(table);
        return;
      }
      expected[table].forEach(function (column) {
        if (actual[table].indexOf(column) === -1) missingColumns.push(table + '.' + column);
      });
    });

    console.log('数据库：' + config.mysql.database);
    console.log('期望表：' + Object.keys(expected).length + ' / 实际表：' + Object.keys(actual).length);
    if (!missingTables.length && !missingColumns.length) {
      console.log('结构审计通过：所有期望表和列均已存在');
      return;
    }
    if (missingTables.length) console.error('缺少表：' + missingTables.join(', '));
    if (missingColumns.length) console.error('缺少列：' + missingColumns.join(', '));
    process.exitCode = 1;
  } finally {
    await conn.end();
  }
}

main().catch(function (err) {
  console.error('结构审计失败：' + err.message);
  process.exit(1);
});

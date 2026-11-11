/**
 * 克隆 MySQL 业务库到独立 smoke 库。
 *
 * 用法：
 *   CLONE_DB_NAME=xiangzhu_youxuan_prodclone_smoke_20261111_153000 \
 *     node tools/clone_database.js
 *
 * 安全约束：
 *   - 源库和目标库不能相同；
 *   - 目标库必须包含 _smoke_；
 *   - 默认不覆盖已存在目标库；
 *   - mysqldump 不使用 --databases，避免导出 USE 语句误写回生产库。
 */

const { spawn } = require('child_process');
const config = require('../src/config');

function fail(message) {
  console.error('[REFUSE] ' + message);
  process.exit(1);
}

if (config.driver !== 'mysql') fail('当前不是 MySQL 驱动');

const source = String(config.mysql.database || '').trim();
const target = String(process.env.CLONE_DB_NAME || '').trim();
if (!target) fail('必须设置 CLONE_DB_NAME');
if (target === source) fail('目标库不能与源库相同');
if (!/_smoke_\d{8}_\d{6}$/.test(target)) {
  fail('目标库必须匹配 *_smoke_YYYYMMDD_HHmmss');
}
if (!/^[A-Za-z0-9_]+$/.test(target)) fail('目标库名只允许字母、数字和下划线');

async function main() {
  const mysql = require('mysql2/promise');
  const admin = await mysql.createConnection(Object.assign({}, config.mysql, {
    multipleStatements: false,
  }));
  try {
    const [exists] = await admin.query(
      'SELECT COUNT(*) AS n FROM information_schema.schemata WHERE schema_name = ?',
      [target]
    );
    if (Number(exists[0].n) > 0) {
      fail('目标库已存在，拒绝覆盖：' + target);
    }
    await admin.query(
      'CREATE DATABASE `' + target + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'
    );
  } finally {
    await admin.end().catch(function () {});
  }

  const env = Object.assign({}, process.env, { MYSQL_PWD: config.mysql.password || '' });
  const dumpArgs = [
    '--host=' + config.mysql.host,
    '--port=' + config.mysql.port,
    '--user=' + config.mysql.user,
    '--single-transaction',
    '--quick',
    '--skip-lock-tables',
    '--routines',
    '--events',
    '--triggers',
    '--set-gtid-purged=OFF',
    '--no-tablespaces',
    source,
  ];
  const loadArgs = [
    '--host=' + config.mysql.host,
    '--port=' + config.mysql.port,
    '--user=' + config.mysql.user,
    target,
  ];
  const dump = spawn('mysqldump', dumpArgs, { env: env, stdio: ['ignore', 'pipe', 'pipe'] });
  const load = spawn('mysql', loadArgs, { env: env, stdio: ['pipe', 'ignore', 'pipe'] });
  let dumpErr = '';
  let loadErr = '';
  dump.stderr.on('data', function (chunk) { dumpErr += chunk.toString(); });
  load.stderr.on('data', function (chunk) { loadErr += chunk.toString(); });
  dump.stdout.pipe(load.stdin);

  const dumpCode = await new Promise(function (resolve) {
    dump.on('close', resolve);
  });
  const loadCode = await new Promise(function (resolve) {
    load.on('close', resolve);
  });
  if (dumpCode !== 0 || loadCode !== 0) {
    throw new Error(
      '数据库克隆失败：mysqldump=' + dumpCode + ' mysql=' + loadCode +
      (dumpErr ? ' / dump: ' + dumpErr.trim().slice(0, 500) : '') +
      (loadErr ? ' / load: ' + loadErr.trim().slice(0, 500) : '')
    );
  }

  const verify = await mysql.createConnection(Object.assign({}, config.mysql, {
    database: target,
  }));
  try {
    const [tables] = await verify.query(
      'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ?',
      [target]
    );
    const [orders] = await verify.query('SELECT COUNT(*) AS n FROM orders');
    const [users] = await verify.query('SELECT COUNT(*) AS n FROM mp_users');
    const [goods] = await verify.query('SELECT COUNT(*) AS n FROM goods');
    console.log(JSON.stringify({
      source: source,
      target: target,
      tables: Number(tables[0].n),
      orders: Number(orders[0].n),
      users: Number(users[0].n),
      goods: Number(goods[0].n),
    }));
  } finally {
    await verify.end().catch(function () {});
  }
}

main().catch(function (error) {
  console.error('[FAIL] ' + error.message);
  process.exit(1);
});

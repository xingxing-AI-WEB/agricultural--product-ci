/**
 * 初始化 MySQL：建库 → 建表 → 可选灌种子（默认只补结构，不清数据）
 *
 * 用法：
 *   node tools/setup_mysql.js                 # 只补结构（等同 --schema-only），不灌种子、不清库
 *   node tools/setup_mysql.js --init          # 首次安装：空库才建表+灌种子；已有数据则跳过（可重复执行）
 *   node tools/setup_mysql.js --reset --force # 显式清库重灌种子（破坏性；非空库必须加 --force）
 *   node tools/setup_mysql.js --app-user      # 额外创建低权限应用账号 xz_app
 *   node tools/setup_mysql.js --schema-only   # 兼容旧参数，等同于默认行为
 *
 * 说明：
 *   - 需要具备建库/建表权限的账号（一般是 root）
 *   - 已存在的库只补结构和新增列；默认绝不 reset
 *   - 只有 --reset 会清空并重灌业务数据；非空库必须 --force 才允许
 */

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const config = require('../src/config');

const SCHEMA_FILE = path.join(__dirname, '..', 'sql', 'schema.sql');
const APP_USER = process.env.DB_APP_USER || 'xz_app';
const APP_PASSWORD = process.env.DB_APP_PASSWORD || 'xz_app_pwd_2026';

/*
 * 已废弃表清单：schema.sql 删掉建表语句只对「新库」生效，老库里的残留表不会自己消失
 * （ensureColumns 的 COLUMN_MIGRATIONS 只加列、从不删表）。这里逐个点名 DROP，
 * 幂等可重入；新表发布后要把对应表加进来（删表和删集合同样要留痕）。
 */
const LEGACY_TABLES = [
  'pickup_records', // 批次 4（2026-10-27）：自提下线，核销三件套删除
];

/** 按分号切分 SQL（本项目 schema 里没有存储过程/触发器，简单切分即可） */
function splitStatements(sql) {
  return sql
    .split(/;\s*[\r\n]/)
    // 逐行去掉注释，避免「注释 + 建表语句」整体被误判为注释而丢掉
    .map(function (s) {
      return s
        .split(/\r?\n/)
        .filter(function (line) { return !/^\s*--/.test(line) && !/^\s*#/.test(line); })
        .join('\n')
        .trim();
    })
    .filter(function (s) { return s.length > 0; });
}

async function main() {
  const withAppUser = process.argv.indexOf('--app-user') > -1;
  const schemaOnlyFlag = process.argv.indexOf('--schema-only') > -1;
  const initMode = process.argv.indexOf('--init') > -1;
  const resetMode = process.argv.indexOf('--reset') > -1;
  const force = process.argv.indexOf('--force') > -1;
  if (initMode && (resetMode || schemaOnlyFlag)) {
    throw new Error('--init 不能与 --reset / --schema-only 同时使用');
  }
  if (resetMode && schemaOnlyFlag) {
    throw new Error('--reset 不能与 --schema-only 同时使用');
  }
  const schemaOnly = schemaOnlyFlag || (!initMode && !resetMode);
  console.log('MySQL 初始化' + (initMode ? '（--init 首次安装安全模式）' : schemaOnly ? '（仅结构，不动数据）' : '（--reset 显式清库重灌）'));
  console.log('  连接：' + config.mysql.user + '@' + config.mysql.host + ':' + config.mysql.port);
  console.log('  目标库：' + config.mysql.database);

  const conn = await mysql.createConnection(Object.assign({}, config.mysql, { database: undefined, multipleStatements: false }));
  try {
    // 先建库并切到该库（schema.sql 里的 CREATE DATABASE / USE 会被跳过）
    await conn.query(
      'CREATE DATABASE IF NOT EXISTS `' + config.mysql.database +
      '` DEFAULT CHARACTER SET utf8mb4 DEFAULT COLLATE utf8mb4_0900_ai_ci'
    );
    await conn.query('USE `' + config.mysql.database + '`');

    const sql = fs.readFileSync(SCHEMA_FILE, 'utf8');
    const statements = splitStatements(sql.replace(/^USE .*$/gim, ''))
      .filter(function (s) { return !/^CREATE DATABASE/i.test(s); });
    for (let i = 0; i < statements.length; i++) {
      await conn.query(statements[i]);
    }
    const [tables] = await conn.query(
      'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ?',
      [config.mysql.database]
    );
    console.log('  建表完成：共 ' + tables[0].n + ' 张表');

    // 老库残留清理：schema 已删的表在老库里不会自动消失（见 LEGACY_TABLES 注释）
    for (let i = 0; i < LEGACY_TABLES.length; i++) {
      await conn.query('DROP TABLE IF EXISTS `' + LEGACY_TABLES[i] + '`');
    }
    if (LEGACY_TABLES.length) {
      console.log('  废弃表清理：' + LEGACY_TABLES.join(', ') + '（幂等）');
    }

    if (withAppUser) {
      await conn.query(
        'CREATE USER IF NOT EXISTS ?@? IDENTIFIED BY ?',
        [APP_USER, '%', APP_PASSWORD]
      );
      await conn.query(
        'GRANT SELECT, INSERT, UPDATE, DELETE ON `' + config.mysql.database + '`.* TO ?@?',
        [APP_USER, '%']
      );
      await conn.query('FLUSH PRIVILEGES');
      console.log('  应用账号：' + APP_USER + '（仅业务表 CRUD 权限，请把 server/.env 的 DB_USER/DB_PASSWORD 换成它）');
    }
  } finally {
    await conn.end();
  }

  // 灌种子数据
  process.env.DB_DRIVER = 'mysql';
  const store = require('../src/store');
  const mysqlStore = require('../src/drivers/mysqlStore');
  // 结构迁移：为已存在的库补齐后加的列（首次建表时 schema.sql 已包含）
  await store.init();

  if (schemaOnly) {
    // 默认/显式 --schema-only：只补结构，绝不 reset，已有业务数据原样保留
    await mysqlStore.close();
    await report(true);
    console.log('完成（仅结构）：结构已与代码对齐，业务数据未改动');
    return;
  }

  const current = await report(true);
  if (initMode) {
    if (current.goods || current.admins) {
      await mysqlStore.close();
      console.log('完成（--init）：检测到已有数据（商品 ' + current.goods + ' / 账号 ' + current.admins + '），跳过种子，不覆盖数据');
      return;
    }
  } else if (resetMode) {
    if ((current.goods || current.admins) && !force) {
      await mysqlStore.close();
      throw new Error(
        '--reset 会清空并重灌业务数据；目标库已有数据（商品 ' + current.goods +
        ' / 账号 ' + current.admins + '），确认请显式加 --force'
      );
    }
  }

  await store.reset();
  await mysqlStore.close();
  const stat = await report(false);
  /*
   * 自检：reset 之后业务表必须真的有数据。
   *
   * 2026-11-20 实测踩到过：首次建库、且进程启动时没有显式 DB_DRIVER=mysql 的情况下，
   * reset() 会静默返回成功但一条都没写进去，脚本照样打印「完成」。
   * 后果是下一个脚本对着空库跑，报一堆「种子数据里应有…」的错，
   * 而人还在怀疑是自己的测试写错了。这里直接拦住，把话说清楚。
   */
  if (!stat.goods || !stat.admins) {
    throw new Error(
      '种子数据没有写进库（商品 ' + stat.goods + ' / 账号 ' + stat.admins + '）。' +
        '请在命令前显式加 DB_DRIVER=mysql 后重试（例：DB_DRIVER=mysql DB_NAME=xxx node tools/setup_mysql.js --init）',
    );
  }

  console.log('完成：现在可以执行 node src/app.js（默认 DB_DRIVER=mysql）');
}

/** 打印库内现状（表数 + 主要业务表行数），让人一眼看出「结构补齐了没有、数据还在不在」 */
async function report(schemaOnly) {
  const conn = await mysql.createConnection(config.mysql);
  try {
    const [tables] = await conn.query(
      'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ?',
      [config.mysql.database]
    );
    const [goods] = await conn.query('SELECT COUNT(*) AS n FROM `goods`');
    const [farmers] = await conn.query('SELECT COUNT(*) AS n FROM `farmers`');
    const [orders] = await conn.query('SELECT COUNT(*) AS n FROM `orders`');
    const [admins] = await conn.query('SELECT COUNT(*) AS n FROM `admin_users`');
    const [newTables] = await conn.query(
      "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ? AND table_name IN " +
        "('settlement_configs','settlement_snapshots','love_accounts','love_transactions')",
      [config.mysql.database]
    );
    console.log('  表：共 ' + tables[0].n + ' 张（分账/爱心值 4 张新表 ' + newTables[0].n + '/4）');
    console.log(
      '  ' + (schemaOnly ? '现有数据（未改动）' : '种子数据') + '：商品 ' + goods[0].n +
        ' / 农户 ' + farmers[0].n + ' / 订单 ' + orders[0].n + ' / 账号 ' + admins[0].n
    );
    // 返回值供 main() 自检「种子到底写进去了没有」
    return {
      goods: Number(goods[0].n),
      farmers: Number(farmers[0].n),
      orders: Number(orders[0].n),
      admins: Number(admins[0].n),
    };
  } finally {
    await conn.end();
  }
}

main().catch(function (e) {
  console.error('\n初始化失败：' + e.message);
  if (e.code === 'ER_ACCESS_DENIED_ERROR') {
    console.error('提示：账号或密码不对。请在 server/.env 里配置 DB_USER / DB_PASSWORD（例如你的 root 密码）后重试。');
  }
  if (e.code === 'ECONNREFUSED') {
    console.error('提示：连不上 MySQL。请确认服务已启动（Windows 服务名 MySQL80），或修改 DB_HOST / DB_PORT。');
  }
  process.exit(1);
});

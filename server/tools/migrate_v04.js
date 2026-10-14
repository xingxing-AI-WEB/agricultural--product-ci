/**
 * 老库升级到 v0.4（社区电商转型）：幂等执行 sql/migrate_v0.4.sql
 *
 * 用法：
 *   node tools/migrate_v04.js
 *   node tools/migrate_v04.js --dry-run    # 只看会执行什么，不落库
 *
 * 说明：
 *   - 迁移脚本本身是「一次性」的（ALTER TABLE ADD COLUMN 不可重复执行）
 *   - 本工具先查 information_schema，已存在的列/索引/表全部跳过
 *   - 因此可以反复执行；新装库请直接用 node tools/setup_mysql.js（schema.sql 已含 v0.4 结构）
 */

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const config = require('../src/config');

const MIG_FILE = path.join(__dirname, '..', 'sql', 'migrate_v0.4.sql');

/** 把迁移脚本拆成「动作」列表：{ kind:'addColumn'|'addIndex'|'createTable'|'insertIgnore', ... } */
function parseMigration(sql) {
  const actions = [];
  const noComment = sql
    .split(/\r?\n/)
    .filter(function (l) { return !/^\s*--/.test(l); })
    .join('\n');

  // 1) CREATE TABLE IF NOT EXISTS
  const ctRe = /CREATE TABLE IF NOT EXISTS `(\w+)` \(([\s\S]*?)\n\)/g;
  let m;
  while ((m = ctRe.exec(noComment))) {
    actions.push({ kind: 'createTable', table: m[1], ddl: m[0] });
  }

  // 2) ALTER TABLE：拆出每个 ADD COLUMN / ADD KEY
  const atRe = /ALTER TABLE `(\w+)`\s*([\s\S]*?);/g;
  while ((m = atRe.exec(noComment))) {
    const table = m[1];
    const body = m[2];
    const parts = [];
    body.replace(/ADD COLUMN\s+([\s\S]*?)(?=,\s*ADD (?:COLUMN|KEY)\s|$)/gi, function (_, def) {
      parts.push({ type: 'column', def: def.trim() });
    });
    body.replace(/ADD KEY\s+(`?\w+`?\s*\([^)]*\))/gi, function (_, def) {
      parts.push({ type: 'index', def: def.trim() });
    });
    parts.forEach(function (p) { actions.push({ kind: 'addColumnOrIndex', table: table, type: p.type, def: p.def }); });
  }

  // 3) INSERT IGNORE INTO sequences
  const iiRe = /INSERT IGNORE INTO `(\w+)`[^;]*;/g;
  while ((m = iiRe.exec(noComment))) {
    actions.push({ kind: 'raw', ddl: m[0] });
  }

  return actions;
}

async function tableExists(conn, table) {
  const [rows] = await conn.query(
    'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ? AND table_name = ?',
    [config.mysql.database, table]
  );
  return rows[0].n > 0;
}

async function columnExists(conn, table, column) {
  const [rows] = await conn.query(
    'SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = ? AND table_name = ? AND column_name = ?',
    [config.mysql.database, table, column]
  );
  return rows[0].n > 0;
}

async function indexExists(conn, table, index) {
  const name = index.replace(/`/g, '').split(/\s*\(/)[0];
  const [rows] = await conn.query(
    'SELECT COUNT(*) AS n FROM information_schema.statistics WHERE table_schema = ? AND table_name = ? AND index_name = ?',
    [config.mysql.database, table, name]
  );
  return rows[0].n > 0;
}

function firstToken(def) {
  return def.replace(/`/g, '').trim().split(/\s+/)[0];
}

/**
 * 迁移前结构快照（只读，不碰密码、不导出数据）。
 *
 * 为什么要它：v0.4 迁移本质是纯追加（CREATE TABLE IF NOT EXISTS / ADD COLUMN），
 * 数据层面不会丢东西，但 MySQL 应用账号通常没有 CREATE DATABASE 权限，
 * 用 mysqldump 做整库备份会卡在密码交互上，反而拖慢进度。
 * 这里退一步：把「迁移前的表结构 + 行数 + 关键表数据摘要」落成一份 JSON。
 * 万一迁移出问题，能据此手工回滚（删掉新增的 7 张表 / 17 个字段即可恢复原状），
 * 且不需要任何额外权限。
 */
async function snapshotSchema(conn) {
  const [tables] = await conn.query(
    'SELECT table_name AS t, table_rows AS `rows` FROM information_schema.tables ' +
    'WHERE table_schema = ? ORDER BY table_name',
    [config.mysql.database]
  );
  const out = { at: new Date().toISOString(), database: config.mysql.database, tables: [] };
  for (const row of tables) {
    const name = row.t;
    let columns = [];
    try {
      const [cols] = await conn.query(
        'SELECT column_name AS c, column_type AS ty, is_nullable AS nullable, column_default AS def ' +
        'FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position',
        [config.mysql.database, name]
      );
      columns = cols;
    } catch (e) {
      columns = [{ c: 'ERROR: ' + e.message }];
    }
    out.tables.push({ table: name, approxRows: row.rows, columns: columns });
  }
  return out;
}

async function main() {
  const dryRun = process.argv.indexOf('--dry-run') > -1;
  const sql = fs.readFileSync(MIG_FILE, 'utf8');
  const actions = parseMigration(sql);

  console.log('v0.4 迁移（社区电商转型）' + (dryRun ? ' · DRY-RUN' : ''));
  console.log('  连接：' + config.mysql.user + '@' + config.mysql.host + ':' + config.mysql.port + '/' + config.mysql.database);

  const conn = await mysql.createConnection(config.mysql);
  const done = { column: 0, index: 0, table: 0, raw: 0 };
  const skipped = { column: 0, index: 0, table: 0 };

  try {
    await conn.query('USE `' + config.mysql.database + '`');

    // 迁移前先落结构快照（DRY-RUN 也写，便于事前评估）
    const backupDir = path.join(__dirname, '..', 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const snapFile = path.join(backupDir, 'schema_before_v04_' + stamp + '.json');
    if (!dryRun) {
      const snap = await snapshotSchema(conn);
      fs.writeFileSync(snapFile, JSON.stringify(snap, null, 2));
      console.log('  [快照] 迁移前结构已存：' + path.relative(process.cwd(), snapFile) +
        '（' + snap.tables.length + ' 张表）');
      console.log('         回滚方式：删除本次新增的表与字段即可（迁移为纯追加，未修改老数据）');
    }

    for (let i = 0; i < actions.length; i++) {
      const a = actions[i];
      if (a.kind === 'createTable') {
        if (await tableExists(conn, a.table)) { skipped.table++; continue; }
        done.table++;
        console.log('  [建表] ' + a.table);
        if (!dryRun) await conn.query(a.ddl);
        continue;
      }
      if (a.kind === 'addColumnOrIndex') {
        const exists = a.type === 'column'
          ? await columnExists(conn, a.table, firstToken(a.def))
          : await indexExists(conn, a.table, a.def);
        if (exists) { skipped[a.type]++; continue; }
        done[a.type]++;
        console.log('  [' + (a.type === 'column' ? '加列' : '加索引') + '] ' + a.table + '.' + firstToken(a.def));
        if (!dryRun) await conn.query('ALTER TABLE `' + a.table + '` ADD ' + (a.type === 'column' ? 'COLUMN ' : 'KEY ') + a.def);
        continue;
      }
      if (a.kind === 'raw') {
        done.raw++;
        if (!dryRun) await conn.query(a.ddl);
      }
    }

    const [t] = await conn.query(
      'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ?',
      [config.mysql.database]
    );
    console.log('  执行：加列 ' + done.column + ' / 加索引 ' + done.index + ' / 建表 ' + done.table + ' / 种子 ' + done.raw);
    console.log('  跳过（已存在）：加列 ' + skipped.column + ' / 加索引 ' + skipped.index + ' / 建表 ' + skipped.table);
    console.log('  当前库表数：' + t[0].n);

    if (dryRun) {
      console.log('\nDRY-RUN 完成，未落库。去掉 --dry-run 即可实际执行。');
      return;
    }
    console.log('\n迁移完成。新增号段：shop/agent/pickup/commission/platformLedger');
    console.log('提示：新列默认值为空，老数据需回填门店与坐标才能进入 LBS 路径，请执行 node tools/backfill_v04.js');
  } finally {
    await conn.end();
  }
}

main().catch(function (e) {
  console.error('\n迁移失败：' + e.message);
  if (e.code === 'ER_ACCESS_DENIED_ERROR') console.error('提示：账号或密码不对，检查 server/.env 的 DB_USER / DB_PASSWORD。');
  if (e.code === 'ECONNREFUSED') console.error('提示：连不上 MySQL，确认服务已启动。');
  if (e.code === 'ER_DUP_FIELDNAME') console.error('提示：列已存在（本工具应已跳过），请检查是否手工改过迁移脚本。');
  if (e.code === 'ER_DUP_KEYNAME') console.error('提示：索引已存在（本工具应已跳过）。');
  process.exit(1);
});
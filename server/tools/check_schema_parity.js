/**
 * 表结构双源一致性检查（无需 MySQL）
 *
 * 本项目同一张表有两份 DDL：
 *   ① sql/schema.sql            —— 新库初始化
 *   ② src/drivers/mysqlStore.js —— 老库启动自愈（CREATE TABLE IF NOT EXISTS）
 *
 * 两份漂移的后果：新库能跑、老库缺列，代码读到 undefined，
 * 表现为「功能静默失效」而不是报错（历史上踩过好几次）。
 *
 * 这里把两边解析成「列名集合」逐表比对。只读，不连库。
 * 用法：node tools/check_schema_parity.js
 */
const fs = require('fs');
const path = require('path');

const SCHEMA = path.join(__dirname, '..', 'sql', 'schema.sql');
const STORE = path.join(__dirname, '..', 'src', 'drivers', 'mysqlStore.js');

function columnsOfSchemaBlock(block) {
  const cols = [];
  block.split('\n').forEach(function (line) {
    const m = /^\s*`([a-z0-9_]+)`\s+[A-Z]/i.exec(line);
    if (m) cols.push(m[1]);
  });
  return cols;
}

const schemaSql = fs.readFileSync(SCHEMA, 'utf8');
const fromSchema = {};
{
  const re = /CREATE TABLE IF NOT EXISTS `([^`]+)` \(([\s\S]*?)\n\) ENGINE=/g;
  let m;
  while ((m = re.exec(schemaSql)) !== null) {
    fromSchema[m[1]] = columnsOfSchemaBlock(m[2]);
  }
}

/*
 * mysqlStore 里的运行时 DDL 是字符串拼接：
 *   "CREATE TABLE IF NOT EXISTS `x` (" +
 *     "`a` INT NOT NULL DEFAULT 0," +
 *     "`b` INT NOT NULL DEFAULT 0) ENGINE=InnoDB",
 * 注意最后一行里列定义与 ") ENGINE=" 同处一个字符串 —— 早先按 ") ENGINE=" 截断 body
 * 会把最后一列切掉（operation_log_redactions.create_time 就被误报过）。
 * 改成：顺序遍历所有字符串字面量，遇到建表开头就收集，直到遇到含 ENGINE= 的字面量为止。
 */
const storeSrc = fs.readFileSync(STORE, 'utf8');
const fromStore = {};
{
  const litRe = /"((?:[^"\\]|\\.)*)"/g;
  const COL_RE = /`([a-z0-9_]+)`\s+(?:BIGINT|INT|VARCHAR|TEXT|TINYINT|DECIMAL|DATETIME|CHAR|SMALLINT|MEDIUMTEXT|LONGTEXT|JSON|DOUBLE|FLOAT)/gi;
  let current = null;
  let cols = [];
  let lm;
  while ((lm = litRe.exec(storeSrc)) !== null) {
    const seg = lm[1];
    const start = /CREATE TABLE IF NOT EXISTS `([a-z0-9_]+)` \(/.exec(seg);
    if (start) {
      current = start[1];
      cols = [];
    }
    if (current) {
      const all = seg.match(COL_RE);
      if (all) {
        all.forEach(function (s) {
          const n = /`([a-z0-9_]+)`/.exec(s);
          if (n && cols.indexOf(n[1]) === -1) cols.push(n[1]);
        });
      }
      if (/ENGINE\s*=/.test(seg)) {
        if (cols.length) fromStore[current] = cols;
        current = null;
        cols = [];
      }
    }
  }
}

const problems = [];
let compared = 0;
Object.keys(fromStore).forEach(function (table) {
  const schemaCols = fromSchema[table];
  if (!schemaCols) {
    problems.push({ level: '严重', table: table, msg: 'mysqlStore 有运行时建表，但 schema.sql 里没有这张表' });
    return;
  }
  compared += 1;
  const a = new Set(schemaCols);
  const b = new Set(fromStore[table]);
  schemaCols.forEach(function (c) {
    if (!b.has(c)) {
      problems.push({ level: '严重', table: table, msg: 'schema.sql 有列、mysqlStore 运行时建表缺：' + c });
    }
  });
  fromStore[table].forEach(function (c) {
    if (!a.has(c)) {
      problems.push({ level: '严重', table: table, msg: 'mysqlStore 运行时建表有列、schema.sql 缺：' + c });
    }
  });
});

console.log('schema.sql 解析到 ' + Object.keys(fromSchema).length + ' 张表');
console.log('mysqlStore 运行时建表解析到 ' + Object.keys(fromStore).length + ' 张，实际比对 ' + compared + ' 张');
console.log('');
if (problems.length) {
  problems.forEach(function (p) { console.log('  [' + p.level + '] ' + p.table + ' :: ' + p.msg); });
  process.exit(1);
}
console.log('两处 DDL 列定义一致 ✅');
process.exit(0);
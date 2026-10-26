/**
 * 驱动一致性审计（新增/改动映射后必跑）
 *
 *     node tools/audit_roundtrip.js
 *
 * 查两件事，都是「不报错、只丢数据」的类型：
 *   ① 列对齐：schema.sql 里有哪些列、映射 to() 写了哪些列
 *      - 映射写了表里没有的列 → 一写就 SQL 报错（硬故障，通常当场就被发现）
 *      - 表里有列但 to() 从不写 → 这列永远是默认值，静默丢
 *   ② 实体往返：seed 里的业务对象 → to() → from() 还能不能原样读回
 *      - 读不回的字段 = 业务写了、映射没带 → MySQL 下静默丢（JSON 驱动整对象落盘，永远正常）
 *
 * 来历：2026-10-26 一天内连撞两次同一类故障 —— pickup_records 丢门店名/核销时间、
 * platform_ledger 丢冲正链、agents 丢邀请码。共同点是 JSON 驱动全绿、MySQL 静默丢，
 * 断言又只查内存对象，所以测试一直是绿的。这个脚本用静态差集把问题提前摊开。
 *
 * 退出码：0 = 只剩已登记的派生字段；1 = 有未登记差异（要么补映射，要么登记理由）
 */
const fs = require('fs');
const path = require('path');

const store = require('../src/drivers/mysqlStore');
const { buildSeed } = require('../src/seed');

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'sql', 'schema.sql'), 'utf8');

/** 不参与往返比对的顶层键：JSON 驱动的序号/元信息，MySQL 侧另有实现 */
const SKIP_TOP = ['seq', 'meta'];

/**
 * 已确认安全的「实体有、MySQL 不存」字段。
 * 登记条件只有一个：读写两侧都不依赖它 —— 要么是读回时重算的展示值，要么是子表装配。
 * 拿不准就别登记，补映射更省事。
 */
const KNOWN_DERIVED = {
  'goods.skus': '子表 skus 单独存，读回由装配层挂到商品上',
  'orders.items': '子表 order_items 单独存，读回由装配层挂到订单上',
  'goods.farmerBusiness': '商品详情展示用，运营端读时按 farmerId 现算（admin/goods.js）',
  'goods.farmerDisability': '同上',
  'distributors.distLevel': '种子遗留字段，层级由 commissionRecords.distLevel 表达',
  'distributors.totalCommissionFen': '种子遗留字段，累计佣金由 commissionRecords 现算',
  'distributors.withdrawableFen': '种子遗留字段，可结算额由 distribute.js 现算',
  'distributors.createTime': '种子遗留字段，绑定时间用 bindTime',
};

function parseSchemaTables() {
  const out = {};
  const re = /CREATE TABLE (?:IF NOT EXISTS )?`?(\w+)`?\s*\(([\s\S]*?)\n\)\s*ENGINE/gi;
  let m;
  while ((m = re.exec(SCHEMA))) {
    const cols = [];
    m[2].split('\n').forEach(function (line) {
      const s = line.trim();
      if (!s || /^(PRIMARY KEY|UNIQUE KEY|KEY |INDEX |CONSTRAINT|FULLTEXT)/i.test(s)) return;
      const mm = s.match(/^`?(\w+)`?\s+(BIGINT|INT|VARCHAR|TEXT|TINYINT|SMALLINT|DECIMAL|DATETIME|DATE|TIMESTAMP|JSON|CHAR|MEDIUMTEXT|LONGTEXT|DOUBLE|FLOAT|BLOB)/i);
      if (mm) cols.push(mm[1]);
    });
    out[m[1]] = cols;
  }
  return out;
}

const tableCols = parseSchemaTables();
const seed = buildSeed();

const specs = store.SPECS.map(function (s) { return Object.assign({ single: false }, s); })
  .concat([
    Object.assign({ collection: 'user', single: true }, store.SINGLE_SPECS.user),
    Object.assign({ collection: 'farmerSelf', single: true }, store.SINGLE_SPECS.farmerSelf),
  ]);

/** 有些列由数据库默认值兜底，映射故意不写 */
const COL_OK_UNMAPPED = ['id', 'created_at', 'update_time'];

const problems = [];
const derivedHits = {};
let entityCount = 0;

/* ---------------------------------------------------------- ① 列对齐 */
specs.forEach(function (spec) {
  const cols = tableCols[spec.table];
  if (!cols) {
    problems.push('映射表 ' + spec.table + '（' + spec.collection + '）在 schema.sql 里不存在');
    return;
  }
  let toKeys;
  try {
    toKeys = Object.keys(spec.to({}) || {});
  } catch (e) {
    problems.push(spec.table + ' to({}) 抛错：' + e.message);
    return;
  }
  const notInTable = toKeys.filter(function (k) { return cols.indexOf(k) === -1; });
  if (notInTable.length) {
    problems.push(spec.table + ' 映射了表里没有的列：' + notInTable.join(', '));
  }
  const neverWritten = cols.filter(function (c) {
    return toKeys.indexOf(c) === -1 && COL_OK_UNMAPPED.indexOf(c) === -1;
  });
  if (neverWritten.length) {
    problems.push(spec.table + ' 表里有列但 to() 从不写：' + neverWritten.join(', '));
  }
});

/* ---------------------------------------------------------- ② 实体往返 */
Object.keys(seed).forEach(function (coll) {
  if (SKIP_TOP.indexOf(coll) > -1) return;
  const spec = specs.filter(function (s) { return s.collection === coll; })[0];
  const rows = spec && spec.single ? [seed[coll]] : (Array.isArray(seed[coll]) ? seed[coll] : []);
  if (!spec || !rows.length) return;

  rows.forEach(function (entity) {
    if (!entity || typeof entity !== 'object' || Array.isArray(entity)) return;
    entityCount += 1;
    let back;
    try {
      back = spec.from(spec.to(entity));
    } catch (e) {
      problems.push(spec.table + ' 往返抛错：' + e.message);
      return;
    }
    Object.keys(entity).forEach(function (k) {
      if (k in back) return;
      const key = coll + '.' + k;
      if (KNOWN_DERIVED[key]) {
        derivedHits[key] = (derivedHits[key] || 0) + 1;
        return;
      }
      problems.push('实体 ' + key + ' 在 MySQL 链路上读不回来（业务写了、映射没带）');
    });
  });
});

/* ---------------------------------------------------------- 报告 */
const mappedTables = specs.length;
console.log('驱动一致性审计：' + mappedTables + ' 个映射 / ' + Object.keys(tableCols).length +
  ' 张表 / ' + entityCount + ' 个种子实体');

const hitKeys = Object.keys(derivedHits);
if (hitKeys.length) {
  console.log('\n已登记的派生字段（不算问题）：');
  hitKeys.forEach(function (k) { console.log('  - ' + k + '　→ ' + KNOWN_DERIVED[k]); });
}

if (problems.length) {
  console.log('\n⚠ 发现 ' + problems.length + ' 处差异：');
  problems.forEach(function (p) { console.log('  - ' + p); });
  console.log('\n处理方式：能用映射补的就补（schema 补列 + to/from 补字段 + ensureColumns 登记）；' +
    '确认读写都不依赖的，登记到 KNOWN_DERIVED 并写清理由。');
  process.exitCode = 1;
} else {
  console.log('\n一致性审计通过 ✅ 没有会静默丢的字段');
}

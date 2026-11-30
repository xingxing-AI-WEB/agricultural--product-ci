/**
 * 地区文本去重清洗（存量脏数据修复）
 *
 * 背景：库里 region_full / region_text / farmer_region 存着「天津市 天津市 武清区」这类
 * 直辖市省名市名重复的历史数据。写入路径已经统一走 server/src/regionText.js 去重，
 * 这个脚本负责把**已经落库**的旧值修干净。
 *
 * 用法：
 *   node server/tools/clean_region_text.js             # dry-run，只打印会改什么，不写库
 *   node server/tools/clean_region_text.js --apply     # 真正写库
 *
 * 安全性：
 *   - 默认 dry-run，必须显式 --apply 才落库；
 *   - 幂等：重复执行不会产生新的改动（第二次跑 dry-run 会显示 0 处）；
 *   - 只做「去重」这一个动作，不改写地区名称、不动其他字段。
 */

const mysqlStore = require('../src/drivers/mysqlStore');
const regionText = require('../src/regionText');

const APPLY = process.argv.indexOf('--apply') > -1;

/** MySQL 驱动导出的是 query(sql, params)（见 drivers/mysqlStore.js） */
const sql = function (text, params) {
  return mysqlStore.query(text, params);
};

/** [表, 主键列, 地区列] 组合：地区文本实际落库的位置（列名见 drivers/mysqlStore.js 的映射） */
const TARGETS = [
  { table: 'farmers', key: 'farmer_id', column: 'region_full' },
  { table: 'farmers', key: 'farmer_id', column: 'region' },
  { table: 'goods', key: 'goods_id', column: 'farmer_region' },
  { table: 'farmer_profiles', key: 'user_id', column: 'region_text' },
];

function isQuoted(v) {
  return typeof v === 'string' && v.length > 0;
}

async function main() {
  if (!mysqlStore || typeof mysqlStore.query !== 'function') {
    console.error('当前存储驱动不支持直接 SQL，本脚本只针对 MySQL 驱动。');
    console.error('若在 JSON 演示模式下，regionText 已在读取层去重，无需清洗。');
    process.exit(1);
  }

  console.log('地区文本去重清洗 · ' + (APPLY ? '【--apply 写库模式】' : '【dry-run 预览模式，不写库】'));
  console.log('口径与 server/src/regionText.js 一致（直辖市省名市名同名 → 压成一段）\n');

  let totalScanned = 0;
  let totalFixed = 0;

  for (const t of TARGETS) {
    let rows;
    try {
      rows = await sql('SELECT `' + t.key + '` AS id, `' + t.column + '` AS v FROM `' + t.table + '` WHERE `' + t.column + '` IS NOT NULL AND `' + t.column + '` <> \'\'');
    } catch (e) {
      console.error('  ! 读 ' + t.table + '.' + t.column + ' 失败：' + e.message);
      continue;
    }

    const fixes = [];
    rows.forEach(function (r) {
      totalScanned += 1;
      const before = isQuoted(r.v) ? r.v : '';
      const after = regionText.dedupeRegionText(before);
      if (after !== before) fixes.push({ id: r.id, before: before, after: after });
    });

    console.log(t.table + '.' + t.column + '：扫描 ' + rows.length + ' 行，需修复 ' + fixes.length + ' 行');
    fixes.slice(0, 20).forEach(function (f) {
      console.log('    #' + f.id + '  ' + JSON.stringify(f.before) + '  →  ' + JSON.stringify(f.after));
    });
    if (fixes.length > 20) console.log('    …另有 ' + (fixes.length - 20) + ' 行');

    if (APPLY && fixes.length) {
      for (const f of fixes) {
        try {
          await sql('UPDATE `' + t.table + '` SET `' + t.column + '` = ? WHERE `' + t.key + '` = ?', [f.after, f.id]);
        } catch (e) {
          console.error('    ! 写 #' + f.id + ' 失败：' + e.message);
        }
      }
    }
    totalFixed += fixes.length;
  }

  console.log('\n合计：扫描 ' + totalScanned + ' 行，' + (APPLY ? '已修复 ' : '待修复 ') + totalFixed + ' 行');
  if (!APPLY && totalFixed) {
    console.log('确认无误后执行：node server/tools/clean_region_text.js --apply');
  }
  process.exit(0);
}

main().catch(function (e) {
  console.error('清洗失败：' + (e && e.message));
  process.exit(1);
});

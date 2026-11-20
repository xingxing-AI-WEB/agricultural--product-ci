/**
 * 备份导出转义纪律（静态，不连库）。
 *
 * 为什么要有这个套件：
 * 2026-11-20 按上线清单执行 §3.0 时实测发现，「备份成功」不等于「备份能用」。
 * JS 回退导出把值直接 `String()`，导致：
 *   - JSON 列（schema 里 23 个）：数组变空串 `''`、对象变 `'[object Object]'`
 *     → 导入空库报 `Invalid JSON text: The document is empty`
 *   - DATETIME 列：Date 对象变 `Wed Nov 20 2026 ...` → 导入 SQL 语法错
 * 这两个问题在备份当时完全看不出来，只会在真回滚时爆。
 *
 * 所以这里把三类值（JSON / Date / Buffer）的转义形状钉死，
 * 同时用「不等于旧 bug 形状」的反向断言防止回退。
 *
 * 用法：node tools/smoke_backup_export.js
 */

const assert = require('assert');
const { esc } = require('./backup_db');

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

console.log('备份导出转义');

/* ① JSON 列：必须保留完整内容，不能塌成空串 */
assert.strictEqual(esc([]), "'[]'", 'JSON 空数组应导出为字符串 \'[]\' 而不是空串');
ok('JSON 空数组 → \'[]\'');

assert.strictEqual(
  esc([{ name: '身份证正面.jpg', type: 'id_card' }]),
  '\'[{"name":"身份证正面.jpg","type":"id_card"}]\''
);
ok('JSON 数组含对象 → 完整序列化');

assert.strictEqual(esc({ a: 1, b: [1, 2] }), '\'{"a":1,"b":[1,2]}\'');
ok('JSON 对象 → 完整序列化');

/* ② 反向断言：旧 bug 的两种产物永不允许出现 */
assert.notStrictEqual(esc([]), "''", 'JSON 数组绝不能导出为空串');
assert.notStrictEqual(esc({ a: 1 }), "'[object Object]'", 'JSON 对象绝不能导出为 [object Object]');
ok('回归守卫：不再出现 空串 / [object Object]');

/* ③ DATETIME：本地时区格式化，不能用 toISOString（会偏 8 小时） */
assert.strictEqual(esc(new Date(2026, 10, 20, 15, 4, 5)), "'2026-11-20 15:04:05'");
ok('Date → YYYY-MM-DD HH:mm:ss（本地时区）');

/* ④ 二进制：走十六进制，避免编码破坏 */
assert.strictEqual(esc(Buffer.from([0x41, 0x42])), "X'4142'");
ok('Buffer → 十六进制字面量');

/* ⑤ 空值与标量 */
assert.strictEqual(esc(null), 'NULL');
assert.strictEqual(esc(undefined), 'NULL');
ok('null / undefined → NULL');

assert.strictEqual(esc(0), '0');
assert.strictEqual(esc(false), '0');
assert.strictEqual(esc(true), '1');
ok('数值与布尔 → 无引号字面量');

/* ⑥ 非有限数不能写出非法 SQL */
assert.strictEqual(esc(NaN), 'NULL');
assert.strictEqual(esc(Infinity), 'NULL');
ok('NaN / Infinity → NULL');

/* ⑦ 字符串转义 */
assert.strictEqual(esc("O'Reilly"), "'O\\'Reilly'");
assert.strictEqual(esc('a\\b'), "'a\\\\b'");
assert.strictEqual(esc('多行\n文本'), "'多行\\n文本'");
ok('字符串：单引号 / 反斜杠 / 换行 正确转义');

console.log('\nOK：' + passed + ' 项断言通过');

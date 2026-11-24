/**
 * 通用原子抢占（并发防线）
 *
 * 为什么需要：本项目的存储是「请求级快照 + 脏数据写回」——
 * 每个请求把数据载入内存、改完再整体回写。于是代码里常见的
 * 「读状态 → 判断 → 改状态」三步**不是原子的**：两个请求各自载到的
 * 都是旧值，会双双通过判断，后提交的覆盖前者，且不报任何错。
 *
 * 典型后果：
 *   - 两人同时审核同一农户 → 都成功，结果被覆盖，操作日志只留一条
 *   - 重复确认结算单 → 打两次款
 *
 * 解决办法：让**数据库**来仲裁。用带条件的 UPDATE，只有真正改到行的
 * 那个请求算成功，其余直接抛冲突错误。
 *
 * 用法：
 *   await claim({
 *     table: 'settlements',
 *     pk: 'settlement_no',
 *     id: s.settlementNo,
 *     expect: 'status < 3 AND status < ' + target,   // 原始 SQL 条件，注意自行防注入（数值需 Number 化）
 *     set: { status: target },
 *     conflictCode: 40906,
 *     conflictMessage: '该结算单已结算，请刷新',
 *   });
 *
 * JSON 演示库没有真正的 SQL 执行能力，会自动跳过（保持原有行为）。
 */
const { bizError } = require('./http');

async function claim(opts) {
  const store = require('./store');
  if (store.driverName !== 'mysql' || typeof store.query !== 'function') return true;

  const keys = Object.keys(opts.set || {});
  if (!keys.length) throw new Error('claim: set 不能为空');

  // 表名/主键拼接进 SQL，必须白名单校验，防止未来调用点把用户输入带进来形成注入。
  const IDENT = /^[a-z_][a-z0-9_]*$/;
  const badIdent = [opts.table, opts.pk].concat(keys).some(function (n) { return !IDENT.test(String(n || '')); });
  if (badIdent) throw new Error('claim: 非法的表名/字段名');

  const setSql = keys.map(function (k) { return '`' + k + '` = ?'; }).join(', ');
  const sql = 'UPDATE `' + opts.table + '` SET ' + setSql +
    ' WHERE `' + opts.pk + '` = ?' + (opts.expect ? ' AND (' + opts.expect + ')' : '');
  const params = keys.map(function (k) { return opts.set[k]; }).concat([opts.id]);

  const res = await store.query(sql, params);
  const affected = Number((res && (res.affectedRows || res.changedRows)) || 0);
  if (!affected) {
    throw bizError(opts.conflictCode || 40905, opts.conflictMessage || '数据已被其他操作变更，请刷新');
  }
  return true;
}

module.exports = { claim };

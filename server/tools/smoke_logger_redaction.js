#!/usr/bin/env node
/**
 * 运行时日志脱敏自测（S0-3）
 *
 * 为什么单独一个脚本
 * ------------------
 * `smoke_audit_redaction.js` 验证的是「历史审计记录」用追加覆盖层脱敏，
 * 它靠 spawnSync 起子进程跑 cleanup_audit_pii.js —— 在受限环境（管道被禁）
 * 下会 EPERM，属于环境限制而非代码问题。日志脱敏不需要数据库、不需要子进程，
 * 单独成一个纯函数自测，任何环境都能跑，也更容易在 CI 里定位回归。
 *
 * 断言口径：logger 落盘前，手机号 / 身份证 / 银行卡 / 收件人姓名
 * 无论出现在字符串、对象字段、嵌套对象还是 Error.message 里，都不得是明文。
 */

const assert = require('assert');

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

(function run() {
  console.log('运行时日志脱敏专项');
  console.log('========================================================');

  const logger = require('../src/logger');

  /* ① 字符串级：三种证件/号码模式 */
  assert.strictEqual(logger.maskText('联系 19331275663'), '联系 193****5663');
  assert.strictEqual(logger.maskText('身份证 110101199003071234'), '身份证 110********1234');
  assert.strictEqual(logger.maskText('卡号 6222021234567890123'), '卡号 6222****0123');
  ok('字符串脱敏：手机号 / 身份证 / 银行卡均保留首尾位');

  /* ② 长数字不误伤：14 位订单号不应被当成手机号截断 */
  const orderNo = 'XZ20261116000001';
  assert.strictEqual(logger.maskText(orderNo), orderNo, '订单号不应被误脱敏');
  ok('长订单号不被误判为手机号');

  /* ③ 对象级：敏感 key、嵌套对象、字段内嵌号码、Error.message */
  const sanitized = logger.sanitize({
    receiverPhone: '19331275663',
    receiverName: '梁云涛',
    user: { contactPhone: '13800001111', note: '手机 13900002222' },
    error: new Error('回调失败 phone=13700003333'),
  });
  const dumped = JSON.stringify(sanitized);
  [
    '19331275663', '13800001111', '13900002222', '13700003333', '梁云涛',
  ].forEach(function (plain) {
    assert.ok(dumped.indexOf(plain) === -1, '日志不得出现明文：' + plain);
  });
  ok('对象脱敏：敏感 key / 嵌套对象 / 字段内嵌号码 / Error 全部抹掉');

  /* ④ 循环引用不抛错（日志是排障最后一道，不能因脱敏自身失败而丢日志） */
  const cyclic = { a: 1, phone: '19331275663' };
  cyclic.self = cyclic;
  assert.doesNotThrow(function () { logger.sanitize(cyclic); });
  ok('循环引用不抛错（降级为深度上限占位）');

  /* ⑤ 真正走 write() 路径：返回的日志行必须已脱敏 */
  const line = logger.info('支付回调命中', {
    receiverPhone: '19331275663',
    bankCard: '6222021234567890123',
    traceId: 'req-abc',
  });
  assert.ok(line.indexOf('19331275663') === -1, '返回的日志行不得含明文手机号');
  assert.ok(line.indexOf('6222021234567890123') === -1, '返回的日志行不得含明文银行卡');
  assert.ok(line.indexOf('req-abc') > -1, '非敏感字段（traceId）应保留，便于排障');
  ok('落盘日志行：敏感字段脱敏、非敏感字段（traceId）保留');

  console.log('========================================================');
  console.log('全部通过 ✅  共 ' + passed + ' 项断言');
})();

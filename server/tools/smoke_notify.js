/**
 * 站内信幂等自测（不启动服务）
 *
 * 覆盖：
 *   ① notify.push 同用户同 noticeKey 只写一条
 *   ② 不同用户 / 不同 key 不受影响
 *   ③ adminRules.pushAdminMessage 同 noticeKey 只写一条
 *
 * 用法：node tools/smoke_notify.js
 */

const assert = require('assert');
const path = require('path');
const notify = require(path.join(__dirname, '..', 'src', 'notify.js'));
const adminRules = require(path.join(__dirname, '..', 'src', 'adminRules.js'));

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

const d = {
  messages: [],
  adminMessages: [],
  seq: { message: 100, adminMessage: 100 },
};

console.log('站内信幂等自测');
console.log('========================================================');

const first = notify.push(d, 1, 'order', '测试', '正文', { noticeKey: 'same-key' });
const dup = notify.push(d, 1, 'order', '测试', '正文', { noticeKey: 'same-key' });
assert.ok(first);
assert.strictEqual(dup, null, '同用户同 noticeKey 第二次应被拦截');
assert.strictEqual(d.messages.length, 1, '只应写入一条 C 端消息');
ok('C 端消息：同用户同 noticeKey 只写一条');

notify.push(d, 2, 'order', '测试', '正文', { noticeKey: 'same-key' });
assert.strictEqual(d.messages.length, 2, '不同用户可以各收一条同 key 消息');
ok('C 端消息：不同用户互不影响');

notify.push(d, 1, 'order', '测试2', '正文2', { noticeKey: 'other-key' });
assert.strictEqual(d.messages.length, 3, '不同 key 不受影响');
ok('C 端消息：不同 noticeKey 正常写入');

const a1 = adminRules.pushAdminMessage(d, 'fund', '运营测试', '正文', '/x', 'admin-key');
const a2 = adminRules.pushAdminMessage(d, 'fund', '运营测试', '正文', '/x', 'admin-key');
assert.ok(a1);
assert.strictEqual(a2, null, '运营消息同 noticeKey 第二次应被拦截');
assert.strictEqual(d.adminMessages.length, 1, '只应写入一条运营消息');
ok('运营消息：同 noticeKey 只写一条');

adminRules.pushAdminMessage(d, 'fund', '运营测试', '正文', '/x', 'admin-key-2');
assert.strictEqual(d.adminMessages.length, 2, '不同 noticeKey 正常写入');
ok('运营消息：不同 noticeKey 正常写入');

console.log('========================================================');
console.log('站内信幂等自测通过：' + passed + ' 项');

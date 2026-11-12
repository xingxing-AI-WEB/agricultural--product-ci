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

/* ---------- 买家 / 商家消息分离 ---------- */
const buyerMsg = notify.push(d, 3, 'order', '买家消息', '正文');
const sellerMsg = notify.push(d, 3, 'order', '商家消息', '正文', { scope: 'merchant' });
assert.strictEqual(buyerMsg.scope, 'user', '未指定 scope 默认买家消息');
assert.strictEqual(sellerMsg.scope, 'merchant', '商家消息应标记 merchant');
assert.strictEqual(notify.scopeOf({ msgId: 1 }), 'user', '历史无 scope 数据按买家兼容');
assert.strictEqual(notify.scopeOf(sellerMsg), 'merchant');
ok('消息归属：买家 user / 商家 merchant，历史数据默认 user');

/* ---------- 列表/已读接口按 scope 隔离 ---------- */
const accountRoutes = require(path.join(__dirname, '..', 'src', 'routes', 'mp.account.js'));
const listRoute = accountRoutes['GET /api/mp/message/list'];
const readRoute = accountRoutes['POST /api/mp/message/read'];
const routeD = {
  messages: [
    { msgId: 11, userId: 9, type: 'order', scope: 'user', title: '买家', content: '', time: '', read: false },
    { msgId: 12, userId: 9, type: 'order', scope: 'merchant', title: '商家', content: '', time: '', read: false },
    { msgId: 13, userId: 9, type: 'cert', title: '历史', content: '', time: '', read: false },
    { msgId: 14, userId: 8, type: 'order', scope: 'user', title: '别人', content: '', time: '', read: false },
  ],
};
const ctx = { d: routeD, user: { userId: 9 }, q: {}, save: function () {} };
const userList = listRoute.handle(ctx);
assert.strictEqual(userList.list.length, 2, '买家端应看到 user 消息 + 历史无 scope 消息');
assert.strictEqual(userList.unread, 2);
ctx.q = { scope: 'merchant' };
const merchantList = listRoute.handle(ctx);
assert.strictEqual(merchantList.list.length, 1, '商家端只看到 merchant 消息');
assert.strictEqual(merchantList.list[0].msgId, 12);
assert.strictEqual(merchantList.unread, 1);
ok('消息列表：买家/商家按 scope 隔离，历史数据归买家');

ctx.q = { scope: 'merchant' };
readRoute.handle(ctx);
assert.strictEqual(routeD.messages.filter(function (m) { return m.msgId === 12; })[0].read, true,
  '商家全部已读只清商家消息');
assert.strictEqual(routeD.messages.filter(function (m) { return m.msgId === 11; })[0].read, false,
  '商家全部已读不能清掉买家红点');
ok('全部已读：只清当前端，买家/商家红点互不影响');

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

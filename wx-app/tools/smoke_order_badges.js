/**
 * 订单入口角标「看过即消」回归。
 *
 * 2026-11-13 客户反馈：进入待发货/已完成订单后返回，「我的」入口角标还在。
 * 口径：待发货 / 已完成是信息型提示，看过清掉；有新单再按增量出现。
 * 付款 / 收货 / 售后是待办，页面继续显示实时数量（不走本工具）。
 */

const assert = require('assert');

const storage = {};
global.wx = {
  getStorageSync: function (key) { return storage[key]; },
  setStorageSync: function (key, value) { storage[key] = value; },
  removeStorageSync: function (key) { delete storage[key]; },
};

const orderBadges = require('../utils/orderBadges');

// 首次：没看过 → 全部未看
assert.strictEqual(orderBadges.unseen('ship', 2, '20261113000002'), 2);

// 看过 2 条 → 清零
orderBadges.markSeen('ship', 2, '20261113000002');
assert.strictEqual(orderBadges.unseen('ship', 2, '20261113000002'), 0);

// 新订单进来 → 只显示增量
assert.strictEqual(orderBadges.unseen('ship', 3, '20261113000003'), 1);

// 订单推进导致数量下降：基线随之下调，不把旧基线留成「看不见的新订单」
assert.strictEqual(orderBadges.unseen('ship', 1, '20261113000001'), 0);
assert.strictEqual(orderBadges.unseen('ship', 2, '20261113000003'), 1);

// 已完成独立计数，互不串
assert.strictEqual(orderBadges.unseen('done', 1, '20261113000004'), 1);
orderBadges.markSeen('done', 1, '20261113000004');
assert.strictEqual(orderBadges.unseen('done', 1, '20261113000004'), 0);
assert.strictEqual(orderBadges.unseen('ship', 2, '20261113000003'), 1);

// 旧单离开、同数量新单进入：数量不变但最新单号变化，仍显示 1 条提示
orderBadges.markSeen('ship', 2, '20261113000003');
assert.strictEqual(orderBadges.unseen('ship', 2, '20261113000005'), 1);

// 数量下降但最新单号更新：也不能把新订单与旧订单离开相互抵消
orderBadges.markSeen('ship', 3, '20261113000005');
assert.strictEqual(orderBadges.unseen('ship', 2, '20261113000006'), 1);

// 退出登录清空
orderBadges.reset();
assert.strictEqual(orderBadges.unseen('ship', 2, '20261113000005'), 2);
assert.strictEqual(orderBadges.unseen('done', 1, '20261113000004'), 1);

console.log('订单入口角标回归通过');

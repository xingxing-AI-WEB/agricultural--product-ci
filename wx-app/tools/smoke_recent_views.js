/**
 * 最近浏览红点「点进去出来就消失」回归。
 *
 * 2026-11-16 反馈：从「我的」点最近浏览再返回，红点还在。
 * 口径：打开过最近浏览页即视为已读；之后有新浏览（viewedAt 更新）才重新出现。
 */

const assert = require('assert');

const storage = {
  xz_user: { userId: 7 },
};
global.wx = {
  getStorageSync: function (key) { return storage[key]; },
  setStorageSync: function (key, value) { storage[key] = value; },
  removeStorageSync: function (key) { delete storage[key]; },
};

const recentViews = require('../utils/recentViews');

const firstPage = {
  total: 3,
  list: [{ viewedAt: 1000 }, { viewedAt: 2000 }, { viewedAt: 3000 }],
};

// 从未打开过：沿用原口径，显示全部浏览过的店铺数
assert.strictEqual(recentViews.unseenCount(firstPage), 3);

// 打开最近浏览页：记住本页最新 viewedAt
recentViews.markSeenAt(recentViews.maxViewedAt(firstPage.list));
assert.strictEqual(recentViews.getSeenAt(), 3000);
// 返回「我的」：红点消失
assert.strictEqual(recentViews.unseenCount(firstPage), 0);

// 之后又浏览了新店铺：只出现新增的那一条
const nextPage = {
  total: 4,
  list: [{ viewedAt: 4000 }, { viewedAt: 3000 }, { viewedAt: 2000 }, { viewedAt: 1000 }],
};
assert.strictEqual(recentViews.unseenCount(nextPage), 1);

// 已读时间只前进不后退：翻页/旧数据不能把基线改小
recentViews.markSeenAt(1500);
assert.strictEqual(recentViews.getSeenAt(), 3000);

// 同一店铺再次浏览：viewedAt 更新后重新提示
const revisit = { total: 4, list: [{ viewedAt: 5000 }, { viewedAt: 3000 }] };
assert.strictEqual(recentViews.unseenCount(revisit), 1);

// 切换账号：各自维护已读时间，不继承上一个账号的红点状态
storage.xz_user = { userId: 8 };
assert.strictEqual(recentViews.getSeenAt(), 0);
assert.strictEqual(recentViews.unseenCount(firstPage), 3);

console.log('最近浏览红点回归通过');

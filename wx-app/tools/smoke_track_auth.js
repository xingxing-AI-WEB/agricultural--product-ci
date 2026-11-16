/**
 * 埋点上报鉴权回归。
 *
 * 2026-11-16「最近浏览没有看过的店铺」根因：track.js 直接 wx.request，没有带
 * Authorization，服务端所有 track_events 的 user_id 都是 0，按当前用户查不到足迹。
 * 本测试验证：
 *   - 有 token → 请求带 Bearer；
 *   - 没 token → 暂不发送、保留缓冲；
 *   - 登录后下一次上报会把缓冲一起带 token 发出。
 */

const assert = require('assert');

let token = '';
const sent = [];
global.wx = {
  getStorageSync: function (key) { return key === 'xz_token' ? token : ''; },
  request: function (opts) {
    sent.push(opts);
  },
};

const track = require('../utils/track');

// 未登录：不发送，缓冲保留
track.track('store_view', { farmerId: 1 }, 'farmer-story');
assert.strictEqual(sent.length, 0, '未登录时不应发匿名埋点');

// 登录后：下一次上报带 token，并把之前缓冲一起发
token = 'tok-123';
track.track('store_view', { farmerId: 2 }, 'goods-list');
assert.strictEqual(sent.length, 1, '登录后应发出请求');
assert.strictEqual(sent[0].header.Authorization, 'Bearer tok-123', '必须带 Bearer token');
assert.strictEqual(sent[0].data.list.length, 2, '登录前的足迹应一起补发');
assert.deepStrictEqual(sent[0].data.list.map(function (e) { return e.params.farmerId; }), [1, 2]);

console.log('埋点鉴权回归通过');

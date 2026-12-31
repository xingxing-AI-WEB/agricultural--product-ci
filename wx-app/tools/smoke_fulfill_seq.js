#!/usr/bin/env node
/**
 * P2-12 order-confirm 履约请求序号保护回归。
 * 快速第二次请求先返回后，迟到第一次请求不能覆盖新结果。
 */
const assert = require('assert');
const path = require('path');

const apiPath = require.resolve('../api/mp');
const pagePath = require.resolve('../pages/order-confirm/index.js');
let pendingFirst = null;
let call = 0;
require.cache[apiPath] = {
  id: apiPath, filename: apiPath, loaded: true,
  exports: {
    getFulfillOptions: function () {
      call += 1;
      if (call === 1) {
        return new Promise(function (resolve) { pendingFirst = resolve; });
      }
      return Promise.resolve({
        options: [{ type: 2, available: true, feeFen: 100 }],
        recommendType: 2,
        shopName: '第二次请求门店',
      });
    },
  },
};

let pageCfg = null;
global.Page = function (cfg) { pageCfg = cfg; };
global.wx = {};
delete require.cache[pagePath];
require(pagePath);
if (!pageCfg) throw new Error('Page() not loaded');

const p = Object.assign({}, pageCfg);
p.data = JSON.parse(JSON.stringify(pageCfg.data));
p.data.isCommunity = true;
p.data.shopId = 101;
p.data.items = [];
p.data.address = null;
p.data.fulfillType = 0;
p.data.fulfillOptions = [];
p.data.fulfillReady = false;
p.data.fulfillError = '';
p.setData = function (patch, cb) {
  Object.keys(patch).forEach(function (k) { p.data[k] = patch[k]; });
  if (cb) cb();
};
p._fulfillSeq = 0;

(async function () {
  const first = p.loadFulfillOptions();
  const second = p.loadFulfillOptions();
  await second;
  assert.strictEqual(p.data.shopName, '第二次请求门店', '第二次请求应写入');
  assert.strictEqual(p.data.fulfillOptions.length, 1, '第二次应有 1 个选项');
  assert.strictEqual(p.data.fulfillOptions[0].type, 2, '第二次应写入 type=2');

  pendingFirst({
    options: [{ type: 1, available: true, feeFen: 999 }],
    recommendType: 1,
    shopName: '第一次旧请求门店',
  });
  await first;
  assert.strictEqual(p.data.shopName, '第二次请求门店', '迟到第一次请求不能覆盖新结果');
  assert.strictEqual(p.data.fulfillOptions[0].type, 2, '迟到第一次请求不能覆盖选项');
  console.log('PASS P2-12: 履约请求序号保护，迟到旧请求不覆盖新结果');
})().catch(function (e) {
  console.error('FAIL ' + (e && e.message || e));
  process.exit(1);
});

#!/usr/bin/env node
/**
 * P2-13 pay-result 恢复轮询 / 401 处理回归。
 * 不启动服务：mock wx/Page api/track，直接驱动页面 load()。
 */
const assert = require('assert');
const path = require('path');

const apiPath = require.resolve('../api/mp');
const trackPath = require.resolve('../utils/track');
const pagePath = require.resolve('../pages/pay-result/index.js');

let getOrderReceipt = function () { return Promise.reject({ code: 50000, message: '通知未到' }); };
require.cache[apiPath] = {
  id: apiPath, filename: apiPath, loaded: true,
  exports: { getOrderReceipt: function (q) { return getOrderReceipt(q); } },
};
require.cache[trackPath] = {
  id: trackPath, filename: trackPath, loaded: true,
  exports: { track: function () {}, flushOnUnload: function () {} },
};

let pageCfg = null;
global.Page = function (cfg) { pageCfg = cfg; };
global.wx = { showToast: function () {} };
delete require.cache[pagePath];
require(pagePath);
if (!pageCfg) throw new Error('Page() not loaded');

function mount() {
  const p = Object.assign({}, pageCfg);
  p.data = JSON.parse(JSON.stringify(pageCfg.data));
  p.setData = function (patch, cb) {
    Object.keys(patch).forEach(function (k) { p.data[k] = patch[k]; });
    if (cb) cb();
  };
  p.data.orderNo = 'P2-13-ORDER';
  p.data.paying = true;
  p._pollCount = 0;
  p._pollTimer = null;
  return p;
}

(async function () {
  const p = mount();

  // 非 401 的业务失败 → paying 轮询继续，计数 +1，安排定时器
  getOrderReceipt = function () { return Promise.reject({ code: 50000, message: '通知未到' }); };
  await p.load();
  assert.strictEqual(p._pollCount, 1, '通知未到时轮询计数应 +1');
  assert.ok(p._pollTimer, '应安排下一次轮询');
  clearTimeout(p._pollTimer);
  p._pollTimer = null;

  // 40101 → 停止轮询并展示失败态
  getOrderReceipt = function () { return Promise.reject({ code: 40101, message: '登录失效' }); };
  await p.load();
  assert.strictEqual(p.data.failed, true, '40101 应展示失败态');
  assert.strictEqual(p._pollTimer, null, '40101 不应继续轮询');

  // 40400（凭证不存在）→ 同样停止轮询
  getOrderReceipt = function () { return Promise.reject({ code: 40400, message: '凭证不存在' }); };
  await p.load();
  assert.strictEqual(p.data.failed, true, '40400 应展示失败态');
  assert.strictEqual(p._pollTimer, null, '40400 不应继续轮询');

  console.log('PASS P2-13: pay-result 非 401 错误继续轮询；40101/40400 停止轮询并展示失败态');
})().catch(function (e) {
  console.error('FAIL ' + (e && e.message || e));
  process.exit(1);
});

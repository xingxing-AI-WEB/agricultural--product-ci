#!/usr/bin/env node
/**
 * P2-08 小程序请求封装：非 2xx 统一 envelope 解析回归。
 */
const assert = require('assert');
const path = require('path');

let toasts = 0;
let responder = null;

global.wx = {
  getStorageSync: function () { return ''; },
  showToast: function () { toasts += 1; },
  request: function (opts) {
    const res = responder(opts);
    if (res.fail) opts.fail(res.fail);
    else opts.success(res);
  },
};

const config = require(path.join(__dirname, '..', 'config', 'index.js'));
if (config.mock) config.mock.enable = false;
const request = require(path.join(__dirname, '..', 'utils', 'request.js'));

function envelope(status, code, message) {
  return { statusCode: status, data: { code: code, message: message, data: null } };
}

(async function () {
  // 2xx code=0 正常返回
  responder = function () { return envelope(200, 0, 'ok'); };
  let data = await request({ url: '/api/test', method: 'GET', silent: true });
  assert.strictEqual(data, null, '2xx code=0 应直接返回 data');

  // 403 + 统一 envelope：保留业务码与 message
  responder = function () { return { statusCode: 403, data: { code: 40300, message: '媒体访问链接已失效', data: null } }; };
  await assert.rejects(
    request({ url: '/api/test', method: 'GET', silent: true }),
    function (e) { return e && e.code === 40300 && e.message === '媒体访问链接已失效'; }
  );

  // 500 + 统一 envelope：保留业务码与 message
  responder = function () { return { statusCode: 500, data: { code: 50000, message: '服务端异常', data: null } }; };
  await assert.rejects(
    request({ url: '/api/test', method: 'GET', silent: true }),
    function (e) { return e && e.code === 50000 && e.message === '服务端异常'; }
  );

  // 500 非 envelope：按 HTTP 状态拒绝
  responder = function () { return { statusCode: 500, data: '<html>error</html>' }; };
  await assert.rejects(
    request({ url: '/api/test', method: 'GET', silent: true }),
    function (e) { return e && e.code === 500; }
  );

  assert.strictEqual(toasts, 0, 'silent 请求不应弹 toast');
  console.log('PASS P2-08: wx 非 2xx envelope 保留业务码/message；2xx 正常；silent 不弹 toast');
})().catch(function (e) {
  console.error('FAIL ' + (e && e.message || e));
  process.exit(1);
});

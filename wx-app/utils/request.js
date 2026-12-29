/**
 * 请求封装
 * - 统一鉴权头、错误码、loading、重试
 * - Mock 分流：config.mock.enable 为 true 时交由 mock/index.js 处理
 * - 401xx：静默重新登录后重放一次（重登逻辑由 auth.js 通过 setReloginHandler 注册，避免循环依赖）
 */

const config = require('../config/index');

const TOKEN_KEY = 'xz_token';

let reloginHandler = null;

function setReloginHandler(fn) {
  reloginHandler = fn;
}

function getToken() {
  try {
    return wx.getStorageSync(TOKEN_KEY) || '';
  } catch (e) {
    return '';
  }
}

function buildHeader(extra) {
  const header = Object.assign({ 'content-type': 'application/json' }, extra || {});
  const token = getToken();
  if (token) header.Authorization = 'Bearer ' + token;
  return header;
}

function networkMessage(err) {
  const raw = String((err && err.errMsg) || '');
  if (/url not in domain list|合法域名/i.test(raw)) {
    return '接口域名未加入微信合法域名；真机调试请勾选“不校验合法域名”';
  }
  if (config.env === 'dev') {
    return '无法连接开发服务器 ' + config.baseUrl;
  }
  return '网络异常，请稍后重试';
}

/** 真正发出请求：Mock 或 wx.request */
function dispatch(options) {
  const payload = {
    url: options.url,
    method: (options.method || 'GET').toUpperCase(),
    data: options.data || {},
    header: buildHeader(options.header),
  };

  if (config.mock.enable) {
    // 惰性 require，真实环境打包时可被摇掉
    const mock = require('../mock/index');
    return mock.handle(payload, options);
  }

  return new Promise(function (resolve, reject) {
    wx.request({
      url: config.baseUrl + payload.url,
      method: payload.method,
      data: payload.data,
      header: payload.header,
      timeout: config.request.timeout,
      success: function (res) {
        if (res.data && typeof res.data === 'object' && typeof res.data.code === 'number') {
          // 非 2xx 也可能带统一 envelope（403/404/500）；保留业务码与提示
          resolve(res.data);
        } else if (res.statusCode >= 200 && res.statusCode < 300 && res.data && typeof res.data === 'object') {
          resolve(res.data);
        } else {
          reject({ code: res.statusCode || -1, message: '网络异常，请稍后重试' });
        }
      },
      fail: function (err) {
        reject({ code: -1, message: networkMessage(err), errMsg: err && err.errMsg });
      },
    });
  });
}

/**
 * 统一请求入口
 * @param {Object} options { url, method, data, header, loading, loadingText, silent, retry }
 * @returns {Promise<any>} 直接 resolve 业务 data
 */
function request(options) {
  const opt = options || {};
  const showLoading = !!opt.loading;
  const silent = !!opt.silent;

  if (showLoading) {
    wx.showLoading({ title: opt.loadingText || '加载中', mask: true });
  }

  const hide = function () {
    if (showLoading) wx.hideLoading();
  };

  return dispatch(opt)
    .then(function (res) {
      hide();
      if (!res || typeof res !== 'object') {
        throw { code: -1, message: '返回数据异常' };
      }
      if (res.code === 0) {
        return res.data;
      }
      // 登录态失效：静默重登 + 重放一次。
      // **只认 40101**（服务端 mp 路由的失效码）。
      // 40102 是运营端 admin 会话失效码，wx-app 里还被 utils/auth.js 用作
      // 「头像读取失败/过大」的本地业务码 —— 把它当登录失效会触发无意义的重登 + 请求重放，
      // 用户看到的还是「换头像失败」却顺带把登录态刷新了一遍（P3-5 遗留，2026-11-25）。
      // 也不能用 indexOf('401') 前缀匹配：那会把 40100/40103 等业务码一并误判。
      if (res.code === 40101) {
        const isLoginRequest = String(opt.url || '').indexOf('/api/mp/auth/login') === 0;
        if (!isLoginRequest && !opt._retried && reloginHandler) {
          return reloginHandler().then(function () {
            return request(Object.assign({}, opt, { _retried: true }));
          });
        }
      }
      throw { code: res.code, message: res.message || '请求失败' };
    })
    .catch(function (err) {
      hide();
      const e = err || {};
      if (!silent) {
        wx.showToast({ title: e.message || '请求失败', icon: 'none', duration: 2000 });
      }
      throw e;
    });
}

/** GET 快捷方式 */
function get(url, data, options) {
  return request(Object.assign({ url: url, method: 'GET', data: data }, options || {}));
}

/** POST 快捷方式 */
function post(url, data, options) {
  return request(Object.assign({ url: url, method: 'POST', data: data }, options || {}));
}

/**
 * 文件上传（微信 multipart，适合几十 MB 的商品视频）。
 *
 * 不能走 request()：视频 base64 进 JSON 会膨胀 1/3，而且 wx.request 对大体积请求体不友好。
 * server 端对应路由按 multipart 单文件解析，字段名固定为 file，文件名等参数放 query。
 */
function uploadFile(url, filePath, options) {
  const opt = options || {};
  if (config.mock.enable) {
    const mock = require('../mock/index');
    // 与真实分支保持同一契约：只有 code===0 才 resolve(data)，否则按失败抛出
    return mock
      .handle({
        url: url,
        method: 'POST',
        data: { filePath: filePath, name: opt.name || 'goods.mp4' },
        header: {},
      }, opt)
      .then(function (res) {
        if (res && res.code === 0) return res.data;
        const err = {
          code: (res && res.code) || -1,
          message: (res && res.message) || '上传失败，请稍后重试',
        };
        if (!opt.silent) wx.showToast({ title: err.message, icon: 'none', duration: 2000 });
        throw err;
      });
  }
  const token = getToken();
  return new Promise(function (resolve, reject) {
    wx.uploadFile({
      url: config.baseUrl + url,
      filePath: filePath,
      name: 'file',
      header: token ? { Authorization: 'Bearer ' + token } : {},
      timeout: opt.timeout || 10 * 60 * 1000,
      success: function (res) {
        let body = null;
        try {
          body = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
        } catch (e) {
          body = null;
        }
        if (res.statusCode >= 200 && res.statusCode < 300 && body && body.code === 0) {
          resolve(body.data);
          return;
        }
        const err = {
          code: body && body.code ? body.code : res.statusCode || -1,
          message: (body && body.message) || '上传失败，请稍后重试',
        };
        if (!opt.silent) wx.showToast({ title: err.message, icon: 'none', duration: 2000 });
        reject(err);
      },
      fail: function (err) {
        const e = { code: -1, message: networkMessage(err), errMsg: err && err.errMsg };
        if (!opt.silent) wx.showToast({ title: e.message, icon: 'none', duration: 2000 });
        reject(e);
      },
    });
  });
}

module.exports = request;
module.exports.request = request;
module.exports.get = get;
module.exports.post = post;
module.exports.uploadFile = uploadFile;
module.exports.getToken = getToken;
module.exports.setReloginHandler = setReloginHandler;

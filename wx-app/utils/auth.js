/**
 * 微信登录与用户资料
 *
 * 登录链路（会话态）：
 *   wx.login() → code → POST /api/mp/auth/login → 服务端 code2session 换 openid → 签发 JWT
 *   token 存 Storage（xz_token），同时记录登录时间，用于本地判断是否过期
 *
 * 资料链路（头像昵称）：
 *   微信已废弃 wx.getUserProfile（返回灰头像 +「微信用户」），改用「头像昵称填写能力」：
 *   <button open-type="chooseAvatar"> + <input type="nickname">，页面收集后调用 saveProfile()
 *   头像临时文件先压缩再读成 base64 传后端落盘，服务端只存相对路径
 *
 * 登录态失效：request.js 命中 401xx → 回调 relogin() 静默重登并重放一次
 */

const request = require('./request');
const api = require('../api/mp');
const config = require('../config/index');

const TOKEN_KEY = 'xz_token';
const TOKEN_AT_KEY = 'xz_token_at';
const USER_KEY = 'xz_user';
/** 用户主动退出后置位：抑制「启动/进页面」的自动静默登录，直到用户再次点击登录 */
const LOGOUT_KEY = 'xz_logged_out';

/** 服务端 MP token 有效期 7 天，本地提前半天判过期，少一次 401 往返 */
const TOKEN_TTL_MS = 6.5 * 24 * 3600 * 1000;
const AVATAR_EXT_WHITELIST = ['jpg', 'jpeg', 'png', 'webp', 'gif'];
/** 压缩后仍超过该体积就直接提示，避免上传注定失败的图 */
const AVATAR_MAX_BASE64 = 2.6 * 1024 * 1024;

let loginPromise = null;

/** 体验版稳定设备标识：只用于 AppSecret 未就绪时区分不同测试用户。 */
function experienceIdentity() {
  const key = 'xz_experience_device_id';
  let id = readStorage(key, '');
  if (!id) {
    id = 'exp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12);
    writeStorage(key, id);
  }
  return id;
}

/* ---------------- Storage ---------------- */

function readStorage(key, def) {
  try {
    const v = wx.getStorageSync(key);
    return v === '' || v === undefined || v === null ? def : v;
  } catch (e) {
    return def;
  }
}

function writeStorage(key, value) {
  try {
    wx.setStorageSync(key, value);
  } catch (e) {}
}

function getToken() {
  return String(readStorage(TOKEN_KEY, '') || '');
}

function setToken(token) {
  writeStorage(TOKEN_KEY, token || '');
}

function getTokenAt() {
  return Number(readStorage(TOKEN_AT_KEY, 0)) || 0;
}

function setTokenAt(ts) {
  writeStorage(TOKEN_AT_KEY, ts || 0);
}

function getUser() {
  return readStorage(USER_KEY, null);
}

function setUser(user) {
  writeStorage(USER_KEY, user || null);
}

/** 有登录态且本地判断未过期 */
function isLogin() {
  return !!getToken();
}

function isLoggedOut() {
  return readStorage(LOGOUT_KEY, false) === true;
}

function setLoggedOut(flag) {
  writeStorage(LOGOUT_KEY, !!flag);
}

function isTokenFresh() {
  const at = getTokenAt();
  if (!at) return true; // 老数据没有时间戳，交给服务端 401 兜底
  return Date.now() - at < TOKEN_TTL_MS;
}

/* ---------------- 登录 ---------------- */

function bizError(code, message) {
  return { code: code, message: message };
}

function withTimeout(task, timeoutMs, message) {
  return new Promise(function (resolve, reject) {
    let settled = false;
    const timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      reject(bizError(40100, message || '操作超时，请重试'));
    }, timeoutMs);
    Promise.resolve(task).then(function (value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    }, function (err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

/** wx.login 取一次性 code（离线演示档位下降级为本地 code，仅 mock 生效） */
function wxLoginCode() {
  return new Promise(function (resolve, reject) {
    wx.login({
      success: function (res) {
        if (res && res.code) return resolve(res.code);
        reject(bizError(40100, '微信登录失败：未取到 code'));
      },
      fail: function () {
        if (config.mock.enable) return resolve('mock_code_' + Date.now());
        reject(bizError(40100, '微信登录失败，请重试'));
      },
    });
  });
}

function applySession(data) {
  if (!data || !data.token) throw bizError(40100, '登录失败：服务端未返回 token');
  setToken(data.token);
  setTokenAt(Date.now());
  if (data.userInfo) setUser(data.userInfo);
  return data.userInfo || null;
}

/** 主动登录：失败会 reject，由页面决定提示方式 */
function login() {
  setLoggedOut(false);
  return wxLoginCode()
    .then(function (code) {
      const payload = { code: code };
      if (config.experienceLogin) payload.experienceDeviceId = experienceIdentity();
      return api.login(payload);
    })
    .then(applySession);
}

/** 静默登录（启动即调用，并发去重；失败 resolve null，不打断首屏） */
function silentLogin() {
  if (isLoggedOut()) return Promise.resolve(null);
  if (isLogin() && isTokenFresh()) return Promise.resolve(getUser());
  if (loginPromise) return loginPromise;

  loginPromise = login()
    .catch(function () {
      return null;
    })
    .then(function (user) {
      loginPromise = null;
      return user;
    });

  return loginPromise;
}

/**
 * 兼容旧调用名：语义等同「确保已登录」。
 * 微信已不再提供静默获取头像昵称的能力，资料交给「头像昵称填写能力」。
 */
function authorize() {
  return login();
}

/**
 * 需要登录态的操作统一走这里。
 * 用户已主动退出时，这一步属于「他自己触发的操作」，直接重新登录；
 * 登录失败 reject，由调用方提示。
 */
function ensureLogin() {

  if (isLogin() && isTokenFresh()) return Promise.resolve(getUser());
  setLoggedOut(false);
  return silentLogin().then(function (user) {
    if (user || isLogin()) return user;
    throw bizError(40100, '登录失败，请重试');
  });
}

/* ---------------- 资料 ---------------- */

/** 拉取最新资料并落缓存 */
function refreshProfile() {
  if (!isLogin()) return Promise.resolve(getUser());
  return api
    .getUserProfile()
    .then(function (user) {
      setUser(user);
      return user;
    })
    .catch(function () {
      return getUser();
    });
}

/** 是否需要引导用户完善微信资料（头像与自定义昵称都没有 → 仍是种子昵称） */
function profileCompleted(user) {
  const u = user || getUser();
  if (!u) return false;
  if (u.avatar) return true;
  return !!u.nickname && !/^爱心用户\s*\d*$/.test(String(u.nickname));
}

function extOf(filePath) {
  const m = /\.([a-z0-9]+)(?:\?|$)/i.exec(String(filePath || ''));
  const ext = m ? m[1].toLowerCase() : '';
  return AVATAR_EXT_WHITELIST.indexOf(ext) > -1 ? ext : 'jpg';
}

/**
 * 微信头像临时路径 → 真正能 readFile 的本地路径
 *
 * 为什么需要这一步：`open-type="chooseAvatar"` 返回的 `e.detail.avatarUrl`
 * 是**微信头像专用临时文件**，`FileSystemManager.readFile` 在部分安卓机型与
 * 基础库版本下直接 fail —— 表现就是用户点了微信头像、却弹「读取头像失败」。
 *
 * 旧实现在这之前先 `wx.compressImage`，但**失败时回落到原路径**继续读，
 * 于是「压缩失败 → 读原路径 → 必然再失败」，错误提示还怪用户没重试成功。
 *
 * 正确做法：压缩本身就是转换手段（产出的是普通临时文件），失败就换
 * `wx.getImageInfo` 再要一个可读 path；两条路都走不通才报错，
 * 且报错文案要说明是「头像读取受限」而不是让用户瞎重试。
 */
function toReadablePath(filePath) {
  return new Promise(function (resolve, reject) {
    const viaImageInfo = function () {
      if (!wx.getImageInfo) {
        return reject(bizError(40102, '当前微信版本不支持读取头像，请升级微信后重试'));
      }
      wx.getImageInfo({
        src: filePath,
        success: function (res) {
          if (res && res.path) return resolve(res.path);
          reject(bizError(40102, '头像读取受限，请重新选择头像'));
        },
        fail: function () {
          reject(bizError(40102, '头像读取受限，请重新选择头像'));
        },
      });
    };

    if (!wx.compressImage) return viaImageInfo();
    wx.compressImage({
      src: filePath,
      quality: 80,
      success: function (res) {
        resolve((res && res.tempFilePath) || filePath);
      },
      // 关键：不再回落原路径（原路径已知读不到），改走 getImageInfo
      fail: viaImageInfo,
    });
  });
}

function compressImage(filePath) {
  return toReadablePath(filePath);
}

function readFileBase64(filePath) {
  return new Promise(function (resolve, reject) {
    wx.getFileSystemManager().readFile({
      filePath: filePath,
      encoding: 'base64',
      success: function (res) {
        resolve(res && res.data ? res.data : '');
      },
      fail: function () {
        reject(bizError(40102, '读取头像失败，请重试'));
      },
    });
  });
}

/** 微信头像 → 压缩 → base64 → 服务端落盘，返回最新资料 */
function uploadAvatar(filePath) {
  return ensureLogin()
    .then(function () {
      return toReadablePath(filePath);
    })
    .then(function (path) {
      // 扩展名取「原头像」的：压缩/转换后的 path 常是 .jpeg/.jpg 或干脆没有后缀，
      // 而微信头像原始格式可能是 png，按转换后的猜容易与真实内容不符
      const ext = extOf(filePath);
      return readFileBase64(path).then(function (data) {
        if (!data) throw bizError(40102, '读取头像失败，请重试');
        if (data.length > AVATAR_MAX_BASE64) throw bizError(40102, '头像过大，请换一张图片');
        return api.uploadAvatar({ data: data, ext: ext });
      });
    })
    .then(function (user) {
      setUser(user);
      return user;
    });
}

/**
 * 保存微信资料（头像昵称填写能力收集到的内容）
 * @param {{nickname?: string, avatarFilePath?: string}} input
 */
function saveProfile(input) {
  const src = input || {};
  const nickname = String(src.nickname || '').trim().slice(0, 20);
  const avatarFilePath = src.avatarFilePath || '';
  // 头像只是装饰、昵称才是主信息：头像受限（机型/基础库）不该把昵称也一起赔进去
  let avatarFailed = false;

  return withTimeout(ensureLogin(), 15000, '登录超时，请检查网络后重试')
    .then(function () {
      // 昵称先落库：头像读取/上传受机型影响，不能让整次资料保存一直挂住。
      if (nickname) return api.updateProfile({ nickname: nickname });
      return getUser() || refreshProfile();
    })
    .then(function (user) {
      if (user) setUser(user);
      if (!avatarFilePath) return user || refreshProfile();
      return withTimeout(uploadAvatar(avatarFilePath), 15000, '头像处理超时，请重新选择')
        .catch(function () {
          avatarFailed = true;
          return null;
        })
        .then(function (afterAvatar) {
          return afterAvatar || user || refreshProfile();
        });
    })
    .then(function (user) {
      if (user) setUser(user);
      const u = user || getUser();
      // 让页面能给出准确提示，而不是一律「已保存」
      if (avatarFailed && u) u.__avatarFailed = true;
      return u;
    });
}

/* ---------------- 登出 ---------------- */

function logout() {
  loginPromise = null;
  setToken('');
  setTokenAt(0);
  setUser(null);
  setLoggedOut(true);
}

/** 供 request.js 在 401 时静默重登（会话已失效，忽略主动退出标记） */
function relogin() {
  logout();
  setLoggedOut(false);
  return silentLogin();
}

request.setReloginHandler(relogin);

module.exports = {
  getToken: getToken,
  getUser: getUser,
  isLogin: isLogin,
  login: login,
  silentLogin: silentLogin,
  authorize: authorize,
  ensureLogin: ensureLogin,
  refreshProfile: refreshProfile,
  profileCompleted: profileCompleted,
  uploadAvatar: uploadAvatar,
  saveProfile: saveProfile,
  logout: logout,
};

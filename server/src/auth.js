/**
 * 鉴权：JWT（HS256，node:crypto 自签自验，无第三方依赖）
 * - C 端：微信 code2session 换 openid → 签发 token（Authorization: Bearer xxx）
 * - B 端：账号密码 → 签发 token，并做**服务端权限二次校验**
 *
 * MFA（TOTP 动态口令）已于 2026-11-17 整体下线：运营端只需账号密码一步登录。
 * 账号安全改由「密码强度策略 + 连续失败锁定 + 全量操作审计」保证。
 */

const crypto = require('crypto');
const https = require('https');
const store = require('./store');
const passwordLib = require('./password');
const requestMeta = require('./requestMeta');

const rawJwtSecret = String(process.env.XZ_JWT_SECRET || '').trim();
/*
 * 生产环境绝不接受「兜底密钥」：仓库里的常量是公开的，一旦漏配就等于
 * 任何读过源码的人都能签发 scope:'admin' 的 token，后台完全失守。
 * 开发/测试环境保留兜底，方便本地跑冒烟脚本。
 *
 * 阈值取 32 位：低于这个长度的口令类密钥在离线爆破面前基本等于没有。
 */
if (process.env.NODE_ENV === 'production' && rawJwtSecret.length < 32) {
  console.error('[fatal] XZ_JWT_SECRET 缺失或长度不足 32 位，生产环境拒绝启动。');
  console.error('        请在服务器 .env 配置 32 位以上随机串（例：openssl rand -hex 32 的输出）后重启。');
  process.exit(1);
}
const SECRET = rawJwtSecret || 'xz-dev-secret-change-me';
const MP_TTL_MS = 7 * 24 * 3600 * 1000;
const ADMIN_TTL_MS = 12 * 3600 * 1000;

const WX_APPID = process.env.WX_APPID || '';
const WX_SECRET = process.env.WX_SECRET || '';
const isProd = process.env.NODE_ENV === 'production';

/**
 * 是否允许「演示登录」。
 *
 * 没配 appid/secret 时如果还照常发 demo openid，等于任何人都能拿到同一个
 * 用户身份（甚至伪造）——联调时方便，上线就是事故。
 * 所以生产默认关闭：未配置微信时必须显式报错，而不是静默降级。
 * 本地联调：XZ_ALLOW_DEMO_LOGIN=true（或 NODE_ENV 非 production，默认放行）。
 */
const ALLOW_DEMO_LOGIN = process.env.XZ_ALLOW_DEMO_LOGIN === undefined
  ? !isProd
  : (process.env.XZ_ALLOW_DEMO_LOGIN === 'true' || process.env.XZ_ALLOW_DEMO_LOGIN === '1');

/**
 * 是否允许「openid 认领未绑定预置用户」。
 *
 * 2026-11-25（P1-4）三处收紧，缺一不可：
 *
 *   ① **默认关闭，且不随 NODE_ENV 变化**。旧实现是 `undefined → !isProd`，
 *      而 isProd 是**严格等于** 'production'：容器漏写 NODE_ENV、写成 prod/staging、
 *      预发用真实数据，默认全是**开** —— 任何人首次微信登录即可认领库里第一个
 *      「openid 为空」的用户（通常是种子 userId 1）并继承其全部资产。
 *      现在只认显式 'true'/'1'，配置写错的方向变成「关闭」（失败安全）。
 *
 *   ② **生产环境一律禁止**：app.js 的启动自检把它列为 fatal，显式打开也起不来。
 *      默认值只能防「忘了配」，防不了「配错了一行」。
 *
 *   ③ **认领目标必须显式标记**（`user.claimable === true`，见 seed.js USER）。
 *      不再按「库里第一个 openid 为空的用户」盲选：后台录入的、手工插的、
 *      迁移残留的空白 openid 账号都不该被继承。见 claimTarget()。
 */
const ALLOW_OPENID_CLAIM = process.env.XZ_ALLOW_OPENID_CLAIM === 'true' ||
  process.env.XZ_ALLOW_OPENID_CLAIM === '1';

/**
 * 挑一个可被认领的预置用户（P1-4 ③）。
 *
 * 准入条件全部满足才算：
 *   - openid 为空（已被别的微信绑定就不能抢）；
 *   - `claimable === true`（**显式**标记为占位/演示账号，种子自带）；
 *   - 没有已认证的农户档案（背后是真实商户身份）；
 *   - 不是某店的激活代管人（背后是别人的店铺数据域）。
 *
 * 后两条是「标记错了也别酿成事故」的兜底：占位标记是人工写的，会写错。
 * @returns {object|null}
 */
function claimTarget(d) {
  const users = d.users || [];
  for (let i = 0; i < users.length; i++) {
    const u = users[i];
    if (u.openid) continue;
    if (u.claimable !== true) continue;
    const uid = Number(u.userId) || 0;
    if (!uid) continue;
    const certifiedFarmer = (d.farmerProfiles || []).some(function (f) {
      return Number(f.userId || 0) === uid && Number(f.certStatus) === 1;
    });
    if (certifiedFarmer) continue;
    const activeDelegate = (d.merchantMembers || []).some(function (m) {
      return Number(m.mpUserId || 0) === uid && Number(m.status) === 1;
    });
    if (activeDelegate) continue;
    return u;
  }
  return null;
}

/** 登录失败锁定：连续 5 次失败锁定 15 分钟（可用环境变量调整） */
const LOGIN_MAX_FAILS = parseInt(process.env.XZ_LOGIN_MAX_FAILS, 10) || 5;
const LOGIN_LOCK_MS = (parseInt(process.env.XZ_LOGIN_LOCK_MINUTES, 10) || 15) * 60 * 1000;
/** IP 维度限速：只对集中失败做额外拦截，不替代账号锁定；进程内状态用于单实例快速止血 */
const LOGIN_IP_WINDOW_MS = (parseInt(process.env.XZ_LOGIN_IP_WINDOW_MINUTES, 10) || 15) * 60 * 1000;
const LOGIN_IP_MAX_FAILS = parseInt(process.env.XZ_LOGIN_IP_MAX_FAILS, 10) || 30;
const loginIpFails = new Map();
function loginIpKey(req) {
  return req ? requestMeta.clientIp(req) : 'unknown';
}
function checkLoginIpLimit(req) {
  const key = loginIpKey(req);
  const row = loginIpFails.get(key);
  if (!row) return;
  if (row.resetAt <= Date.now()) { loginIpFails.delete(key); return; }
  if (row.count >= LOGIN_IP_MAX_FAILS) {
    const mins = Math.ceil((row.resetAt - Date.now()) / 60000);
    const err = new Error('登录尝试过于频繁，请 ' + mins + ' 分钟后再试');
    err.code = 40105;
    throw err;
  }
}
function recordLoginIpFailure(req) {
  const key = loginIpKey(req);
  const now = Date.now();
  const row = loginIpFails.get(key);
  if (!row || row.resetAt <= now) loginIpFails.set(key, { count: 1, resetAt: now + LOGIN_IP_WINDOW_MS });
  else row.count += 1;
}
function clearLoginIpFailure(req) {
  loginIpFails.delete(loginIpKey(req));
}
function b64url(input) {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(str) {
  const pad = str.length % 4 ? '='.repeat(4 - (str.length % 4)) : '';
  return Buffer.from(str.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64').toString('utf8');
}

function signToken(payload, ttlMs) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(
    JSON.stringify(Object.assign({}, payload, { iat: Date.now(), exp: Date.now() + ttlMs }))
  );
  const sig = crypto.createHmac('sha256', SECRET).update(header + '.' + body).digest('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return header + '.' + body + '.' + sig;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const expected = crypto.createHmac('sha256', SECRET).update(parts[0] + '.' + parts[1]).digest('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (expected.length !== parts[2].length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(parts[2]))) return null;
  let payload;
  try {
    payload = JSON.parse(fromB64url(parts[1]));
  } catch (e) {
    return null;
  }
  if (!payload.exp || payload.exp < Date.now()) return null;
  return payload;
}

function tokenFromHeaders(headers) {
  const raw = headers.authorization || headers.Authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(String(raw));
  return m ? m[1] : '';
}

/* ---------------- C 端 ---------------- */

/**
 * 微信 code2session
 * - 配置了 WX_APPID + WX_SECRET：走真实微信接口换 openid/session_key
 * - 未配置：降级为演示模式。openid 必须**稳定**（不能由一次性 code 推导），
 *   否则开发者工具每次 wx.login 换一个 openid，登录态和用户身份就跟着漂
 */
function code2session(code, experienceDeviceId) {
  /*
   * 测试强制演示模式（XZ_FORCE_MP_DEMO_LOGIN=1）：
   * 开发机常在 .env 里配了真实 WX_SECRET，smoke 测试用假 code 走真实 code2session
   * 会被微信以 40029「登录凭证已失效」拒掉，导致整条自测在登录那步就断掉。
   * 置这个开关则无条件走下面的稳定 demo openid 分支，让自测在任何机器上都能跑通。
   * 它是**显式 opt-in**，不设就完全不影响生产行为。
   */
  const forceDemo = !!process.env.XZ_FORCE_MP_DEMO_LOGIN &&
    process.env.XZ_FORCE_MP_DEMO_LOGIN !== '0' &&
    process.env.XZ_FORCE_MP_DEMO_LOGIN !== 'false';
  if (forceDemo || !WX_APPID || !WX_SECRET) {
    // 生产环境必须配真签名，否则身份不可信（任何人都能换到同一个 openid）
    if (!ALLOW_DEMO_LOGIN) {
      const err = new Error('微信登录未配置（缺少 WX_APPID / WX_SECRET），请联系管理员');
      err.code = 40103;
      throw err;
    }
    // 多用户测试后门：code 以 multi: 开头 → openid = 'demo_multi:<code>'（同 code 恒同 openid，
    // smoke 用它验证多用户数据隔离；真实微信 code 不含冒号，不会命中此分支）
    const openid = code && String(code).indexOf('multi:') === 0
      ? 'demo_' + code
      : (process.env.XZ_DEMO_OPENID || 'demo_openid_devtools');
    return Promise.resolve({ openid: openid, demo: true });
  }
  const url =
    'https://api.weixin.qq.com/sns/jscode2session?appid=' + WX_APPID +
    '&secret=' + WX_SECRET + '&js_code=' + encodeURIComponent(code) + '&grant_type=authorization_code';
  return new Promise(function (resolve, reject) {
    const req = https.get(url, function (res) {
        let raw = '';
        res.on('data', function (c) { raw += c; });
        res.on('end', function () {
          try {
            const data = JSON.parse(raw);
            if (!data.openid) {
              const err = new Error(data.errmsg || '微信登录失败');
              // errcode 交给上层翻译成用户能看懂的文案（40029 凭证失效 / 40125 配置错误）
              err.wxErrCode = Number(data.errcode) || 0;
              return reject(err);
            }
            resolve({ openid: data.openid, sessionKey: data.session_key });
          } catch (e) {
            reject(new Error('微信登录响应解析失败'));
          }
        });
      });
    // 出站调用必须有超时：微信接口挂起时若不主动断开，会长期占用登录请求、
    // 快照与 DB 连接，并发堆积可拖垮整个登录链路。
    req.setTimeout(5000, function () {
      req.destroy(new Error('微信登录接口超时'));
    });
    req.on('error', reject);
  }).catch(function (err) {
    if (process.env.XZ_EXPERIENCE_LOGIN !== 'true' || !experienceDeviceId) throw err;
    const digest = crypto.createHash('sha256').update(String(experienceDeviceId)).digest('hex').slice(0, 28);
    console.warn('[experience-login] 微信凭据未就绪，使用体验身份 ' + digest.slice(0, 8));
    return { openid: 'experience_' + digest, demo: true, experienceFallback: true };
  });
}

function mpLogin(code, experienceDeviceId) {
  const d = store.load();
  return code2session(code, experienceDeviceId).then(function (session) {
    // 多用户改造（A3，2026-10-28）：openid ↔ 用户一一对应
    let user = (d.users || []).filter(function (u) { return u.openid === session.openid; })[0];
    if (!user && ALLOW_OPENID_CLAIM && !session.experienceFallback &&
        String(session.openid).indexOf('demo_multi:') !== 0) {
      // 认领：把「预置用户 = userId 1」的现状续上（演示数据、e2e 断言都挂在这个 id 上）。
      // 目标由 claimTarget() 挑：只认显式标记的占位账号，且排除已认证农户/在任代管人。
      // multi: 前缀（多用户测试后门）跳过认领，保证测试与预置数据互不污染；
      // 体验登录（experienceFallback）身份不可信，同样禁止认领，防止冒领资产。
      user = claimTarget(d);
      if (user) {
        // 认领是「把已有资产交给一个新微信」的动作，必须留痕：出事时这是唯一的追溯线索
        require('./logger').info('openid 认领预置用户', {
          userId: Number(user.userId),
          openidTail: String(session.openid || '').slice(-6),
          nickname: String(user.nickname || ''),
        });
      }
    }
    if (!user) {
      const maxId = (d.users || []).reduce(function (m, u) { return Math.max(m, Number(u.userId) || 0); }, 0);
      user = {
        userId: maxId + 1,
        openid: session.openid,
        nickname: '爱心用户 ' + String(1000 + maxId + 1).slice(-4),
        avatar: '',
        roleTag: '助残同行者',
        couponCount: 0,
        isLogin: true,
        loveOrderCountBase: 0,
        lovePointBase: 0,
        inviteCode: '',
        inviterUserId: 0,
        inviterBindTime: 0,
      };
      d.users.push(user);
    }
    user.openid = session.openid;
    user.isLogin = true;
    store.save();
    return {
      token: signToken({ scope: 'mp', userId: user.userId, openid: session.openid }, MP_TTL_MS),
      userInfo: require('./rules').profilePayload(d, user),
      demo: !!session.demo,
    };
  });
}

function currentUser(headers) {
  const payload = verifyToken(tokenFromHeaders(headers));
  if (!payload || payload.scope !== 'mp') return null;
  const d = store.load();
  return (d.users || []).filter(function (u) { return Number(u.userId) === Number(payload.userId); })[0] || null;
}

/* ---------------- B 端 ---------------- */

async function adminLogin(account, password, req) {
  checkLoginIpLimit(req);
  const d = store.load();
  const admin = d.adminUsers.filter(function (a) { return a.account === account; })[0];
  if (!admin) {
    recordLoginIpFailure(req);
    const err = new Error('账号或密码错误');
    err.code = 40001;
    throw err;
  }
  // 锁定检查：连续失败达阈值后锁定一段时间，避免暴力破解
  // P1-11（2026-11-04）：改用 40105 专用码。40004 同时被「商品不存在」占用，
  // 监控按 code 告警会把「登录被锁」误判成商品异常，排障成本翻倍
  if (admin.lockedUntil && admin.lockedUntil > Date.now()) {
    const mins = Math.ceil((admin.lockedUntil - Date.now()) / 60000);
    const err = new Error('账号已锁定，请 ' + mins + ' 分钟后再试');
    err.code = 40105;
    throw err;
  }
  // 未激活：审核通过自动开通的商家账号没有密码，必须拿激活码先设密码。
  // 刻意不挂 defer（不计失败次数）：商家第一次登录很可能习惯性输 123456，
  // 把「没激活」算成「密码错」会把新账号直接锁死，运营还得帮忙解锁。
  if (!admin.password) {
    const err = new Error('账号未激活，请用运营发放的激活码设置密码');
    err.code = 40106;
    throw err;
  }
  if (!(await passwordLib.verifyAsync(password, admin.password))) {
    // 失败计数直写数据库：失败请求不会走快照提交，必须单独落库
    const err = new Error('账号或密码错误');
    err.code = 40001;
    throw Object.assign(err, { defer: function () {
      recordLoginIpFailure(req);
      return store.recordLoginFailure(account, LOGIN_MAX_FAILS, LOGIN_LOCK_MS);
    } });
  }
  if (admin.status !== 1) {
    // P1-11（2026-11-04）：改用 40104 专用码。40002 同时是「参数错误」通用码，
    // 同码不同义会让日志告警互相污染（见测试用例文档错误码速查表）
    const err = new Error('账号已停用，请联系超级管理员');
    err.code = 40104;
    throw err;
  }
  // 登录成功：清零失败计数；历史明文密码自动升级为 scrypt 哈希
  // （走快照变更，随本次请求提交；失败请求不提交，所以失败计数单独直写库）
  admin.failCount = 0;
  admin.lockedUntil = 0;
  if (passwordLib.needsUpgrade(admin.password)) {
    admin.password = await passwordLib.hashAsync(password);
    admin.passwordUpdatedAt = require('./util').formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  }
  // MFA 已下线：密码校验通过即签发正式 token（2026-11-17）
  clearLoginIpFailure(req);
  return adminTokenPayload(admin);
}

/** 登录成功响应体（与 admin/src/api/types.ts LoginResult 对齐） */
function adminTokenPayload(admin) {
  const d = store.load();
  const rules = require('./adminRules');
  const merchantScope = require('./merchantScope');
  admin.lastLoginTime = require('./util').formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  store.save();
  // 商家上下文随登录一起下发：前端要据此切换菜单、隐藏「农户管理 / 结算 / 系统」这些平台功能。
  // 前端隐藏只是体验，真正的数据边界在路由层按同一份 merchantScope 判断。
  const m = merchantScope.merchantOf(d, admin);
  const permissions = rules.permissionsOf(d, admin);
  /**
   * 商家登录成功但一个商家权限码都没有：前端路由守卫会对每个商家页判 403，
   * 用户看到的是「激活成功 → 一登录就 403」。这类数据缺失必须留痕，
   * 否则只会在用户截图里出现，服务端日志一片安静。
   */
  if (m.isMerchant && permissions.indexOf('*') === -1 &&
      permissions.indexOf('merchant:merchant:view') === -1) {
    console.error('[auth] 商家账号 ' + admin.account + ' 缺少 merchant:merchant:view → 登录后全部商家页 403；'
      + '请检查 roles / role_permissions 中 AU 角色是否存在、是否启用');
  }
  return {
    token: signToken({
      scope: 'admin', adminId: admin.adminId, roleKey: admin.roleKey,
      ver: Number(admin.tokenVersion || 0),
    }, ADMIN_TTL_MS),
    userInfo: {
      id: admin.adminId,
      account: admin.account,
      name: admin.name,
      orgName: admin.orgName || '乡村振兴项目组',
      isMerchant: !!m.isMerchant,
      merchant: merchantScope.briefOf(m),
    },
    roleCodes: admin.roleCodes || [],
    permissions: permissions,
  };
}

function currentAdmin(headers) {
  const payload = verifyToken(tokenFromHeaders(headers));
  if (!payload || payload.scope !== 'admin') return null;
  const d = store.load();
  const admin = d.adminUsers.filter(function (a) { return a.adminId === payload.adminId; })[0];
  if (!admin || admin.status !== 1) return null;
  // 旧 token 没有 ver 字段时按 0 兼容；退出/改密递增 tokenVersion 后旧 token 失效
  if (Number(payload.ver || 0) !== Number(admin.tokenVersion || 0)) return null;
  return admin;
}

function hasPermission(admin, perm) {
  return require('./adminRules').hasPermission(store.load(), admin, perm);
}

module.exports = {
  signToken,
  verifyToken,
  tokenFromHeaders,
  mpLogin,
  currentUser,
  adminLogin,
  currentAdmin,
  hasPermission,
  wxConfigured: !!(WX_APPID && WX_SECRET),
  /** 供启动自检用：演示登录是否开启 */
  demoLoginEnabled: ALLOW_DEMO_LOGIN,
  /** 供启动自检用：openid 认领是否开启（生产必须为 false，见 app.js 自检） */
  openidClaimEnabled: ALLOW_OPENID_CLAIM,
};

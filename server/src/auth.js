/**
 * 鉴权：JWT（HS256，node:crypto 自签自验，无第三方依赖）
 * - C 端：微信 code2session 换 openid → 签发 token（Authorization: Bearer xxx）
 * - B 端：账号密码 + 可选 MFA → 签发 token，并做**服务端权限二次校验**
 */

const crypto = require('crypto');
const https = require('https');
const store = require('./store');
const passwordLib = require('./password');
const totp = require('./totp');

const SECRET = process.env.XZ_JWT_SECRET || 'xz-dev-secret-change-me';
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

/** 登录失败锁定：连续 5 次失败锁定 15 分钟（可用环境变量调整） */
const LOGIN_MAX_FAILS = parseInt(process.env.XZ_LOGIN_MAX_FAILS, 10) || 5;
const LOGIN_LOCK_MS = (parseInt(process.env.XZ_LOGIN_LOCK_MINUTES, 10) || 15) * 60 * 1000;
/**
 * 演示动态码。
 *
 * 安全红线（2026-11-16 线上实测）：生产环境出现过登录页直接提示「演示动态码 123456」，
 * 且该码与超管初始密码相同、无时效限制。这里做服务端强制收口：
 *   - 默认关闭：没有显式配置 XZ_MFA_DEMO_CODE 时一律只认真实 TOTP；
 *   - NODE_ENV=production 时**忽略**任何 XZ_MFA_DEMO_CODE 配置；
 *   - 本地联调 / 自动化测试需要演示码时，显式设置 XZ_MFA_DEMO_CODE=123456。
 */
const MFA_DEMO_ENV = process.env.XZ_MFA_DEMO_CODE;
const MFA_DEMO_CODE = isProd ? '' : (MFA_DEMO_ENV !== undefined ? MFA_DEMO_ENV : '');
if (isProd && MFA_DEMO_ENV) {
  throw new Error('生产环境禁止配置 XZ_MFA_DEMO_CODE，请删除该变量后重新启动');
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
  if (!WX_APPID || !WX_SECRET) {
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
    https
      .get(url, function (res) {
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
      })
      .on('error', reject);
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
    if (!user && String(session.openid).indexOf('demo_multi:') !== 0) {
      // 认领：库里有未绑定 openid 的预置用户（种子 / 后台录入），首个登录者继承它，
      // 保住「预置用户 = userId 1」的现状（演示数据、e2e 断言都挂在 userId 1 上）。
      // multi: 前缀（多用户测试后门）跳过认领，保证测试与预置数据互不污染
      user = (d.users || []).filter(function (u) { return !u.openid; })[0];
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

async function adminLogin(account, password) {
  const d = store.load();
  const admin = d.adminUsers.filter(function (a) { return a.account === account; })[0];
  if (!admin) {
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
  // 需要 MFA：先发一张短时 mfaToken，前端拿它换正式 token
  if (admin.mfaEnabled) {
    return {
      mfaRequired: true,
      mfaToken: signToken({ scope: 'mfa', adminId: admin.adminId }, 5 * 60 * 1000),
      demoCodeEnabled: !!MFA_DEMO_CODE,
    };
  }
  return adminTokenPayload(admin);
}

function adminMfa(mfaToken, code) {
  const d = store.load();
  const payload = verifyToken(mfaToken);
  const admin = payload && payload.scope === 'mfa'
    ? d.adminUsers.filter(function (a) { return a.adminId === payload.adminId; })[0]
    : null;
  if (!admin || admin.status !== 1) {
    const err = new Error('MFA 会话已失效，请重新登录');
    err.code = 40100;
    throw err;
  }
  // 动态码连续错误锁定：与密码登录共用 failCount/lockedUntil，失败请求也不会放过
  if (admin.lockedUntil && admin.lockedUntil > Date.now()) {
    const mins = Math.ceil((admin.lockedUntil - Date.now()) / 60000);
    const err = new Error('账号已锁定，请 ' + mins + ' 分钟后再试');
    err.code = 40105;
    throw err;
  }
  // 真实 TOTP（RFC 6238）优先；未设置演示码时只认 TOTP（生产默认关闭）
  const ok = (admin.mfaSecret && totp.verify(admin.mfaSecret, code)) ||
    (MFA_DEMO_CODE && String(code) === MFA_DEMO_CODE);
  if (!ok) {
    // 统一提示，不区分「码不存在」和「码过期」
    const err = new Error('动态码错误或已过期，请检查验证器后重试');
    err.code = 40003;
    // 路由层据此写失败审计 + 累加锁定计数
    err.admin = admin;
    throw err;
  }
  admin.failCount = 0;
  admin.lockedUntil = 0;
  return adminTokenPayload(admin);
}

/** MFA 失败计数（直写库；失败请求不走请求快照提交） */
function recordMfaFailure(admin) {
  if (!admin || !admin.account) return Promise.resolve(null);
  return store.recordLoginFailure(admin.account, LOGIN_MAX_FAILS, LOGIN_LOCK_MS);
}

/** 取/生成 TOTP 密钥（用于绑定验证器），返回可扫描的 otpauth 链接 */
async function mfaBinding(admin) {
  const secret = await store.getOrCreateMfaSecret(admin.adminId, function () { return totp.generateSecret(); });
  return {
    secret: secret,
    otpauthUri: totp.otpauthUri(secret, admin.account, '乡善集运营平台'),
    bound: !!secret,
    demoCodeEnabled: !!MFA_DEMO_CODE,
    issuer: '乡善集运营平台',
  };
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
    token: signToken({ scope: 'admin', adminId: admin.adminId, roleKey: admin.roleKey }, ADMIN_TTL_MS),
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
  adminMfa,
  recordMfaFailure,
  mfaBinding,
  currentAdmin,
  hasPermission,
  wxConfigured: !!(WX_APPID && WX_SECRET),
  /** 供启动自检用：演示登录 / 演示 MFA 码是否开启 */
  demoLoginEnabled: ALLOW_DEMO_LOGIN,
  demoCodeEnabled: !!MFA_DEMO_CODE,
};

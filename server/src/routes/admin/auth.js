/** 认证与权限（/admin/auth/*） */

const auth = require('../../auth');
const adminRules = require('../../adminRules');
const merchantAccount = require('../../merchantAccount');
const passwordLib = require('../../password');
const store = require('../../store');
const requestMeta = require('../../requestMeta');
const { bizError } = require('../../http');

/** 登录失败请求不会提交请求快照，审计必须走独立作用域落库。 */
async function recordLoginFailureAudit(account, error, ctx) {
  try {
    await store.runInScope(function (d) {
      const target = (d.adminUsers || []).filter(function (a) {
        return String(a.account) === String(account);
      })[0] || null;
      const log = adminRules.writeOperationLog(
        d,
        target || { adminId: 0, name: account },
        '登录',
        '登录失败',
        account,
        account,
        {},
        { result: 'failed', code: Number(error && error.code) || 0 }
      );
      if (ctx && ctx.req) {
        log.ip = requestMeta.clientIp(ctx.req);
        log.location = requestMeta.locationOf(ctx.req, log.ip);
      }
    });
  } catch (logError) {
    console.error('[auth] 登录失败审计写入失败：' + (logError && logError.message));
  }
}

module.exports = {
  'POST /api/admin/auth/login': {
    handle: async function (ctx) {
      const account = String(ctx.q.account || '').trim();
      const password = String(ctx.q.password || '');
      if (!account || !password) throw bizError(40001, '请输入账号与密码');
      let result;
      try {
        result = await auth.adminLogin(account, password, ctx.req);
      } catch (e) {
        await recordLoginFailureAudit(account, e, ctx);
        if (e && typeof e.defer === 'function') {
          await e.defer();
        }
        throw e;
      }
      adminRules.writeOperationLog(ctx.d, ctx.admin || { adminId: 0, name: account }, '登录', '登录成功', account, account, {}, { result: 'success' });
      ctx.save();
      return result;
    },
  },

  /**
   * 账号激活（首设密码）
   *
   * 店铺/农户审核通过时，系统只开通账号并生成一次性激活码，**不落密码**；
   * 商家拿码自己设密码，口令全程不经过运营的手。
   * 与登录同为公开接口：没有密码就没有会话，不存在越权面。
   */
  'POST /api/admin/auth/activate': {
    handle: async function (ctx) {
      const account = String(ctx.q.account || '').trim();
      const code = String(ctx.q.code || '').trim();
      const password = String(ctx.q.password || '');
      if (!account || !code) throw bizError(40001, '请填写登录账号与激活码');
      const policy = passwordLib.checkPolicy(password);
      if (!policy.ok) throw bizError(40015, policy.message);
      const row = merchantAccount.activate(ctx.d, account, code, await passwordLib.hashAsync(password));
      adminRules.writeOperationLog(ctx.d, row, '登录', '商家账号激活设密', account, row.name, {}, { result: 'success' });
      ctx.save();
      return { account: row.account, name: row.name, merchantBound: !!(row.shopId || row.farmerId) };
    },
  },

  'POST /api/admin/auth/logout': {
    auth: 'admin',
    handle: function (ctx) {
      // 递增会话版本：让该账号已签发的旧 admin token 立即失效
      ctx.admin.tokenVersion = Number(ctx.admin.tokenVersion || 0) + 1;
      adminRules.writeOperationLog(ctx.d, ctx.admin, '登录', '退出登录', ctx.admin.account, ctx.admin.name, {}, {});
      ctx.save();
      return true;
    },
  },

  'GET /api/admin/auth/profile': {
    auth: 'admin',
    handle: function (ctx) {
      // 刷新页面后前端只靠这个接口恢复身份，商家上下文必须与登录响应保持一致
      const m = require('../../merchantScope').merchantOf(ctx.d, ctx.admin);
      return {
        userInfo: {
          id: ctx.admin.adminId,
          account: ctx.admin.account,
          name: ctx.admin.name,
          orgName: ctx.admin.orgName || '乡村振兴项目组',
          isMerchant: !!m.isMerchant,
          merchant: require('../../merchantScope').briefOf(m),
        },
        roleCodes: ctx.admin.roleCodes || [],
        permissions: adminRules.permissionsOf(ctx.d, ctx.admin),
      };
    },
  },
};

/** 认证与权限（/admin/auth/*） */

const auth = require('../../auth');
const adminRules = require('../../adminRules');
const merchantAccount = require('../../merchantAccount');
const passwordLib = require('../../password');
const store = require('../../store');
const { bizError } = require('../../http');

module.exports = {
  'POST /api/admin/auth/login': {
    handle: async function (ctx) {
      const account = String(ctx.q.account || '').trim();
      const password = String(ctx.q.password || '');
      if (!account || !password) throw bizError(40001, '请输入账号与密码');
      let result;
      try {
        result = await auth.adminLogin(account, password);
      } catch (e) {
        // 登录失败计数必须落库（失败请求不走快照提交）
        if (e && typeof e.defer === 'function') {
          return e.defer().then(function () { throw e; });
        }
        throw e;
      }
      if (result.mfaRequired) return result;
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

  /** 动态口令绑定信息（TOTP 密钥 + 可扫描链接） */
  'GET /api/admin/auth/mfa-binding': {
    auth: 'admin',
    handle: function (ctx) {
      return auth.mfaBinding(ctx.admin);
    },
  },

  'POST /api/admin/auth/mfa': {
    handle: async function (ctx) {
      const mfaToken = String(ctx.q.mfaToken || '');
      const code = String(ctx.q.code || '');
      if (!mfaToken) throw bizError(40100, 'MFA 会话已失效，请重新登录');
      let result;
      try {
        result = auth.adminMfa(mfaToken, code);
      } catch (e) {
        /*
         * 动态码错误：失败请求不会走正常快照提交，但审计与锁定必须落库。
         * 用独立作用域写失败日志，再直写 failCount/lockedUntil（与密码登录同一套计数）。
         */
        if (e && e.code === 40003 && e.admin) {
          const admin = e.admin;
          try {
            await store.runInScope(function (d) {
              adminRules.writeOperationLog(d, admin, '登录', 'MFA 校验失败',
                admin.account, admin.name, {}, { result: 'failed' });
            });
          } catch (logError) {
            console.error('[auth] MFA 失败日志写入失败：' + (logError && logError.message));
          }
          try {
            const row = await auth.recordMfaFailure(admin);
            if (row && Number(row.locked_until) > Date.now()) {
              const mins = Math.ceil((Number(row.locked_until) - Date.now()) / 60000);
              e.message = '动态码错误次数过多，账号已锁定，请 ' + mins + ' 分钟后再试';
              e.code = 40105;
            }
          } catch (countError) {
            console.error('[auth] MFA 失败计数写入失败：' + (countError && countError.message));
          }
        }
        throw e;
      }
      const admin = ctx.d.adminUsers.filter(function (a) { return a.adminId === result.userInfo.id; })[0];
      adminRules.writeOperationLog(ctx.d, admin, '登录', 'MFA 校验通过', admin.account, admin.name, {}, { result: 'success' });
      ctx.save();
      return result;
    },
  },

  'POST /api/admin/auth/logout': {
    auth: 'admin',
    handle: function (ctx) {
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

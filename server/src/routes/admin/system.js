/** 角色 / 账号 / 审计（/admin/system/*、/admin/audit/*） */

const adminRules = require('../../adminRules');
const util = require('../../util');
const rules = require('../../rules');
const passwordLib = require('../../password');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

module.exports = {
  'GET /api/admin/system/permission/tree': {
    auth: 'admin',
    handle: function () {
      return adminRules.PERMISSION_TREE;
    },
  },

  'GET /api/admin/system/role/list': {
    auth: 'admin',
    handle: function (ctx) {
      const list = ctx.d.roles.slice();
      return { list: list, total: list.length, pageNum: 1, pageSize: list.length };
    },
  },

  'POST /api/admin/system/role/save': {
    auth: 'admin',
    perm: 'system:role:save',
    handle: function (ctx) {
      const p = ctx.q;
      const id = num(p.id, 0);
      const permissions = Array.isArray(p.permissions) ? p.permissions : [];
      if (id) {
        const r = ctx.d.roles.filter(function (x) { return x.id === id; })[0];
        if (!r) throw bizError(40013, '角色不存在');
        if (r.builtin) throw bizError(40301, '内置角色不可修改');
        const before = { roleName: r.roleName, permissions: r.permissions };
        r.roleName = str(p.roleName, r.roleName);
        r.remark = str(p.remark, r.remark);
        r.status = num(p.status, r.status);
        r.permissions = permissions;
        adminRules.writeOperationLog(ctx.d, ctx.admin, '系统管理', '编辑角色', String(id), r.roleName, before,
          { roleName: r.roleName, permissions: r.permissions });
        ctx.save();
        return r;
      }
      ctx.d.seq.role += 1;
      const row = {
        id: ctx.d.seq.role,
        roleCode: str(p.roleCode, 'ROLE_' + ctx.d.seq.role).toUpperCase(),
        roleName: str(p.roleName, '未命名角色'),
        builtin: false,
        status: 1,
        remark: str(p.remark),
        permissions: permissions,
      };
      ctx.d.roles.push(row);
      adminRules.writeOperationLog(ctx.d, ctx.admin, '系统管理', '新增角色', String(row.id), row.roleName, {}, { roleCode: row.roleCode });
      ctx.save();
      return row;
    },
  },

  'POST /api/admin/system/role/assign': {
    auth: 'admin',
    perm: 'system:role:assign',
    handle: function (ctx) {
      const target = ctx.d.adminUsers.filter(function (a) { return a.adminId === num(ctx.q.adminId); })[0];
      if (!target) throw bizError(40014, '账号不存在');
      const roleCodes = Array.isArray(ctx.q.roleCodes) ? ctx.q.roleCodes : [];
      const before = { roleCodes: target.roleCodes };
      target.roleCodes = roleCodes;
      target.mfaEnabled = roleCodes.indexOf('SUPER_ADMIN') > -1 || !!target.mfaEnabled;
      adminRules.writeOperationLog(ctx.d, ctx.admin, '系统管理', '分配角色', String(target.adminId), target.name, before, { roleCodes: roleCodes });
      ctx.save();
      return target;
    },
  },

  'GET /api/admin/system/admin/list': {
    auth: 'admin',
    // 后台账号列表含 roleCodes / mfaEnabled / lastLoginTime，属敏感信息：
    // 之前只声明了 auth 没声明 perm，任何已登录管理员都能拉到全量账号。
    perm: 'system:admin:view',
    handle: function (ctx) {
      const list = ctx.d.adminUsers.map(function (a) {
        return {
          id: a.adminId,
          account: a.account,
          name: a.name,
          orgName: a.orgName,
          status: a.status,
          mfaEnabled: !!a.mfaEnabled,
          lastLoginTime: a.lastLoginTime || '',
          roleCodes: a.roleCodes || [],
        };
      });
      return { list: list, total: list.length, pageNum: 1, pageSize: list.length };
    },
  },

  'POST /api/admin/system/admin/save': {
    auth: 'admin',
    perm: 'system:admin:save',
    handle: function (ctx) {
      const p = ctx.q;
      const id = num(p.id, 0);
      const roleCodes = Array.isArray(p.roleCodes) ? p.roleCodes : [];
      const isSuper = roleCodes.indexOf('SUPER_ADMIN') > -1;
      const superCount = ctx.d.adminUsers.filter(function (a) {
        return (a.roleCodes || []).indexOf('SUPER_ADMIN') > -1 && a.status === 1;
      }).length;
      if (isSuper && !id && superCount >= adminRules.BIZ.SUPER_ADMIN_LIMIT) {
        throw bizError(40302, '超级管理员账号数已达上限（≤ ' + adminRules.BIZ.SUPER_ADMIN_LIMIT + '）');
      }
      if (id) {
        const a = ctx.d.adminUsers.filter(function (x) { return x.adminId === id; })[0];
        if (!a) throw bizError(40014, '账号不存在');
        const before = { name: a.name, orgName: a.orgName, status: a.status, roleCodes: a.roleCodes };
        a.name = str(p.name, a.name);
        a.orgName = str(p.orgName, a.orgName);
        a.status = num(p.status, a.status);
        a.roleCodes = roleCodes.length ? roleCodes : a.roleCodes;
        a.mfaEnabled = a.roleCodes.indexOf('SUPER_ADMIN') > -1 || !!a.mfaEnabled;
          // 改密：走强度策略 + scrypt 哈希（不落明文）
          if (p.password) {
            const policy = passwordLib.checkPolicy(p.password);
            if (!policy.ok) throw bizError(40015, policy.message);
            a.password = passwordLib.hash(p.password);
            a.passwordUpdatedAt = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
            a.failCount = 0;
            a.lockedUntil = 0;
          }
        adminRules.writeOperationLog(ctx.d, ctx.admin, '系统管理', '编辑账号', String(id), a.name, before,
          { name: a.name, status: a.status, roleCodes: a.roleCodes });
        ctx.save();
        return { id: a.adminId, account: a.account, name: a.name, orgName: a.orgName, status: a.status, mfaEnabled: !!a.mfaEnabled, lastLoginTime: a.lastLoginTime || '', roleCodes: a.roleCodes };
      }
      ctx.d.seq.admin += 1;
        const initPassword = str(p.password, '123456');
        if (p.password) {
          const policy = passwordLib.checkPolicy(initPassword);
          if (!policy.ok) throw bizError(40015, policy.message);
        }
        const row = {
        adminId: ctx.d.seq.admin,
        account: str(p.account, 'user' + ctx.d.seq.admin),
        name: str(p.name, '未命名账号'),
          password: passwordLib.hash(initPassword),
        orgName: str(p.orgName, '乡村振兴项目组'),
        status: 1,
        mfaEnabled: isSuper,
        lastLoginTime: '',
        roleCodes: roleCodes,
          mfaSecret: '', failCount: 0, lockedUntil: 0,
          passwordUpdatedAt: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
      };
      ctx.d.adminUsers.push(row);
      adminRules.writeOperationLog(ctx.d, ctx.admin, '系统管理', '新增账号', String(row.adminId), row.name, {}, { account: row.account });
      ctx.save();
      return { id: row.adminId, account: row.account, name: row.name, orgName: row.orgName, status: row.status, mfaEnabled: row.mfaEnabled, lastLoginTime: '', roleCodes: row.roleCodes };
    },
  },

  /* ---------------- 审计 ---------------- */
  'GET /api/admin/audit/operation/list': {
    auth: 'admin',
    perm: 'system:audit:view',
    handle: function (ctx) {
      // 审计表数据量持续增长 → 直接 SQL 分页，不经过请求快照
      return require('../../store').listOperationLogs({
        module: str(ctx.q.module),
        keyword: str(ctx.q.keyword).trim(),
        timeRange: str(ctx.q.timeRange),
        pageNum: ctx.q.pageNum,
        pageSize: num(ctx.q.pageSize, adminRules.BIZ.PAGE_SIZE),
      });
    },
  },

  'GET /api/admin/audit/material/list': {
    auth: 'admin',
    perm: 'system:material-log:view',
    handle: function (ctx) {
      return require('../../store').listMaterialLogs({
        keyword: str(ctx.q.keyword).trim(),
        pageNum: ctx.q.pageNum,
        pageSize: num(ctx.q.pageSize, adminRules.BIZ.PAGE_SIZE),
      });
    },
  },
};

/** 角色 / 账号 / 审计（/admin/system/*、/admin/audit/*） */

const adminRules = require('../../adminRules');
const util = require('../../util');
const rules = require('../../rules');
const passwordLib = require('../../password');
const merchantAccount = require('../../merchantAccount');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

function isSuper(admin) {
  return !!admin && (admin.roleCodes || []).indexOf('SUPER_ADMIN') > -1;
}

function assertSuper(admin, message) {
  if (!isSuper(admin)) throw bizError(40308, message || '该操作仅限超级管理员');
}

/** 权限树里的合法 code（含 *，但只有超管能用 *） */
function permissionCodes() {
  const out = {};
  (function walk(nodes) {
    (nodes || []).forEach(function (n) {
      if (n.code) out[n.code] = true;
      if (n.children) walk(n.children);
    });
  })(adminRules.PERMISSION_TREE || []);
  return out;
}

/**
 * 归属解析（商家 = 店铺 = 助残农户）。
 *
 * 一家店 / 一位农户只允许一个工号：两个工号会让「这家店归谁」变成没有答案的问题，
 * 结算分账与助残溯源全部对不上，所以占用冲突直接报错，不静默覆盖。
 * 入参缺省（undefined）表示「不改归属」，由调用方判断；这里只负责校验合法性。
 */
function resolveOwnership(d, p, selfAdminId) {
  const shopId = num(p.shopId, 0);
  const farmerId = num(p.farmerId, 0);
  if (shopId && !(d.shops || []).some(function (s) { return Number(s.shopId) === shopId; })) {
    throw bizError(40020, '归属店铺不存在');
  }
  if (farmerId && !(d.farmers || []).some(function (f) { return Number(f.farmerId) === farmerId; })) {
    throw bizError(40007, '归属农户不存在');
  }
  const taken = (d.adminUsers || []).filter(function (a) {
    if (Number(a.adminId) === Number(selfAdminId)) return false;
    return (shopId && Number(a.shopId || 0) === shopId) || (farmerId && Number(a.farmerId || 0) === farmerId);
  })[0];
  if (taken) throw bizError(40031, '该主体已归属账号「' + taken.account + '」，请先解除后再绑定');
  return { shopId: shopId, farmerId: farmerId };
}

/** 商家角色必须有归属：没绑主体的 AU 账号一登录就被 40304 拦住，商家端等于没接通 */
function assertMerchantBound(a) {
  if ((a.roleCodes || []).indexOf(merchantAccount.MERCHANT_ROLE) > -1 && !a.shopId && !a.farmerId) {
    throw bizError(40033, '商家角色必须归属到店铺或农户，否则该账号登录后什么都操作不了');
  }
}

/**
 * 有归属 = 商家：角色必须带上 AU。
 *
 * merchantScope 判定商家只看归属列，不看角色码；如果账号被绑了店铺/农户却丢了 AU 角色，
 * 它会被当成商家收窄数据域，却拿不到任何商家权限码 —— 登录后首页直接 403。
 * 编辑账号时运营很容易只勾「运营专员」而把 AU 去掉，这里按归属兜底，保证两者不漂移。
 */
function syncMerchantRole(a) {
  if (!a || (!Number(a.shopId || 0) && !Number(a.farmerId || 0))) return;
  if (!Array.isArray(a.roleCodes)) a.roleCodes = [];
  if (a.roleCodes.indexOf(merchantAccount.MERCHANT_ROLE) === -1) {
    a.roleCodes.push(merchantAccount.MERCHANT_ROLE);
  }
}

/** 店铺侧反向记归属人，并摘掉旧店铺上的残留（归属改绑时不能两家店都挂着） */
function bindShopOwner(d, a) {
  (d.shops || []).forEach(function (s) {
    if (Number(s.ownerAdminId || 0) !== Number(a.adminId)) return;
    if (Number(s.shopId) !== Number(a.shopId || 0)) s.ownerAdminId = 0;
  });
  const shop = a.shopId ? (d.shops || []).filter(function (s) { return Number(s.shopId) === Number(a.shopId); })[0] : null;
  if (shop) shop.ownerAdminId = a.adminId;
}

/** 归属主体名（列表展示用：运营要一眼看出这个工号是哪家店 / 哪位农户） */
function subjectNameOf(d, a) {
  const shop = a.shopId ? (d.shops || []).filter(function (s) { return Number(s.shopId) === Number(a.shopId); })[0] : null;
  if (shop) return shop.name || '';
  const farmer = a.farmerId ? (d.farmers || []).filter(function (f) { return Number(f.farmerId) === Number(a.farmerId); })[0] : null;
  return farmer ? (farmer.name || '') : '';
}

/** 运营端账号行视图（激活码不下发，只在开通/重发那一次响应里出现） */
function adminRowView(d, a) {
  return {
    id: a.adminId,
    account: a.account,
    name: a.name,
    orgName: a.orgName,
    status: a.status,
    failCount: Number(a.failCount || 0),
    locked: !!a.lockedUntil && Number(a.lockedUntil) > Date.now(),
    lockedUntil: Number(a.lockedUntil || 0),
    passwordUpdatedAt: a.passwordUpdatedAt || '',
    lastLoginTime: a.lastLoginTime || '',
    roleCodes: a.roleCodes || [],
    shopId: Number(a.shopId || 0),
    farmerId: Number(a.farmerId || 0),
    merchantName: subjectNameOf(d, a),
    unactivated: merchantAccount.isUnactivated(a),
  };
}

/** 设了密码就作废未使用的激活码；返回是否仍处于待激活状态 */
function applyPassword(a, plain) {
  if (!plain) return merchantAccount.isUnactivated(a);
  const policy = passwordLib.checkPolicy(plain);
  if (!policy.ok) throw bizError(40015, policy.message);
  a.password = passwordLib.hash(plain);
  a.passwordUpdatedAt = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  a.tokenVersion = Number(a.tokenVersion || 0) + 1;
  a.failCount = 0;
  a.lockedUntil = 0;
  a.activateCode = '';
  a.activateExpireAt = 0;
  return false;
}

module.exports = {
  'GET /api/admin/system/permission/tree': {
    auth: 'admin',
    perm: 'system:role:view',
    handle: function () {
      return adminRules.PERMISSION_TREE;
    },
  },

  'GET /api/admin/system/role/list': {
    auth: 'admin',
    perm: 'system:role:view',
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
      const validCodes = permissionCodes();
      const invalid = permissions.filter(function (c) { return c !== '*' && !validCodes[c]; });
      if (invalid.length) throw bizError(40011, '权限码不在权限树内：' + invalid.slice(0, 5).join('、'));
      if (permissions.indexOf('*') > -1) assertSuper(ctx.admin, '只有超级管理员可以授予全部权限（*）');
      // 权限最小化：非超管只能授予自己已持有的权限，否则持「角色管理」者
      // 可新建含资金/系统权限的角色并分配给自己，实现提权。
      if (!isSuper(ctx.admin)) {
        const unowned = permissions.filter(function (c) {
          return !adminRules.hasPermission(ctx.d, ctx.admin, c);
        });
        if (unowned.length) {
          throw bizError(40308, '不能授予自己不具备的权限：' + unowned.slice(0, 5).join('、'));
        }
      }
      if (id) {
        const r = ctx.d.roles.filter(function (x) { return x.id === id; })[0];
        if (!r) throw bizError(40013, '角色不存在');
        if (r.builtin) throw bizError(40301, '内置角色不可修改');
        // 非超管不能修改自己所属角色的权限，避免自我提权
        if (!isSuper(ctx.admin) && (ctx.admin.roleCodes || []).indexOf(r.roleCode) > -1) {
          throw bizError(40308, '不能修改自己所属角色的权限，请联系超级管理员');
        }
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
      const roleCode = str(p.roleCode, 'ROLE_' + ctx.d.seq.role).toUpperCase();
      if (ctx.d.roles.some(function (x) { return String(x.roleCode).toUpperCase() === roleCode; })) {
        throw bizError(40031, '角色标识「' + roleCode + '」已存在');
      }
      ctx.d.seq.role += 1;
      const row = {
        id: ctx.d.seq.role,
        roleCode: roleCode,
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
      const validRoles = {};
      (ctx.d.roles || []).forEach(function (r) { if (Number(r.status) === 1) validRoles[String(r.roleCode)] = true; });
      const invalid = roleCodes.filter(function (c) { return !validRoles[c]; });
      if (invalid.length) throw bizError(40011, '角色不存在或已停用：' + invalid.slice(0, 5).join('、'));
      const wasSuper = (target.roleCodes || []).indexOf('SUPER_ADMIN') > -1;
      const willSuper = roleCodes.indexOf('SUPER_ADMIN') > -1;
      const activeSuperCount = (ctx.d.adminUsers || []).filter(function (a) {
        return (a.roleCodes || []).indexOf('SUPER_ADMIN') > -1 && Number(a.status) === 1;
      }).length;
      if ((wasSuper || willSuper) && !isSuper(ctx.admin)) {
        throw bizError(40308, '授予或回收超级管理员必须由超级管理员操作');
      }
      if (!isSuper(ctx.admin) && Number(target.adminId) === Number(ctx.admin.adminId)) {
        throw bizError(40308, '不能修改自己的角色，请联系超级管理员');
      }
      if (willSuper && !wasSuper) {
        if (activeSuperCount >= adminRules.BIZ.SUPER_ADMIN_LIMIT) {
          throw bizError(40302, '超级管理员账号数已达上限（≤ ' + adminRules.BIZ.SUPER_ADMIN_LIMIT + '）');
        }
      }
      if (wasSuper && !willSuper && activeSuperCount <= 1) {
        throw bizError(40302, '系统必须至少保留一个启用的超级管理员');
      }
      const before = { roleCodes: target.roleCodes };
      target.roleCodes = roleCodes;
      // 发了商家角色却没绑主体：这个工号登进去只会撞 40304，当场拒绝比留个半成品好
      assertMerchantBound(target);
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
      const list = ctx.d.adminUsers.map(function (a) { return adminRowView(ctx.d, a); });
      return { list: list, total: list.length, pageNum: 1, pageSize: list.length };
    },
  },

  /** 重发商家激活码（仅未激活账号；运营把码转交商家） */
  'POST /api/admin/system/admin/reissue': {
    auth: 'admin',
    perm: 'system:admin:save',
    handle: function (ctx) {
      const out = merchantAccount.reissue(ctx.d, num(ctx.q.adminId, 0), ctx.admin);
      ctx.save();
      return Object.assign(out, {
        activateTtlDays: Math.round(merchantAccount.ACTIVATE_TTL_MS / 86400000),
      });
    },
  },

  /** 解锁被连续登录失败锁定的账号。 */
  'POST /api/admin/system/admin/unlock': {
    auth: 'admin',
    perm: 'system:admin:save',
    handle: function (ctx) {
      const target = ctx.d.adminUsers.filter(function (a) {
        return a.adminId === num(ctx.q.adminId);
      })[0];
      if (!target) throw bizError(40014, '账号不存在');
      const before = { failCount: target.failCount || 0, lockedUntil: target.lockedUntil || 0 };
      target.failCount = 0;
      target.lockedUntil = 0;
      adminRules.writeOperationLog(ctx.d, ctx.admin, '系统管理', '解锁账号',
        String(target.adminId), target.account, before, { failCount: 0, lockedUntil: 0 });
      ctx.save();
      return adminRowView(ctx.d, target);
    },
  },

  /** 重置密码并解除锁定；高风险操作仅超管可用。 */
  'POST /api/admin/system/admin/reset-password': {
    auth: 'admin',
    perm: 'system:admin:save',
    handle: async function (ctx) {
      assertSuper(ctx.admin, '只有超级管理员可以重置账号密码');
      const target = ctx.d.adminUsers.filter(function (a) {
        return a.adminId === num(ctx.q.adminId);
      })[0];
      if (!target) throw bizError(40014, '账号不存在');
      const password = str(ctx.q.password);
      const policy = passwordLib.checkPolicy(password);
      if (!policy.ok) throw bizError(40015, policy.message);
      target.password = await passwordLib.hashAsync(password);
      target.passwordUpdatedAt = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      target.tokenVersion = Number(target.tokenVersion || 0) + 1;
      target.failCount = 0;
      target.lockedUntil = 0;
      target.activateCode = '';
      target.activateExpireAt = 0;
      adminRules.writeOperationLog(ctx.d, ctx.admin, '系统管理', '重置密码',
        String(target.adminId), target.account, {}, { passwordUpdatedAt: target.passwordUpdatedAt });
      ctx.save();
      return adminRowView(ctx.d, target);
    },
  },

  'POST /api/admin/system/admin/save': {
    auth: 'admin',
    perm: 'system:admin:save',
    handle: function (ctx) {
      const p = ctx.q;
      const id = num(p.id, 0);
      const roleCodes = Array.isArray(p.roleCodes) ? p.roleCodes : [];
      const validRoles = {};
      (ctx.d.roles || []).forEach(function (r) { if (Number(r.status) === 1) validRoles[String(r.roleCode)] = true; });
      const invalid = roleCodes.filter(function (c) { return !validRoles[c]; });
      if (invalid.length) throw bizError(40011, '角色不存在或已停用：' + invalid.slice(0, 5).join('、'));
      const wantSuper = roleCodes.indexOf('SUPER_ADMIN') > -1;
      if (wantSuper) assertSuper(ctx.admin, '只有超级管理员可以授予超级管理员角色');
      const superCount = ctx.d.adminUsers.filter(function (a) {
        return (a.roleCodes || []).indexOf('SUPER_ADMIN') > -1 && a.status === 1;
      }).length;
      if (id) {
        const target = ctx.d.adminUsers.filter(function (x) { return x.adminId === id; })[0];
        const targetWasSuper = !!target && (target.roleCodes || []).indexOf('SUPER_ADMIN') > -1;
        const targetWillStaySuper = roleCodes.length
          ? roleCodes.indexOf('SUPER_ADMIN') > -1
          : targetWasSuper;
        const targetWillBeEnabled = p.status === undefined ? !!target && target.status === 1 : num(p.status) === 1;
        if (targetWasSuper && target && target.status === 1 && superCount <= 1 &&
            (!targetWillStaySuper || !targetWillBeEnabled)) {
          throw bizError(40302, '系统必须至少保留一个启用的超级管理员');
        }
        if (targetWasSuper && !isSuper(ctx.admin)) {
          throw bizError(40308, '只有超级管理员可以修改超级管理员账号');
        }
        if (!targetWasSuper && wantSuper && superCount >= adminRules.BIZ.SUPER_ADMIN_LIMIT) {
          throw bizError(40302, '超级管理员账号数已达上限（≤ ' + adminRules.BIZ.SUPER_ADMIN_LIMIT + '）');
        }
      } else if (wantSuper && superCount >= adminRules.BIZ.SUPER_ADMIN_LIMIT) {
        throw bizError(40302, '超级管理员账号数已达上限（≤ ' + adminRules.BIZ.SUPER_ADMIN_LIMIT + '）');
      }
      const ownership = resolveOwnership(ctx.d, p, id);

      if (id) {
        const a = ctx.d.adminUsers.filter(function (x) { return x.adminId === id; })[0];
        if (!a) throw bizError(40014, '账号不存在');
        const before = { name: a.name, orgName: a.orgName, status: a.status, roleCodes: a.roleCodes, shopId: a.shopId, farmerId: a.farmerId };
        a.name = str(p.name, a.name);
        a.orgName = str(p.orgName, a.orgName);
        a.status = num(p.status, a.status);
        a.roleCodes = roleCodes.length ? roleCodes : a.roleCodes;
        // 归属：这两个键没传 = 不动；传了 = 按新值改绑（可以清成 0 解除绑定）
        if (p.shopId !== undefined || p.farmerId !== undefined) {
          a.shopId = ownership.shopId;
          a.farmerId = ownership.farmerId;
          bindShopOwner(ctx.d, a);
        }
        syncMerchantRole(a);
        assertMerchantBound(a);
        // 改密：走强度策略 + scrypt 哈希（不落明文）；给了口令就作废未使用的激活码
        applyPassword(a, p.password);
        adminRules.writeOperationLog(ctx.d, ctx.admin, '系统管理', '编辑账号', String(id), a.name, before,
          { name: a.name, status: a.status, roleCodes: a.roleCodes, shopId: a.shopId, farmerId: a.farmerId });
        ctx.save();
        return adminRowView(ctx.d, a);
      }

      /*
       * 新建 · 带归属 → 走开通函数。
       * 与店铺/农户审核同一套口径（AU 角色、双向归属、一次性激活码），
       * 这样「运营手建」和「审核自动开」不会出现两套行为。
       */
      if (ownership.shopId || ownership.farmerId) {
        const opened = merchantAccount.openForSubject(ctx.d, ownership, ctx.admin);
        const row = ctx.d.adminUsers.filter(function (x) { return x.adminId === opened.adminId; })[0];
        const wantAccount = str(p.account).trim();
        if (wantAccount && wantAccount !== row.account) {
          if (ctx.d.adminUsers.some(function (x) { return x.account === wantAccount; })) {
            throw bizError(40031, '登录账号「' + wantAccount + '」已存在');
          }
          row.account = wantAccount;
        }
        row.name = str(p.name, row.name);
        row.orgName = str(p.orgName, row.name);
        if (p.status !== undefined) row.status = num(p.status, 1);
        if (roleCodes.length) row.roleCodes = roleCodes;
        syncMerchantRole(row);
        assertMerchantBound(row);
        const waiting = applyPassword(row, p.password);
        adminRules.writeOperationLog(ctx.d, ctx.admin, '系统管理',
          opened.created ? '新增商家账号' : '更新商家账号归属',
          String(row.adminId), row.account, {},
          { account: row.account, shopId: row.shopId, farmerId: row.farmerId });
        ctx.save();
        return Object.assign(adminRowView(ctx.d, row), {
          activateCode: waiting ? row.activateCode : '',
          activateExpireAt: waiting ? row.activateExpireAt : 0,
          // 该主体原本就有工号：本次只补归属，没有新建（一家店只留一个工号）
          reused: !opened.created,
        });
      }

      if (roleCodes.indexOf(merchantAccount.MERCHANT_ROLE) > -1) {
        throw bizError(40033, '商家角色必须归属到店铺或农户，否则该账号登录后什么都操作不了');
      }
      // 平台账号必须显式给初始密码：原先兜底 123456，等于所有新建工号共享同一口令，
      // 知道账号名就能横着登进别人的后台。
      if (!p.password) throw bizError(40015, '请填写初始密码（≥8 位且同时包含字母与数字）');
      const accountName = str(p.account).trim();
      if (accountName && ctx.d.adminUsers.some(function (x) { return x.account === accountName; })) {
        throw bizError(40031, '登录账号「' + accountName + '」已存在');
      }
      ctx.d.seq.admin += 1;
      const row = {
        adminId: ctx.d.seq.admin,
        account: accountName || 'user' + ctx.d.seq.admin,
        name: str(p.name, '未命名账号'),
        password: '',
        orgName: str(p.orgName, '乡村振兴项目组'),
        shopId: 0,
        farmerId: 0,
        status: 1,
        lastLoginTime: '',
        roleCodes: roleCodes,
        mfaSecret: '', failCount: 0, lockedUntil: 0,
        passwordUpdatedAt: '',
        activateCode: '', activateExpireAt: 0,
      };
      applyPassword(row, p.password);
      ctx.d.adminUsers.push(row);
      adminRules.writeOperationLog(ctx.d, ctx.admin, '系统管理', '新增账号', String(row.adminId), row.name, {}, { account: row.account });
      ctx.save();
      return adminRowView(ctx.d, row);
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

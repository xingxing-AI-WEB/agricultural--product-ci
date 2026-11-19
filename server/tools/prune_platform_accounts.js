/**
 * 生产账号收敛：只保留运营必需账号，清理测试 / 演示 / 商户账号。
 *
 * 用法：
 *   node tools/prune_platform_accounts.js
 *   node tools/prune_platform_accounts.js --apply
 *   node tools/prune_platform_accounts.js --keep superadmin,operator,auditor
 *   node tools/prune_platform_accounts.js --keep-roles SUPER_ADMIN,OPERATOR,AUDITOR,AU
 *
 * 默认预演，不写库。执行前必须保证保留账号均存在、启用，且至少有一个启用的
 * SUPER_ADMIN。admin_roles 通过外键 ON DELETE CASCADE 一并清理；操作日志保留，
 * 作为历史审计证据。
 */

const mysql = require('mysql2/promise');
const config = require('../src/config');

const APPLY = process.argv.indexOf('--apply') > -1;

function listArg(name, fallback) {
  const i = process.argv.indexOf(name);
  const raw = i > -1 ? process.argv[i + 1] : fallback;
  return Array.from(new Set(String(raw || '')
    .split(',')
    .map(function (x) { return x.trim(); })
    .filter(Boolean)));
}

function keepArg() {
  return listArg('--keep', 'superadmin,operator,auditor');
}

function keepRolesArg() {
  return listArg('--keep-roles', 'SUPER_ADMIN,OPERATOR,AUDITOR,AU');
}

async function readRoles(conn) {
  const [rows] = await conn.query(
    'SELECT id, role_code, role_name, builtin, status FROM roles ORDER BY id'
  );
  return rows;
}

function validateRoles(rows, keep) {
  const keepSet = new Set(keep);
  const byCode = new Map(rows.map(function (row) { return [row.role_code, row]; }));
  const missing = keep.filter(function (code) { return !byCode.has(code); });
  if (missing.length) {
    throw new Error('保留角色不存在：' + missing.join(', '));
  }
  const disabled = keep.filter(function (code) { return Number(byCode.get(code).status) !== 1; });
  if (disabled.length) {
    throw new Error('保留角色未启用：' + disabled.join(', '));
  }
}

function printRoles(rows, keep) {
  const keepSet = new Set(keep);
  console.log('');
  console.log('[accounts] 角色：保留 ' + keep.join(', '));
  console.log(pad('角色', 24) + pad('名称', 24) + pad('处理', 10) + '内置');
  console.log('-'.repeat(70));
  rows.forEach(function (row) {
    console.log(
      pad(row.role_code, 24) +
      pad(row.role_name, 24) +
      pad(keepSet.has(row.role_code) ? '保留' : '删除', 10) +
      (Number(row.builtin) === 1 ? '是' : '否')
    );
  });
  const remove = rows.filter(function (row) { return !keepSet.has(row.role_code); });
  console.log('-'.repeat(70));
  console.log('[accounts] 共 ' + rows.length + ' 个角色，计划删除 ' + remove.length + ' 个');
}

function pad(s, n) {
  s = String(s);
  while (s.length < n) s += ' ';
  return s;
}

async function readAccounts(conn) {
  const [rows] = await conn.query(
    'SELECT a.admin_id, a.account, a.name, a.status, ' +
    'GROUP_CONCAT(ar.role_code ORDER BY ar.role_code) AS roles ' +
    'FROM admin_users a LEFT JOIN admin_roles ar ON ar.admin_id = a.admin_id ' +
    'GROUP BY a.admin_id, a.account, a.name, a.status ' +
    'ORDER BY a.admin_id'
  );
  return rows;
}

function validateKeep(rows, keep) {
  const byName = {};
  rows.forEach(function (row) { byName[row.account] = row; });
  const missing = keep.filter(function (name) { return !byName[name]; });
  if (missing.length) {
    throw new Error('保留账号不存在：' + missing.join(', '));
  }
  const disabled = keep.filter(function (name) { return Number(byName[name].status) !== 1; });
  if (disabled.length) {
    throw new Error('保留账号未启用：' + disabled.join(', '));
  }
  const superKeep = keep.filter(function (name) {
    return String(byName[name].roles || '').split(',').indexOf('SUPER_ADMIN') > -1;
  });
  if (!superKeep.length) {
    throw new Error('保留账号中必须至少有一个 SUPER_ADMIN');
  }
}

function printSummary(rows, keep) {
  const keepSet = new Set(keep);
  console.log('[accounts] 保留：' + keep.join(', '));
  console.log('');
  console.log(pad('账号', 24) + pad('状态', 8) + pad('处理', 10) + '角色');
  console.log('-'.repeat(64));
  rows.forEach(function (row) {
    console.log(
      pad(row.account, 24) +
      pad(Number(row.status) === 1 ? '启用' : '停用', 8) +
      pad(keepSet.has(row.account) ? '保留' : '删除', 10) +
      (row.roles || '-')
    );
  });
  const remove = rows.filter(function (row) { return !keepSet.has(row.account); });
  console.log('-'.repeat(64));
  console.log('[accounts] 共 ' + rows.length + ' 个，计划删除 ' + remove.length + ' 个');
}

async function main() {
  if (config.driver !== 'mysql') {
    throw new Error('本工具只清理 MySQL 生产账号，当前 DB_DRIVER=' + config.driver);
  }
  const keep = keepArg();
  const keepRoles = keepRolesArg();
  if (!keep.length) throw new Error('--keep 不能为空');
  if (!keepRoles.length) throw new Error('--keep-roles 不能为空');

  const conn = await mysql.createConnection(config.mysql);
  try {
    const rows = await readAccounts(conn);
    const roles = await readRoles(conn);
    validateKeep(rows, keep);
    validateRoles(roles, keepRoles);
    console.log('[accounts] MySQL：' + config.mysql.user + '@' + config.mysql.host + ':' +
      config.mysql.port + '/' + config.mysql.database);
    console.log('[accounts] 模式：' + (APPLY ? 'APPLY（真实删除）' : 'DRY-RUN（只预览）'));
    printSummary(rows, keep);
    printRoles(roles, keepRoles);

    if (!APPLY) {
      console.log('');
      console.log('[accounts] DRY-RUN 结束，未删除。确认后加 --apply 执行。');
      return;
    }

    await conn.beginTransaction();
    // 先锁账号主表，再读角色聚合，避免 GROUP BY + FOR UPDATE 的兼容性差异。
    await conn.query('SELECT admin_id FROM admin_users FOR UPDATE');
    await conn.query('SELECT id FROM roles FOR UPDATE');
    const locked = await readAccounts(conn);
    validateKeep(locked, keep);
    const remove = locked.filter(function (row) { return keep.indexOf(row.account) < 0; });
    if (remove.length) {
      const placeholders = remove.map(function () { return '?'; }).join(',');
      const [result] = await conn.query(
        'DELETE FROM admin_users WHERE admin_id IN (' + placeholders + ')',
        remove.map(function (row) { return Number(row.admin_id); })
      );
      console.log('[accounts] 已删除 ' + result.affectedRows + ' 个账号');
    } else {
      console.log('[accounts] 无需删除');
    }

    const keepRoleSet = new Set(keepRoles);
    const [assigned] = await conn.query('SELECT DISTINCT role_code FROM admin_roles');
    const unprotectedAssignments = assigned
      .map(function (row) { return row.role_code; })
      .filter(function (code) { return !keepRoleSet.has(code); });
    if (unprotectedAssignments.length) {
      throw new Error('保留账号仍引用待删除角色：' + unprotectedAssignments.join(', '));
    }

    const rolesToDelete = roles
      .map(function (row) { return row.role_code; })
      .filter(function (code) { return !keepRoleSet.has(code); });
    if (rolesToDelete.length) {
      const rolePlaceholders = rolesToDelete.map(function () { return '?'; }).join(',');
      await conn.query(
        'DELETE FROM role_permissions WHERE role_code IN (' + rolePlaceholders + ')',
        rolesToDelete
      );
      const [roleResult] = await conn.query(
        'DELETE FROM roles WHERE role_code IN (' + rolePlaceholders + ')',
        rolesToDelete
      );
      console.log('[accounts] 已删除 ' + roleResult.affectedRows + ' 个角色');
    } else {
      console.log('[accounts] 无需删除角色');
    }
    const after = await readAccounts(conn);
    const rolesAfter = await readRoles(conn);
    const leaked = after.filter(function (row) { return keep.indexOf(row.account) < 0; });
    if (leaked.length) {
      throw new Error('清理后仍有非保留账号：' + leaked.map(function (row) { return row.account; }).join(', '));
    }
    const leakedRoles = rolesAfter.filter(function (row) { return keepRoles.indexOf(row.role_code) < 0; });
    if (leakedRoles.length) {
      throw new Error('清理后仍有非保留角色：' +
        leakedRoles.map(function (row) { return row.role_code; }).join(', '));
    }
    // 复核通过后再提交；发现任何残留都在事务内回滚。
    await conn.commit();
    console.log('[accounts] 清理完成，当前仅剩：' + after.map(function (row) { return row.account; }).join(', '));
    console.log('[accounts] 当前角色：' + rolesAfter.map(function (row) { return row.role_code; }).join(', '));
  } catch (e) {
    try { await conn.rollback(); } catch (_) {}
    throw e;
  } finally {
    await conn.end();
  }
}

main().catch(function (e) {
  console.error('[accounts] 失败：' + e.message);
  process.exit(1);
});

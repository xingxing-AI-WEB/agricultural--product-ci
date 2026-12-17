/**
 * 清理失效权限码（2026-12-14）
 *
 * 背景：功能下线时通常只删了权限树里的节点，没删库里的 role_permissions 行。
 * 这些残留会随每次下线累积，而 role 保存接口严格按 PERMISSION_TREE 校验，
 * 结果就是「某个内置角色在角色管理里改不动，一保存报 40011」。
 *
 * 本工具以 PERMISSION_TREE 为唯一真源，删掉库里所有不在树内的权限码（保留 '*'）。
 *
 * 用法：
 *   node tools/purge_dead_permissions.js            # 只看（dry-run）
 *   node tools/purge_dead_permissions.js --apply    # 真删
 *   node tools/purge_dead_permissions.js --json     # 机器可读
 *
 * 安全：dry-run 是默认行为；只有显式 --apply 才执行 DELETE。
 */
const config = require('../src/config');

const APPLY = process.argv.indexOf('--apply') > -1;
const JSON_OUT = process.argv.indexOf('--json') > -1;

function validCodes() {
  const adminRules = require('../src/adminRules');
  const out = {};
  (function walk(nodes) {
    (nodes || []).forEach(function (n) {
      if (n.code) out[n.code] = true;
      if (n.children) walk(n.children);
    });
  })(adminRules.PERMISSION_TREE || []);
  return out;
}

(async function main() {
  const valid = validCodes();
  const driver = String(config.driver || 'json').toLowerCase();
  const dead = [];
  let total = 0;

  if (driver === 'mysql') {
    const mysql = require('mysql2/promise');
    const conn = await mysql.createConnection({
      host: config.mysql.host, port: config.mysql.port,
      user: config.mysql.user, password: config.mysql.password,
      database: config.mysql.database,
    });
    try {
      const [rows] = await conn.query(
        'SELECT `role_code`, `permission` FROM `role_permissions` ORDER BY `role_code`'
      );
      total = rows.length;
      rows.forEach(function (r) {
        if (r.permission === '*') return;
        if (!valid[r.permission]) dead.push({ role: r.role_code, permission: r.permission });
      });

      if (APPLY && dead.length) {
        const codes = Array.from(new Set(dead.map(function (d) { return d.permission; })));
        const ph = codes.map(function () { return '?'; }).join(',');
        const [res] = await conn.query(
          'DELETE FROM `role_permissions` WHERE `permission` IN (' + ph + ')', codes
        );
        if (!JSON_OUT) console.log('已删除 ' + res.affectedRows + ' 行');
      }
    } finally {
      await conn.end();
    }
  } else {
    // JSON 驱动：只报不改（避免误伤本地联调数据）
    const store = require('../src/drivers/jsonStore');
    await store.runInScope(function (d) {
      (d.roles || []).forEach(function (role) {
        (role.permissions || []).forEach(function (code) {
          if (code !== '*' && !valid[code]) dead.push({ role: role.roleCode, permission: code });
        });
      });
      return null;
    });
    if (APPLY && !JSON_OUT) console.log('[提示] JSON 驱动下只报告不删除');
  }

  const byCode = {};
  dead.forEach(function (d) {
    byCode[d.permission] = byCode[d.permission] || [];
    if (byCode[d.permission].indexOf(d.role) === -1) byCode[d.permission].push(d.role);
  });

  if (JSON_OUT) {
    console.log(JSON.stringify({
      driver: driver, apply: APPLY, totalRows: total,
      deadCount: dead.length,
      dead: Object.keys(byCode).map(function (c) { return { permission: c, roles: byCode[c] }; }),
    }, null, 2));
  } else {
    console.log('失效权限码清理' + (APPLY ? '（已执行）' : '（dry-run，加 --apply 才真删）'));
    console.log('='.repeat(52));
    console.log('驱动        : ' + driver);
    console.log('合法权限码  : ' + Object.keys(valid).length + ' 个');
    console.log('角色权限行数: ' + total);
    console.log('');
    if (!dead.length) {
      console.log('没有失效权限码 ✅');
    } else {
      console.log('发现 ' + dead.length + ' 行 / ' + Object.keys(byCode).length + ' 个失效码：');
      Object.keys(byCode).sort().forEach(function (c) {
        console.log('  - ' + c + '  ← 角色: ' + byCode[c].join(', '));
      });
      if (!APPLY) console.log('\n执行清理：node tools/purge_dead_permissions.js --apply');
    }
  }

  process.exit(APPLY ? 0 : (dead.length ? 1 : 0));
})().catch(function (e) {
  console.error('失败：' + (e && e.message ? e.message : e));
  process.exit(2);
});
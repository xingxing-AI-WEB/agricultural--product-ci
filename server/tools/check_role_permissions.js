/**
 * 失效权限码检查（只读，2026-12-14）
 *
 * 为什么需要：role 保存接口按 PERMISSION_TREE 校验权限码合法性，
 * 库里只要残留一个已下线的码（例如自提核销的 order:fulfill:verify），
 * 运营在「角色管理」里编辑那个角色**保存就报 40011**，而且报错看起来像前端乱传。
 *
 * 这类脏数据是功能下线时「删了树、没删库」留下的，会随每次下线累积。
 * 部署前跑一次，把所有失效码列出来，比事后排查便宜得多。
 *
 * 只读：不删、不改。发现问题用 sql/migrate_*.sql 或让 DBA 清理。
 *
 * 用法：
 *   node tools/check_role_permissions.js            # 连当前 config 指定的库
 *   node tools/check_role_permissions.js --json     # 机器可读输出
 */
const path = require('path');

const jsonMode = process.argv.indexOf('--json') > -1;

/** 从 adminRules 收集合法权限码 */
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
  const total = Object.keys(valid).length;

  const config = require('../src/config');
  /*
   * 注意键名：config 导出的是 `driver`（小写），不是 `DB_DRIVER`。
   * 2026-12-14 踩过：写成 config.DB_DRIVER 恒为 undefined → 永远回落 json 分支，
   * 于是在生产（DB_DRIVER=mysql）跑这个工具时读的是本地 data 目录的陈旧 JSON，
   * 报出「OPERATOR 有失效权限码」的假警报，而真实 MySQL 里根本没有那行。
   */
  const driver = String(config.driver || 'json').toLowerCase();

  let rows = [];
  let source = '';

  if (driver === 'mysql') {
    const mysql = require('mysql2/promise');
    const conn = await mysql.createConnection({
      host: config.mysql.host,
      port: config.mysql.port,
      user: config.mysql.user,
      password: config.mysql.password,
      database: config.mysql.database,
    });
    try {
      const [r] = await conn.query(
        'SELECT `role_code`, `permission` FROM `role_permissions` ORDER BY `role_code`, `permission`'
      );
      rows = r;
      source = 'MySQL ' + config.mysql.database;
    } finally {
      await conn.end();
    }
  } else {
    /*
     * JSON 驱动：直接读库里 adminRoles（与 mysql 的 role_permissions 等价）。
     * 这样部署演练（JSON 库）也能先自查一遍，不必等上生产。
     *
     * 必须走 store.runInScope()：JSON 驱动有请求级数据作用域，
     * 直接读 store 会抛「不在数据作用域内」。本脚本不写任何数据，
     * commit 时追踪器看不到脏实体，等于空提交。
     */
    const store = require('../src/drivers/jsonStore');
    await store.runInScope(function (d) {
      // 集合名是 `roles`（与 mysql 的 role_permissions / track.js 的 COLLECTION_PK 对应）
      (d.roles || []).forEach(function (role) {
        (role.permissions || []).forEach(function (code) {
          rows.push({ role_code: role.roleCode, permission: code });
        });
      });
      return null;
    });
    source = 'JSON 内存库 roles';
  }

  const dead = rows.filter(function (r) {
    return r.permission !== '*' && !valid[r.permission];
  });

  if (jsonMode) {
    console.log(JSON.stringify({
      source: source,
      validCodeCount: total,
      totalRows: rows.length,
      deadCount: dead.length,
      dead: dead,
    }, null, 2));
  } else {
    console.log('权限码检查');
    console.log('='.repeat(56));
    console.log('数据源        : ' + source);
    console.log('合法权限码    : ' + total + ' 个');
    console.log('角色权限行数  : ' + rows.length);
    console.log('');
    if (!dead.length) {
      console.log('没有失效权限码 ✅（角色管理里编辑任何角色都不会 40011）');
    } else {
      const byCode = {};
      dead.forEach(function (d) {
        byCode[d.permission] = byCode[d.permission] || [];
        if (byCode[d.permission].indexOf(d.role_code) === -1) byCode[d.permission].push(d.role_code);
      });
      console.log('发现 ' + dead.length + ' 行失效权限码（' + Object.keys(byCode).length + ' 个码）：');
      Object.keys(byCode).sort().forEach(function (code) {
        console.log('  - ' + code + '  ← 角色: ' + byCode[code].join(', '));
      });
      console.log('');
      console.log('影响：这些角色在「角色管理」里编辑后保存会报 40011「权限码不在权限树内」。');
      console.log('处理：DELETE FROM role_permissions WHERE permission = \'<码>\';');
      console.log('      或参考 sql/migrate_20261214_purge_dead_permission.sql 的写法。');
    }
  }

  process.exit(dead.length ? 1 : 0);
})().catch(function (e) {
  console.error('检查失败：' + (e && e.message ? e.message : e));
  process.exit(2);
});
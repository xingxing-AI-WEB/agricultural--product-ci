/**
 * 上线前管理员账号处置（列账号 / 改密码 / 停用演示号）
 *
 * 背景：seed.js 内置 5 个账号，密码统一为 123456。app.js 启动自检会逐个告警
 * 「仍使用弱密码 → 必须修改」，但系统没有提供改密工具，运营只能用接口手点。
 * 本脚本补上这条链路。
 *
 * 用法：
 *   node tools/reset_admin_password.js --list
 *       列出全部账号、角色、状态、是否仍为弱密码
 *
 *   read -rsp '新密码: ' XSJ_ADMIN_PASSWORD; echo
 *   printf '%s' "$XSJ_ADMIN_PASSWORD" |
 *     node tools/reset_admin_password.js --account superadmin --password-stdin
 *       预演改密（密码只从 stdin 读取，不进入 argv / 进程列表）
 *
 *   printf '%s' "$XSJ_ADMIN_PASSWORD" |
 *     node tools/reset_admin_password.js --account superadmin --password-stdin --apply
 *       真的改
 *
 *   node tools/reset_admin_password.js --disable-demo --apply
 *       停用内置演示账号（保留 superadmin），status 置 0
 *
 *   node tools/reset_admin_password.js --delete-demo --apply
 *       删除内置演示账号（保留 superadmin）。比停用激进，仅在没有绑定关系时使用。
 *
 * ⚠️ JSON 驱动执行前先停服务，否则进程内快照会把改动覆盖回去。
 */

const store = require('../src/store');
const passwordLib = require('../src/password');
const adminRules = require('../src/adminRules');

const argv = process.argv.slice(2);
const APPLY = argv.indexOf('--apply') > -1;
const PASSWORD_STDIN = argv.indexOf('--password-stdin') > -1;
const SYSTEM_ACTOR = { adminId: 0, name: 'CLI' };

const HELP = [
  '管理员账号处置工具',
  '',
  '  --list                         列出账号、角色、状态和弱密码',
  '  --account <account>            目标账号',
  '  --password-stdin               从 stdin 读取新密码（推荐）',
  '  --apply                        真正写库；不加时只预演',
  '  --disable-demo [--apply]       停用内置演示账号并随机化密码，保留 superadmin',
  '  --delete-demo [--apply]        删除内置演示账号，保留 superadmin',
  '  --help                         显示本帮助',
].join('\n');

function argOf(name) {
  const i = argv.indexOf(name);
  return i > -1 ? argv[i + 1] : '';
}

function readPasswordFromStdin() {
  return new Promise(function (resolve, reject) {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', function (chunk) { data += chunk; });
    process.stdin.on('end', function () { resolve(data.replace(/\r?\n$/, '')); });
    process.stdin.on('error', reject);
    process.stdin.resume();
  });
}

function writeSystemAudit(d, action, targetId, targetDesc, before, after) {
  adminRules.writeOperationLog(
    d,
    SYSTEM_ACTOR,
    '系统管理',
    action,
    targetId,
    targetDesc,
    before || {},
    after || {}
  );
}

/** 与 app.js 自检保持同一份弱口令字典，避免两处口径漂移 */
const WEAK = ['123456', '12345678', '111111', '000000', 'admin', 'password', '123456', '12345678'];

/** 内置演示账号（seed.js 的 ADMIN_USERS 全量） */
const SEED_ACCOUNTS = ['superadmin', 'operator', 'auditor', 'merchant1', 'merchant2'];

/** 停用/删除时永不触碰的账号 */
const NEVER_TOUCH = ['superadmin'];

function isWeak(stored) {
  for (let i = 0; i < WEAK.length; i++) {
    if (passwordLib.verify(WEAK[i], stored)) return WEAK[i];
  }
  return '';
}

/**
 * 生成一个谁也不知道的随机口令并返回其哈希。
 * 用于停用账号时抹掉演示口令 —— 明文即用即弃，不落任何日志。
 */
function randomHash() {
  const plain = require('crypto').randomBytes(24).toString('base64');
  return passwordLib.hash(plain);
}

function pad(s, n) {
  s = String(s);
  while (s.length < n) s += ' ';
  return s;
}

async function main() {
  if (argv.indexOf('--help') > -1) {
    console.log(HELP);
    return;
  }
  await store.init();

  const listing = await store.runInScope(function (d) {
    return (d.adminUsers || []).map(function (a) {
      return {
        adminId: a.adminId,
        account: a.account,
        name: a.name,
        status: Number(a.status),
        roles: (a.roleCodes || []).join('+') || '(无)',
        shopId: Number(a.shopId || 0),
        weak: isWeak(a.password),
        seed: SEED_ACCOUNTS.indexOf(a.account) > -1,
      };
    });
  });

  /* ------------------------------ 列账号 ------------------------------ */
  if (argv.indexOf('--list') > -1 || argv.length === 0) {
    console.log('[admin] 驱动：' + store.describe().driver + ' → ' + store.describe().target);
    console.log('');
    console.log(pad('ID', 5) + pad('账号', 16) + pad('状态', 7) + pad('角色', 20) + pad('内置', 7) + '弱密码');
    console.log('-'.repeat(70));
    listing.forEach(function (a) {
      console.log(
        pad(a.adminId, 5) +
        pad(a.account, 16) +
        pad(a.status === 1 ? '启用' : '停用', 7) +
        pad(a.roles, 20) +
        pad(a.seed ? '是' : '否', 7) +
        (a.weak ? '⚠ ' + a.weak : '')
      );
    });
    console.log('-'.repeat(70));
    const weakCount = listing.filter(function (a) { return a.weak; }).length;
    console.log('共 ' + listing.length + ' 个账号，其中 ' + weakCount + ' 个仍为弱密码');
    if (!APPLY && argv.length > 0) console.log('\n[admin] 未加 --apply，仅预演。');
    await store.close();
    return;
  }

  /* ------------------------------ 改密码 ------------------------------ */
  const account = argOf('--account');

  if (account) {
    if (argv.indexOf('--password') > -1) {
      console.error('[admin] 为避免密码进入 shell history / 进程参数，已禁用 --password；请使用 --password-stdin');
      await store.close();
      process.exit(1);
    }
    if (!PASSWORD_STDIN) {
      console.error('[admin] 缺少 --password-stdin');
      await store.close();
      process.exit(1);
    }
    const newPassword = await readPasswordFromStdin();
    const target = listing.filter(function (a) { return a.account === account; })[0];
    if (!target) {
      console.error('[admin] 账号不存在：' + account);
      await store.close();
      process.exit(1);
    }
    if (!newPassword) {
      console.error('[admin] stdin 未读到新密码');
      await store.close();
      process.exit(1);
    }
    const policy = passwordLib.checkPolicy(newPassword);
    if (!policy.ok) {
      console.error('[admin] 密码不符合策略：' + policy.message);
      await store.close();
      process.exit(1);
    }
    if (isWeak(newPassword)) {
      console.error('[admin] 新密码仍在弱口令字典里，拒绝使用');
      await store.close();
      process.exit(1);
    }

    console.log('[admin] 目标账号：' + account + '（' + target.name + '，角色 ' + target.roles + '）');
    console.log('[admin] 密码策略：' + (policy.ok ? '通过' : policy.message));

    if (!APPLY) {
      console.log('[admin] 预演：密码将被更新，失败计数与锁定状态一并清零。');
      console.log('[admin] 确认后加 --apply 执行。');
      await store.close();
      return;
    }

    const hash = await passwordLib.hashAsync(newPassword);
    await store.setAdminPassword(target.adminId, hash);
    // 改密后清掉失败计数，避免历史锁定把新密码也挡住
    await store.clearLoginFailure(target.adminId).catch(function () {});
    await store.runInScope(function (d) {
      writeSystemAudit(
        d,
        '重置管理员密码',
        String(target.adminId),
        target.account,
        { passwordUpdated: true },
        { result: 'success', channel: 'cli' }
      );
    });
    console.log('[admin] 已更新 ' + account + ' 的密码。');
    await store.close();
    return;
  }

  /* ------------------------ 停用 / 删除演示账号 ------------------------ */
  const doDisable = argv.indexOf('--disable-demo') > -1;
  const doDelete = argv.indexOf('--delete-demo') > -1;

  if (doDisable || doDelete) {
    const victims = listing.filter(function (a) {
      return a.seed && NEVER_TOUCH.indexOf(a.account) < 0;
    });

    if (!victims.length) {
      console.log('[admin] 没有需要处置的内置演示账号。');
      await store.close();
      return;
    }

    console.log('[admin] 动作：' + (doDelete ? '删除' : '停用') + '（保留 ' + NEVER_TOUCH.join(', ') + '）');
    victims.forEach(function (a) {
      console.log('  - ' + pad(a.account, 14) + pad(a.roles, 16) +
        (a.shopId ? '绑定店铺 ' + a.shopId : '未绑店'));
    });

    if (doDelete) {
      console.log('');
      console.log('⚠️  删除前请确认这些账号没有被业务数据引用：');
      console.log('   · 商家账号被 shops.owner_admin_id 引用 → 删除后该店无人可管');
      console.log('   · 停用（--disable-demo）能保留关联，随时可恢复，通常更合适');
    }

    if (!APPLY) {
      console.log('\n[admin] 预演，未改动。确认后加 --apply 执行。');
      await store.close();
      return;
    }

    const names = victims.map(function (a) { return a.account; });
    await store.runInScope(function (d) {
      const keep = (d.adminUsers || []).filter(function (a) {
        return names.indexOf(a.account) < 0;
      });
      if (doDelete) {
        d.adminUsers = keep;
        // 同步清掉角色关联，避免留下指向不存在账号的孤儿行
        d.adminRoles = (d.adminRoles || []).filter(function (r) {
          return keep.some(function (a) { return String(a.adminId) === String(r.adminId); });
        });
        // 店铺归属清零，避免 ownerAdminId 指向已删账号
        (d.shops || []).forEach(function (s) {
          const owner = d.adminUsers.some(function (a) { return String(a.adminId) === String(s.ownerAdminId); });
          if (!owner) s.ownerAdminId = 0;
        });
      } else {
        /**
         * 停用 + 密码随机化。
         *
         * 只置 status=0 不够：app.js 的弱密码自检不区分启用状态，
         * 停用账号会继续在启动日志里刷「仍使用弱密码 → 必须修改」，
         * 上线当天很容易被当成没清理干净。
         * 这里顺手把密码换成随机值 —— 谁都不知道，将来真要恢复必须重新设密，
         * 符合「演示口令不能留在生产库」的要求。
         */
        (d.adminUsers || []).forEach(function (a) {
          if (names.indexOf(a.account) > -1) {
            a.status = 0;
            a.password = randomHash();
          }
        });
      }
      victims.forEach(function (a) {
        writeSystemAudit(
          d,
          doDelete ? '删除演示账号' : '停用演示账号',
          String(a.adminId),
          a.account,
          { status: a.status },
          doDelete
            ? { deleted: true }
            : { status: 0, passwordRandomized: true, channel: 'cli' }
        );
      });
    });

    console.log('[admin] 已' + (doDelete ? '删除' : '停用') + ' ' + names.length + ' 个账号：' + names.join(', '));
    if (doDelete) console.log('[admin] 店铺归属已同步清零的请重新指定负责人。');
    await store.close();
    return;
  }

  console.error('[admin] 未知参数。用 --list 查看账号，或 --help 看用法。');
  await store.close();
  process.exit(1);
}

main().catch(function (e) {
  console.error('[admin] 失败：' + e.message);
  process.exit(1);
});

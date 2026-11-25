#!/usr/bin/env node
/**
 * openid 认领开关专项（P1-4，2026-11-25）
 *
 * 背景：`mpLogin` 有一条「首个登录者继承库里第一个 openid 为空的用户」的捷径，
 * 目的是保住演示数据挂在 userId 1 上。风险是它等于**账号接管**：
 * 预置用户通常带订单、地址、爱心值，谁先扫码谁拿走；而开关的默认值原来靠
 * `NODE_ENV === 'production'` 严格相等兜底 —— 容器漏写 NODE_ENV 就默认开着。
 *
 * 三条断言，对应三处收紧：
 *   1. 未显式设置 → **不认领**（只认显式 'true'/'1'，不再随 NODE_ENV 变化）
 *   2. 显式开启 + 目标已标记 claimable → 认领成功（演示/e2e 的既有行为不能丢）
 *   3. 显式开启，但目标是「未标记」或「已认证农户」→ 仍然不认领
 *      （人工标记会写错，这条是兜底；顺便证明认领只认标记、不再盲选第一个空 openid）
 *
 * 为什么要起子进程：`ALLOW_OPENID_CLAIM` 在 auth.js **require 时**固化成常量，
 * 同一进程里改 process.env 无效。用子进程才能真实覆盖「配置不同 → 行为不同」。
 *
 * 注意：状态一律以**子进程返回的视图**为准。父进程 require 过 store 之后，
 * jsonStore 把整份数据缓存在模块级 `db` 里，父进程再读快照拿到的是它自己的内存，
 * 不是子进程刚写盘的内容（这一点踩过一次，别改回去）。
 *
 * 用法：node tools/smoke_openid_claim.js
 */

const assert = require('assert');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawnSync } = require('child_process');

const SERVER_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(os.tmpdir(), 'xz-openid-claim-' + Date.now());

process.env.DB_DRIVER = 'json';
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.NODE_ENV = 'test';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
// 父进程只负责准备数据；显式清掉，避免误以为测的是父进程的开关
delete process.env.XZ_ALLOW_OPENID_CLAIM;

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

/** 在子进程里跑一次 mpLogin，返回 {userId, users} */
function loginInChild(openid, allowClaim) {
  const script = [
    'const store = require(' + JSON.stringify(path.join(SERVER_DIR, 'src/store.js')) + ');',
    'const auth = require(' + JSON.stringify(path.join(SERVER_DIR, 'src/auth.js')) + ');',
    'store.init()',
    '  .then(function () {',
    // mpLogin 读写 store；没有 HTTP 层时必须在显式作用域里调用
    '    return store.runInScope(function () { return auth.mpLogin("claim-probe"); });',
    '  })',
    '  .then(function (r) {',
    '    return store.runInScope(function (d) {',
    '      return {',
    '        userId: Number(r.userInfo.userId),',
    '        users: (d.users || []).map(function (u) {',
    '          return { id: Number(u.userId), openid: String(u.openid || "") };',
    '        }),',
    '      };',
    '    });',
    '  })',
    '  .then(function (out) { console.log("RESULT:" + JSON.stringify(out)); })',
    '  .catch(function (e) {',
    '    console.log("RESULT:" + JSON.stringify({ error: String((e && e.message) || e) }));',
    '    process.exitCode = 1;',
    '  });',
  ].join('\n');
  const env = Object.assign({}, process.env, {
    DB_DRIVER: 'json',
    XZ_DATA_DIR: DATA_DIR,
    NODE_ENV: 'test',
    WX_APPID: '',
    WX_SECRET: '',
    XZ_DEMO_OPENID: openid,
  });
  // 开关必须由调用方显式决定：不传 = 环境里就没有这个变量
  if (allowClaim) env.XZ_ALLOW_OPENID_CLAIM = 'true';
  else delete env.XZ_ALLOW_OPENID_CLAIM;

  const r = spawnSync(process.execPath, ['-e', script], {
    cwd: SERVER_DIR, env: env, encoding: 'utf8', timeout: 30000,
  });
  const line = String(r.stdout || '').split(/\r?\n/).filter(function (l) {
    return l.indexOf('RESULT:') === 0;
  })[0];
  if (!line) {
    throw new Error('子进程未产出结果：' + String(r.stdout || '') + String(r.stderr || ''));
  }
  return JSON.parse(line.slice('RESULT:'.length));
}

/** 从子进程视图里取某个用户的 openid */
function openidOf(view, userId) {
  const hit = (view.users || []).filter(function (u) { return Number(u.id) === Number(userId); })[0];
  return hit ? String(hit.openid || '') : null;
}

(async function run() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const store = require(path.join(SERVER_DIR, 'src', 'store.js'));

    // ---- 准备三个「openid 为空」的用户，覆盖三种目标形态 ----
    await store.runInScope(function (d) {
      d.users = (d.users || []).filter(function (u) { return Number(u.userId) === 1; });
      d.users[0].openid = '';
      d.users[0].claimable = true;      // 种子演示账号：显式允许认领
      // 后台手工录入的空白 openid 账号：没有标记，绝不能被继承
      d.users.push({ userId: 2, openid: '', nickname: '后台录入', claimable: false,
        roleTag: '', couponCount: 0, isLogin: false, lovePointBase: 0 });
      // 标记写了 true，但背后是已认证农户 —— 人工标记写错时靠这条兜底
      d.users.push({ userId: 3, openid: '', nickname: '已认证农户', claimable: true,
        roleTag: '', couponCount: 0, isLogin: false, lovePointBase: 0 });
      d.farmerProfiles = (d.farmerProfiles || []).filter(function (f) {
        return Number(f.userId) !== 3;
      });
      d.farmerProfiles.push({
        farmerId: 9901, userId: 3, name: '已认证农户', certStatus: 1, region: [], regionText: '',
      });
      d.merchantMembers = [];
    });

    // ---- 用例 1：未显式设置 → 不认领 ----
    const noFlag = loginInChild('demo_openid_case_no_flag', false);
    assert.strictEqual(noFlag.error, undefined, '登录不应报错：' + noFlag.error);
    assert.notStrictEqual(noFlag.userId, 1, '未显式开启时绝不能认领预置用户');
    assert.strictEqual(openidOf(noFlag, 1), '', '未开启认领时，预置用户的 openid 必须保持为空');
    ok('XZ_ALLOW_OPENID_CLAIM 未设置 → 不认领，新建用户 userId=' + noFlag.userId);

    // ---- 用例 2：显式开启 + 已标记 → 认领 userId 1 ----
    const claimed = loginInChild('demo_openid_case_claimed', true);
    assert.strictEqual(claimed.error, undefined, '登录不应报错：' + claimed.error);
    assert.strictEqual(claimed.userId, 1, '显式开启时应认领标记为 claimable 的预置用户');
    assert.strictEqual(openidOf(claimed, 1), 'demo_openid_case_claimed', '认领后必须回写 openid');
    ok('显式开启 + claimable=true → 认领成功（userId 1，演示数据不丢）');

    // ---- 用例 3：显式开启，但目标是「未标记」/「已认证农户」→ 依然不认领 ----
    const skipped = loginInChild('demo_openid_case_skipped', true);
    assert.strictEqual(skipped.error, undefined, '登录不应报错：' + skipped.error);
    assert.notStrictEqual(skipped.userId, 2, '未标记 claimable 的空白 openid 账号不能被认领');
    assert.notStrictEqual(skipped.userId, 3, '已认证农户不能被认领（背后是真实商户身份）');
    assert.strictEqual(openidOf(skipped, 2), '', 'userId 2 的 openid 必须保持为空');
    assert.strictEqual(openidOf(skipped, 3), '', 'userId 3 的 openid 必须保持为空');
    ok('已开启认领时，未标记账号与已认证农户仍被排除 → 新建用户 userId=' + skipped.userId);

    console.log('========================================================');
    console.log('全部通过 ✅ 共 ' + passed + ' 项断言');
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
    process.exit(0);
  } catch (e) {
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
    try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (err) {}
    process.exit(1);
  }
})();

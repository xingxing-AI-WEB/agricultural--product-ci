#!/usr/bin/env node
/**
 * 生产配置护栏验证（2026-11-20，审计 004）。
 *
 * 验证「配置错了就起不来」这条防线真的在进程启动路径上，而不是躺在某个
 * 需要人记得去跑的手动脚本里。四个场景：
 *
 *   1. 生产 + 演示自动过审        → 退出码 1，输出点名 XZ_DEMO_AUTO_CERT
 *   2. 生产 + 缺 JWT 密钥          → 退出码 1，输出点名 XZ_JWT_SECRET
 *   3. 生产 + 体验版模拟支付       → 退出码 1，输出点名 XZ_EXPERIENCE_PAY
 *   4. 测试环境 + 同样开关         → 必须能正常启动（不能把本地联调堵死）
 *   5. 生产 + 账号仍是默认密码     → 退出码 1，输出点名「弱密码」
 *   6. 生产 + 默认密码 + 显式放行  → 降级为告警（老环境升级不被误杀）
 *   7. 生产 + openid 认领开启      → 退出码 1，输出点名 XZ_ALLOW_OPENID_CLAIM（P1-4）
 *
 * 场景 5/6 是 2026-11-20 按上线清单执行时补的：种子账号统一 123456，
 * 而运营端是公网登录入口，带默认密码上线等于把后台交出去。
 *
 * 用法：cd server && node tools/check_prod_guards.js
 * 输出：7/7 PASS 且退出码 0
 */
const { spawnSync, spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const SERVER_DIR = path.resolve(__dirname, '..');
const ENTRY = ['./src/app.js'];
/* 64 位，够长，专供本脚本使用；不是任何环境的真实密钥 */
const VALID_JWT = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) {
    passed += 1;
    console.log('  [PASS] ' + name);
  } else {
    failed += 1;
    console.log('  [FAIL] ' + name + (detail ? ' → ' + detail : ''));
  }
}

/** 干净的临时数据目录，避免动到开发库 */
function tempEnv(extra) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xz-guard-'));
  const env = Object.assign({}, process.env, {
    XZ_DATA_DIR: dataDir,
    /* 本脚本验证其它生产护栏；JSON 驱动护栏由 scenarioProdJsonGuard 单独覆盖 */
    XZ_ALLOW_JSON_PROD: 'true',
    /* 支付模式显式给 mock：本机 .env 可能配了 wechat，不覆盖会去打真实微信 */
    XZ_PAY_MODE: 'mock',
  }, extra);
  return env;
}

/** 起一个会自己退出的场景（配置不合规） */
function runAndExit(env) {
  const r = spawnSync(process.execPath, ENTRY, {
    cwd: SERVER_DIR,
    env: env,
    encoding: 'utf8',
    timeout: 20000,
  });
  return {
    code: r.status,
    out: String(r.stdout || '') + String(r.stderr || ''),
  };
}

/* ---------------- 场景 1：生产 + 演示自动过审 ---------------- */
(function scenarioDemoCert() {
  const r = runAndExit(tempEnv({
    NODE_ENV: 'production',
    PORT: '18081',
    XZ_JWT_SECRET: VALID_JWT,
    XZ_DEMO_AUTO_CERT: 'true',
  }));
  check('生产 + XZ_DEMO_AUTO_CERT=true 拒绝启动',
    r.code === 1 && /XZ_DEMO_AUTO_CERT/.test(r.out) && /拒绝启动/.test(r.out),
    'exit=' + r.code + (r.code === 1 ? '' : ' 预期 1'));
})();

/* ---------------- 场景 2：生产 + 缺 JWT 密钥 ---------------- */
(function scenarioNoJwt() {
  const r = runAndExit(tempEnv({
    NODE_ENV: 'production',
    PORT: '18082',
    XZ_JWT_SECRET: '',
  }));
  check('生产 + 缺 XZ_JWT_SECRET 拒绝启动',
    r.code === 1 && /XZ_JWT_SECRET/.test(r.out),
    'exit=' + r.code);
})();

/* ---------------- 场景 3：生产 + 体验版模拟支付 ---------------- */
(function scenarioExperiencePay() {
  const r = runAndExit(tempEnv({
    NODE_ENV: 'production',
    PORT: '18083',
    XZ_JWT_SECRET: VALID_JWT,
    XZ_EXPERIENCE_PAY: 'true',
  }));
  check('生产 + XZ_EXPERIENCE_PAY=true 拒绝启动',
    r.code === 1 && /XZ_EXPERIENCE_PAY/.test(r.out),
    'exit=' + r.code);
})();

/* ---------------- 场景 5：生产 + 账号仍是默认密码 ---------------- */
(function scenarioWeakPassword() {
  /*
   * 临时数据目录由 buildSeed 灌种子，种子账号密码统一 123456 —— 天然满足本场景，
   * 不需要连数据库，也不会碰到任何真实环境。
   */
  const r = runAndExit(tempEnv({
    NODE_ENV: 'production',
    PORT: '18085',
    XZ_JWT_SECRET: VALID_JWT,
  }));
  check('生产 + 账号默认密码 拒绝启动',
    r.code === 1 && /弱密码/.test(r.out) && /生产环境禁止带默认密码启动/.test(r.out),
    'exit=' + r.code);
})();

/* ---------------- 场景 6：显式放行后降级为告警 ---------------- */
(function scenarioWeakPasswordAllowed() {
  const r = runAndExit(tempEnv({
    NODE_ENV: 'production',
    PORT: '18086',
    XZ_JWT_SECRET: VALID_JWT,
    XZ_ALLOW_WEAK_ADMIN_PASSWORD: 'true',
  }));
  /*
   * 这里不要求进程「能启动」：生产环境同时把支付模式压成了 mock（见 tempEnv 注释），
   * 那一项本身就是 fatal，进程仍会退出。本场景只验证一条 —— 弱密码已从 fatal
   * 降级成「放行」告警，不再出现在拒绝启动的名单里。
   */
  check('生产 + 默认密码 + 显式放行 → 降级为告警',
    /已用 XZ_ALLOW_WEAK_ADMIN_PASSWORD 放行/.test(r.out) &&
      !/弱密码[^\n]*生产环境禁止带默认密码启动/.test(r.out),
    'exit=' + r.code);
})();

/* ---------------- 场景 7：生产 + openid 认领（P1-4，2026-11-25） ---------------- */
(function scenarioOpenidClaim() {
  const r = runAndExit(tempEnv({
    NODE_ENV: 'production',
    PORT: '18087',
    XZ_JWT_SECRET: VALID_JWT,
    XZ_ALLOW_OPENID_CLAIM: 'true',
  }));
  check('生产 + XZ_ALLOW_OPENID_CLAIM=true 拒绝启动',
    r.code === 1 && /XZ_ALLOW_OPENID_CLAIM/.test(r.out) && /拒绝启动/.test(r.out),
    'exit=' + r.code);
})();

/* ---------------- 场景 8：生产 + JSON 驱动未显式放行 ---------------- */
(function scenarioProdJsonGuard() {
  const r = runAndExit(tempEnv({
    NODE_ENV: 'production',
    PORT: '18088',
    XZ_JWT_SECRET: VALID_JWT,
    XZ_ALLOW_JSON_PROD: '',
  }));
  check('生产 + JSON 驱动未显式放行拒绝启动',
    r.code === 1 && /DB_DRIVER=json/.test(r.out) && /生产环境禁止/.test(r.out),
    'exit=' + r.code);
})();

/* ---------------- 场景 4：测试环境必须能起来 ---------------- */
(function scenarioTestBoots() {
  const child = spawn(process.execPath, ENTRY, {
    cwd: SERVER_DIR,
    env: tempEnv({
      NODE_ENV: 'test',
      PORT: '18084',
      XZ_DEMO_AUTO_CERT: 'true',
      XZ_DEMO_AUTO_SHIP: 'true',
    }),
  });
  let out = '';
  let settled = false;
  const finish = function (ok, detail) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    try { child.kill(); } catch (e) {}
    check('测试环境 + 演示开关 → 仍能正常启动', ok, detail);
    report();
  };
  const timer = setTimeout(function () {
    finish(false, '8 秒内未打印启动横幅');
  }, 8000);
  const onData = function (buf) {
    out += String(buf);
    if (/后端服务已启动/.test(out)) finish(true);
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('exit', function (code) {
    if (!settled) finish(false, '进程提前退出 code=' + code);
  });
})();

function report() {
  console.log('');
  console.log(passed + '/' + (passed + failed) + ' PASS');
  if (failed) {
    console.log('有场景未通过：生产护栏失效或本地联调被误杀，务必先修。');
    process.exit(1);
  }
  process.exit(0);
}

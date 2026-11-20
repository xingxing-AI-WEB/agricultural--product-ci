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
 *
 * 用法：cd server && node tools/check_prod_guards.js
 * 输出：4/4 PASS 且退出码 0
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

// 账号安全自测：密码哈希 / 一步登录 / 登录失败锁定 / 明文自动升级
//
// 用法：node tools/smoke_security.js        （默认用 server/.env 的驱动）

const assert = require('assert');
const path = require('path');
const os = require('os');

// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
// 兼容旧的 `--mysql` 参数：等价于 SMOKE_DRIVER=mysql
if (process.argv.indexOf('--mysql') > -1) process.env.SMOKE_DRIVER = 'mysql';
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = path.join(os.tmpdir(), 'xz-sec-' + Date.now());
process.env.PORT = '8791';
process.env.XZ_JWT_SECRET = 'security-smoke';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉。
// 与上面的空 appid 是两道保险（撞上 .env 被动加载时 forceDemo 仍然生效）。
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';

const BASE = 'http://127.0.0.1:8791';
let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

function sleep(ms) {
  return new Promise(function (r) { setTimeout(r, ms); });
}

async function api(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, {
    method: method,
    headers: headers,
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json = await res.json();
  return { code: json.code, message: json.message, data: json.data };
}

async function login(account, password) {
  return api('POST', '/api/admin/auth/login', { account: account, password: password });
}

(async function run() {
  const passwordLib = require('../src/password');
  const store = require('../src/store');
  const seed = require('../src/seed');

  try {
    // MySQL 下先重灌种子：锁定计数/建号状态必须从确定状态开始
    await harness.prepare();
    const app = require('../src/app');
    await sleep(800);
    console.log('账号安全自测（驱动：' + (USE_MYSQL ? 'mysql' : 'json') + '）');
    console.log('========================================================');
    console.log('① 密码哈希（scrypt）');

    const h = passwordLib.hash('Abcd1234');
    assert.ok(h.indexOf('scrypt$') === 0, '哈希格式应为 scrypt$N$r$p$salt$key');
    assert.ok(passwordLib.verify('Abcd1234', h), '正确密码应校验通过');
    assert.ok(!passwordLib.verify('Abcd1235', h), '错误密码应校验失败');
    assert.notStrictEqual(passwordLib.hash('Abcd1234'), passwordLib.hash('Abcd1234'), '每次哈希应使用不同随机盐');
    ok('scrypt 加盐哈希：格式正确 / 校验正确 / 同密码两次哈希不同（抗彩虹表）');

    assert.ok(!passwordLib.checkPolicy('123456').ok, '弱口令应被策略拒绝');
    assert.ok(!passwordLib.checkPolicy('abcdefgh').ok, '纯字母应被策略拒绝');
    assert.ok(passwordLib.checkPolicy('Abcd1234').ok, '字母+数字且≥8位应通过');
    ok('口令强度策略：≥8 位且字母+数字（' + passwordLib.checkPolicy('123456').message + '）');

    assert.ok(passwordLib.verify('123456', '123456'), '历史明文密码应可校验（兼容迁移）');
    assert.ok(passwordLib.needsUpgrade('123456'), '明文应被标记为待升级');
    assert.ok(!passwordLib.needsUpgrade(h), '哈希不应再升级');
    ok('历史明文兼容 + 自动升级标记');


    console.log('========================================================');
    console.log('③ 登录：真实哈希校验（MFA 已下线，一步登录）');

    const superLogin = await login('superadmin', '123456');
    assert.strictEqual(superLogin.code, 0, '正确密码应直接登录：' + superLogin.message);
    assert.strictEqual(superLogin.data.mfaRequired, undefined, 'MFA 已下线，不应再要求动态口令');
    assert.ok(superLogin.data.token, '登录成功应直接返回 token');
    ok('超管一步登录成功：密码哈希校验通过 → 直接签发 token（无动态码）');

    const goneMfa = await api('POST', '/api/admin/auth/mfa', { mfaToken: 'x', code: '123456' });
    assert.notStrictEqual(goneMfa.code, 0, '动态码接口应已移除');
    ok('动态码接口已移除：' + goneMfa.message);

    const goneBinding = await api('GET', '/api/admin/auth/mfa-binding', null, superLogin.data.token);
    assert.notStrictEqual(goneBinding.code, 0, '动态口令绑定接口应已移除');
    ok('绑定接口已移除：' + goneBinding.message);

    console.log('========================================================');
    console.log('④ 登录失败锁定');

    const locked = [];
    for (let i = 0; i < 5; i++) {
      const r = await login('operator', 'wrong-password');
      locked.push(r);
    }
    assert.ok(locked.every(function (r) { return r.code !== 0; }), '错误密码应全部失败');
    const sixth = await login('operator', '123456');
    // P1-11（2026-11-04）：锁定改用专用码 40105，不再与「商品不存在 40004」混用
    assert.strictEqual(sixth.code, 40105, '连续 5 次失败后即使密码正确也应被锁定（40105）');
    ok('连续 5 次失败 → 账号锁定 15 分钟（' + sixth.message + '）');

    // 解锁后应可正常登录（直连驱动层重置锁定状态，模拟管理员解锁）
    if (USE_MYSQL) {
      const mysqlStore = require('../src/drivers/mysqlStore');
      await mysqlStore.query('UPDATE `admin_users` SET `fail_count` = 0, `locked_until` = 0 WHERE `account` = ?', ['operator']);
    } else {
      const jsonStore = require('../src/drivers/jsonStore');
      const d = await jsonStore.runInScope(function (data) {
        data.adminUsers.forEach(function (a) { if (a.account === 'operator') { a.failCount = 0; a.lockedUntil = 0; } });
        return data;
      });
      assert.ok(d);
    }
    const afterUnlock = await login('operator', '123456');
    assert.strictEqual(afterUnlock.code, 0, '解锁后应可正常登录');
    ok('锁定解除后恢复正常登录');

    console.log('========================================================');
    console.log('⑤ 库内不落明文（抽查）');

    const sc = await store.readScope();
    sc.data.adminUsers.forEach(function (a) {
      assert.ok(String(a.password).indexOf('scrypt$') === 0, '账号 ' + a.account + ' 的密码应为哈希');
    });
    ok('全部 ' + sc.data.adminUsers.length + ' 个账号密码均为 scrypt 哈希，库内无明文');

    console.log('========================================================');
    console.log('⑥ 多用户登录与数据隔离（A3，2026-10-28）');

    // multi: 前缀 → openid 稳定映射（同 code 恒同用户），真实微信 code 不含冒号不会命中
    async function mpLogin(code) {
      const r = await api('POST', '/api/mp/auth/login', { code: code });
      assert.strictEqual(r.code, 0, '登录 ' + code + ' 应成功：' + r.message);
      return r.data;
    }
    const alice = await mpLogin('multi:sec-alice');
    const bob = await mpLogin('multi:sec-bob');
    assert.ok(alice.userInfo.userId !== bob.userInfo.userId, '不同 openid 必须得到不同 userId');
    const again = await mpLogin('multi:sec-alice');
    assert.strictEqual(again.userInfo.userId, alice.userInfo.userId, '同 openid 再次登录必须回到同一用户');
    ok('多用户建号与复登：alice=' + alice.userInfo.userId + ' / bob=' + bob.userInfo.userId + '（互不串号）');

    // 数据隔离：alice 的地址 bob 看不到
    await api('POST', '/api/mp/address/save', {
      name: 'alice专属', phone: '13800009999',
      region: '湖南省 长沙市 岳麓区', detail: '隔离测试 1 号', isDefault: 1,
    }, alice.token);
    const bobAddrs = await api('GET', '/api/mp/address/list', null, bob.token);
    assert.strictEqual(bobAddrs.code, 0);
    assert.ok((bobAddrs.data || []).every(function (a) { return a.name !== 'alice专属'; }),
      'bob 的地址簿不得出现 alice 的地址');
    ok('地址簿按 userId 隔离（bob 看不到 alice 的地址）');

    // 预置用户认领：openid 为空的种子用户被首个普通登录继承（保住 userId=1 的演示语义）
    const claim = await mpLogin('plain_code_claim');
    assert.strictEqual(claim.userInfo.userId, 1, '首个普通登录应认领预置用户 userId=1');
    ok('预置用户认领：普通登录继承 userId=1（演示数据不漂移）');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
    if (app && app.close) app.close();
    await harness.close();
    process.exit(0);
  } catch (e) {
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
    try { await harness.close(); } catch (e2) {}
    process.exit(1);
  }
})();

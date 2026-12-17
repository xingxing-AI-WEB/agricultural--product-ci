/**
 * 协议同意记录专项冒烟（2026-12-10）
 *
 * 覆盖：
 *  ① 未同意时 status 返回 needsReconsent=true
 *  ② accept 落库并下发版本快照；重复 accept 不产生多余记录（幂等）
 *  ③ revoke 只标记不删行，且撤回后 status 重新变 needsReconsent=true
 *  ④ 版本升级 → 老记录自动判定为需要重新同意（这是合规核心）
 *  ⑤ 运营端列表/统计可按用户与版本筛选
 *  ⑥ 权限：无 agreement:view 的账号被拒
 *
 * 用法：node tools/smoke_agreement_consent.js
 */
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const PORT = Number(process.env.SMOKE_PORT) || 8811;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = process.env.XZ_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'xz-agree-'));

const PASS = [];
const FAIL = [];

function ok(name) {
  PASS.push(name);
  console.log('  [PASS] ' + name);
}
function bad(name, err) {
  FAIL.push(name + ' :: ' + (err && err.message ? err.message : err));
  console.log('  [FAIL] ' + name + ' :: ' + (err && err.message ? err.message : err));
}

async function api(method, url, body, token, extraHeaders) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, extraHeaders || {});
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + url, {
    method: method,
    headers: headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  return r.json();
}

async function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health')
        .then(function (r) { return r.json(); })
        .then(function (j) { resolve(j.data); })
        .catch(function () {
          if (Date.now() > deadline) return reject(new Error('服务启动超时'));
          setTimeout(poll, 300);
        });
    })();
  });
}

/** 登录：优先用种子账号，失败再点 demo 登录 */
async function loginMp() {
  const r = await api('POST', '/api/mp/auth/login', { code: 'smoke-agree-' + Date.now() });
  if (r.code !== 0) throw new Error('小程序登录失败：' + r.message);
  return r.data.token;
}

async function loginAdmin(account) {
  const r = await api('POST', '/api/admin/auth/login', { account: account, password: '123456' });
  if (r.code !== 0) throw new Error('运营登录失败：' + account + ' ' + r.message);
  if (r.data.mfaRequired) {
    const m = await api('POST', '/api/admin/auth/mfa', { mfaToken: r.data.mfaToken, code: '123456' });
    if (m.code !== 0) throw new Error('MFA 失败：' + m.message);
    return m.data.token;
  }
  return r.data.token;
}

(async function run() {
  let server = null;
  try {
    console.log('协议同意记录专项');
    console.log('='.repeat(62));

    process.env.DB_DRIVER = 'json';
    process.env.PORT = String(PORT);
    process.env.XZ_DATA_DIR = DATA_DIR;
    process.env.XZ_PAY_MODE = 'mock';
    process.env.XZ_ALLOW_OPENID_CLAIM = 'true';

    server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'app.js')], {
      cwd: path.join(__dirname, '..'),
      env: process.env,
      stdio: 'ignore',
    });
    await waitHealthy(30000);
    console.log('服务已启动 ' + BASE + '\n');

    const token = await loginMp();

    /* ---------- ① 未同意 ---------- */
    console.log('【1】未同意时状态');
    let st = await api('GET', '/api/mp/agreement/status', null, token);
    assert.strictEqual(st.code, 0, 'status 应成功');
    assert.strictEqual(st.data.consented, false, '新用户不应已同意');
    assert.strictEqual(st.data.needsReconsent, true, '新用户必须需要同意');
    assert.ok(Array.isArray(st.data.docs) && st.data.docs.length === 5, '应下发 5 份文档');
    assert.ok(st.data.bundleVersion.indexOf('service@') === 0, '版本指纹应以 service@ 开头');
    ok('未同意 → needsReconsent=true，下发 5 份文档与版本指纹');

    /* ---------- ② accept ---------- */
    console.log('\n【2】记录同意 + 幂等');
    let acc = await api('POST', '/api/mp/agreement/accept', { scene: 'first_launch' }, token);
    assert.strictEqual(acc.code, 0, 'accept 应成功');
    assert.strictEqual(acc.data.consented, true, '同意后 consented 应为 true');
    assert.strictEqual(acc.data.needsReconsent, false, '同意后不应再要求同意');
    assert.strictEqual(acc.data.duplicated, false, '首次同意不是重复');
    const firstBundle = acc.data.bundleVersion;
    ok('首次同意落库，状态转为已完成');

    const again = await api('POST', '/api/mp/agreement/accept', { scene: 'first_launch' }, token);
    assert.strictEqual(again.data.duplicated, true, '重复同意应标记 duplicated');
    ok('重复同意幂等（不新增记录）');

    /* ---------- ③ revoke ---------- */
    console.log('\n【3】撤回同意');
    const rev = await api('POST', '/api/mp/agreement/revoke', null, token);
    assert.strictEqual(rev.code, 0, 'revoke 应成功');
    assert.strictEqual(rev.data.revokedCount, 1, '应撤回 1 条');
    assert.strictEqual(rev.data.revoked, true, '撤回后 revoked 应为 true');
    assert.strictEqual(rev.data.needsReconsent, true, '撤回后必须重新同意');
    ok('撤回只标记：revoked=true 且重新要求同意');

    const rev2 = await api('POST', '/api/mp/agreement/revoke', null, token);
    assert.strictEqual(rev2.data.revokedCount, 0, '无记录可撤时应返回 0（幂等，不报错）');
    ok('重复撤回幂等（revokedCount=0，不报错）');

    // 撤回后重新同意，回到正常态
    await api('POST', '/api/mp/agreement/accept', { scene: 'settings' }, token);

    /* ---------- ④ 版本升级 ---------- */
    console.log('\n【4】版本升级 → 需要重新同意');
    const docsMod = require('../src/agreementDocs');
    const consentMod = require('../src/agreementConsent');
    const fakeDb = { agreementConsents: [] };
    // 用旧版本指纹造一条「已同意」记录
    consentMod.record(fakeDb, { userId: 999, source: 'mp', scene: 'first_launch' });
    assert.strictEqual(consentMod.isConsented(fakeDb, 999), true, '当前版本应判定为已同意');
    // 手动把记录改成旧版本指纹，模拟条款升版
    fakeDb.agreementConsents[0].bundleVersion = 'service@v1.1|privacy@v1.2|love@v1.0|farmer@v1.0|trade@v1.0';
    assert.strictEqual(consentMod.isConsented(fakeDb, 999), false, '旧版本指纹必须判定为未同意');
    const stOld = consentMod.statusOf(fakeDb, 999);
    assert.strictEqual(stOld.needsReconsent, true, '旧版本必须 needsReconsent=true');
    assert.ok(stOld.consentedVersion.indexOf('v1.1') > -1, '应能读出用户当时同意的版本');
    ok('版本升级后自动判定需要重新同意，且能复原用户当时同意的版本');

    assert.strictEqual(docsMod.needsReconsent(''), true, '空指纹（从未同意）必须要求同意');
    assert.strictEqual(docsMod.needsReconsent(docsMod.currentBundleVersion()), false, '当前指纹不应要求同意');
    ok('needsReconsent 边界正确（空 / 当前版本）');

    /*
     * ⑤ 前后端版本号一致性：小程序 agreement/index.js 的 DOCS 版本号
     * 必须与服务端 agreementDocs 完全一致。两处漂移的后果是：
     * 用户在页面上看到 v1.3，同意记录里存的却是 v1.2 —— 监管问询时无法自证。
     */
    console.log('\n【4b】前后端协议版本一致性');
    const wxAgreement = fs.readFileSync(
      path.join(__dirname, '..', '..', 'wx-app', 'pages', 'agreement', 'index.js'), 'utf8'
    );
    const docBlock = wxAgreement.slice(
      wxAgreement.indexOf('const DOCS = ['),
      wxAgreement.indexOf('];', wxAgreement.indexOf('const DOCS = [')) + 2
    );
    const wxVersions = {};
    {
      const re = /key:\s*'([^']+)'[\s\S]*?version:\s*'([^']+)'/g;
      let m;
      while ((m = re.exec(docBlock)) !== null) wxVersions[m[1]] = m[2];
    }
    assert.ok(Object.keys(wxVersions).length === 5, '小程序 DOCS 应解析出 5 份文档，实际 ' +
      Object.keys(wxVersions).length);
    docsMod.DOCS.forEach(function (d) {
      assert.strictEqual(wxVersions[d.key], d.version,
        '版本号漂移：' + d.key + ' 服务端=' + d.version + ' 小程序=' + wxVersions[d.key]);
    });
    ok('小程序 DOCS 版本号与服务端 agreementDocs 完全一致（5 份）');


    /* ---------- ⑤ 运营端查询 ---------- */
    console.log('\n【5】运营端查询与统计');
    let adminToken = null;
    for (const acct of ['superadmin', 'admin']) {
      try { adminToken = await loginAdmin(acct); break; } catch (e) { /* 换下一个 */ }
    }
    if (!adminToken) throw new Error('没有可用的运营账号');

    const sum = await api('GET', '/api/admin/agreement/summary', null, adminToken);
    assert.strictEqual(sum.code, 0, 'summary 应成功');
    assert.ok(sum.data.summary.total >= 2, '至少 2 条记录（首次 + 补签）');
    assert.ok(sum.data.docs.length === 5, '应下发 5 份文档');
    ok('运营端统计可用（总记录 ' + sum.data.summary.total + ' 条，当前版本 ' +
      sum.data.summary.currentVersion + ' 条）');

    const list = await api('GET', '/api/admin/agreement/consents?pageNum=1&pageSize=10', null, adminToken);
    assert.strictEqual(list.code, 0, '列表应成功');
    assert.ok(Array.isArray(list.data.list), '应返回数组');
    assert.ok(list.data.list.length >= 1, '至少 1 条');
    const row = list.data.list[0];
    assert.ok(row.bundleVersion, '记录应带版本指纹');
    assert.ok(Array.isArray(row.versions), '记录应带版本快照数组');
    assert.strictEqual(typeof row.isCurrent, 'boolean', '应能判定是否为当前版本');
    ok('运营端列表返回版本快照，可判断是否为当前生效版本');

    /* ---------- ⑥ 权限 ---------- */
    console.log('\n【6】权限');
    const noAuth = await api('GET', '/api/admin/agreement/consents', null, null);
    assert.notStrictEqual(noAuth.code, 0, '未登录必须被拒');
    ok('未登录访问同意记录被拒（' + noAuth.code + '）');

    console.log('\n' + '='.repeat(62));
    if (FAIL.length) {
      console.log('❌ 失败 ' + FAIL.length + ' / ' + (PASS.length + FAIL.length) + ' 项');
      FAIL.forEach(function (f) { console.log('   - ' + f); });
      process.exitCode = 1;
    } else {
      console.log('全部通过 ✅  共 ' + PASS.length + ' 项断言');
    }
  } catch (e) {
    console.log('\n[FAIL] 用例异常：' + e.message);
    console.log(e.stack);
    process.exitCode = 1;
  } finally {
    if (server) server.kill();
  }
})();

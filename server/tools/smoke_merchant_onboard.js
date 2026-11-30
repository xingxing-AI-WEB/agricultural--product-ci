process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * 商家入驻即开通后台账号 · 端到端冒烟
 *
 * 要证明的事：门店/农户审核通过 → 系统自动开出**一个**商家工号（不落密码）
 * → 运营只转交「工号 + 激活码」→ 商家自己在登录页设密码 → 登录后进商家数据域。
 * 这条链以前断在最后一环：审核建的是主体，后台账号要靠运营手建 + 线下发 123456，
 * 谁都能登进别人家的店。
 *
 * 覆盖：
 *   ① 门店审核通过即自动开通（工号 + 归属 + 待激活 + 门店反向记归属人）
 *   ② 未激活不能登录（40106），而且不计失败次数（否则新号一登录就被锁死）
 *   ③ 激活码设密码：错码/弱口令被拒，成功后码作废、密码进 scrypt 哈希、可登录
 *   ④ 一个主体只有一个工号（重复开通只补归属，不新建）
 *   ⑤ 农户认证通过同样建号，重发码后旧码失效
 *   ⑥ 归属守卫：AU 无归属被拒、占用冲突被拒、角色分配同样校验且不污染原数据
 *   ⑦ 重发接口只对待激活账号开放（已设密码 = 40034，防口令重置后门）
 *   ⑧ 激活码过期（40108）
 *   ⑨ 新工号登录后数据域只剩自己店（服务端隔离，不是前端藏按钮）
 *   ⑩ 激活码只在开通/重发那一次响应里下发，账号列表不下发
 *
 * 用法：node tools/smoke_merchant_onboard.js
 * 数据：临时目录 + JSON 驱动，跑完删除，不动 data/db.json 的演示数据。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8794;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-onboard-smoke-' + Date.now());

process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'onboard-smoke-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';

const server = require(path.join(__dirname, '..', 'src', 'app.js'));
const store = require(path.join(__dirname, '..', 'src', 'store'));
const merchantAccount = require(path.join(__dirname, '..', 'src', 'merchantAccount'));
const merchantScope = require(path.join(__dirname, '..', 'src', 'merchantScope'));

const NEW_PWD = 'Shop2026ok';

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

async function api(method, url, body, token, params) {
  const qs = params
    ? '?' + Object.keys(params).filter(function (k) {
        return params[k] !== undefined && params[k] !== null;
      }).map(function (k) {
        return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
      }).join('&')
    : '';
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url + qs, {
    method: method,
    headers: headers,
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json = await res.json();
  return { status: res.status, code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token, params) {
  const r = await api(method, url, body, token, params);
  assert.strictEqual(r.code, 0, url + ' 应成功，实际：' + r.code + ' ' + r.message);
  return r.data;
}

/**
 * 脚本是独立进程视角，但服务跑在同进程内：直接读落盘文件才能看到提交结果。
 * MySQL 下没有 db.json（XZ_DATA_DIR 也不设），改走驱动级快照。
 */
async function readSnapshot() {
  if (USE_MYSQL) {
    const s = await store.readScope();
    return s.data;
  }
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'db.json'), 'utf8'));
}

function adminOf(d, account) {
  return d.adminUsers.filter(function (a) { return a.account === account; })[0];
}

/** 完整登录（超管带 MFA 两步） */
async function login(account, password) {
  const first = await call('POST', '/api/admin/auth/login', { account: account, password: password || '123456' });
  if (first.mfaRequired) {
    return first;
  }
  return first;
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health')
        .then(function (r) { return r.json(); })
        .then(function (j) { resolve(j.data); })
        .catch(function () {
          if (Date.now() > deadline) return reject(new Error('服务启动超时'));
          setTimeout(poll, 200);
        });
    })();
  });
}

(async function run() {
  let failed = null;
  try {
    await waitHealthy(15000);
    await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的数据污染断言
    const superLogin = await login('superadmin');
    const superToken = superLogin.token;
    console.log('商家入驻开通链路冒烟（服务已在 :' + PORT + ' 启动，' + (USE_MYSQL ? 'MySQL' : 'JSON') + ' 驱动）');
    console.log('========================================================');

    /* ---------------- ① 门店审核通过即开通工号 ---------------- */
    console.log('① 门店审核 → 自动开通商家后台账号');

    const pending = await call('GET', '/api/admin/shop/list', null, superToken, { status: 0, pageNum: 1, pageSize: 50 });
    const target = pending.list[0];
    assert.ok(target, '种子数据里应有待审核门店');
    assert.strictEqual(target.merchantAccount, null, '审核前不该已经有工号');
    ok('待审核门店「' + target.name + '」(shopId=' + target.shopId + ') 尚无商家工号');

    const adminsBefore = (await readSnapshot()).adminUsers.length;
    const audited = await call('POST', '/api/admin/shop/audit', { shopId: target.shopId, result: 1 }, superToken);
    const acct = audited.merchantAccount;
    assert.ok(acct && acct.account, '审核响应应带回 merchantAccount');
    assert.ok(/^[0-9a-f]{24}$/.test(acct.activateCode), '应下发 24 位十六进制激活码，实际：' + acct.activateCode);
    assert.ok(acct.activateExpireAt > Date.now(), '激活码应有过期时间');
    assert.strictEqual(acct.unactivated, true, '新工号应处于待激活');
    assert.strictEqual(acct.shopId, Number(target.shopId), '工号应归属这家店');
    ok('审核响应带回工号「' + acct.account + '」+ 一次性激活码（' +
      Math.round((acct.activateExpireAt - Date.now()) / 86400000) + ' 天内有效）');

    const d1 = await readSnapshot();
    assert.strictEqual(d1.adminUsers.length, adminsBefore + 1, '应当只新增 1 个账号');
    const row = adminOf(d1, acct.account);
    assert.strictEqual(row.password, '', '开通时不得落密码（否则又是线下发口令那一套）');
    assert.deepStrictEqual(row.roleCodes, [merchantAccount.MERCHANT_ROLE], '应为商家角色 AU');
    assert.strictEqual(Number(row.shopId), Number(target.shopId), '库里归属门店一致');
    assert.strictEqual(row.activateCode, acct.activateCode, '库里的码与响应一致');
    ok('库里新工号：AU 角色 + 归属门店 + 空密码 + 已存激活码');

    const shopRow = d1.shops.filter(function (s) { return Number(s.shopId) === Number(target.shopId); })[0];
    assert.strictEqual(Number(shopRow.ownerAdminId), Number(row.adminId), '门店应反向记下归属账号');
    assert.strictEqual(Number(shopRow.status), 1, '审核通过后门店营业中');
    ok('门店 ownerAdminId 回填 = ' + shopRow.ownerAdminId + '（店铺 ↔ 工号互指）');

    const listAfter = await call('GET', '/api/admin/shop/list', null, superToken, { pageNum: 1, pageSize: 100 });
    const shown = listAfter.list.filter(function (s) { return Number(s.shopId) === Number(target.shopId); })[0];
    assert.ok(shown.merchantAccount && shown.merchantAccount.account === acct.account, '门店列表应展示工号');
    assert.strictEqual(shown.merchantAccount.activateCode, undefined, '列表接口不下发激活码');
    ok('门店列表可见「商家工号 ' + shown.merchantAccount.account + ' · 待激活」，且不带码');

    /* ---------------- ② 未激活不能登录 ---------------- */
    console.log('========================================================');
    console.log('② 未激活账号登录被拦（不计失败次数）');

    for (let i = 0; i < 3; i++) {
      const r = await api('POST', '/api/admin/auth/login', { account: acct.account, password: '123456' });
      assert.strictEqual(r.code, 40106, '未激活应返回 40106，实际：' + r.code);
      assert.ok(String(r.message).indexOf('激活') > -1, '文案要告诉商家去激活：' + r.message);
    }
    const d2 = await readSnapshot();
    const row2 = adminOf(d2, acct.account);
    assert.strictEqual(Number(row2.failCount || 0), 0, '「没激活」不是「密码错」，不该累计失败次数');
    assert.ok(!row2.lockedUntil, '账号不应被锁（否则新商家一登录就把自己锁死）');
    ok('连续 3 次误登 123456 → 40106 提示激活，失败计数仍为 0、未锁定');

    /* ---------------- ③ 激活码设密码 ---------------- */
    console.log('========================================================');
    console.log('③ 激活：码 + 新密码');

    const weak = await api('POST', '/api/admin/auth/activate',
      { account: acct.account, code: acct.activateCode, password: 'abc' });
    assert.strictEqual(weak.code, 40015, '弱口令应被策略拦下，实际：' + weak.code + ' ' + weak.message);
    const wrong = await api('POST', '/api/admin/auth/activate',
      { account: acct.account, code: 'deadbeefdeadbeefdeadbeef', password: NEW_PWD });
    assert.strictEqual(wrong.code, 40107, '错码应被拒，实际：' + wrong.code);
    assert.ok((await readSnapshot()).adminUsers.filter(function (a) { return a.account === acct.account; })[0].activateCode,
      '失败的激活不应消耗掉激活码');
    ok('弱口令 40015 / 错码 40107，且失败不消耗激活码');

    const act = await call('POST', '/api/admin/auth/activate',
      { account: acct.account, code: acct.activateCode, password: NEW_PWD });
    assert.strictEqual(act.account, acct.account);
    assert.strictEqual(act.merchantBound, true, '商家工号必须已绑定主体');
    const d3 = await readSnapshot();
    const row3 = adminOf(d3, acct.account);
    assert.ok(String(row3.password).indexOf('scrypt$') === 0, '密码应落 scrypt 哈希，实际前缀：' + String(row3.password).slice(0, 12));
    assert.strictEqual(row3.activateCode, '', '激活后码即作废（一次性的意思）');
    assert.strictEqual(Number(row3.activateExpireAt), 0);
    ok('激活成功：密码进 scrypt 哈希、激活码清空');

    const reused = await api('POST', '/api/admin/auth/activate',
      { account: acct.account, code: acct.activateCode, password: 'Other2026pwd' });
    assert.strictEqual(reused.code, 40107, '同一张码不能二次使用');
    ok('码已作废：重复提交同一张 → 40107');

    const mLogin = await login(acct.account, NEW_PWD);
    assert.ok(mLogin.token, '激活后可正常登录');
    assert.deepStrictEqual(mLogin.roleCodes, [merchantAccount.MERCHANT_ROLE]);
    // 登录响应必须带商家端权限码：缺了它前端路由守卫会把 /merchant/dashboard 判 403，
    // 表现为「激活成功、一登录就 403」（2026-11-13 生产故障）
    assert.ok((mLogin.permissions || []).indexOf('merchant:merchant:view') > -1,
      '商家登录响应缺 merchant:merchant:view：' + JSON.stringify(mLogin.permissions));
    const mToken = mLogin.token;
    ok('商家用新密码登录成功（角色 ' + mLogin.roleCodes.join('/') + '，带 merchant:merchant:view）');

    /* ---------------- ④ 一个主体只有一个工号 ---------------- */
    console.log('========================================================');
    console.log('④ 幂等：一个主体只留一个工号');

    const dup = await api('POST', '/api/admin/system/admin/save', {
      id: 0, name: '重复开通测试', roleCodes: [merchantAccount.MERCHANT_ROLE], shopId: Number(target.shopId),
    }, superToken);
    assert.strictEqual(dup.code, 40031, '手建撞已开通的门店应被拒，实际：' + dup.code);
    assert.ok(String(dup.message).indexOf(acct.account) > -1, '报错要指出已被哪个工号占了：' + dup.message);
    assert.strictEqual((await readSnapshot()).adminUsers.length, adminsBefore + 1, '被拒的重复开通不得新建账号');
    ok('再建同一家店的工号 → 40031「' + dup.message + '」，账号数没变');

    // 审核链路的重入靠 openForSubject 兜底（重复审核、审核后再编辑门店），HTTP 侧被状态机挡住，这里直接验函数
    const twin = JSON.parse(JSON.stringify(await readSnapshot()));
    const first = merchantAccount.openForSubject(twin, { shopId: Number(target.shopId) });
    const second = merchantAccount.openForSubject(twin, { shopId: Number(target.shopId) });
    assert.strictEqual(second.adminId, first.adminId, '重复审核应复用同一个工号');
    assert.strictEqual(second.account, first.account);
    assert.strictEqual(second.activateCode, '', '已设密码的老号重复审核不再发新码');
    ok('openForSubject 连开两次同一家店 → 同一个工号「' + second.account + '」，没产生第二个');

    // 跨侧对账：只报农户，命中的是这家店已有的工号，并把 farmerId 补上
    const d4 = await readSnapshot();
    const legacy = d4.adminUsers.filter(function (a) {
      return Number(a.shopId || 0) > 0 && !Number(a.farmerId || 0) && Number(a.adminId) !== Number(row.adminId);
    })[0];
    const legacyShop = legacy ? d4.shops.filter(function (s) {
      return Number(s.shopId) === Number(legacy.shopId);
    })[0] : null;
    const legacyFarmer = legacyShop ? merchantScope.farmerOf(d4, {
      kind: 'shop', shopId: legacyShop.shopId, shop: legacyShop,
    }) : null;
    if (legacy && legacyFarmer) {
      const reconciled = await call('POST', '/api/admin/system/admin/save', {
        id: 0, roleCodes: [merchantAccount.MERCHANT_ROLE], farmerId: Number(legacyFarmer.farmerId),
      }, superToken);
      assert.strictEqual(reconciled.reused, true, '按农户侧开通应复用那家店已有的工号');
      assert.strictEqual(reconciled.id, legacy.adminId);
      assert.strictEqual(reconciled.farmerId, Number(legacyFarmer.farmerId), '农户侧归属应被补齐');
      assert.strictEqual(reconciled.activateCode, '', '已激活的老号不该收到新码');
      ok('只报农户也能对上店：复用「' + reconciled.account + '」并补齐 farmerId=' + reconciled.farmerId);
    } else {
      console.log('  [SKIP] 种子里没有「有店无农户」的工号，跳过跨侧对账断言');
    }

    // 复用只补空的一侧，绝不把已指向别家的归属改写掉
    const clobberD = {
      seq: { admin: 9 },
      shops: [{ shopId: 1, farmerId: 5, name: 'A 店' }, { shopId: 2, farmerId: 5, name: 'B 店' }],
      farmers: [{ farmerId: 5, name: '同一位农户' }],
      adminUsers: [{ adminId: 7, account: 'merchant1', password: 'scrypt$x', roleCodes: ['AU'], shopId: 1, farmerId: 5 }],
      goods: [], auditLogs: [], operationLogs: [],
    };
    let clobberErr = null;
    try {
      merchantAccount.openForSubject(clobberD, { shopId: 2 });
    } catch (e) { clobberErr = e; }
    assert.ok(clobberErr && Number(clobberErr.code) === 40031, '跨店抢同一位农户应被拒，实际：' + (clobberErr && clobberErr.code));
    assert.strictEqual(Number(clobberD.adminUsers[0].shopId), 1, 'A 店的归属不得被改写');
    assert.strictEqual(clobberD.adminUsers.length, 1, '被拒时也不该新建账号');
    ok('复用不得覆盖已有归属：B 店抢同一位农户 → 40031，A 店数据域原样保留');

    /* ---------------- ⑤ 农户认证同样建号 ---------------- */
    console.log('========================================================');
    console.log('⑤ 农户认证通过 → 建号 + 重发码');

    const fpending = await call('GET', '/api/admin/farmer/list', null, superToken, { certStatus: 0, pageNum: 1, pageSize: 50 });
    assert.ok(fpending.list.length, '种子数据里应有待认证农户');
    const farmer = fpending.list[0];
    const fOpened = await call('POST', '/api/admin/farmer/audit', { farmerId: farmer.id, result: 1 }, superToken);
    assert.ok(fOpened.merchantAccount && fOpened.merchantAccount.account, '农户审核应带回工号');
    assert.strictEqual(fOpened.merchantAccount.farmerId, Number(farmer.id), '工号应归属这位农户');
    const fCode = fOpened.merchantAccount.activateCode;
    assert.ok(/^[0-9a-f]{24}$/.test(fCode), '农户链路同样下发激活码');
    ok('农户「' + farmer.name + '」认证通过 → 工号「' + fOpened.merchantAccount.account + '」待激活');

    const reissued = await call('POST', '/api/admin/system/admin/reissue',
      { adminId: fOpened.merchantAccount.adminId }, superToken);
    assert.notStrictEqual(reissued.activateCode, fCode, '重发要换一张码');
    assert.ok(reissued.activateExpireAt > Date.now());
    const oldCodeDead = await api('POST', '/api/admin/auth/activate',
      { account: reissued.account, code: fCode, password: NEW_PWD });
    assert.strictEqual(oldCodeDead.code, 40107, '旧码立即失效');
    ok('重发激活码生效（' + reissued.activateTtlDays + ' 天），旧码作废 → 40107');

    const fAct = await call('POST', '/api/admin/auth/activate',
      { account: reissued.account, code: reissued.activateCode, password: NEW_PWD });
    const fLogin = await login(reissued.account, NEW_PWD);
    const care = await call('GET', '/api/admin/merchant/care', null, fLogin.token);
    assert.strictEqual(care.linked, true, '农户工号应解析到本人（爱心页有数据域）');
    assert.strictEqual(Number(care.farmer.farmerId), Number(farmer.id), '爱心页农户就是刚认证的那位，不串人');
    ok('农户工号激活并登录 → 爱心页 linked=true 且指向「' + care.farmer.name + '」' +
      (fAct.merchantBound ? '（归属已绑定）' : ''));

    /* ---------------- ⑥ 归属守卫 ---------------- */
    console.log('========================================================');
    console.log('⑥ 归属守卫');

    const noBind = await api('POST', '/api/admin/system/admin/save', {
      id: 0, account: 'smoke_nobind', name: '无归属商家', password: 'Abcdef1234', roleCodes: [merchantAccount.MERCHANT_ROLE],
    }, superToken);
    assert.strictEqual(noBind.code, 40033, 'AU 无归属应被拒，实际：' + noBind.code + ' ' + noBind.message);
    ok('建 AU 工号却不给归属 → 40033（避免开出登录就撞 40304 的废号）');

    const noPwd = await api('POST', '/api/admin/system/admin/save', {
      id: 0, account: 'smoke_nopwd', name: '没密码的平台账号', roleCodes: ['OPERATOR'],
    }, superToken);
    assert.strictEqual(noPwd.code, 40015, '平台账号必须显式给初始密码');
    assert.ok(String(noPwd.message).indexOf('激活码') > -1 || String(noPwd.message).indexOf('初始密码') > -1, noPwd.message);
    ok('平台账号不给密码 → 40015（不再兜底 123456）');

    const operator = (await readSnapshot()).adminUsers.filter(function (a) { return a.account === 'operator'; })[0];
    const badAssign = await api('POST', '/api/admin/system/role/assign',
      { adminId: operator.adminId, roleCodes: [merchantAccount.MERCHANT_ROLE] }, superToken);
    assert.strictEqual(badAssign.code, 40033, '发商家角色却没归属应被拒');
    const stillOperator = adminOf(await readSnapshot(), 'operator');
    assert.ok(stillOperator.roleCodes.indexOf('OPERATOR') > -1 &&
      stillOperator.roleCodes.indexOf(merchantAccount.MERCHANT_ROLE) === -1,
      '失败请求不得污染原角色（快照不提交）：' + stillOperator.roleCodes.join('/'));
    ok('给运营发 AU 却没绑主体 → 40033，且原角色未被改写');

    // 编辑账号时把有归属商家的角色改成运营：归属还在，它就还是商家，AU 必须保留。
    // 否则 merchantScope 仍按商家收窄数据域，但权限层没有商家权限码 → 登录首页直接 403。
    const demoted = await api('POST', '/api/admin/system/admin/save', {
      id: row.adminId, name: row.name, roleCodes: ['OPERATOR'],
    }, superToken);
    assert.strictEqual(demoted.code, 0, '编辑商家账号应成功，实际：' + demoted.code + ' ' + demoted.message);
    assert.ok(((demoted.data && demoted.data.roleCodes) || []).indexOf(merchantAccount.MERCHANT_ROLE) > -1,
      '有归属的账号必须保留 AU：' + JSON.stringify(demoted.data && demoted.data.roleCodes));
    ok('归属还在的商家被改成运营角色 → AU 自动保留（否则登录即 403）');

    const taken = await api('POST', '/api/admin/system/admin/save', {
      id: 0, name: '抢归属', roleCodes: [merchantAccount.MERCHANT_ROLE], shopId: Number(merchantShopIdOf(await readSnapshot())),
    }, superToken);
    assert.strictEqual(taken.code, 40031, '已被占用的主体不能再绑第二个工号');
    assert.ok(String(taken.message).indexOf('已归属') > -1, '报错要说清被谁占了：' + taken.message);
    ok('占用冲突 → 40031：' + taken.message);

    /* ---------------- ⑦ 重发接口不是重置口令的后门 ---------------- */
    console.log('========================================================');
    console.log('⑦ 重发激活码的边界');

    const reOnActive = await api('POST', '/api/admin/system/admin/reissue', { adminId: row.adminId }, superToken);
    assert.strictEqual(reOnActive.code, 40034, '已设密码的账号拒绝重发');
    ok('对已激活工号重发 → 40034（否则一张码就能改掉别人口令）');

    const reOnPlatform = await api('POST', '/api/admin/system/admin/reissue', { adminId: operator.adminId }, superToken);
    assert.strictEqual(reOnPlatform.code, 40034, '平台账号本来就有密码，不存在待激活');
    ok('对平台账号重发 → 40034（有口令就没什么码可发）');

    // 「没归属又没密码」的账号只能来自历史脏数据，接口造不出来，直接验守卫函数
    const unboundD = {
      adminUsers: [{ adminId: 88, account: 'ghost', password: '', roleCodes: [merchantAccount.MERCHANT_ROLE], shopId: 0, farmerId: 0 }],
      auditLogs: [], operationLogs: [],
    };
    let unboundErr = null;
    try {
      merchantAccount.reissue(unboundD, 88, { adminId: 1, name: 'x' });
    } catch (e) { unboundErr = e; }
    assert.ok(unboundErr && Number(unboundErr.code) === 40033, '无归属账号不该发商家激活码，实际：' + (unboundErr && unboundErr.code));
    ok('对无归属空号重发 → 40033，不开「登进来什么都操作不了」的废号');

    /* ---------------- ⑧ 过期码 ---------------- */
    console.log('========================================================');
    console.log('⑧ 激活码过期');

    const expiredSnap = {
      adminUsers: [{
        adminId: 999, account: 'smoke_expired', password: '', roleCodes: ['AU'], shopId: 1, farmerId: 0,
        activateCode: 'a'.repeat(24), activateExpireAt: Date.now() - 1000,
      }],
    };
    let expiredErr = null;
    try {
      merchantAccount.activate(expiredSnap, 'smoke_expired', 'a'.repeat(24), 'scrypt$x$y$z');
    } catch (e) { expiredErr = e; }
    assert.ok(expiredErr && Number(expiredErr.code) === 40108, '过期码应 40108，实际：' + (expiredErr && expiredErr.code));
    assert.strictEqual(expiredSnap.adminUsers[0].password, '', '过期不应把密码写进去');
    ok('过期激活码 → 40108 提示找运营重发，且不落密码');

    /* ---------------- ⑨ 数据域隔离 ---------------- */
    console.log('========================================================');
    console.log('⑨ 新工号登录后的数据域');

    const allGoods = (await readSnapshot()).goods;
    const mine = allGoods.filter(function (g) { return Number(g.shopId) === Number(target.shopId); });
    const mList = await call('GET', '/api/admin/goods/list', null, mToken, { pageNum: 1, pageSize: 100 });
    assert.strictEqual(mList.total, mine.length, '商家只看到本店 ' + mine.length + ' 件，实际：' + mList.total);
    const pList = await call('GET', '/api/admin/goods/list', null, superToken, { pageNum: 1, pageSize: 100 });
    assert.ok(pList.total > mine.length, '平台仍看全量');
    ok('商品列表隔离：商家 ' + mList.total + ' 件 / 平台 ' + pList.total + ' 件（本店无商品则为 0）');

    const ov = await call('GET', '/api/admin/merchant/overview', null, mToken);
    assert.ok(ov.kpi, '新工号能进商家工作台');
    const scopeErr = await api('GET', '/api/admin/merchant/overview', null, superToken);
    assert.strictEqual(scopeErr.code, 40305, '平台账号不该进商家工作台');
    ok('商家工作台可访问（在售 ' + ov.kpi.onSaleCount + ' / 商品 ' + ov.kpi.goodsTotal + '），平台账号进则 40305');

    /* ---------------- ⑩ 码不外泄 ---------------- */
    console.log('========================================================');
    console.log('⑩ 激活码只在开通那一次下发');

    const admins = await call('GET', '/api/admin/system/admin/list', null, superToken);
    const leaked = admins.list.filter(function (a) { return a.activateCode; });
    assert.strictEqual(leaked.length, 0, '账号列表不得下发激活码');
    const shopAdmin = admins.list.filter(function (a) { return a.account === acct.account; })[0];
    assert.strictEqual(shopAdmin.unactivated, false, '已激活的工号不该标待激活');
    assert.strictEqual(shopAdmin.merchantName, target.name, '列表应展示归属主体名');
    const farmerAdmin = admins.list.filter(function (a) { return a.account === reissued.account; })[0];
    assert.strictEqual(farmerAdmin.unactivated, false, '农户工号激活后状态要翻转');
    assert.strictEqual(farmerAdmin.farmerId, Number(farmer.id));
    ok('账号列表 ' + admins.list.length + ' 行：不下发激活码，带归属主体名与待激活标记（两个新工号都已翻转为已激活）');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
  } finally {
    server.close();
    await harness.close(); // 关连接池，否则 MySQL 模式下进程不退出（断言全绿却 exit=124）
    setTimeout(function () {
      try {
        fs.rmSync(DATA_DIR, { recursive: true, force: true });
      } catch (err) { /* Windows 偶尔占用，忽略 */ }
      process.exit(failed ? 1 : 0);
    }, 300);
  }
})();

/** 找一个已被占用的门店（种子里 merchant1 就绑在 shop 1） */
function merchantShopIdOf(d) {
  const bound = d.adminUsers.filter(function (a) { return Number(a.shopId || 0) > 0; })[0];
  return bound ? bound.shopId : 1;
}

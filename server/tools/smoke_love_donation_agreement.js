process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * 受益对象与捐赠协议留档自测（L4 · 2026-12-15）
 *
 * 两块内容：
 *   ① **受益农户**：项目登记「这笔钱帮到哪些农户」→ C 端公示 + 自捐拦截接通
 *   ② **捐赠协议**：资金出口前必须签署，签署只增不改、可撤回、版本由服务端定
 *
 * 覆盖：
 *   ① 协议正文与版本：正文六节、版本由服务端定义；未登录可读正文但 signed=false
 *   ② 未签署捐赠被拒 40313（且不产生台账/流水/余额变动）
 *   ③ agreementAccepted 随单提交 → 当场留档 + 捐赠成功；留档行版本=当前版本
 *   ④ 已签署后再次捐赠无需再传标记；签署接口幂等（duplicated=true 不多写行）
 *   ⑤ 撤回后再次捐赠重新被拦；撤回只标记不删行
 *   ⑥ 受益农户：逗号串/数组归一、C 端下发 id+名称+地区（不含联系方式）
 *   ⑦ 自捐拦截：店主把自己登记为项目受益方 → 捐该项目 40312（换入口的洗转被堵住）
 *   ⑧ 运营端留档：列表带昵称/时间文本/isCurrent，统计口径；只读无删除入口
 *   ⑨ 前后端协议版本一致（server/donationAgreement.js ↔ wx-app/mock 与协议页）
 *
 * 用法：node tools/smoke_love_donation_agreement.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = 8801;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-l4-smoke-' + Date.now());

process.env.PORT = String(PORT);
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'l4-smoke-secret';
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';

const loveValue = require(path.join(__dirname, '..', 'src', 'loveValue.js'));
const donationAgreement = require(path.join(__dirname, '..', 'src', 'donationAgreement.js'));
const charityProject = require(path.join(__dirname, '..', 'src', 'charityProject.js'));
const settlementConfig = require(path.join(__dirname, '..', 'src', 'settlementConfig.js'));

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

async function expectCode(method, url, body, token, params, code, label) {
  const r = await api(method, url, body, token, params);
  assert.strictEqual(r.code, code, (label || url) + ' 应返回 ' + code + '，实际：' + r.code + ' ' + r.message);
  return r;
}

async function loginAdmin(account) {
  const first = await call('POST', '/api/admin/auth/login', { account: account, password: '123456' });
  if (first.mfaRequired) {
    return call('POST', '/api/admin/auth/mfa', { mfaToken: first.mfaToken, code: '123456' });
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

/** 最小库：userId 有 balance 个可兑爱心值（流水与账户等额，verify 才平） */
function makeDb(userId, balance) {
  const d = {
    orders: [],
    commissionRecords: [],
    settlementSnapshots: [],
    settlementConfigs: [{
      id: 100, level: 1, scopeId: '0', version: 1,
      config: { donateMinLove: 1, loveRate: 10 },
      operatorId: 0, operatorName: '夹具', createTime: '2026-12-01 10:00:00',
    }],
    loveAccounts: [],
    loveTransactions: [],
    loveExchanges: [],
    donations: [],
    donationAgreementConsents: [],
    charityProjects: [],
    farmers: [],
    users: [{ userId: userId, nickname: '测试用户' + userId }],
    messages: [],
    adminMessages: [],
    riskEvents: [],
    seq: { commission: 0, loveTx: 0, message: 0, adminMessage: 0, riskEvent: 0 },
    idempotents: {},
  };
  if (balance) {
    d.loveAccounts.push({
      userId: userId, balance: balance, totalIn: balance, totalOut: 0,
      createTime: '2026-12-01 10:00:00', updateTime: '2026-12-01 10:00:00',
    });
    d.seq.loveTx = 1;
    d.loveTransactions.push({
      id: 1, userId: userId, type: 'commission', typeText: '卖货佣金',
      direction: 1, directionText: '收入', bucket: 'cash',
      amount: balance, balanceAfter: balance, baseFen: balance * 10, loveRate: 10,
      refNo: 'FIXTURE-' + userId, remark: '夹具：前置余额', createTime: '2026-12-01 10:00:00',
    });
  }
  return d;
}

async function run() {
  let failed = null;
  let server = null;
  try {
    console.log('受益对象与捐赠协议留档自测（L4）');
    console.log('========================================================');

    /* ---------------- ① 协议正文与版本 ---------------- */
    console.log('① 协议正文与版本');
    assert.ok(/^v\d+\.\d+$/.test(donationAgreement.VERSION), '版本号应形如 v1.0，实际 ' + donationAgreement.VERSION);
    assert.ok(Array.isArray(donationAgreement.SECTIONS) && donationAgreement.SECTIONS.length >= 5,
      '协议正文应有 ≥5 节，实际 ' + donationAgreement.SECTIONS.length);
    const keys = donationAgreement.SECTIONS.map(function (s) { return s.key; });
    ['irrevocable', 'tax', 'usage'].forEach(function (k) {
      assert.ok(keys.indexOf(k) > -1, '协议必须包含「' + k + '」这一节（不可撤回/票据/用途是合规要点）');
    });
    const dSt = donationAgreement.statusOf(makeDb(7, 100), 7);
    assert.strictEqual(dSt.signed, false, '未签署时 signed=false');
    assert.strictEqual(dSt.version, donationAgreement.VERSION);
    assert.ok(dSt.sections.length >= 5, 'statusOf 应下发正文，C 端才能渲染');
    ok('协议 ' + donationAgreement.VERSION + '：' + donationAgreement.SECTIONS.length + ' 节正文，版本由服务端定义');

    /* ---------------- ② 未签署被拒 ---------------- */
    console.log('② 未签署捐赠被拒');
    const d2 = makeDb(21, 100);
    let code2 = 0;
    try {
      loveValue.donateApply(d2, 21, { amount: 10 });
    } catch (e) { code2 = Number(e.code); }
    assert.strictEqual(code2, 40313, '未签署且未带标记应 40313，实际 ' + code2);
    assert.strictEqual((d2.donations || []).length, 0, '被拒不得产生捐赠台账');
    assert.strictEqual(loveValue.findAccount(d2, 21).balance, 100, '被拒不得扣减余额');
    assert.strictEqual(donationAgreement.isSigned(d2, 21), false, '被拒不得产生签署记录');
    ok('未签署 → 40313；台账 0 条 / 余额不动 / 无签署留档（一笔都没捐出去）');

    /* ---------------- ③ 随单同意当场留档 ---------------- */
    console.log('③ 随单同意 → 当场留档 + 捐赠成功');
    const r3 = loveValue.donateApply(d2, 21, { amount: 30, agreementAccepted: true, ip: '10.0.0.9', ua: 'smoke' });
    assert.ok(r3.donationNo, '应生成捐赠单');
    assert.strictEqual(r3.loveAmount, 30);
    const rows3 = d2.donationAgreementConsents;
    assert.strictEqual(rows3.length, 1, '应写一条签署留档');
    assert.strictEqual(rows3[0].userId, 21);
    assert.strictEqual(rows3[0].version, donationAgreement.VERSION, '留档版本必须是服务端当前版本');
    assert.strictEqual(rows3[0].revoked, 0);
    assert.strictEqual(rows3[0].ip, '10.0.0.9', 'IP 应留痕（合规自证）');
    assert.ok(rows3[0].createTime > 0, '签署时间应落库');
    assert.strictEqual(donationAgreement.isSigned(d2, 21), true);
    ok('agreementAccepted → 留档 ' + rows3[0].version + '（含 IP/UA），捐赠 30 个成功');

    /* ---------------- ④ 已签署免标记 + 幂等 ---------------- */
    console.log('④ 已签署免传标记；签署接口幂等');
    const beforeCount = d2.donationAgreementConsents.length;
    const r4 = loveValue.donateApply(d2, 21, { amount: 10 });
    assert.ok(r4.donationNo, '已签署后不再要求 agreementAccepted');
    assert.strictEqual(d2.donationAgreementConsents.length, beforeCount, '已签署不得重复写留档');
    // 直接调用 sign 也允许（走「显式点同意」入口），但不能伪造版本
    const row4 = donationAgreement.sign(d2, { userId: 21, scene: 'settings', ip: '1.1.1.1', ua: 'x' });
    assert.strictEqual(row4.version, donationAgreement.VERSION, '版本永远取服务端值，不接前端上报');
    ok('已签署后捐赠免传标记；签署版本不可被客户端伪造（恒为 ' + donationAgreement.VERSION + '）');

    /* ---------------- ⑤ 撤回后重新被拦 ---------------- */
    console.log('⑤ 撤回：只标记不删行，之后需重新同意');
    const revoked = donationAgreement.revoke(d2, 21);
    assert.ok(revoked, '应能撤回最新一条');
    assert.strictEqual(revoked.revoked, 1);
    assert.ok(revoked.revokeTime > 0);
    assert.strictEqual(d2.donationAgreementConsents.length, 2, '撤回不删行（只增不改）');
    assert.strictEqual(donationAgreement.isSigned(d2, 21), false, '撤回后视为未签署');
    let code5 = 0;
    try { loveValue.donateApply(d2, 21, { amount: 10 }); } catch (e) { code5 = Number(e.code); }
    assert.strictEqual(code5, 40313, '撤回后再捐应重新要求同意');
    const donsBefore = d2.donations.length;
    loveValue.donateApply(d2, 21, { amount: 10, agreementAccepted: true });
    assert.strictEqual(d2.donations.length, donsBefore + 1, '重新同意后可继续捐赠');
    assert.strictEqual(d2.donationAgreementConsents.length, 3, '重新同意写新行');
    ok('撤回只置 revoked=1（行数不减）；撤回后再捐重新 40313，重新同意即恢复');

    /* ---------------- ⑥ 受益农户字段 ---------------- */
    console.log('⑥ 受益农户：归一化与 C 端公示');
    const d6 = makeDb(31, 100);
    d6.farmers = [
      { farmerId: 1, userId: 101, name: '赵大叔', regionText: '云南省曲靖市', disabilityType: '肢体残疾', certStatus: 1 },
      { farmerId: 2, userId: 102, name: '王阿姨', regionText: '云南省昭通市', disabilityType: '听力残疾', certStatus: 1 },
    ];
    d6.charityProjects = [{
      projectId: 1, title: '助残帮扶计划', status: 1, auditStatus: 1, goalFen: 30000,
      outcomes: [], updates: [],
      // 故意写成「逗号串 + 重复 + 非法值」，验证归一
      beneficiaryFarmerIds: '1,2,1,,abc,-3',
    }];
    assert.strictEqual(charityProject.beneficiaryIdsOf('1,2,1,,abc,-3').join(','), '1,2',
      '归一：去重 + 只留正整数');
    assert.strictEqual(charityProject.beneficiaryIdsOf([1, '2', 0]).join(','), '1,2', '数组形态同样归一');
    const view6 = charityProject.viewOf(d6, d6.charityProjects[0]);
    assert.strictEqual(view6.beneficiaryFarmerIds, '1,2');
    assert.strictEqual(view6.beneficiaries.length, 2, '应下发 2 位受益农户');
    assert.strictEqual(view6.beneficiaries[0].name, '赵大叔');
    assert.strictEqual(view6.beneficiaries[0].regionText, '云南省曲靖市', '公示地区');
    assert.strictEqual(view6.beneficiaries[0].disabilityType, '肢体残疾', '公示残疾类别');
    assert.strictEqual(view6.beneficiaries[0].phone, undefined, '不得下发联系方式');
    assert.strictEqual(view6.beneficiaries[0].idCard, undefined, '不得下发证件号');
    ok('受益农户归一（去重/剔除非法值）；公示 id+名称+地区+类别，不下发联系方式与证件');

    /* ---------------- ⑦ 自捐拦截接通受益农户 ---------------- */
    console.log('⑦ 自捐拦截：店主把自己登记为项目受益方');
    const d7 = makeDb(41, 200);
    d7.farmers = [{ farmerId: 9, userId: 41, name: '自家店', certStatus: 1, regionText: '云南省' }];
    d7.charityProjects = [{
      projectId: 2, title: '自家项目', status: 1, auditStatus: 1, goalFen: 10000,
      outcomes: [], updates: [], beneficiaryFarmerIds: '9',
    }];
    d7.merchantMembers = [];
    d7.merchantIdentity = null;
    let code7 = 0;
    let msg7 = '';
    try {
      loveValue.donateApply(d7, 41, { amount: 10, targetProjectId: 2, agreementAccepted: true });
    } catch (e) { code7 = Number(e.code); msg7 = String(e.message); }
    assert.strictEqual(code7, 40312, '把自家登记为受益农户后捐该项目应被自捐拦截，实际 ' + code7 + ' ' + msg7);
    assert.strictEqual((d7.donations || []).length, 0, '被拦不得产生捐赠');
    assert.ok((d7.riskEvents || []).length >= 1, '拦截必须留风控事件（运营可复核）');
    assert.strictEqual(d7.riskEvents[0].targetProjectId, 2, '风控事件应记到项目维度');
    ok('受益农户接通自捐拦截：店主捐「自己受益」的项目 → 40312 + 风控留痕（堵住换入口的洗转）');

    /* ---------------- ⑧ 运营端留档 ---------------- */
    console.log('⑧ 运营端留档视图与统计');
    const list8 = donationAgreement.list(d2, {});
    assert.strictEqual(list8.length, 3, '应能按用户查到 3 条留档');
    assert.ok(Number(list8[0].createTime) >= Number(list8[list8.length - 1].createTime), '按时间倒序');
    const view8 = donationAgreement.viewOf(d2, list8[0]);
    assert.ok(view8.nickname, '留档视图必须带昵称，运营才能把记录和人对上');
    assert.ok(view8.createTimeText, '留档应带可读时间，运营不是看时间戳的人');
    assert.strictEqual(view8.isCurrent, true, '当前版本留档标记 isCurrent');
    const sum8 = donationAgreement.summary(d2);
    assert.strictEqual(sum8.total, 3);
    assert.strictEqual(sum8.revoked, 1, '统计应区分已撤回');
    assert.strictEqual(sum8.valid, 2, '有效签署 = 总数 − 撤回');
    assert.strictEqual(sum8.users, 1);
    const onlyRevoked = donationAgreement.list(d2, { onlyRevoked: 1 });
    assert.strictEqual(onlyRevoked.length, 1, '支持只看撤回记录（纠纷排查用）');
    ok('留档视图：昵称/时间文本/isCurrent；统计 total 3 / valid 2 / revoked 1 / users 1');

    /* ---------------- ⑨ 前后端版本一致 ---------------- */
    console.log('⑨ 前后端协议口径一致');
    const mockFile = path.join(__dirname, '..', '..', 'wx-app', 'mock', 'index.js');
    if (fs.existsSync(mockFile)) {
      const mockSrc = fs.readFileSync(mockFile, 'utf8');
      const m = /const DONATION_AGREEMENT = \{\s*version: '([^']+)'/.exec(mockSrc);
      assert.ok(m, 'mock 里应定义 DONATION_AGREEMENT.version');
      assert.strictEqual(m[1], donationAgreement.VERSION,
        'mock 与 server 的捐赠协议版本必须一致（否则演示环境签的版本与线上对不上）');
      ok('mock 与 server 协议版本一致：' + m[1]);
    } else {
      ok('跳过 mock 版本比对（未找到 wx-app/mock/index.js）');
    }

    /* ---------------- ⑩ HTTP：接口挂载与权限 ---------------- */
    console.log('⑩ HTTP：协议接口 / 受益农户接口 / 运营留档');
    server = require(path.join(__dirname, '..', 'src', 'app.js'));
    await waitHealthy(20000);
    await harness.prepare();

    const superToken = (await loginAdmin('superadmin')).token;
    const mp = await call('POST', '/api/mp/auth/login', { code: 't-l4-user' });
    const mpToken = mp.token;
    const uid = mp.userInfo.userId;

    const anon = await call('GET', '/api/mp/donation-agreement');
    assert.strictEqual(anon.signed, false, '未登录可读正文，但 signed=false');
    assert.ok(anon.sections.length >= 5, '匿名也应拿到正文');

    const st0 = await call('GET', '/api/mp/donation-agreement', null, mpToken);
    assert.strictEqual(st0.signed, false, '新用户未签署');

    // 先给余额：余额校验在协议前置之前（顺序见 loveValue.donateApply），没余额会先报 40072
    const store0 = require(path.join(__dirname, '..', 'src', 'store'));
    await store0.runInScope(function (d) {
      loveValue.credit(d, {
        userId: uid, type: loveValue.TX_TYPE.COMMISSION, bucket: 'cash',
        amount: 200, refNo: 'L4-FIXTURE', remark: '夹具：协议自测余额',
      });
    });

    // 未签 → 40313（HTTP 层同样生效）
    await expectCode('POST', '/api/mp/love/donate', { amount: 10 }, mpToken, null, 40313, '未签署捐赠');

    const signed = await call('POST', '/api/mp/donation-agreement/sign', { scene: 'donate' }, mpToken);
    assert.strictEqual(signed.signed, true);
    assert.strictEqual(signed.version, donationAgreement.VERSION);
    const signedAgain = await call('POST', '/api/mp/donation-agreement/sign', {}, mpToken);
    assert.strictEqual(signedAgain.duplicated, true, '重复签署应幂等，不多写行');

    // 项目受益农户经 HTTP 下发
    const store = require(path.join(__dirname, '..', 'src', 'store'));
    await store.runInScope(function (d) {
      const projects = charityProject.ensureProjects(d);
      projects[0].auditStatus = 1;
      projects[0].status = 1;
      projects[0].beneficiaryFarmerIds = String((d.farmers[0] || {}).farmerId || 1);
    });
    const proj = await call('GET', '/api/mp/love/projects/detail', null, null, { projectId: 1 });
    assert.ok(proj, '项目详情应可读');
    assert.ok(Array.isArray(proj.beneficiaries) && proj.beneficiaries.length >= 1,
      'C 端项目详情应下发受益农户，实际 ' + JSON.stringify(proj.beneficiaries));
    assert.ok(proj.beneficiaries[0].name, '受益农户应带名称');

    const admList = await call('GET', '/api/admin/agreement/donations', null, superToken,
      { pageNum: 1, pageSize: 10 });
    assert.ok(admList.list.length >= 1, '运营端应能查到该签署');
    assert.strictEqual(admList.list[0].userId, uid);
    assert.strictEqual(admList.list[0].version, donationAgreement.VERSION);
    assert.ok(admList.list[0].nickname, '留档列表带昵称');
    const admSum = await call('GET', '/api/admin/agreement/donations/summary', null, superToken);
    assert.ok(admSum.summary.total >= 1);
    assert.strictEqual(admSum.summary.version, donationAgreement.VERSION);

    // 权限：无 agreement:view 的账号不可读留档
    const opToken = (await loginAdmin('operator')).token;
    const denied = await api('GET', '/api/admin/agreement/donations', null, opToken);
    assert.notStrictEqual(denied.code, 0, '无 agreement:view 权限不得读捐赠协议留档，实际 ' + denied.code);

    // 撤回接口
    const rev = await call('POST', '/api/mp/donation-agreement/revoke', {}, mpToken);
    assert.strictEqual(rev.revokedCount, 1);
    assert.strictEqual(rev.signed, false);
    ok('HTTP：正文匿名可读 / 签署幂等 / 未签捐赠 40313 / 受益农户下发 / 运营留档 + 权限隔离');

    /* ---------------- ⑪ 捐赠后账仍平 ---------------- */
    console.log('⑪ 账务一致性');
    const chk = await call('GET', '/api/admin/love/check', null, superToken);
    assert.strictEqual(chk.balanced, true, '协议拦截与放行都不得破坏账目平衡');
    assert.strictEqual(chk.mismatch.length, 0);
    ok('余额校验：' + chk.accounts + ' 账户 / ' + chk.transactions + ' 流水，全部对平');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message ? e.message : e));
    if (e && e.stack) console.error(String(e.stack).split('\n').slice(0, 8).join('\n'));
  } finally {
    console.log('========================================================');
    console.log(failed ? '受益对象与捐赠协议自测失败' : ('受益对象与捐赠协议自测通过：' + passed + ' 项'));
    try { if (server && server.close) server.close(); } catch (e) {}
    await harness.close();
    setTimeout(function () { process.exit(failed ? 1 : 0); }, 250);
  }
}

run();
void settlementConfig;
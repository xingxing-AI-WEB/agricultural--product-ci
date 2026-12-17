process.env.XZ_PAY_MODE = 'mock';
/**
 * 商家自捐拦截专项自测（P0 批次 2026-11-30，plan T1.7）
 *
 * 覆盖（对照计划 6 条断言）：
 *   ① 店主直绑 / 家人代管 / farmerSelf 历史单例三条归属链向自家农户定向捐赠 → 40312，
 *      且 store 重读后 riskEvents 与 adminMessages 都有落库行（不信内存对象）；
 *   ② 普通用户对同一农户捐赠 → 成功（余额 / 流水 / 捐赠证书链路不回归）；
 *   ③ 捐 1 个成功、捐 0.5 个 → 40084、未登录捐 → 40101（既有语义不回退）；
 *   ④ 商家登录态拉农户列表 → 自家行 selfRelated=true + viewerIsMerchant=true；匿名 → 全 false；
 *   ⑤ 详情下发 viewerSelfRelated；⑥ summary 下发 donateMinLove===1。
 *
 * P1 追加（2026-11-30，plan T1.5 六条，紧接 P0 断言之后执行）：
 *   ① 仅暖心值用户捐 1 个到公益项目 → 成功且 merchantFen=0（全额公益池，R3）；
 *   ② 公益积分→农户 100% 划转（农户 welfare 增量=捐赠个数、platformFen=0，R3）；
 *   ③ 公益积分+公益余额混合捐项目 → 恒等式与分项全对（R2 顺序 welfare→gift→cash）；
 *   ④ 三桶不足 → 40072 新文案逐字命中（含「还差 D 个」）；
 *   ⑤ 旧限制文案「签到积分只能捐赠给具体农户」不再出现；
 *   ⑥ P0 全部既有断言原样保留（本文件 ①-⑨ 不回退即 ⑥）。
 *   附：T1.4 项目审核守卫双向契约 —— auditStatus=0 拒捐、undefined 容忍（场景⑩隐式验证）。
 *
 * 用法：
 *   node tools/smoke_love_guard.js                    # 默认 JSON 驱动（临时目录）
 *   SMOKE_DRIVER=mysql node tools/smoke_love_guard.js # 真 MySQL（独立冒烟库，先 reset 灌种子）
 *
 * 种子里没有「已绑 userId 的认证农户」（种子农户 userId 恒 0，farmerSelf 仅是
 * certStatus=-1 的历史单例），所以这里的店主/代管链路用计划允许的方式现造：
 * 运营端代建商家（POST /api/admin/farmer/create）→ 商家输入驻码认领
 * （POST /api/mp/farmer/enroll）→ 店主发代管邀请码 → 代管人 accept。
 * 不改动种子语义。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8789; // 与 smoke_api 的 8788 错开，两个专项可以并行跑
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-smoke-love-guard-' + Date.now());
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');

/* 先设环境变量再加载服务（服务在 require 时开始监听），口径与 smoke_api.js 一致 */
process.env.PORT = String(PORT);
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
  if (!process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_youxuan_smoke';
} else {
  process.env.XZ_DATA_DIR = DATA_DIR;
  process.env.DB_DRIVER = 'json';
}
process.env.XZ_JWT_SECRET = 'smoke-secret';
process.env.XZ_ALLOW_OPENID_CLAIM = 'true';
process.env.XZ_HEALTH_TOKEN = 'smoke-health-token';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，假 code 会被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.NODE_ENV = 'test';

const server = require(path.join(__dirname, '..', 'src', 'app.js'));
// 落库断言必须从库里重读（JSON 驱动 readScope 是从盘上克隆），不信内存里的对象
const store = require(path.join(__dirname, '..', 'src', 'store.js'));

let passed = 0;

function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

async function api(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, {
    method: method,
    headers: headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token, label) {
  const r = await api(method, url, body, token);
  assert.strictEqual(r.code, 0, (label || url) + ' 应成功，实际：' + r.message);
  return r.data;
}

/** 从库里重读一份与请求同源的数据快照（测试结束前不 commit，纯读） */
async function dbNow() {
  const scope = await store.readScope();
  return scope.data;
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health')
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (j.code === 0) return resolve(j.data);
          throw new Error('health 返回异常');
        })
        .catch(function (e) {
          if (Date.now() > deadline) return reject(new Error('服务启动超时：' + e.message));
          setTimeout(poll, 200);
        });
    })();
  });
}

/** 按捐赠编号从库里重读一行捐赠台账（P1 拆分矩阵断言用，不信内存对象） */
async function donationRowOf(donationNo) {
  const d = await dbNow();
  return (d.donations || []).filter(function (x) {
    return String(x.donationNo) === String(donationNo);
  })[0] || null;
}

/** 从库重读并断言「某用户对某农户的拦截事件 + 运营消息」都已落库（计划 T1.7 的硬纪律） */
async function assertBlockedPersisted(userId, farmerId, expectRule) {
  const d = await dbNow();
  const events = (d.riskEvents || []).filter(function (x) {
    return Number(x.userId) === Number(userId) && Number(x.targetFarmerId) === Number(farmerId);
  });
  assert.ok(events.length >= 1, 'riskEvents 应有该用户对农户 ' + farmerId + ' 的拦截行（实际 ' +
    events.length + ' 条，集合总行数 ' + (d.riskEvents || []).length + '）');
  const ev = events[0];
  assert.strictEqual(ev.blocked, true, '拦截行 blocked 应为 true');
  assert.strictEqual(ev.rule, expectRule, '命中规则应为 ' + expectRule + '（实际 ' + ev.rule + '）');
  assert.ok(Number(ev.id) > 0, '拦截行必须有显式主键（MySQL 驱动只写有主键的脏实体）');
  assert.ok(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(ev.createTime)),
    'createTime 应为全库统一的 YYYY-MM-DD HH:mm:ss（实际 ' + ev.createTime + '）');
  ok('riskEvents 落库：id=' + ev.id + ' rule=' + ev.rule + ' targetFarmerId=' + ev.targetFarmerId);

  const msg = (d.adminMessages || []).filter(function (m) {
    return String(m.noticeKey || '') === 'risk-self-donate:' + ev.id;
  })[0];
  assert.ok(msg, '运营端应有 noticeKey=risk-self-donate:' + ev.id + ' 的拦截消息');
  assert.strictEqual(msg.title, '商家自捐拦截', '运营消息标题应为「商家自捐拦截」');
  assert.strictEqual(msg.type, 'fund', '运营消息类型应为 fund');
  assert.strictEqual(msg.link, '/fund/donation', '运营消息跳转应为 /fund/donation');
  assert.ok(String(msg.content).indexOf('用户 #' + userId) > -1 &&
    String(msg.content).indexOf('农户 #' + farmerId) > -1 &&
    String(msg.content).indexOf(expectRule) > -1,
    '运营消息正文应含用户ID/目标农户/命中规则，实际：' + msg.content);
  ok('adminMessages 落库：' + msg.title + '（' + msg.content.slice(0, 46) + '…）');

  // 拦截不得产生捐赠单：donations 里不能出现这笔「未遂」捐赠
  const donated = (d.donations || []).filter(function (x) { return Number(x.userId) === Number(userId); });
  assert.strictEqual(donated.length, 0, '被拦截用户的捐赠台账不应有任何行（实际 ' + donated.length + '）');
  return ev;
}

(async function run() {
  let failed = null;
  try {
    await waitHealthy(15000);
    if (USE_MYSQL) {
      const s = require(path.join(__dirname, '..', 'src', 'store'));
      await s.init();
      await s.reset();
      console.log('驱动：mysql → 已重灌种子（独立冒烟库 ' + process.env.DB_NAME + '）');
    } else {
      console.log('驱动：json → 临时目录（与机器状态无关）');
    }
    console.log('商家自捐拦截专项自测（服务已在 :' + PORT + ' 启动）');
    console.log('========================================================');
    console.log('① 建身份：种子用户 / 店主 / 代管人 / 普通用户 / 运营端');

    // 用户 1：种子 farmerSelf 历史单例绑定的用户（openid 认领，smoke_api 同款）
    const user1 = await call('POST', '/api/mp/auth/login', { code: 'smoke_code' }, undefined, '用户1登录');
    assert.ok(user1.token && user1.userInfo.userId === 1, '用户 1 应认领种子账号');
    // multi: 前缀恒建新用户（多用户测试后门），三条链路的角色各用一个独立微信
    const owner = await call('POST', '/api/mp/auth/login', { code: 'multi:guard-owner' }, undefined, '店主登录');
    const delegate = await call('POST', '/api/mp/auth/login', { code: 'multi:guard-delegate' }, undefined, '代管登录');
    const normal = await call('POST', '/api/mp/auth/login', { code: 'multi:guard-normal' }, undefined, '普通登录');
    const ownerToken = owner.token;
    const delegateToken = delegate.token;
    const normalToken = normal.token;
    const ownerUid = Number(owner.userInfo.userId);
    const delegateUid = Number(delegate.userInfo.userId);
    const normalUid = Number(normal.userInfo.userId);
    ok('4 个登录态就绪：用户1=1 / 店主=' + ownerUid + ' / 代管=' + delegateUid + ' / 普通=' + normalUid);

    const adminLogin = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
    const adminToken = adminLogin.token;
    ok('运营端一步登录（superadmin）');

    console.log('========================================================');
    console.log('② 运营代建商家 + 店主输码认领（farmers.user_id 直绑链路）');

    const created = await call('POST', '/api/admin/farmer/create', {
      name: '自捐拦截冒烟商店',
      contactName: '店主甲',
      phone: '13800009901',
      regionText: '湖南省 长沙市 岳麓区',
      disabilityType: '肢体残疾',
      disabilityLevel: 1,
    }, adminToken, '运营代建商家');
    const farmerId = Number(created.farmerId);
    assert.ok(farmerId > 0 && /^\d{6}$/.test(String(created.enrollCode)), '代建应返回 farmerId 与 6 位入驻码');
    ok('代建商家：farmerId=' + farmerId + '（入驻码已发放）');

    const enrolled = await call('POST', '/api/mp/farmer/enroll', { code: created.enrollCode }, ownerToken, '店主认领');
    assert.strictEqual(Number(enrolled.farmerId), farmerId, '认领应绑定到代建的 farmerId');
    ok('店主认领成功（farmers.user_id=' + ownerUid + '）');

    console.log('========================================================');
    console.log('③ 场景1：店主直绑对自家 farmerId 定向捐赠 → 40312');

    // amount=3 且店主余额为 0：若拦截被排到资金校验之后，这里会返回 40072 而不是 40312，
    // 所以断言通过即同时证明了「风控先于金额/余额校验」的插入点正确（plan T1.3）
    const ownerBlocked = await api('POST', '/api/mp/love/donate', { agreementAccepted: true, 
      amount: 3, targetFarmerId: farmerId,
    }, ownerToken);
    assert.strictEqual(ownerBlocked.code, 40312,
      '店主直绑自捐应 40312，实际 ' + ownerBlocked.code + '（' + ownerBlocked.message + '）');
    assert.strictEqual(ownerBlocked.message,
      '捐赠未成功：平台禁止向本人经营的店铺或相关项目捐赠（如需反馈请联系在线客服）',
      '拦截文案应与错误码表登记逐字一致');
    ok('店主直绑自捐被拦（40312，余额 0 也被拦 → 拦截点在资金校验之前）');
    await assertBlockedPersisted(ownerUid, farmerId, 'SELF_DONATION_DIRECT');

    console.log('========================================================');
    console.log('④ 场景2：家人代管人（invite/accept 建立关系）对店主 farmerId 捐赠 → 40312');

    const invite = await call('POST', '/api/mp/merchant/delegate/invite', {}, ownerToken, '店主发代管邀请');
    assert.ok(/^[0-9a-f]{32}$/.test(String(invite.code)), '邀请码应为 32 位十六进制');
    const accepted = await call('POST', '/api/mp/merchant/delegate/accept', { code: invite.code }, delegateToken, '代管人兑换');
    assert.strictEqual(Number(accepted.shopId), Number(created.shopId), '代管应绑到店主同一家店');
    ok('代管关系建立（merchantMembers 链路）');

    const delegateBlocked = await api('POST', '/api/mp/love/donate', { agreementAccepted: true, 
      amount: 1, targetFarmerId: farmerId,
    }, delegateToken);
    assert.strictEqual(delegateBlocked.code, 40312,
      '代管人自捐应 40312，实际 ' + delegateBlocked.code + '（' + delegateBlocked.message + '）');
    ok('家人代管自捐被拦（40312）');
    await assertBlockedPersisted(delegateUid, farmerId, 'SELF_DONATION_DELEGATE');

    console.log('========================================================');
    console.log('⑤ 场景2.5：farmerSelf 历史单例归属（用户1 → 种子农户 1）→ 40312');

    // 种子 farmerSelf.userId=1：历史单例也是店主归属链（merchantIdentity.ownerFarmer 命中），
    // 该用户向 farmerId 1 捐赠同样要拦 —— 这条不拦，老演示账号就是漏网的自捐向量
    const legacyBlocked = await api('POST', '/api/mp/love/donate', { agreementAccepted: true, 
      amount: 1, targetFarmerId: 1,
    }, user1.token);
    assert.strictEqual(legacyBlocked.code, 40312,
      'farmerSelf 历史单例自捐应 40312，实际 ' + legacyBlocked.code);
    ok('历史单例归属自捐被拦（40312，种子语义未被改动）');
    await assertBlockedPersisted(1, 1, 'SELF_DONATION_DIRECT');

    console.log('========================================================');
    console.log('⑥ 场景3：普通用户对同一农户捐赠 → 成功（余额/流水/证书链路不回归）');

    // 普通用户与该农户无归属关系，必须放行；发 5 个爱心值作本金
    await call('POST', '/api/admin/love/grant', {
      userId: normalUid, amount: 5, reason: '自捐拦截冒烟测试发放', requestNo: 'guard-grant-1',
    }, adminToken, '运营发放爱心值');
    const sumBefore = await call('GET', '/api/mp/love/summary', undefined, normalToken);
    assert.strictEqual(Number(sumBefore.balance), 5, '发放后余额应为 5');
    assert.strictEqual(Number(sumBefore.donateMinLove), 1,
      'summary 下发的 donateMinLove 应为默认 1（P0 门槛调整，场景⑥前置确认）');
    ok('普通用户发放 5 爱心值，summary.donateMinLove=1');

    const donated = await call('POST', '/api/mp/love/donate', { agreementAccepted: true, 
      amount: 1, targetFarmerId: farmerId, requestId: 'guard-donate-1',
    }, normalToken, '普通用户定向捐赠');
    assert.ok(donated.donationNo, '成功捐赠应返回捐赠编号');
    assert.ok(donated.certNo && donated.cert && donated.cert.certNo === donated.certNo,
      '成功捐赠应联动发证（证书编号随结果下发）');
    const sumAfter = await call('GET', '/api/mp/love/summary', undefined, normalToken);
    assert.strictEqual(Number(sumAfter.balance), 4, '捐赠后余额应为 4（5 - 1）');
    const recs = await call('GET', '/api/mp/love/records?type=donate&pageNum=1&pageSize=20', undefined, normalToken);
    assert.ok(recs.list.some(function (t) { return String(t.refNo) === String(donated.donationNo); }),
      '流水里应有这笔捐赠（refNo=捐赠编号）');
    ok('普通用户捐赠成功：余额 5→4，流水/证书链路正常（证书 ' + donated.certNo + '）');

    // 库重读：捐赠单与证书都落库，且普通用户名下没有风控事件
    const dNow = await dbNow();
    const dbDonation = (dNow.donations || []).filter(function (x) {
      return String(x.donationNo) === String(donated.donationNo);
    })[0];
    assert.ok(dbDonation, 'donations 表应有这笔捐赠（donationNo=' + donated.donationNo + '）');
    assert.strictEqual(Number(dbDonation.targetFarmerId), farmerId, '捐赠单应落目标农户');
    const dbCert = (dNow.certificates || []).filter(function (x) {
      return String(x.refNo) === String(donated.donationNo);
    })[0];
    assert.ok(dbCert, 'certificates 表应有 refNo=捐赠编号 的证书行');
    const normalEvents = (dNow.riskEvents || []).filter(function (x) {
      return Number(x.userId) === normalUid;
    });
    assert.strictEqual(normalEvents.length, 0, '普通用户不应产生任何风控事件');
    ok('库重读：捐赠单/证书落库，普通用户 riskEvents 为空');

    console.log('========================================================');
    console.log('⑦ 场景4：0.5 个 → 40084；未登录捐 → 40101（既有语义不回退）');

    const half = await api('POST', '/api/mp/love/donate', { agreementAccepted: true, 
      amount: 0.5, targetFarmerId: farmerId,
    }, normalToken);
    assert.strictEqual(half.code, 40084, '小数个应 40084，实际 ' + half.code);
    assert.ok(String(half.message).indexOf('整数') > -1, '应提示爱心值个数必须为整数');
    ok('捐 0.5 个被拦（40084：' + half.message + '）');

    const anon = await api('POST', '/api/mp/love/donate', { agreementAccepted: true,  amount: 1, targetFarmerId: farmerId });
    // 路由层 auth:'mp' 对无 token 请求统一 40101（既有语义）；donateApply 内的 40001
    // 只兜「token 解析出 userId=0」的异常载荷，HTTP 层到不了
    assert.strictEqual(anon.code, 40101, '未登录捐赠应 40101（登录态失效），实际 ' + anon.code);
    ok('未登录捐赠被拒（40101 登录态失效，前端静默重登）');

    console.log('========================================================');
    console.log('⑧ 场景5：列表/详情下发 selfRelated / viewerIsMerchant / viewerSelfRelated');

    const merchantList = await call('GET', '/api/mp/farmer/list?pageNum=1&pageSize=50', undefined, ownerToken);
    assert.strictEqual(merchantList.viewerIsMerchant, true, '商家登录态列表应 viewerIsMerchant=true');
    const ownRow = merchantList.list.filter(function (r) { return Number(r.farmerId) === farmerId; })[0];
    assert.ok(ownRow, '列表应包含自家的认证农户行');
    assert.strictEqual(ownRow.selfRelated, true, '自家行应 selfRelated=true');
    assert.ok(merchantList.list.every(function (r) {
      return Number(r.farmerId) === farmerId ? r.selfRelated === true : r.selfRelated === false;
    }), '非自家行必须全部 selfRelated=false（C 端只按标记剔除，不能误伤别家店）');
    ok('商家列表：viewerIsMerchant=true，自家行 selfRelated=true（其余 ' +
      merchantList.list.filter(function (r) { return r.selfRelated === false; }).length + ' 行 false）');

    // 代管人看同一份列表：归属集合与店主一致（代管链统一覆盖）
    const delegateList = await call('GET', '/api/mp/farmer/list?pageNum=1&pageSize=50', undefined, delegateToken);
    const delegateRow = delegateList.list.filter(function (r) { return Number(r.farmerId) === farmerId; })[0];
    assert.strictEqual(delegateList.viewerIsMerchant, true, '代管人也是商家身份');
    assert.ok(delegateRow && delegateRow.selfRelated === true, '代管人视角自家行也应 selfRelated=true');

    const anonList = await call('GET', '/api/mp/farmer/list?pageNum=1&pageSize=50');
    assert.strictEqual(anonList.viewerIsMerchant, false, '匿名列表应 viewerIsMerchant=false');
    assert.ok(anonList.list.length > 0, '匿名列表仍应返回农户（匿名可用不回退）');
    assert.ok(anonList.list.every(function (r) { return r.selfRelated === false; }),
      '匿名列表所有行 selfRelated 恒为 false');
    ok('匿名列表：viewerIsMerchant=false，' + anonList.list.length + ' 行全部 selfRelated=false');

    const ownDetail = await call('GET', '/api/mp/farmer/detail?farmerId=' + farmerId, undefined, ownerToken);
    assert.strictEqual(ownDetail.viewerSelfRelated, true, '店主拉自家详情应 viewerSelfRelated=true');
    const anonDetail = await call('GET', '/api/mp/farmer/detail?farmerId=' + farmerId);
    assert.strictEqual(anonDetail.viewerSelfRelated, false, '匿名详情应 viewerSelfRelated=false');
    const normalDetail = await call('GET', '/api/mp/farmer/detail?farmerId=' + farmerId, undefined, normalToken);
    assert.strictEqual(normalDetail.viewerSelfRelated, false, '普通用户详情应 viewerSelfRelated=false');
    ok('详情下发 viewerSelfRelated：店主 true / 普通 false / 匿名 false（只增不改现有字段）');

    console.log('========================================================');
    console.log('⑨ 场景6：donateMinLove 默认 1 全链路生效');

    // 捐 1 个已在场景⑥成功（10 个的旧门槛下 40084）；这里再用 summary 的下发值兜一次口径
    const sumGuard = await call('GET', '/api/mp/love/summary', undefined, ownerToken);
    assert.strictEqual(Number(sumGuard.donateMinLove), 1, '商家视角 summary 的 donateMinLove 也应为 1');
    ok('summary 下发 donateMinLove===1（图 5 硬门槛已消解）');

    console.log('========================================================');
    console.log('⑩ P1-R2/R3 场景①：仅暖心值用户捐 1 个到公益项目（merchantFen=0，全额公益池）');

    /*
     * 造数（plan T1.5）：故事流首刷触发每日暖心 —— GET /api/mp/story/feed 登录态调用，
     * 返回 stay.granted=true 且 +settlementConfig.dailyStayLove（默认 2）个暖心值（gift 桶）。
     * 冒烟种子刻意不含配置行，走 DEFAULTS，断言按默认值钉死。
     */
    const p1donor = await call('POST', '/api/mp/auth/login', { code: 'multi:p1-donor' }, undefined, 'P1捐赠人登录');
    const p1donorToken = p1donor.token;
    const p1donorUid = Number(p1donor.userInfo.userId);
    const p1Feed = await call('GET', '/api/mp/story/feed', undefined, p1donorToken, 'P1捐赠人故事流首刷');
    assert.ok(p1Feed.stay && p1Feed.stay.granted === true, '故事流首刷应触发每日暖心入账');
    assert.strictEqual(Number(p1Feed.stay.amount), 2, '每日暖心默认 +2（settlementConfig.dailyStayLove）');
    ok('P1 造数：故事流每日暖心 +2（stay.granted=true）');

    const sumP1a = await call('GET', '/api/mp/love/summary', undefined, p1donorToken);
    assert.strictEqual(Number(sumP1a.giftBalance), 2, '暖心值桶应为 2（仅暖心值用户）');
    assert.strictEqual(Number(sumP1a.welfareBalance), 0, '公益积分桶应为 0');
    assert.strictEqual(Number(sumP1a.cashBalance), 0, '公益余额桶应为 0');
    // T1 下发契约：pendingLove 字段必须存在（缺省 C 端不显示该行，但服务端必须给数）
    assert.ok(Number.isFinite(Number(sumP1a.pendingLove)), 'summary 应下发 pendingLove 数值字段');
    assert.strictEqual(Number(sumP1a.pendingLove), 0, '无待入账佣金时 pendingLove 应为 0');
    ok('三账户口径：暖心值 2 / 公益积分 0 / 公益余额 0，pendingLove=0（T1 只增不改）');

    // 旧限制已删：仅暖心值直接捐公益项目必须成功（旧代码 40084「签到积分只能捐赠给具体农户」）
    const p1Proj = await call('POST', '/api/mp/love/donate', { agreementAccepted: true, 
      amount: 1, targetProjectId: 1, requestId: 'p1-proj-gift-1',
    }, p1donorToken, '仅暖心值捐公益项目');
    assert.ok(p1Proj.donationNo, '仅暖心值捐项目应成功（R2 已删除旧限制）');
    assert.strictEqual(Number(p1Proj.welfareLove), 0, 'C 端视图应带 welfareLove 字段');
    const p1ProjRow = await donationRowOf(p1Proj.donationNo);
    assert.ok(p1ProjRow, 'donations 应落库该单（库重读纪律）');
    assert.strictEqual(Number(p1ProjRow.giftLove), 1, '应整笔扣暖心值桶');
    assert.strictEqual(Number(p1ProjRow.welfareLove), 0, '公益积分部分应为 0');
    assert.strictEqual(Number(p1ProjRow.cashLove), 0, '公益余额部分应为 0');
    assert.strictEqual(Number(p1ProjRow.amountFen), 10, '1 个 = 0.1 元 = 10 分');
    assert.strictEqual(Number(p1ProjRow.merchantFen), 0, 'R3：暖心值→项目 商家份额 0');
    assert.strictEqual(Number(p1ProjRow.platformFen), 10, 'R3：暖心值→项目 全额入公益池');
    assert.strictEqual(Number(p1ProjRow.merchantGiftFen) + Number(p1ProjRow.merchantWelfareFen) +
      Number(p1ProjRow.merchantCashFen), 0, '商家三段分项应全 0');
    assert.strictEqual(Number(p1ProjRow.platformFen) + Number(p1ProjRow.merchantFen),
      Number(p1ProjRow.amountFen), '恒等式 platform + merchant ≡ amountFen');
    ok('R3 实测：仅暖心值捐 1 个 → platformFen=10 / merchantFen=0（gift0/welfare0/cash0）');

    const sumP1b = await call('GET', '/api/mp/love/summary', undefined, p1donorToken);
    assert.strictEqual(Number(sumP1b.giftBalance), 1, '捐 1 个后暖心值桶余 1');
    ok('R2 核销：暖心值桶 2→1（用户只看到总个数，桶由服务端自动拆）');

    console.log('========================================================');
    console.log('⑪ P1 场景②前置：暖心值→农户 维持 20/80 现状 + 农户绑定账号得公益积分');

    const p1ToFarmer = await call('POST', '/api/mp/love/donate', { agreementAccepted: true, 
      amount: 1, targetFarmerId: farmerId, requestId: 'p1-farmer-gift-1',
    }, p1donorToken, '暖心值定向捐农户');
    const p1ToFarmerRow = await donationRowOf(p1ToFarmer.donationNo);
    assert.strictEqual(Number(p1ToFarmerRow.giftLove), 1);
    assert.strictEqual(Number(p1ToFarmerRow.amountFen), 10);
    assert.strictEqual(Number(p1ToFarmerRow.platformFen), 2, '定向农户暖心值 20% = 2 分（现状不回退）');
    assert.strictEqual(Number(p1ToFarmerRow.merchantFen), 8, '定向农户暖心值 80% = 8 分（现状不回退）');
    assert.strictEqual(Number(p1ToFarmerRow.merchantGiftFen), 8);
    assert.strictEqual(Number(p1ToFarmerRow.merchantWelfareFen), 0, '无公益积分部分时 welfare 份额应为 0');
    const ownerSum1 = await call('GET', '/api/mp/love/summary', undefined, ownerToken);
    assert.strictEqual(Number(ownerSum1.welfareBalance), 0.8,
      '农户绑定账号应收到 8 分折 0.8 个公益积分（现状链路）');
    ok('现状链路：暖心值→农户 20/80（platformFen=2 / merchantFen=8），农户公益积分 +0.8');

    console.log('========================================================');
    console.log('⑫ P1 场景②前置：再攒公益积分（第二捐赠人捐 2 个）+ 建农户 B（划转目标）');

    const p1donor2 = await call('POST', '/api/mp/auth/login', { code: 'multi:p1-donor2' }, undefined, 'P1捐赠人2登录');
    const p1donor2Token = p1donor2.token;
    await call('GET', '/api/mp/story/feed', undefined, p1donor2Token, '捐赠人2故事流首刷');
    const p1donor2Sum = await call('GET', '/api/mp/love/summary', undefined, p1donor2Token);
    assert.strictEqual(Number(p1donor2Sum.giftBalance), 2, '捐赠人2 应有 2 个暖心值');
    const p1ToFarmer2 = await call('POST', '/api/mp/love/donate', { agreementAccepted: true, 
      amount: 2, targetFarmerId: farmerId, requestId: 'p1-farmer-gift-2',
    }, p1donor2Token, '暖心值 2 个定向捐农户');
    const p1ToFarmer2Row = await donationRowOf(p1ToFarmer2.donationNo);
    assert.strictEqual(Number(p1ToFarmer2Row.platformFen), 4, '2 个 = 20 分，平台 20% = 4 分（现状）');
    assert.strictEqual(Number(p1ToFarmer2Row.merchantGiftFen), 16, '商家 80% = 16 分（现状）');
    const ownerSum2 = await call('GET', '/api/mp/love/summary', undefined, ownerToken);
    assert.strictEqual(Number(ownerSum2.welfareBalance), 2.4, '店主公益积分 0.8 + 1.6 = 2.4');
    ok('公益积分攒数：店主 welfareBalance=2.4（0.8 + 1.6）');

    const createdB = await call('POST', '/api/admin/farmer/create', {
      name: 'P1 划转冒烟商店',
      contactName: '店主乙',
      phone: '13800009902',
      regionText: '湖南省 长沙市 岳麓区',
      disabilityType: '肢体残疾',
      disabilityLevel: 2,
    }, adminToken, '运营代建商家B');
    const farmerIdB = Number(createdB.farmerId);
    assert.ok(farmerIdB > 0, '农户B代建应返回 farmerId');
    const farmer2Login = await call('POST', '/api/mp/auth/login', { code: 'multi:p1-farmer2' }, undefined, '农户B店主登录');
    const farmer2Token = farmer2Login.token;
    const farmer2Uid = Number(farmer2Login.userInfo.userId);
    const enrolledB = await call('POST', '/api/mp/farmer/enroll', { code: createdB.enrollCode }, farmer2Token, '农户B店主认领');
    assert.strictEqual(Number(enrolledB.farmerId), farmerIdB, '农户B认领应绑定 farmerIdB');
    ok('农户B就绪：farmerIdB=' + farmerIdB + '（绑定 userId=' + farmer2Uid + '，与店主A无归属关系）');

    console.log('========================================================');
    console.log('⑬ P1-R3 场景②：公益积分→农户 100% 划转（platformFen=0，农户 welfare 增量=捐赠个数）');

    // 店主 A（公益积分 2.4，无暖心值/公益余额）向另一家店的农户 B 定向捐赠 2 个：
    // R2 顺序 gift→welfare→cash 下 gift/cash 都是 0，整笔落在公益积分桶
    const p1Welfare = await call('POST', '/api/mp/love/donate', { agreementAccepted: true, 
      amount: 2, targetFarmerId: farmerIdB, requestId: 'p1-welfare-farmer-1',
    }, ownerToken, '公益积分定向划转');
    const p1WelfareRow = await donationRowOf(p1Welfare.donationNo);
    assert.strictEqual(Number(p1WelfareRow.welfareLove), 2, '捐赠台账应记公益积分 2 个');
    assert.strictEqual(Number(p1WelfareRow.giftLove), 0, '不应误扣暖心值');
    assert.strictEqual(Number(p1WelfareRow.cashLove), 0, '不应误扣公益余额');
    assert.strictEqual(Number(p1WelfareRow.amountFen), 20, '2 个 = 20 分');
    assert.strictEqual(Number(p1WelfareRow.merchantWelfareFen), 20, 'R3：公益积分→农户 1:1 全额（20 分）');
    assert.strictEqual(Number(p1WelfareRow.platformFen), 0, 'R3：公益积分→农户 platform 0');
    assert.strictEqual(Number(p1WelfareRow.merchantFen), 20, 'merchantFen = gift0 + welfare20 + cash0');
    const farmer2Sum = await call('GET', '/api/mp/love/summary', undefined, farmer2Token);
    assert.strictEqual(Number(farmer2Sum.welfareBalance), 2, '农户 welfare 增量应=捐赠个数（2）');
    assert.strictEqual(Number(farmer2Sum.giftBalance), 0, '农户不应收到暖心值');
    const farmer2Recs = await call('GET',
      '/api/mp/love/records?type=donation_income_gift&pageNum=1&pageSize=20', undefined, farmer2Token);
    const welfareTx = farmer2Recs.list.filter(function (t) {
      return String(t.refNo) === String(p1Welfare.donationNo) + ':welfare';
    })[0];
    assert.ok(welfareTx, '流水应有 refNo=捐赠编号:welfare 的公益积分入账');
    assert.strictEqual(welfareTx.bucket, 'welfare', '入账桶应为 welfare');
    assert.ok(String(welfareTx.remark).indexOf('收到爱心捐赠（公益积分）') > -1,
      '入账 remark 应为「收到爱心捐赠（公益积分）」，实际：' + welfareTx.remark);
    ok('R3 实测：公益积分→农户 2 个 → platformFen=0 / merchantFen=20（welfare 段 20），农户 +2');

    console.log('========================================================');
    console.log('⑭ P1-R3 场景③：公益积分+公益余额混合捐项目（恒等式与分项全对）');

    await call('POST', '/api/admin/love/grant', {
      userId: farmer2Uid, amount: 2, reason: 'P1 混合扣减冒烟发放', requestNo: 'p1-grant-1',
    }, adminToken, '发放公益余额');
    const farmer2Sum2 = await call('GET', '/api/mp/love/summary', undefined, farmer2Token);
    assert.strictEqual(Number(farmer2Sum2.cashBalance), 2, '公益余额桶应为 2');
    assert.strictEqual(Number(farmer2Sum2.welfareBalance), 2, '公益积分桶应仍为 2');
    // R2 顺序（项目）：公益积分 2 个先扣 → 差额 1 个落公益余额桶
    const p1Mixed = await call('POST', '/api/mp/love/donate', { agreementAccepted: true, 
      amount: 3, targetProjectId: 1, requestId: 'p1-mixed-proj-1',
    }, farmer2Token, '公益积分+公益余额混合捐项目');
    const p1MixedRow = await donationRowOf(p1Mixed.donationNo);
    assert.strictEqual(Number(p1MixedRow.welfareLove), 2, '公益项目优先扣公益积分：2 个');
    assert.strictEqual(Number(p1MixedRow.giftLove), 0, '暖心值应为 0（无存量）');
    assert.strictEqual(Number(p1MixedRow.cashLove), 1, '差额由公益余额补足：1 个');
    assert.strictEqual(Number(p1MixedRow.amountFen), 30, '3 个 = 30 分');
    assert.strictEqual(Number(p1MixedRow.merchantWelfareFen), 0, 'R3：公益积分→项目 商家份额 0');
    assert.strictEqual(Number(p1MixedRow.merchantGiftFen), 0, 'R3：暖心值→项目 商家份额 0');
    assert.strictEqual(Number(p1MixedRow.merchantCashFen), 8, '公益余额段 10 分维持 20/80：商家 8 分');
    assert.strictEqual(Number(p1MixedRow.merchantFen), 8, 'merchantFen = gift0 + welfare0 + cash8');
    assert.strictEqual(Number(p1MixedRow.platformFen), 22, 'platform = 30 − 8（公益积分 20 + 公益余额 2）');
    assert.strictEqual(Number(p1MixedRow.platformFen) + Number(p1MixedRow.merchantFen),
      Number(p1MixedRow.amountFen), '恒等式 platform + merchant ≡ amountFen');
    const mixedRecs = await call('GET', '/api/mp/love/records?type=donate&pageNum=1&pageSize=20', undefined, farmer2Token);
    const mixedTxs = mixedRecs.list.filter(function (t) {
      return String(t.refNo) === String(p1Mixed.donationNo);
    });
    assert.strictEqual(mixedTxs.length, 2, '混合捐赠应拆成两条支出流水（公益积分 + 公益余额）');
    assert.ok(mixedTxs.some(function (t) {
      return t.bucket === 'welfare' &&
        String(t.remark).indexOf('爱心捐赠（公益积分，全额公益池）') > -1;
    }), '公益积分支出 remark 应反映「全额公益池」新拆分');
    assert.ok(mixedTxs.some(function (t) {
      return t.bucket === 'cash' && String(t.remark).indexOf('爱心捐赠（公益余额）') > -1;
    }), '公益余额支出 remark 应为「爱心捐赠（公益余额）」口径');
    ok('R3 实测：混合捐 3 个 → platformFen=22 / merchantFen=8（gift0/welfare0/cash8），恒等式成立');

    console.log('========================================================');
    console.log('⑮ P1-R2 场景④/⑤：三桶不足 40072 新文案（含「还差 D 个」，旧限制文案不再出现）');

    const p1poor = await call('POST', '/api/mp/auth/login', { code: 'multi:p1-poor' }, undefined, 'P1低余额用户登录');
    const p1poorToken = p1poor.token;
    const p1poorUid = Number(p1poor.userInfo.userId);
    await call('GET', '/api/mp/story/feed', undefined, p1poorToken, '低余额用户故事流首刷');
    const p1Insufficient = await api('POST', '/api/mp/love/donate', { agreementAccepted: true, 
      amount: 5, targetProjectId: 1,
    }, p1poorToken);
    assert.strictEqual(p1Insufficient.code, 40072,
      '三桶合计不足应 40072，实际 ' + p1Insufficient.code + '（' + p1Insufficient.message + '）');
    assert.strictEqual(p1Insufficient.message,
      '可用爱心资产不足：当前共 2 个（暖心值 2 / 公益积分 0 / 公益余额 0），本次需 5 个，还差 3 个',
      '40072 文案应与计划 T1.1 逐字一致（X=三桶合计=balance）');
    assert.ok(String(p1Insufficient.message).indexOf('还差 3 个') > -1, '文案应含「还差 D 个」差额引导');
    assert.ok(String(p1Insufficient.message).indexOf('签到积分只能捐赠给具体农户') === -1,
      '旧限制文案不应再出现（R2 已删除该限制）');
    const dP1 = await dbNow();
    const poorDonations = (dP1.donations || []).filter(function (x) {
      return Number(x.userId) === p1poorUid;
    });
    assert.strictEqual(poorDonations.length, 0, '不足被拒不应落任何捐赠单');
    ok('R2 实测：40072「当前共 2 个（暖心值 2 / 公益积分 0 / 公益余额 0）…还差 3 个」逐字命中，未落单');

    console.log('========================================================');
    console.log('⑯ P1-T1.4：项目审核守卫（auditStatus=0 拒捐；undefined 容忍已在⑩隐式验证）');

    /*
     * C3 字段契约演练：charityProject.js 尚未下发 auditStatus 时（⑩捐默认项目已证明放行）；
     * 字段一旦下发为 0（待审），donateApply 必须拒绝。这里直接在快照里登记一个待审项目行，
     * 只为在 C3 落地前钉住 T1.4 的守卫行为（造数不经 HTTP，与暖心值/公益积分造数无关）。
     */
    await store.runInScope(function (d) {
      const charity = require('../src/charityProject');
      charity.ensureProjects(d);
      d.charityProjects.push({
        projectId: 901,
        title: 'P1 审核守卫冒烟项目（待审）',
        status: 1,
        auditStatus: 0,
      });
    });
    const p1AuditBlocked = await api('POST', '/api/mp/love/donate', { agreementAccepted: true, 
      amount: 1, targetProjectId: 901,
    }, p1donorToken);
    assert.strictEqual(p1AuditBlocked.code, 40084,
      '待审项目（auditStatus=0）应 40084，实际 ' + p1AuditBlocked.code);
    assert.strictEqual(p1AuditBlocked.message, '公益项目不存在或已结束',
      '审核守卫文案应保持「公益项目不存在或已结束」');
    ok('T1.4：auditStatus=0 → 40084「公益项目不存在或已结束」（undefined 容忍 + 显式 0 拦截）');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
  } finally {
    server.close();
    if (USE_MYSQL) {
      const mysqlStore = require(path.join(__dirname, '..', 'src', 'drivers', 'mysqlStore'));
      setTimeout(function () {
        mysqlStore.close().catch(function () {}).then(function () { process.exit(failed ? 1 : 0); });
      }, 300);
      return;
    }
    setTimeout(function () {
      try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (err) {}
      process.exit(failed ? 1 : 0);
    }, 300);
  }
})();

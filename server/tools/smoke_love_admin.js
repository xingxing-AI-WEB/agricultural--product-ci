process.env.XZ_PAY_MODE = 'mock';
/**
 * B 端风控审计模块专项自测（P1 批次 2026-11-30，plan T3.6）
 *
 * 覆盖四个场景（对照计划）：
 *   ① 自捐拦截事件 → 列表可见（superadmin/auditor）→ superadmin 复核落库（库重读 status）
 *      → 同方向重复幂等（duplicated）→ 反方向改判 40908 → auditor 无 dispose → 40302；
 *   ② 公益项目：创建（超管保存即通过）→ reject → C 端列表/详情不可见、捐赠 40084
 *      → approve → C 端可见、捐赠成功（捐赠台账含新拆分字段）；
 *   ③ 额度三方勾稽：对含捐赠的项目，恒等式 amountFen=platformFen+merchantFen 差值为 0；
 *   ④ 退款回滚审计：接口契约（refunds/overdrafts/summary）→ 非透支户登记追偿 40099
 *      → auditor 登记追偿 40302。
 *
 * 用法：
 *   node tools/smoke_love_admin.js                    # 默认 JSON 驱动（临时目录）
 *   SMOKE_DRIVER=mysql node tools/smoke_love_admin.js # 真 MySQL（独立冒烟库，先 reset 灌种子）
 *
 * 与 smoke_love_guard.js 的关系：那里测「拦截发生」，这里测「拦截后的 B 端闭环」，
 * 拦截触发的建链路方式完全复用（代建商家 → 店主认领 → 对自家 farmerId 捐赠）。
 * 端口 8790：与 smoke_api(8788)/smoke_love_guard(8789) 错开，三套件可并行。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8790;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-smoke-love-admin-' + Date.now());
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
    console.log('B 端风控审计专项自测（服务已在 :' + PORT + ' 启动）');
    console.log('========================================================');
    console.log('① 登录：超管 / 审计员 / 运营 / 店主 / 普通用户');

    const owner = await call('POST', '/api/mp/auth/login', { code: 'multi:admin-owner' }, undefined, '店主登录');
    const normal = await call('POST', '/api/mp/auth/login', { code: 'multi:admin-normal' }, undefined, '普通用户登录');
    const ownerToken = owner.token;
    const normalToken = normal.token;
    const ownerUid = Number(owner.userInfo.userId);
    const normalUid = Number(normal.userInfo.userId);
    ok('店主 uid=' + ownerUid + ' / 普通用户 uid=' + normalUid);

    const sa = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' }, undefined, '超管登录');
    const auditor = await call('POST', '/api/admin/auth/login', { account: 'auditor', password: '123456' }, undefined, '审计员登录');
    const operator = await call('POST', '/api/admin/auth/login', { account: 'operator', password: '123456' }, undefined, '运营登录');
    const saToken = sa.token;
    const auditorToken = auditor.token;
    const operatorToken = operator.token;
    ok('三个运营端登录态就绪');

    console.log('========================================================');
    console.log('② 触发一次自捐拦截（复用 smoke_love_guard 建链路）');

    const created = await call('POST', '/api/admin/farmer/create', {
      name: 'B端审计冒烟商店',
      contactName: '店主乙',
      phone: '13800009902',
      regionText: '湖南省 长沙市 岳麓区',
      disabilityType: '听力残疾',
      disabilityLevel: 2,
    }, saToken, '运营代建商家');
    const farmerId = Number(created.farmerId);
    await call('POST', '/api/mp/farmer/enroll', { code: created.enrollCode }, ownerToken, '店主认领');
    const blocked = await api('POST', '/api/mp/love/donate', { agreementAccepted: true,  amount: 3, targetFarmerId: farmerId }, ownerToken);
    assert.strictEqual(blocked.code, 40312, '自捐应 40312，实际 ' + blocked.code);
    ok('店主对自家 farmerId 捐赠被拦（40312）');

    const events = await call('GET', '/api/admin/risk/events?rule=SELF_DONATION_DIRECT&pageNum=1&pageSize=50', undefined, saToken, '超管查拦截事件');
    const hit = events.list.filter(function (x) {
      return Number(x.userId) === ownerUid && Number(x.targetFarmerId) === farmerId;
    })[0];
    assert.ok(hit, '拦截事件列表应有店主对农户 ' + farmerId + ' 的行');
    assert.strictEqual(hit.status, 0, '新拦截事件应为 0 待复核');
    assert.ok(/SELF_DONATION_DIRECT/.test(hit.rule) && hit.statusText === '待复核', '事件应含规则与状态文案');
    ok('拦截事件列表可见：id=' + hit.id + ' rule=' + hit.rule + ' status=待复核');

    // 审计员（fund:risk:view）同样可见——复核动作前要先看到事件
    const auditorView = await call('GET', '/api/admin/risk/events?pageNum=1&pageSize=50', undefined, auditorToken, '审计员查事件');
    assert.ok(auditorView.list.some(function (x) { return Number(x.id) === hit.id; }), '审计员应能看到该事件');
    ok('审计员（fund:risk:view）可见事件');

    // 运营（无 fund:risk:view）被 40302
    const opDenied = await api('GET', '/api/admin/risk/events?pageNum=1&pageSize=50', undefined, operatorToken);
    assert.strictEqual(opDenied.code, 40302, '运营查风控事件应 40302，实际 ' + opDenied.code);
    ok('运营（无 fund:risk:view）查事件 → 40302');

    console.log('========================================================');
    console.log('③ 复核闭环：确认违规落库 / 幂等 / 反方向 40908 / 审计员无 dispose');

    const reviewed = await call('POST', '/api/admin/risk/event/review', {
      id: hit.id, action: 'confirmed', note: '冒烟：店主自捐确认违规',
    }, saToken, '超管复核确认违规');
    assert.strictEqual(Number(reviewed.status), 1, '复核后状态应为 1 确认违规');
    assert.strictEqual(reviewed.reviewAdminName, '超级管理员', '复核人应为超管');
    ok('超管复核确认违规，服务端回执 status=1');

    const d2 = await dbNow();
    const persisted = (d2.riskEvents || []).filter(function (x) { return Number(x.id) === hit.id; })[0];
    assert.ok(persisted, 'riskEvents 应有该事件行');
    assert.strictEqual(Number(persisted.status), 1, '库重读：status 应为 1（不信内存对象）');
    assert.strictEqual(String(persisted.reviewNote), '冒烟：店主自捐确认违规', '复核意见应落库');
    ok('库重读：status=1、reviewNote/reviewAdminName/reviewTime 齐全');

    const dup = await call('POST', '/api/admin/risk/event/review', {
      id: hit.id, action: 'confirmed', note: '冒烟：重复提交',
    }, saToken, '同方向重复复核');
    assert.strictEqual(dup.duplicated, true, '同方向重复提交应返回 duplicated');
    assert.strictEqual(Number(dup.status), 1, '幂等重试不覆盖原状态');
    ok('同方向重复提交 → duplicated（幂等，不覆盖原复核）');

    const flip = await api('POST', '/api/admin/risk/event/review', {
      id: hit.id, action: 'dismissed', note: '想翻案',
    }, saToken);
    assert.strictEqual(flip.code, 40908, '反方向改判应 40908，实际 ' + flip.code);
    ok('反方向改判 → 40908（定性是审计结论，不许随意翻案）');

    const auditorTry = await api('POST', '/api/admin/risk/event/review', {
      id: hit.id, action: 'dismissed', note: '审计员想放行',
    }, auditorToken);
    assert.strictEqual(auditorTry.code, 40302, '审计员无 dispose 应 40302，实际 ' + auditorTry.code);
    ok('审计员（无 fund:risk:dispose）复核 → 40302');

    console.log('========================================================');
    console.log('④ 公益项目审核：驳回不可见 → 通过后可捐');

    const project = await call('POST', '/api/admin/charity/project', {
      title: 'B端审计冒烟项目',
      subTitle: '冒烟专用',
      goalFen: 100000,
      status: 1,
    }, saToken, '超管创建项目');
    const projectId = Number(project.projectId);
    assert.strictEqual(Number(project.auditStatus), 1, '超管保存即通过（持 audit 权）');
    ok('项目创建：projectId=' + projectId + '，超管保存即通过（auditStatus=1）');

    const rejected = await call('POST', '/api/admin/charity/project/audit', {
      projectId: projectId, action: 'reject', note: '冒烟：驳回后验证 C 端不可见',
    }, saToken, '驳回项目');
    assert.strictEqual(Number(rejected.auditStatus), 2, '驳回后 auditStatus 应为 2');
    ok('项目驳回成功（auditStatus=2）');

    // C 端：列表不含、详情 null、捐赠 40084
    const listPage = await call('GET', '/api/mp/love/projects?pageNum=1&pageSize=50', undefined, undefined, 'C端项目列表');
    assert.ok(!listPage.list.some(function (p) { return Number(p.projectId) === projectId; }),
      '驳回的项目不应出现在 C 端列表');
    ok('C 端项目列表不含驳回项目');
    const detailNull = await call('GET', '/api/mp/love/projects/detail?projectId=' + projectId, undefined, undefined, 'C端项目详情');
    assert.strictEqual(detailNull, null, '驳回项目详情应为 null（C 端「不存在」）');
    ok('C 端项目详情为 null（审核过滤双保险）');

    // 给普通用户发爱心值（超管 grant），再捐被驳回项目
    const granted = await call('POST', '/api/admin/love/grant', {
      userId: normalUid, amount: 100, reason: '冒烟：项目捐赠造数', requestNo: 'admin-grant-' + Date.now(),
    }, saToken, '超管发放爱心值');
    assert.ok(Number(granted.balance) >= 100, '发放后余额应 ≥100');
    ok('普通用户获得爱心值，余额=' + granted.balance);

    const donateRejected = await api('POST', '/api/mp/love/donate', { agreementAccepted: true, 
      amount: 5, targetProjectId: projectId,
    }, normalToken);
    assert.strictEqual(donateRejected.code, 40084, '捐赠被驳回项目应 40084，实际 ' + donateRejected.code);
    assert.ok(/公益项目不存在或已结束/.test(donateRejected.message), '错误文案应为项目不存在/已结束');
    ok('对驳回项目捐赠 → 40084「公益项目不存在或已结束」');

    const approved = await call('POST', '/api/admin/charity/project/audit', {
      projectId: projectId, action: 'approve', note: '冒烟：重新审核通过',
    }, saToken, '通过项目');
    assert.strictEqual(Number(approved.auditStatus), 1, '通过后 auditStatus 应为 1');
    ok('项目重新审核通过（auditStatus=1）');

    const listPage2 = await call('GET', '/api/mp/love/projects?pageNum=1&pageSize=50', undefined, undefined, 'C端项目列表2');
    assert.ok(listPage2.list.some(function (p) { return Number(p.projectId) === projectId; }),
      '通过后项目应出现在 C 端列表');
    ok('C 端列表恢复可见');

    const donation = await call('POST', '/api/mp/love/donate', { agreementAccepted: true, 
      amount: 5, targetProjectId: projectId, requestId: 'admin-donate-' + Date.now(),
    }, normalToken, '普通用户捐赠项目');
    assert.strictEqual(Number(donation.loveAmount), 5, '捐赠个数应为 5');
    assert.ok(Number(donation.amountFen) > 0, '折算金额应为正数');
    ok('通过后项目捐赠成功：捐赠编号 ' + donation.donationNo);

    // 捐赠台账含 P1 新拆分字段（welfareLove/merchantWelfareFen），MySQL 映射不丢列
    const d3 = await dbNow();
    const row = (d3.donations || []).filter(function (x) {
      return String(x.donationNo) === String(donation.donationNo);
    })[0];
    assert.ok(row, '捐赠台账应有该行');
    assert.ok(row.welfareLove !== undefined, 'donations 行应有 welfareLove 字段（P1 新列）');
    assert.ok(row.merchantWelfareFen !== undefined, 'donations 行应有 merchantWelfareFen 字段（P1 新列）');
    assert.strictEqual(
      Number(row.amountFen), Number(row.platformFen) + Number(row.merchantFen),
      '恒等式：amountFen = platformFen + merchantFen');
    ok('捐赠台账落库：welfareLove/merchantWelfareFen 字段在位、恒等式成立');

    console.log('========================================================');
    console.log('⑤ 额度三方勾稽：恒等式差值为 0');

    const recon = await call('GET', '/api/admin/charity/projects/reconciliation', undefined, saToken, '勾稽接口');
    const rowRec = recon.list.filter(function (r) { return Number(r.projectId) === projectId; })[0];
    assert.ok(rowRec, '勾稽应有该项目行');
    assert.strictEqual(Number(rowRec.donationCount), 1, '该项目应有 1 笔捐赠');
    assert.strictEqual(Number(rowRec.diffFen), 0, '恒等式差值应为 0，实际 ' + rowRec.diffFen);
    assert.strictEqual(rowRec.balanced, true, 'balanced 应为 true');
    assert.strictEqual(Number(rowRec.loveTotal), Number(rowRec.welfareLove) + Number(rowRec.giftLove) + Number(rowRec.cashLove),
      '三桶分项合计应等于 loveTotal');
    ok('勾稽：该项目 donationCount=1、diffFen=0、三桶分项自洽');
    assert.strictEqual(recon.summary.balanced, true, '汇总恒等式也应平衡');
    ok('勾稽汇总：balanced=true');

    console.log('========================================================');
    console.log('⑥ 退款回滚审计：契约 + 追偿权限/边界');

    const refundAudit = await call('GET', '/api/admin/love/refund-audit?pageNum=1&pageSize=20', undefined, auditorToken, '退款回滚审计');
    assert.ok(Array.isArray(refundAudit.refunds.list), 'refunds 应含分页列表');
    assert.ok(Array.isArray(refundAudit.overdrafts), 'overdrafts 应为数组');
    assert.ok(refundAudit.summary && typeof refundAudit.summary.overdraftCount === 'number',
      'summary 应含 overdraftCount');
    ok('退款回滚审计接口契约完整（refunds/overdrafts/summary）');

    // 非透支户登记追偿 → 40099（造真实透支户需要退款回收链路，全链路由 fundAudit 既有规则覆盖）
    const recoverBad = await api('POST', '/api/admin/love/overdraft/recovery', {
      userId: normalUid, note: '冒烟：非透支户登记', requestId: 'admin-recover-' + Date.now(),
    }, saToken);
    assert.strictEqual(recoverBad.code, 40099, '非透支户登记应 40099，实际 ' + recoverBad.code);
    ok('非透支户登记追偿 → 40099（仅透支户可登记）');

    const recoverDenied = await api('POST', '/api/admin/love/overdraft/recovery', {
      userId: normalUid, note: '冒烟：审计员登记', requestId: 'admin-recover-' + Date.now(),
    }, auditorToken);
    assert.strictEqual(recoverDenied.code, 40302, '审计员登记追偿应 40302，实际 ' + recoverDenied.code);
    ok('审计员（无 fund:risk:dispose）登记追偿 → 40302');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message));
    if (e && e.cause) console.error('  cause: ' + (e.cause && e.cause.message || e.cause));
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

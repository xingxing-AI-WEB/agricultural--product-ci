process.env.XZ_PAY_MODE = 'mock';
/**
 * P2 风控基建专项自测（2026-12-01，plan T1.2）
 *
 * 覆盖：
 *   ① L5 收款账户聚类：用户 A/B 用同一 payeeAccount 换零钱 → linkedUserIdsOf 互含；
 *   ② L5 手机号聚类：两个农户档案同 phone、分别绑定用户 → 关联用户互含；
 *   ③ 回捐闭环检测：C 捐给 D 的农户、D 捐给 C 的农户（窗口内）→ detectDonationLoop
 *      命中；无反向捐赠时返回 null；
 *   ④ 商户看板聚合：merchantBoardOf/boardSummary 结构完整、数值自洽；
 *   ⑤ 接口探测：GET /api/admin/risk/board —— 若 server-biz（D3）尚未合入该路由，
 *      服务应返回 40400「接口不存在」且**不崩**；合入后应返回 code 0。
 *      集成轮（D3 落地后）会把这个断言收紧为必须 code 0。
 *
 * 用法：
 *   node tools/smoke_love_p2.js                    # 默认 JSON 驱动（临时目录）
 *   SMOKE_DRIVER=mysql node tools/smoke_love_p2.js # 真 MySQL（独立冒烟库，先 reset 灌种子）
 *
 * 端口 8791：与 smoke_api(8788)/guard(8789)/admin(8790) 错开，四套件可并行。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8791;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-smoke-love-p2-' + Date.now());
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
const riskBoard = require(path.join(__dirname, '..', 'src', 'riskBoard.js'));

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

/** 运营代建农户并返回 { farmerId, enrollCode }（smoke_love_guard 同款建链路） */
async function createFarmer(adminToken, name, phone) {
  const c = await call('POST', '/api/admin/farmer/create', {
    name: name,
    contactName: name + '联系人',
    phone: phone,
    regionText: '湖南省 长沙市 岳麓区',
    disabilityType: '肢体残疾',
    disabilityLevel: 1,
  }, adminToken, '代建农户 ' + name);
  return { farmerId: Number(c.farmerId), enrollCode: String(c.enrollCode) };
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
    console.log('P2 风控基建专项自测（服务已在 :' + PORT + ' 启动）');
    console.log('========================================================');
    console.log('① 登录与运营端');

    const sa = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' }, undefined, '超管登录');
    const saToken = sa.token;
    const a = await call('POST', '/api/mp/auth/login', { code: 'multi:p2-user-a' }, undefined, '用户A登录');
    const b = await call('POST', '/api/mp/auth/login', { code: 'multi:p2-user-b' }, undefined, '用户B登录');
    const c = await call('POST', '/api/mp/auth/login', { code: 'multi:p2-user-c' }, undefined, '用户C登录');
    const d = await call('POST', '/api/mp/auth/login', { code: 'multi:p2-user-d' }, undefined, '用户D登录');
    const aUid = Number(a.userInfo.userId), bUid = Number(b.userInfo.userId);
    const cUid = Number(c.userInfo.userId), dUid = Number(d.userInfo.userId);
    ok('登录态就绪：A=' + aUid + ' B=' + bUid + ' C=' + cUid + ' D=' + dUid);

    /* ---------------- ③ 回捐闭环（先做，避免与 ① 的收款账户聚类互相影响自捐拦截） ---------------- */
    console.log('========================================================');
    console.log('② 回捐闭环检测：C→D农户、D→C农户 构成双向对');

    const fC = await createFarmer(saToken, 'P2闭环农户C', '13900001001');
    await call('POST', '/api/mp/farmer/enroll', { code: fC.enrollCode }, c.token, 'C认领农户C');
    const fD = await createFarmer(saToken, 'P2闭环农户D', '13900001002');
    await call('POST', '/api/mp/farmer/enroll', { code: fD.enrollCode }, d.token, 'D认领农户D');
    ok('农户绑定：C→farmer' + fC.farmerId + '（user_id=' + cUid + '）、D→farmer' + fD.farmerId + '（user_id=' + dUid + '）');

    // 给 C/D 发爱心值（grant 落可兑桶，可捐赠）
    await call('POST', '/api/admin/love/grant', {
      userId: cUid, amount: 50, reason: 'P2闭环造数', requestNo: 'p2-grant-c-' + Date.now(),
    }, saToken, '给C发爱心值');
    await call('POST', '/api/admin/love/grant', {
      userId: dUid, amount: 50, reason: 'P2闭环造数', requestNo: 'p2-grant-d-' + Date.now(),
    }, saToken, '给D发爱心值');

    // D 先捐给 C 的农户
    const dToC = await call('POST', '/api/mp/love/donate', { agreementAccepted: true, 
      amount: 10, targetFarmerId: fC.farmerId, requestId: 'p2-donate-dc-' + Date.now(),
    }, d.token, 'D捐给C农户');
    // 此刻检测 D→C 这笔：反向（C→D农户）尚未发生 → 应返回 null
    let snap = await dbNow();
    let probe = riskBoard.detectDonationLoop(snap, (snap.donations || []).filter(function (x) {
      return String(x.donationNo) === String(dToC.donationNo);
    })[0]);
    assert.strictEqual(probe, null, '单向捐赠不应检出回捐闭环');
    ok('单向捐赠（D→C农户）→ 未检出闭环（null）');

    // C 再捐给 D 的农户 → 构成双向对
    const cToD = await call('POST', '/api/mp/love/donate', { agreementAccepted: true, 
      amount: 10, targetFarmerId: fD.farmerId, requestId: 'p2-donate-cd-' + Date.now(),
    }, c.token, 'C捐给D农户');
    snap = await dbNow();
    probe = riskBoard.detectDonationLoop(snap, (snap.donations || []).filter(function (x) {
      return String(x.donationNo) === String(cToD.donationNo);
    })[0]);
    assert.ok(probe && probe.loop === true, '双向捐赠应检出回捐闭环');
    assert.strictEqual(probe.userA, cUid, 'userA 应为本次捐赠人 C');
    assert.strictEqual(probe.userB, dUid, 'userB 应为目标农户的绑定用户 D');
    assert.strictEqual(probe.farmerId, fD.farmerId, 'farmerId 应为本次捐赠目标农户');
    ok('双向捐赠（C→D农户）→ 检出闭环：userA=C userB=D farmerId=' + probe.farmerId);

    // 边界：捐给自己农户不构成回捐对（userB===userA 直接 null）
    probe = riskBoard.detectDonationLoop(snap, {
      userId: cUid, targetFarmerId: fC.farmerId, createTime: '2026-12-01 10:00:00',
    });
    assert.strictEqual(probe, null, '自捐不构成回捐对（自捐有专门的拦截链路）');
    ok('自捐（C→自家农户）→ 不检出回捐对（null）');

    /* ---------------- ④ 商户看板聚合 ---------------- */
    console.log('========================================================');
    console.log('③ 商户看板聚合（对闭环农户 C/D 聚合）');

    const rowC = riskBoard.merchantBoardOf(snap, fC.farmerId);
    assert.strictEqual(rowC.merchantId, fC.farmerId, 'merchantId 应回传');
    assert.ok(rowC.cr3 > 0, '农户C只有 D 一个捐赠人，CR3 应为 100');
    assert.strictEqual(rowC.cr3, 100, '单捐赠人 CR3 应为 100%，实际 ' + rowC.cr3);
    assert.ok(rowC.donationOrderReflux === false, '冒烟无订单数据，回流应为 false');
    assert.ok(['green', 'yellow', 'red'].indexOf(rowC.level) > -1, 'level 应为三档之一');
    ok('merchantBoardOf(农户C)：cr3=100%、level=' + rowC.level + '、字段齐全');

    const summary = riskBoard.boardSummary(snap);
    assert.ok(summary.merchantCount > 0, '汇总应有商户行');
    /*
     * 2026-12-04 修断言单位（原断言写死 2000 分，实际只有 200 分，整段回归常年红）。
     *
     * 口径：本用例共两笔捐赠，各 10 个爱心值；loveRate=10（1 个 = 0.1 元），
     * 每笔折合 100 分，两笔合计 200 分（¥2）。
     * 原断言写 `>= 2000`（¥20），把「分」和「角/元」的换算错了一位
     * —— 不是产品算错，是断言期望值错了 10 倍。
     *
     * 改成按实际流水反推期望值，避免以后调金额又漏改：
     * 汇总口径 = Σ d.donations[i].amountFen，必须与台账逐笔之和完全相等。
     */
    const expectedDonationFen = (snap.donations || []).reduce(function (a, x) {
      return a + Number(x.amountFen || 0);
    }, 0);
    assert.ok(expectedDonationFen > 0, '本用例应已产生捐赠流水');
    assert.strictEqual(summary.totalDonationFen, expectedDonationFen,
      '汇总捐赠总额应等于台账逐笔之和（' + expectedDonationFen + ' 分）');
    assert.ok(Array.isArray(summary.merchants), '汇总应带商户明细');
    ok('boardSummary：merchantCount=' + summary.merchantCount +
      '、totalDonationFen=' + summary.totalDonationFen + '（=台账合计，恒等）');

    /* ---------------- ① 收款账户聚类 ---------------- */
    console.log('========================================================');
    console.log('④ L5 收款账户聚类：A/B 同 payeeAccount 换零钱');

    /*
     * 2026-12-04 补：A/B 此前从未被发放爱心值，换零钱必然 40072。
     * 原脚本在「断言汇总捐赠总额」处就挂了，从没跑到这里，所以这个缺漏
     * 一直没暴露；修掉断言单位后立刻显形。换零钱前提是账户有可兑余额
     * （grant 落 cash 桶），这里与 C/D 一样先各发 50 个。
     */
    await call('POST', '/api/admin/love/grant', {
      userId: aUid, amount: 50, reason: 'P2聚类造数', requestNo: 'p2-grant-a-' + Date.now(),
    }, saToken, '给A发爱心值');
    await call('POST', '/api/admin/love/grant', {
      userId: bUid, amount: 50, reason: 'P2聚类造数', requestNo: 'p2-grant-b-' + Date.now(),
    }, saToken, '给B发爱心值');

    const sharedAccount = '6222021234567890';
    // A、B 各提交一笔换零钱，收款账户相同（bank 类型，账号 16 位）
    await call('POST', '/api/mp/love/exchange', {
      amountFen: 500, payeeType: 'bank', payeeName: '冒烟收款人',
      payeeAccount: sharedAccount, payeePhone: '13800001234',
      requestId: 'p2-exchange-a-' + Date.now(),
    }, a.token, 'A换零钱');
    await call('POST', '/api/mp/love/exchange', {
      amountFen: 500, payeeType: 'bank', payeeName: '冒烟收款人',
      payeeAccount: sharedAccount, payeePhone: '13800001234',
      requestId: 'p2-exchange-b-' + Date.now(),
    }, b.token, 'B换零钱');

    snap = await dbNow();
    const linkedA = riskBoard.linkedUserIdsOf(snap, aUid);
    assert.ok(linkedA.has(bUid), 'A 的关联用户应包含共享收款账户的 B');
    const linkedB = riskBoard.linkedUserIdsOf(snap, bUid);
    assert.ok(linkedB.has(aUid), 'B 的关联用户应包含共享收款账户的 A');
    ok('收款账户聚类：A↔B 互含（同 payeeAccount）');

    // 农户侧并入：B 关联后，B 的农户也进入 A 的 linkedFarmerIdsOf
    const fB = await createFarmer(saToken, 'P2收款农户B', '13900002002');
    await call('POST', '/api/mp/farmer/enroll', { code: fB.enrollCode }, b.token, 'B认领农户B');
    snap = await dbNow();
    const linkedFarmers = riskBoard.linkedFarmerIdsOf(snap, aUid);
    assert.ok(linkedFarmers.has(fB.farmerId), 'A 的关联农户应包含 B 的农户（L5 并入拦截面）');
    ok('linkedFarmerIdsOf：B 的农户已并入 A 的拦截面集合');

    /* ---------------- ② 手机号聚类 ---------------- */
    console.log('========================================================');
    console.log('⑤ L5 手机号聚类：两个农户同电话、分别绑定用户');

    // 两个新农户用同一 phone，分别由 A（已绑定过一个农户？认领码只能一次——用新用户 E/F）
    const e = await call('POST', '/api/mp/auth/login', { code: 'multi:p2-user-e' }, undefined, '用户E登录');
    const f = await call('POST', '/api/mp/auth/login', { code: 'multi:p2-user-f' }, undefined, '用户F登录');
    const eUid = Number(e.userInfo.userId), fUid = Number(f.userInfo.userId);
    const fE = await createFarmer(saToken, 'P2手机号农户E', '13900003003');
    await call('POST', '/api/mp/farmer/enroll', { code: fE.enrollCode }, e.token, 'E认领农户E');
    const fF = await createFarmer(saToken, 'P2手机号农户F', '13900003003'); // 同电话
    await call('POST', '/api/mp/farmer/enroll', { code: fF.enrollCode }, f.token, 'F认领农户F');

    snap = await dbNow();
    const linkedE = riskBoard.linkedUserIdsOf(snap, eUid);
    assert.ok(linkedE.has(fUid), 'E 的关联用户应包含同电话农户的用户 F');
    const linkedFarmersE = riskBoard.linkedFarmerIdsOf(snap, eUid);
    assert.ok(linkedFarmersE.has(fF.farmerId), 'F 的农户应并入 E 的拦截面');
    ok('手机号聚类：E↔F 互含、F 的农户并入 E 的拦截面');

    /* ---------------- ⑤ 接口探测 ---------------- */
    console.log('========================================================');
    console.log('⑥ 风控大盘接口探测');

    const board = await api('GET', '/api/admin/risk/board', undefined, saToken);
    if (board.code === 0) {
      assert.ok(board.data && board.data.summary, '已合入：应返回 summary');
      ok('GET /api/admin/risk/board 已合入：code 0，summary.merchantCount=' + board.data.summary.merchantCount);
    } else if (board.code === 40400) {
      // server-biz（D3）尚未合入路由：服务不崩、明确报「接口不存在」，集成轮收紧为必须 code 0
      console.log('  [SKIP] 接口尚未合入（40400，D3 接入后集成轮收紧断言）');
    } else {
      assert.fail('风控大盘接口应 code 0 或 40400，实际 ' + board.code + '（' + board.message + '）');
    }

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

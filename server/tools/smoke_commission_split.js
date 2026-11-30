process.env.XZ_MFA_DEMO_CODE = '123456';
process.env.XZ_PAY_MODE = 'mock';
/**
 * 推广员身份、佣金池拆分与历史遗留口径自测
 *
 * 覆盖：
 *   ① 支付成功自动建推广员（幂等、退款不回收）
 *   ② 佣金池 A→B→C→D 链拆分：D 成交 → C 记 80%、B 记 20%、A 无记录
 *   ③ 无上级拿全额；上级失效时份额归直接推广员（不挂空账）
 *   ④ 幂等：重复确认收货不重复记账
 *   ⑤ 无推荐人不计佣；快照挂起走过渡口径
 *   ⑥ 商家自购由所有权守卫拦截；新订单不再产生佣金池自购折扣
 *   ⑦ 单轨：佣金记录只有账面，无现金打款出口
 *
 * 用法：node tools/smoke_commission_split.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8798;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-split-smoke-' + Date.now());

process.env.PORT = String(PORT);
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
  if (!process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_youxuan_smoke';
} else {
  process.env.XZ_DATA_DIR = DATA_DIR;
  process.env.DB_DRIVER = 'json';
}
process.env.XZ_JWT_SECRET = 'split-smoke-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';
process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD = 'true';

const distribute = require(path.join(__dirname, '..', 'src', 'distribute.js'));
const settlementSnapshot = require(path.join(__dirname, '..', 'src', 'settlementSnapshot.js'));
const E = require(path.join(__dirname, '..', 'src', 'config.js')).BIZ.enums;

// 读库内快照：MySQL 模式下没有 db.json，统一走 store.readScope()
const SCOPE = require(path.join(__dirname, '..', 'src', 'store'));
async function snapshot() {
  return (await SCOPE.readScope()).data;
}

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
  assert.strictEqual(r.code, 0, url + ' 应成功，实际：' + r.message);
  return r.data;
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

function fakeCtx(d) {
  return { d: d, user: { userId: 0 }, save: function () {} };
}

function mkDist(userId, code, inviterUserId, status) {
  return {
    userId: userId,
    inviteCode: code,
    inviterUserId: inviterUserId || 0,
    bindTime: 0,
    bindSource: '',
    isLocked: true,
    status: status === undefined ? 1 : status,
  };
}

function mkSnap(orderNo, userId, poolFen, status, settleDays) {
  return {
    orderNo: orderNo,
    userId: userId,
    shopId: 9,
    amountFen: 10000,
    freightFen: 0,
    amountMismatchFen: 0,
    supplierFen: poolFen === null ? null : 7000,
    platformFen: poolFen === null ? null : 1000,
    promoterFen: poolFen,
    poolFen: poolFen,
    subsidyFen: 0,
    settleDays: settleDays === undefined ? 7 : settleDays,
    status: status === undefined ? 1 : status,
    chain: [],
    lines: [{
      goodsId: 1, skuId: 101, amountFen: 10000,
      supplierFen: poolFen === null ? null : 7000,
      platformFen: poolFen === null ? null : 1000,
      promoterFen: poolFen, poolFen: poolFen,
      selfShareRateBp: poolFen === null ? null : 8000,
      referrerRateBp: poolFen === null ? null : 2000,
    }],
  };
}

function mkOrder(no, userId, inviterUserId, goodsFen) {
  return {
    orderNo: no,
    userId: userId,
    shopId: 9,
    inviterUserId: inviterUserId || 0,
    totalAmount: goodsFen,
    freightAmount: 0,
    payAmount: goodsFen,
    status: 3,
  };
}

/** A←B←C 链：A 顶层、B 挂 A、C 挂 B；D 是买单人 */
const A_ID = 1001;
const B_ID = 1002;
const C_ID = 1003;
const D_ID = 1004;

function chainDb() {
  return {
    distributors: [mkDist(A_ID, 'AAAAAA', 0), mkDist(B_ID, 'BBBBBB', A_ID), mkDist(C_ID, 'CCCCCC', B_ID)],
    commissionRecords: [],
    settlementSnapshots: [],
    seq: { commission: 0 },
    user: { userId: D_ID, inviteCode: '', inviterUserId: C_ID },
  };
}

const L1 = {
  level: 1, scopeId: '0',
  supplierRateBp: 7000, platformRateBp: 1000, promoterRateBp: 2000,
  commissionPoolRateBp: 2000, selfShareRateBp: 8000, referrerRateBp: 2000,
  techFeeMode: 'separate', settleDays: 7, loveRate: 10, exchangeEnabled: 1,
};

(async function run() {
  let failed = null;
  let server = null;
  try {
    console.log('推广员身份与佣金池拆分自测（T4）');
    console.log('========================================================');
    console.log('① 模块层：A→B→C→D 链拆分');

    const d1 = chainDb();
    d1.settlementSnapshots.push(mkSnap('XZ4A', D_ID, 2000, 1));
    const order1 = mkOrder('XZ4A', D_ID, C_ID, 10000);
    const created1 = distribute.createCommissionOnDone(fakeCtx(d1), order1);
    assert.ok(Array.isArray(created1) && created1.length === 2, '应生成 2 条佣金记录（C 与 B）');
    ok('D 成交（商品 ¥100 / 佣金池 ¥20）→ 生成 2 条记录');

    const recC = d1.commissionRecords.filter(function (c) { return c.toUserId === C_ID; })[0];
    const recB = d1.commissionRecords.filter(function (c) { return c.toUserId === B_ID; })[0];
    const recA = d1.commissionRecords.filter(function (c) { return c.toUserId === A_ID; })[0];
    assert.strictEqual(recC.amountFen, 1600, 'C（直接推广员）应记 1600 分（80%）');
    assert.strictEqual(recB.amountFen, 400, 'B（直属上级）应记 400 分（20%）');
    assert.strictEqual(recA, undefined, 'A（上上级）不应有任何记录：只此一层');
    assert.strictEqual(recC.amountFen + recB.amountFen, 2000, '两条合计必须正好等于佣金池');
    ok('C 记 ¥16.00（80%）/ B 记 ¥4.00（20%）/ A 无记录，合计 = 佣金池 ¥20.00');

    assert.strictEqual(recC.shareRole, 'self', 'C 的份额角色应为 self');
    assert.strictEqual(recB.shareRole, 'upline', 'B 的份额角色应为 upline');
    assert.strictEqual(distribute.commissionView(recB).shareRoleText, '推荐奖励', '上级记录文案应为「推荐奖励」');
    ok('份额角色可区分：直接推广员「推广份额」/ 上级「推荐奖励」');

    const days = (recC.freezeUntil - Date.now()) / (24 * 3600 * 1000);
    assert.ok(days > 6.9 && days <= 7, '冻结期应按快照 T+7 天，实际 ' + days.toFixed(3) + ' 天');
    assert.strictEqual(recC.settleNo, '', '单轨：不产生打款单号');
    assert.strictEqual(recC.status, E.commissionStatus.FROZEN, '记录初始为冻结中');
    ok('冻结期按快照 T+N 定格；无现金打款单号（单轨，解冻转爱心值）');

    /*
     * 小程序「我邀请的人」口径：统计的是被我邀请的人「卖货」给我带来的佣金，
     * 不是我邀请的人自己买东西。A 的邀请人是 B，B 卖货（订单 inviter=B）时：
     *   B 拿 self 80%，A 拿 upline 20%，C（B 的上级）不参与。
     */
    const dInv = chainDb();
    dInv.orders = [{ orderNo: 'XZ4INV', userId: D_ID, inviterUserId: B_ID, status: 3 }];
    dInv.settlementSnapshots.push(mkSnap('XZ4INV', D_ID, 2000, 1));
    distribute.createCommissionOnDone(fakeCtx(dInv), dInv.orders[0]);
    const mpDistribute = require(path.join(__dirname, '..', 'src', 'routes', 'mp.distribute.js'));
    const invA = mpDistribute['GET /api/mp/distribute/invites'].handle({
      d: dInv, user: { userId: A_ID },
    });
    assert.strictEqual(invA.total, 1, 'A 的邀请人列表应有 1 个直接邀请人 B');
    assert.strictEqual(invA.list[0].userId, B_ID, '列表主体应是 B');
    assert.strictEqual(invA.list[0].amountFen, 400, 'A 应看到 B 卖货带来的 20% 推荐奖励 ¥4.00');
    assert.strictEqual(invA.list[0].orderCount, 1, 'B 卖货 1 单');
    ok('小程序「我邀请的人」：按被邀请人卖货口径统计，A 看到 B 贡献的 ¥4.00（不是 B 自己下单）');

    console.log('② 无上级 / 上级失效');
    const d2 = chainDb();
    d2.distributors.push(mkDist(D_ID, 'DDDDDD', 0));
    d2.settlementSnapshots.push(mkSnap('XZ4B', 1005, 2000, 1));
    distribute.createCommissionOnDone(fakeCtx(d2), mkOrder('XZ4B', 1005, D_ID, 10000));
    const soloRec = d2.commissionRecords[0];
    assert.strictEqual(d2.commissionRecords.length, 1, '无上级时只生成 1 条');
    assert.strictEqual(soloRec.amountFen, 2000, '无上级应拿佣金池全额 2000 分');
    assert.strictEqual(soloRec.shareRole, 'self');
    ok('无上级：直接推广员拿佣金池全额（¥20.00）');

    const d3 = chainDb();
    d3.distributors[1].status = 2; // B 被停用
    d3.settlementSnapshots.push(mkSnap('XZ4C', D_ID, 2000, 1));
    distribute.createCommissionOnDone(fakeCtx(d3), mkOrder('XZ4C', D_ID, C_ID, 10000));
    assert.strictEqual(d3.commissionRecords.length, 1, '上级失效时只给直接推广员记账');
    assert.strictEqual(d3.commissionRecords[0].amountFen, 2000, '上级失效时份额归直接推广员，不挂空账');
    ok('上级被停用：20% 归直接推广员，钱不会凭空消失');

    console.log('③ 拆分比例可配置 + 多行订单逐行拆分');
    const d3b = chainDb();
    const snapCfg = mkSnap('XZ4G', D_ID, 2000, 1);
    snapCfg.lines[0].selfShareRateBp = 7000;
    snapCfg.lines[0].referrerRateBp = 3000;
    d3b.settlementSnapshots.push(snapCfg);
    distribute.createCommissionOnDone(fakeCtx(d3b), mkOrder('XZ4G', D_ID, C_ID, 10000));
    const p70 = d3b.commissionRecords.filter(function (c) { return c.shareRole === 'self'; })[0];
    const u30 = d3b.commissionRecords.filter(function (c) { return c.shareRole === 'upline'; })[0];
    assert.strictEqual(p70.amountFen, 1400, '推荐奖励比改 30% 后直接推广员应记 1400');
    assert.strictEqual(u30.amountFen, 600, '上级应记 600');
    ok('拆分比例按快照读（推荐奖励比 20%→30% 生效：¥14.00 / ¥6.00）');

    // 多行订单：一行全价、一行来自不同品类池，逐行取整后再汇总
    const d3c = chainDb();
    const snapMulti = mkSnap('XZ4H', D_ID, 2000, 1);
    snapMulti.poolFen = 1667 + 333; // 10000×2000bp/10000 + 3333×1000bp/10000
    snapMulti.lines = [
      { goodsId: 1, skuId: 101, amountFen: 10000, poolFen: 1667, referrerRateBp: 2000 },
      { goodsId: 2, skuId: 102, amountFen: 3333, poolFen: 333, referrerRateBp: 2000 },
    ];
    d3c.settlementSnapshots.push(snapMulti);
    distribute.createCommissionOnDone(fakeCtx(d3c), mkOrder('XZ4H', D_ID, C_ID, 13333));
    const multiSelf = d3c.commissionRecords.filter(function (c) { return c.shareRole === 'self'; })[0];
    const multiUp = d3c.commissionRecords.filter(function (c) { return c.shareRole === 'upline'; })[0];
    assert.strictEqual(multiSelf.amountFen + multiUp.amountFen, 2000, '多行订单合计仍应等于佣金池');
    assert.strictEqual(multiUp.amountFen, 333 + 67, '上级份额逐行取整后汇总（333+67=400）');
    ok('多行订单逐行拆分：上级 ¥4.00 / 本人 ¥16.00，合计正好等于佣金池');

    console.log('④ 幂等与无推荐人');
    const d4 = chainDb();
    d4.settlementSnapshots.push(mkSnap('XZ4D', D_ID, 2000, 1));
    const o4 = mkOrder('XZ4D', D_ID, C_ID, 10000);
    distribute.createCommissionOnDone(fakeCtx(d4), o4);
    const again = distribute.createCommissionOnDone(fakeCtx(d4), o4);
    assert.strictEqual(again, null, '重复计提应返回 null');
    assert.strictEqual(d4.commissionRecords.length, 2, '重复计提不应追加记录');
    ok('确认收货重复触发：仍为 2 条记录（幂等）');

    const d5 = chainDb();
    d5.settlementSnapshots.push(mkSnap('XZ4E', D_ID, 2000, 1));
    const selfRet = distribute.createCommissionOnDone(fakeCtx(d5), mkOrder('XZ4E', D_ID, 0, 10000));
    assert.strictEqual(selfRet, null, '自购不计佣');
    assert.strictEqual(d5.commissionRecords.length, 0);
    ok('无推荐人不计佣：推广员购买他人商品不会再产生佣金池抵扣');

    const selfDb = {
      distributors: [mkDist(D_ID, 'DDDDDD', 0)],
      users: [{ userId: D_ID }],
      shops: [{ shopId: 9, ownerUserId: D_ID, farmerId: 9 }],
      farmers: [{ farmerId: 9, userId: D_ID }],
      goods: [{ goodsId: 9, shopId: 9, farmerId: 9 }],
    };
    const retiredSelfDiscount = settlementSnapshot.quote(selfDb, {
      userId: D_ID, inviterUserId: 0, items: [{ goodsId: 9, price: 10000, qty: 1 }],
    });
    assert.strictEqual(retiredSelfDiscount.selfBuy, false, '新订单不再产生自购标记');
    assert.strictEqual(retiredSelfDiscount.deductFen, 0, '新订单不再消耗佣金池做自购抵扣');
    assert.deepStrictEqual(retiredSelfDiscount.deductLines, [0], '逐行自购抵扣恒为 0');
    selfDb.goods[0].shopId = 10;
    selfDb.goods[0].farmerId = 10;
    assert.strictEqual(settlementSnapshot.ownershipMismatchOf(selfDb, {
      userId: D_ID, selfBuy: true, subsidyFen: 10, lines: [{ goodsId: 9, deductFen: 10 }],
    }), true, '历史错误自购快照必须能被识别');
    assert.strictEqual(settlementSnapshot.ownershipMismatchOf(selfDb, {
      userId: D_ID, selfBuy: true, subsidyFen: 0, lines: [{ goodsId: 9, deductFen: 0 }],
    }), false, '未发生抵扣的旧标记不应冒充资金风险');
    ok('自购折扣已停用；历史异常快照仍可审计');

    console.log('⑤b 未完成 / 售后中不计佣、不折爱心值');
    const dUnpaid = chainDb();
    dUnpaid.settlementSnapshots.push(mkSnap('XZ4U', D_ID, 2000, 1));
    const unpaidOrder = mkOrder('XZ4U', D_ID, C_ID, 10000);
    unpaidOrder.status = 0; // 待付款
    assert.strictEqual(distribute.createCommissionOnDone(fakeCtx(dUnpaid), unpaidOrder), null,
      '待付款订单不应计佣');
    assert.strictEqual(dUnpaid.commissionRecords.length, 0);
    ok('待付款订单不计佣：不能再出现「下单不付款、冻结期满拿爱心值」');

    const dAfter = chainDb();
    dAfter.orders = [{ orderNo: 'XZ4S', userId: D_ID, inviterUserId: C_ID, status: 5 }];
    dAfter.commissionRecords.push({
      id: 1, orderNo: 'XZ4S', orderItemId: 0, fromUserId: D_ID, toUserId: C_ID,
      commissionType: 1, distLevel: 1, shareRole: 'self', agentId: 0, shopId: 9,
      baseFen: 2000, rate: 0.8, amountFen: 1600, status: 0,
      freezeUntil: Date.now() - 1000, settleId: '', settleNo: '', createTime: '',
    });
    const lv = require(path.join(__dirname, '..', 'src', 'loveValue.js'));
    lv.runDue(dAfter, Date.now());
    assert.strictEqual((dAfter.loveTransactions || []).length, 0,
      '售后中订单即使冻结到期也不得折爱心值（防止先入账再退款）');
    ok('售后中订单不解冻/不入爱心值：退款审核期间没有套利窗口');

    console.log("⑤ 挂起快照不记账（T7 已删旧 5% 过渡口径）");
    const d6 = chainDb();
    d6.settlementSnapshots.push(mkSnap('XZ4F', D_ID, null, 0));
    const pendingRet = distribute.createCommissionOnDone(fakeCtx(d6), mkOrder('XZ4F', D_ID, C_ID, 10000));
    assert.strictEqual(pendingRet, null, '挂起快照不应计佣');
    assert.strictEqual(d6.commissionRecords.length, 0, '挂起期间台账不新增');
    assert.strictEqual(distribute.createLegacyCommission, undefined, '旧 5% 计佣函数已删除');
    ok('挂起快照不记账：等配置补齐后由分账引擎补算补记（不再兜 5%）');

    console.log("⑥ 退款回冲两行");
    const n = distribute.invalidateByOrder(fakeCtx(d1), 'XZ4A');
    assert.strictEqual(n, 2, '退款应把本人与上级两条都置失效');
    ok('退款/售后通过：本人与上级两条记录同时失效');

    console.log('========================================================');
    console.log("⑦ HTTP 链路：支付成功成为推广员 + 购买他人商品全价");

    server = require(path.join(__dirname, '..', 'src', 'app.js'));
    await waitHealthy(15000);
    if (USE_MYSQL) {
      // 断言依赖种子事实，先重灌保证可重复（只在独立测试库上执行）
      const st = require(path.join(__dirname, '..', 'src', 'store'));
      await st.init();
      await st.reset();
      const cfg = require(path.join(__dirname, '..', 'src', 'config'));
      console.log('驱动：mysql → ' + cfg.mysql.user + '@' + cfg.mysql.host + ':' + cfg.mysql.port +
        '/' + cfg.mysql.database + '（已重灌种子）');
    }
    const superToken = (await loginAdmin('superadmin')).token;
    const mp = await call('POST', '/api/mp/auth/login', { code: 'multi:t4-split-user' });
    const mpToken = mp.token;
    const mpUserId = mp.userInfo.userId;
    // Demo login may reuse a seeded user; normalize this test to a non-promoter buyer.
    await SCOPE.runInScope(function (d) {
      d.distributors = (d.distributors || []).filter(function (x) {
        return Number(x.userId) !== Number(mpUserId);
      });
    });

    const dump = await snapshot();
    const shop = dump.shops.filter(function (s) { return Number(s.deliveryEnabled) === 1; })[0];
    const goods = dump.goods.filter(function (g) {
      return g.shopId === shop.shopId && g.status === 1 && g.skus[0].stock > 5;
    })[0];
    const sku = goods.skus[0];
    const unitFen = sku.price;

    // 批次 4：快递必填收货地址（测试账号是新注册用户，无地址）；运费会污染「全价」断言，清零
    await call('POST', '/api/mp/address/save', {
      name: '分账测试', phone: '13800001234',
      region: '湖南省 长沙市 岳麓区', detail: '测试地址 1 号', isDefault: 1,
    }, mpToken);
    await SCOPE.runInScope(function (d) {
      (d.shops || []).forEach(function (s) {
        s.deliveryFeeFen = 0;
        s.freightTemplateId = 0; // 运费模板优先于门店字段（freightTemplates.ofShop），不摘模板则 baseFeeFen=300 照收
      });
    });

    const countDist = async function () {
      const snap = await snapshot();
      return snap.distributors.filter(function (x) { return Number(x.userId) === mpUserId; }).length;
    };
    assert.strictEqual(await countDist(), 0, '登录后还不是推广员（支付成功才成为）');
    ok('新用户初始不是推广员');

    // 未配置期间：自购不打折
    const o1 = await call('POST', '/api/mp/order/create', {
      fulfillType: 2, shopId: shop.shopId,
      items: [{ goodsId: goods.goodsId, skuId: sku.skuId, qty: 2 }],
    }, mpToken);
    assert.strictEqual(o1.deductFen, 0, '未配置期间自购不打折');
    assert.strictEqual(o1.payAmount, unitFen * 2, '未配置时应为全价');
    ok('未配置期间下单：全价 ¥' + ((unitFen * 2) / 100).toFixed(2) + '（不打折）');

    await call('POST', '/api/admin/settlement-config/save', L1, superToken);

    // 已配置但还没付过款 → 普通订单不产生佣金池自购折扣
    const o2 = await call('POST', '/api/mp/order/create', {
      fulfillType: 2, shopId: shop.shopId,
      items: [{ goodsId: goods.goodsId, skuId: sku.skuId, qty: 2 }],
    }, mpToken);
    assert.strictEqual(o2.selfBuy, false, '新订单不再产生自购标记');
    assert.strictEqual(o2.deductFen, 0, '首单无抵扣');
    // 试算同样不能凭空打折
    const q2 = await call('POST', '/api/mp/order/quote', {
      items: [{ goodsId: goods.goodsId, skuId: sku.skuId, qty: 2 }],
    }, mpToken);
    assert.strictEqual(q2.selfBuy, false, '试算不再产生自购标记');
    assert.strictEqual(q2.deductFen, 0, '首单试算无抵扣');
    assert.strictEqual(q2.payAmountAfterDeduct, q2.totalAmount, '无抵扣时试算实付 = 货款');
    ok('付款前普通订单全价，且没有佣金池自购折扣');

    // 未登录不能试算（价格与抵扣都属用户维度信息）
    const qAnon = await api('POST', '/api/mp/order/quote', {
      items: [{ goodsId: goods.goodsId, skuId: sku.skuId, qty: 1 }],
    });
    assert.strictEqual(qAnon.code, 40101, '未登录试算应被拦（40101）');
    ok('未登录调用试算接口被拒（40101）');

    await call('POST', '/api/mp/order/pay', { orderNo: o2.orderNo }, mpToken);
    assert.strictEqual(await countDist(), 1, '支付成功应自动创建推广员身份');
    ok('支付成功 → 自动成为爱心推广员（1 条身份）');

    // 支付后自动成为推广员；购买他人商品不再产生佣金池自购折扣。
    const q3 = await call('POST', '/api/mp/order/quote', {
      items: [{ goodsId: goods.goodsId, skuId: sku.skuId, qty: 2 }],
    }, mpToken);
    assert.strictEqual(q3.selfBuy, false, '购买他人商品不能识别为自购');
    assert.strictEqual(q3.deductFen, 0, '佣金池不参与买家抵扣');
    assert.strictEqual(q3.payAmountAfterDeduct, unitFen * 2, '购买他人商品按全价试算');
    assert.deepStrictEqual(q3.deductLines, [0], '佣金池逐行抵扣必须为 0');
    assert.strictEqual(q3.totalAmount, unitFen * 2, '试算货款合计不含运费');

    const o3 = await call('POST', '/api/mp/order/create', {
      fulfillType: 2, shopId: shop.shopId,
      items: [{ goodsId: goods.goodsId, skuId: sku.skuId, qty: 2 }],
    }, mpToken);
    assert.strictEqual(o3.selfBuy, false, '购买他人商品不能识别为自购');
    assert.strictEqual(o3.deductFen, 0, '佣金池不参与买家抵扣');
    assert.strictEqual(o3.payAmount, unitFen * 2, '购买他人商品必须全价支付');
    // 确认页显示多少，就该扣多少（无运费，两者必须相等）
    assert.strictEqual(q3.payAmountAfterDeduct, o3.payAmount, '试算实付必须等于实际下单实付');
    ok('推广员购买他人商品：佣金池自购折扣为 0，实付 ¥' +
      (o3.payAmount / 100).toFixed(2));

    const snap3 = await call('GET', '/api/admin/settlement-snapshot/detail',
      null, superToken, { orderNo: o3.orderNo });
    assert.strictEqual(snap3.selfBuy, false, '快照不得标记自购');
    assert.strictEqual(snap3.ownershipMismatch, false, '普通购买不得标记自购归属异常');
    assert.strictEqual(snap3.subsidyFen, 0, '快照不得记录佣金池自购抵扣');
    assert.strictEqual(snap3.amountFen, o3.payAmount, '快照金额应为全价实付（不含运费）');
    assert.strictEqual(snap3.lines[0].deductFen, 0, '行级抵扣必须为 0');
    assert.strictEqual(snap3.lines[0].amountFen, unitFen * 2, '行金额为全价');
    const listFen3 = unitFen * 2;
    assert.strictEqual(snap3.lines[0].supplierFen, Math.round(listFen3 * 0.7),
      '供货方科目按全价拆分');
    assert.strictEqual(snap3.lines[0].platformFen, Math.round(listFen3 * 0.1),
      '平台科目按全价拆分');
    assert.strictEqual(snap3.lines[0].promoterFen, Math.round(listFen3 * 0.2),
      '推广员科目按全价保留');
    assert.strictEqual(snap3.supplierFen + snap3.platformFen + snap3.promoterFen, snap3.amountFen,
      '三科目合计必须等于全价实付');
    ok('快照：普通购买按全价拆分，selfBuy=false、抵扣=0');

    // 已有身份时再支付：身份幂等，不重复建；重复支付本身被状态机拦下
    await call('POST', '/api/mp/order/pay', { orderNo: o3.orderNo }, mpToken);
    assert.strictEqual(await countDist(), 1, '已有推广员身份时支付不应新建身份');
    const pay2 = await api('POST', '/api/mp/order/pay', { orderNo: o3.orderNo }, mpToken);
    assert.strictEqual(pay2.code, 0, '重复支付请求应返回幂等成功');
    assert.strictEqual(pay2.data && pay2.data.idempotent, true, '重复支付不得再记账');
    ok('已有身份时支付：幂等不重复建身份，重复支付不重复记账');

    /*
     * 单行拆分：证明 selfShareRateBp 真的参与计算
     * 只验「合计等于池」是不够的 —— 倒算「池 − 上级」也满足这条，
     * 所以这里直接打纯函数，看换比例会不会换结果。
     */
    console.log('④ 单行拆分：两个比例都正算，取整残差归本人');
    assert.deepStrictEqual(distribute.splitPoolFen(2000, 2000, 8000, true), { self: 1600, up: 400 },
      '80/20：本人 1600 / 上级 400');
    assert.deepStrictEqual(distribute.splitPoolFen(2000, 3000, 7000, true), { self: 1400, up: 600 },
      '70/30：本人 1400 / 上级 600（换比例必须换结果，否则 selfShareRateBp 是摆设）');
    assert.deepStrictEqual(distribute.splitPoolFen(2000, 2000, 8000, false), { self: 2000, up: 0 },
      '无有效上级：整池归本人，不挂空账');
    // 各 50% 时 round 会各进 1 分、合计比池多 1 分 —— 残差必须由本人让出来，不能凭空造钱
    const half = distribute.splitPoolFen(1005, 5000, 5000, true);
    assert.strictEqual(half.up + half.self, 1005, '两侧各 50% 时取整会多 1 分，合计仍须等于池');
    assert.strictEqual(half.self, 502, '多的 1 分从本人份额里让出（503 + 502 = 1005）');
    ok('单行拆分：80/20 与 70/30 结果不同；取整残差归本人，合计恒等于池');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message ? e.message : e));
    if (e && e.stack) console.error(String(e.stack).split('\n').slice(0, 6).join('\n'));
  } finally {
    console.log('========================================================');
    console.log(failed ? '推广员身份与佣金池拆分自测失败' : ('推广员身份与佣金池拆分自测通过：' + passed + ' 项'));
    try { if (server && server.close) server.close(); } catch (e) {}
    setTimeout(function () { process.exit(failed ? 1 : 0); }, 250);
  }
})();

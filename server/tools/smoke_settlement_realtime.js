process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * 分账配置变更后的实时性自测（2026-11-13）
 *
 * 回答三个问题：
 *   ① 改分账配置后，C 端（小程序）展示参数是否**立即**跟随？
 *      - GET /api/mp/settlement/params（免登录）
 *      - GET /api/mp/goods/detail 的 promotion 块（商品页「分享推广赚爱心值」）
 *   ② 分账资金数据是否立即按新配置计算？
 *      - 新订单的快照三科目 / 汇率 / T+N
 *      - 自动分账后的平台台账（shop_settle / platform_fee）与商家结算单应付
 *   ③ 存量订单是否被追溯改口径？（设计为**不追溯**：快照定格，回滚配置也不改老单）
 *
 * 口径依据：settlementConfig.js 头注释——读取不做进程级缓存，
 * 每次请求从 store 快照现算最新版本；订单快照在**下单瞬间**由 settlementSnapshot.record 定格。
 *
 * 用法：node tools/smoke_settlement_realtime.js
 */

const assert = require('assert');
const path = require('path');
const os = require('os');

const PORT = 8802;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-settle-realtime-' + Date.now());

// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
process.env.PORT = String(PORT);
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'settle-realtime-smoke';
process.env.XZ_PAY_MODE = 'mock';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';
process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD = 'true';

const server = require(path.join(__dirname, '..', 'src', 'app.js'));
const store = require(path.join(__dirname, '..', 'src', 'store.js'));
const settlementConfig = require(path.join(__dirname, '..', 'src', 'settlementConfig.js'));
const sweep = require(path.join(__dirname, '..', 'src', 'sweep.js'));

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
  assert.strictEqual(r.code, 0, url + ' 应成功，实际：' + r.message + '（' + r.code + '）');
  return r.data;
}

async function loginAdmin(account, password) {
  const first = await call('POST', '/api/admin/auth/login', {
    account: account, password: password || '123456',
  });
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
        .then(function (j) { return resolve(j.data); })
        .catch(function () {
          if (Date.now() > deadline) return reject(new Error('服务启动超时'));
          setTimeout(poll, 200);
        });
    })();
  });
}

const CONFIG_A = {
  level: 1,
  supplierRateBp: 6800, platformRateBp: 600, promoterRateBp: 2600,
  commissionPoolRateBp: 2000, selfShareRateBp: 8000, referrerRateBp: 2000,
  techFeeMode: 'separate', taxRateBp: 0,
  settleDays: 0, afterSaleDays: 0,
  loveRate: 10, exchangeEnabled: 0, noReferrerOwner: 'platform',
};

const CONFIG_B = {
  level: 1,
  supplierRateBp: 6000, platformRateBp: 1000, promoterRateBp: 3000,
  commissionPoolRateBp: 2500, selfShareRateBp: 7500, referrerRateBp: 2500,
  techFeeMode: 'separate', taxRateBp: 0,
  settleDays: 0, afterSaleDays: 0,
  loveRate: 5, exchangeEnabled: 1, noReferrerOwner: 'platform',
};

const CONFIG_C = Object.assign({}, CONFIG_B, { settleDays: 3, loveRate: 8 });

async function getParams(extra) {
  return call('GET', '/api/mp/settlement/params', null, null, extra || {});
}

async function goodsPromotion(goodsId) {
  const detail = await call('GET', '/api/mp/goods/detail?goodsId=' + goodsId, null, null);
  return { detail: detail, promotion: detail.promotion };
}

async function createOrder(mpToken, suffix, goodsId) {
  const detail = await call('GET', '/api/mp/goods/detail?goodsId=' + goodsId, null, null);
  const sku = detail.skus && detail.skus[0];
  assert.ok(sku, '商品应有可售 SKU');
  const order = await call('POST', '/api/mp/order/create', {
    fulfillType: 2,
    shopId: detail.shopId,
    items: [{ goodsId: Number(goodsId), skuId: sku.skuId, qty: 1 }],
    idempotentKey: 'settle-realtime-' + suffix + '-' + Date.now(),
  }, mpToken);
  return { orderNo: order.orderNo, skuId: sku.skuId, detail: detail };
}

async function snapshotOf(orderNo) {
  return store.runInScope(function (d) {
    const snap = (d.settlementSnapshots || []).filter(function (s) {
      return String(s.orderNo) === String(orderNo);
    })[0];
    const settlements = (d.merchantSettlements || []).filter(function (m) {
      return String(m.orderNo) === String(orderNo);
    });
    const ledger = (d.platformLedger || []).filter(function (l) {
      return String(l.orderNo) === String(orderNo);
    });
    return { snap: snap, settlements: settlements, ledger: ledger };
  });
}

(async function run() {
  try {
    await waitHealthy(15000);
    await harness.prepare(); // MySQL 下重灌种子，否则「初始无配置」类断言会被上一个脚本的配置污染
    const mp = await call('POST', '/api/mp/auth/login', { code: 'settle-realtime-smoke' });
    const adminToken = (await loginAdmin('superadmin')).token;
    const merchantToken = (await call('POST', '/api/admin/auth/login', {
      account: 'merchant1', password: '123456',
    })).token;
    const mpToken = mp.token;

    console.log('\n【1】配置变更前：C 端待公布状态');
    const before = await getParams();
    assert.strictEqual(before.configured, false, '初始无配置应返回未配置');
    assert.strictEqual(before.status, 'pending');
    assert.strictEqual(before.promoterRateBp, null);
    const promoBefore = (await goodsPromotion(1)).promotion;
    assert.strictEqual(promoBefore.promoterRateConfigured, false, '无配置时商品页不应承诺比例');
    ok('无配置：params=pending、商品页 promotion 不承诺比例（两处同源）');

    console.log('\n【2】保存配置 A（68/6/26，池 20%，1 元=10 爱心值，兑换关）');
    const recA = await call('POST', '/api/admin/settlement-config/save', CONFIG_A, adminToken);
    // 同一个请求链路里立刻读：不允许有缓存窗口
    const afterA = await getParams();
    assert.strictEqual(afterA.configured, true);
    assert.strictEqual(afterA.promoterRateBp, 2600, 'promoterRateBp 应立即变为 2600');
    assert.strictEqual(afterA.promoterRateText, '26%');
    assert.strictEqual(afterA.selfPurchaseRateBp, null, '公开接口不得宣传普通购买自购抵扣');
    assert.strictEqual(afterA.selfPurchaseText, null, '公开接口不得返回自购抵扣文案');
    assert.strictEqual(afterA.loveRate, 10);
    assert.strictEqual(afterA.exchangeEnabled, false, '兑换开关应跟随配置为关');
    const promoA = (await goodsPromotion(1)).promotion;
    assert.strictEqual(promoA.promoterRateText, '26%', '商品页推广比例应实时变 26%');
    ok('保存后立刻生效：params 26%/公开自购抵扣隐藏/10 爱心值、兑换关；商品页同步 26%');

    console.log('\n【3】配置 A 下下单：快照按 A 定格');
    const o1 = await createOrder(mpToken, 'a', 1);
    const s1 = await snapshotOf(o1.orderNo);
    assert.ok(s1.snap, '下单应生成结算快照');
    assert.strictEqual(s1.snap.status, 1, '快照应为已配置状态（CONFIGURED=1）');
    const line1 = s1.snap.lines[0];
    const expectA = settlementConfig.breakdown(line1.listFen, CONFIG_A);
    assert.strictEqual(line1.supplierFen, expectA.supplierFen, '供货方科目应按 68%');
    assert.strictEqual(line1.platformFen, expectA.platformFen, '平台科目应按 6%');
    assert.strictEqual(line1.promoterFen, expectA.promoterFen, '推广员科目应按 26%');
    assert.strictEqual(s1.snap.noReferrerOwner, 'platform', '快照应固化无推荐人佣金归属');
    assert.strictEqual(s1.snap.loveRate, 10, '爱心值汇率按 A 定格');
    assert.strictEqual(s1.snap.settleDays, 0, 'T+N 按 A 定格');
    ok('订单 1 快照：68/6/26、汇率 10、T+0（' + line1.listFen + ' 分 → ' +
      line1.supplierFen + '/' + line1.platformFen + '/' + line1.promoterFen + '）');

    console.log('\n【4】改配置 B（60/10/30，池 25%，汇率 5，兑换开）');
    await call('POST', '/api/admin/settlement-config/save', CONFIG_B, adminToken);
    const afterB = await getParams();
    assert.strictEqual(afterB.promoterRateBp, 3000, 'C 端推广比例应立即 30%');
    assert.strictEqual(afterB.promoterRateText, '30%');
    assert.strictEqual(afterB.selfPurchaseRateBp, null);
    assert.strictEqual(afterB.selfPurchaseText, null);
    assert.strictEqual(afterB.loveRate, 5, 'C 端汇率应立即 5');
    assert.strictEqual(afterB.exchangeEnabled, true, '兑换开关应立即开');
    assert.strictEqual((await goodsPromotion(1)).promotion.promoterRateText, '30%', '商品页应立即 30%');
    ok('改配置后立刻生效：params 30%/公开自购抵扣隐藏/汇率5/兑换开；商品页同步 30%');

    console.log('\n【5】配置 B 下下单：新单用新口径，老单不被追溯');
    const o2 = await createOrder(mpToken, 'b', 1);
    const s2 = await snapshotOf(o2.orderNo);
    const line2 = s2.snap.lines[0];
    const expectB = settlementConfig.breakdown(line2.listFen, CONFIG_B);
    assert.strictEqual(line2.supplierFen, expectB.supplierFen, '订单 2 供货方应按 60%');
    assert.strictEqual(line2.platformFen, expectB.platformFen, '订单 2 平台应按 10%');
    assert.strictEqual(line2.promoterFen, expectB.promoterFen, '订单 2 推广员应按 30%');
    assert.strictEqual(s2.snap.loveRate, 5, '订单 2 汇率应按 B=5');
    const s1Again = await snapshotOf(o1.orderNo);
    assert.strictEqual(s1Again.snap.lines[0].supplierFen, line1.supplierFen, '订单 1 快照不能被改配置改写');
    assert.strictEqual(s1Again.snap.loveRate, 10, '订单 1 汇率仍为 10');
    ok('订单 2 用 60/10/30 与汇率 5；订单 1 快照保持不变（不追溯）');

    console.log('\n【6】支付→发货→收货→自动分账：资金数据按各自快照落账');
    for (const item of [o1, o2]) {
      await call('POST', '/api/mp/order/pay', { orderNo: item.orderNo }, mpToken);
      await call('POST', '/api/admin/fulfill/accept', {
        orderNo: item.orderNo,
        expressCompany: '中通快递',
        expressNo: 'ZT' + String(Date.now()).slice(-12),
      }, merchantToken);
      await call('POST', '/api/mp/order/confirm', { orderNo: item.orderNo }, mpToken);
    }
    await sweep.sweepOnce();
    const f1 = await snapshotOf(o1.orderNo);
    const f2 = await snapshotOf(o2.orderNo);
    assert.strictEqual(f1.settlements.length, 1, '订单 1 应生成商家结算单');
    assert.strictEqual(f2.settlements.length, 1, '订单 2 应生成商家结算单');
    assert.strictEqual(f1.settlements[0].actualFen, f1.snap.supplierFen + f1.snap.freightFen,
      '结算单应付 = 快照供货方 + 运费');
    assert.strictEqual(f2.settlements[0].actualFen, f2.snap.supplierFen + f2.snap.freightFen,
      '订单 2 结算单应付 = 其快照供货方 + 运费');
    const l1Shop = f1.ledger.filter(function (l) { return l.bizType === 'shop_settle'; })[0];
    const l1Fee = f1.ledger.filter(function (l) { return l.bizType === 'platform_fee'; })[0];
    const l2Shop = f2.ledger.filter(function (l) { return l.bizType === 'shop_settle'; })[0];
    const l2Fee = f2.ledger.filter(function (l) { return l.bizType === 'platform_fee'; })[0];
    assert.ok(l1Shop && l2Shop, '两单都应有 shop_settle 台账');
    assert.strictEqual(l1Shop.amountFen, f1.snap.supplierFen, '台账供货方出账应等于快照供货方');
    assert.strictEqual(l1Fee.amountFen, f1.snap.platformFen + f1.snap.promoterFen,
      '无推荐人归平台：台账平台侧应含平台科目 + 佣金池');
    assert.strictEqual(l2Shop.amountFen, f2.snap.supplierFen);
    assert.strictEqual(l2Fee.amountFen, f2.snap.platformFen + f2.snap.promoterFen);
    // 同一商品同价，两种配置下金额必须不同：证明资金数据真的跟着配置走
    assert.notStrictEqual(l1Shop.amountFen, l2Shop.amountFen, '不同配置下供货方金额应不同');
    assert.notStrictEqual(l1Fee.amountFen, l2Fee.amountFen, '不同配置下平台费应不同');
    ok('自动分账：两单结算单与台账金额分别等于各自快照（供货方 ' +
      l1Shop.amountFen + ' vs ' + l2Shop.amountFen + ' 分，平台费 ' +
      l1Fee.amountFen + ' vs ' + l2Fee.amountFen + ' 分）');

    console.log('\n【7】T+N 时效按快照执行，改配置不追已成交订单');
    await call('POST', '/api/admin/settlement-config/save', CONFIG_C, adminToken);
    const o3 = await createOrder(mpToken, 'c', 1);
    const s3 = await snapshotOf(o3.orderNo);
    assert.strictEqual(s3.snap.settleDays, 3, '订单 3 快照 T+N 应为 3');
    await call('POST', '/api/mp/order/pay', { orderNo: o3.orderNo }, mpToken);
    await call('POST', '/api/admin/fulfill/accept', {
      orderNo: o3.orderNo, expressCompany: '中通快递',
      expressNo: 'ZT' + String(Date.now() + 1).slice(-12),
    }, merchantToken);
    await call('POST', '/api/mp/order/confirm', { orderNo: o3.orderNo }, mpToken);
    await sweep.sweepOnce();
    const s3After = await snapshotOf(o3.orderNo);
    assert.strictEqual(s3After.settlements.length, 0, 'T+3 未到期不应分账');
    // 把时效改回 0 再扫：已成交订单仍按快照 T+3 等待，不被追溯提前
    await call('POST', '/api/admin/settlement-config/save', Object.assign({}, CONFIG_C, { settleDays: 0 }), adminToken);
    await sweep.sweepOnce();
    const s3Still = await snapshotOf(o3.orderNo);
    assert.strictEqual(s3Still.settlements.length, 0, '改回 T+0 也不能提前结算已成交订单（快照定格）');
    ok('订单 3 按快照 T+3 等待；把配置改回 T+0 也不提前结算（不追溯）');

    console.log('\n【8】配置回滚：回到 A 的口径，同样立即生效');
    await call('POST', '/api/admin/settlement-config/rollback', { id: recA.id }, adminToken);
    const afterRollback = await getParams();
    assert.strictEqual(afterRollback.promoterRateBp, 2600, '回滚后 C 端应立即回到 26%');
    assert.strictEqual(afterRollback.loveRate, 10, '回滚后汇率应立即回到 10');
    assert.strictEqual(afterRollback.exchangeEnabled, false, '回滚后兑换开关应立即关闭');
    const o4 = await createOrder(mpToken, 'd', 1);
    const s4 = await snapshotOf(o4.orderNo);
    assert.strictEqual(s4.snap.lines[0].supplierFen,
      settlementConfig.breakdown(s4.snap.lines[0].listFen, CONFIG_A).supplierFen,
      '回滚后新订单应回到 68% 供货方');
    assert.strictEqual(s4.snap.loveRate, 10);
    ok('回滚到 v1 后立即生效：C 端 26%/汇率10，新订单快照回到 A 口径');

    console.log('\n【9】单品层（L3）覆盖：只影响该 SKU，且实时');
    await call('POST', '/api/admin/settlement-config/save', {
      level: 3, scopeId: String(o1.skuId),
      supplierRateBp: 5000, platformRateBp: 1000, promoterRateBp: 4000,
      commissionPoolRateBp: 3000, techFeeMode: 'inside',
    }, adminToken);
    const skuParams = await getParams({ skuId: o1.skuId });
    assert.strictEqual(skuParams.promoterRateBp, 4000, '该 SKU 应实时显示 40%');
    assert.strictEqual(skuParams.promoterRateText, '40%');
    const globalParams = await getParams();
    assert.strictEqual(globalParams.promoterRateBp, 2600, '全局不受单品覆盖影响，仍 26%');
    const o5 = await createOrder(mpToken, 'e', 1);
    const s5 = await snapshotOf(o5.orderNo);
    const line5 = s5.snap.lines[0];
    const expectL3 = settlementConfig.breakdown(line5.listFen, {
      supplierRateBp: 5000, platformRateBp: 1000, promoterRateBp: 4000,
      commissionPoolRateBp: 3000,
    });
    assert.strictEqual(line5.supplierFen, expectL3.supplierFen, '该 SKU 新订单供货方应按 L3 50%');
    assert.strictEqual(line5.platformFen, expectL3.platformFen, '该 SKU 新订单平台应按 L3 10%');
    assert.strictEqual(line5.poolFen, expectL3.poolFen, '佣金池应按 L3 30%');
    assert.strictEqual(line5.promoterFen, expectL3.promoterFen, '推广员科目应按 L3 40% 全额保留');
    assert.strictEqual(line5.deductFen, 0, '新订单不得再产生佣金池自购抵扣');
    assert.ok(s5.snap.chain.some(function (c) { return c.level === 3; }), '快照命中链应含 L3');
    ok('L3 单品覆盖实时生效：该 SKU 40%，全局仍 26%，新订单按 L3 拆分');

    console.log('\n========================================================');
    console.log('分账配置实时性自测通过：' + passed + ' 项');
  } catch (e) {
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
    process.exitCode = 1;
  } finally {
    server.close();
    await harness.close(); // 关连接池，否则 MySQL 模式下进程不退出（断言全绿却 exit=124）
    setTimeout(function () {
      try { require('fs').rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
      process.exit(process.exitCode || 0);
    }, 300);
  }
})();

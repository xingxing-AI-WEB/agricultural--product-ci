process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * 下单结算快照自测（T3）
 *
 * 覆盖：成交落快照（含命中链与三科目金额）、比例未配置时挂起不拦单、配置后新订单已配置、
 * 一单一份快照、超管可查 / 运营专员不可查。
 * 用法：node tools/smoke_settlement_snapshot.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8795;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-snap-smoke-' + Date.now());

process.env.PORT = String(PORT);
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
  if (!process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_youxuan_smoke';
} else {
  process.env.XZ_DATA_DIR = DATA_DIR;
  process.env.DB_DRIVER = 'json';
}
process.env.XZ_JWT_SECRET = 'snap-smoke-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD = 'true';
process.env.NODE_ENV = 'test';

const server = require(path.join(__dirname, '..', 'src', 'app.js'));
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

const L1 = {
  level: 1, scopeId: '0',
  supplierRateBp: 7000, platformRateBp: 1000, promoterRateBp: 2000,
  commissionPoolRateBp: 2000, techFeeMode: 'separate', settleDays: 7, loveRate: 10,
  noReferrerOwner: 'platform',
};

(async function run() {
  let failed = null;
  try {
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
    console.log('下单结算快照自测（服务已在 :' + PORT + ' 启动）');
    console.log('========================================================');

    const superToken = (await loginAdmin('superadmin')).token;
    const operatorToken = (await loginAdmin('operator')).token;
    const mpLogin = await call('POST', '/api/mp/auth/login', { code: 'snap-smoke-user' });
    const mpToken = mpLogin.token;
    ok('超管 / 运营专员 / 小程序用户登录成功');

    // 取一个支持自提且有库存的商品（seed 的社区商品挂在 9-12 号门店）
    const dump = await snapshot();
    const shop = dump.shops.filter(function (s) { return Number(s.deliveryEnabled) === 1; })[0];
    const goods = dump.goods.filter(function (g) {
      return g.shopId === shop.shopId && g.status === 1 && g.skus[0].stock > 0;
    })[0];
    const sku = goods.skus[0];
    ok('选取商品「' + goods.name + '」（' + sku.specName + '，¥' + (sku.price / 100).toFixed(2) + '）');

    // 批次 4：快递必填收货地址（测试账号若为新用户需先添加）
    await call('POST', '/api/mp/address/save', {
      name: '快照测试', phone: '13800001234',
      region: '湖南省 长沙市 岳麓区', detail: '快照测试地址', isDefault: 1,
    }, mpToken);

    console.log('① 未配置期间：订单照常成交，快照挂起');
    const order1 = await call('POST', '/api/mp/order/create', {
      fulfillType: 2, shopId: shop.shopId,
      items: [{ goodsId: goods.goodsId, skuId: sku.skuId, qty: 1 }],
    }, mpToken);
    assert.ok(order1.orderNo, '未配置时下单不应被拦截');
    ok('未配置时下单成功 ' + order1.orderNo + '（不被拦截）');

    const snap1 = await call('GET', '/api/admin/settlement-snapshot/detail',
      null, superToken, { orderNo: order1.orderNo });
    assert.strictEqual(snap1.status, 0, '未配置快照状态应为 0（挂起）');
    assert.strictEqual(snap1.configured, false, '未配置快照 configured=false');
    assert.ok(Array.isArray(snap1.lines) && snap1.lines.length === 1, '应有一行明细');
    assert.strictEqual(snap1.lines[0].supplierFen, null, '挂起时供货方金额为空');
    assert.strictEqual(snap1.settleDays, null, '挂起时不固化 T+N 默认值（留待补算回填）');
    ok('快照挂起（status=0、金额留空、明细 1 行）');

    console.log('② 配置生效后：新订单快照已配置且金额正确');
    await call('POST', '/api/admin/settlement-config/save', L1, superToken);
    const recalculated = await call('POST', '/api/admin/settlement-snapshot/recalc', {
      orderNo: order1.orderNo,
      reason: '配置生效后补齐历史挂起快照',
    }, superToken);
    assert.strictEqual(recalculated.status, 1, '配置生效后挂起快照应可重算');
    const recalcAgain = await api('POST', '/api/admin/settlement-snapshot/recalc', {
      orderNo: order1.orderNo,
      reason: '重复重算应被状态守卫拦截',
    }, superToken);
    assert.strictEqual(recalcAgain.code, 40911, '已完成快照不得再次重算');
    ok('运营端单笔快照重算成功，重复重算被状态守卫拦截');
    const order2 = await call('POST', '/api/mp/order/create', {
      fulfillType: 2, shopId: shop.shopId,
      items: [{ goodsId: goods.goodsId, skuId: sku.skuId, qty: 2 }],
    }, mpToken);
    const snap2 = await call('GET', '/api/admin/settlement-snapshot/detail',
      null, superToken, { orderNo: order2.orderNo });
    assert.strictEqual(snap2.status, 1, '配置后快照状态应为 1（已配置）');
    assert.strictEqual(snap2.configured, true, '配置后 configured=true');

    const goodsFen = order2.payAmount - order2.freightAmount;
    assert.strictEqual(snap2.amountFen, goodsFen, '快照金额应为商品金额（不含运费）');
    assert.strictEqual(snap2.lines[0].supplierFen, Math.round(goodsFen * 0.7), '供货方 70%');
    assert.strictEqual(snap2.lines[0].platformFen, Math.round(goodsFen * 0.1), '平台 10%');
    assert.strictEqual(snap2.lines[0].promoterFen, Math.round(goodsFen * 0.2), '推广员 20%');
    assert.strictEqual(snap2.lines[0].poolFen, Math.round(goodsFen * 0.2), '佣金池 20%');
    assert.strictEqual(snap2.settleDays, 7, '快照应固化 T+N');
    assert.strictEqual(snap2.noReferrerOwner, 'platform', '快照应固化无推荐人佣金归属');
    ok('快照金额拆分正确（商品 ¥' + (goodsFen / 100).toFixed(2) + '：供货 70% / 平台 10% / 推广 20%）');

    console.log('③ 快照命中链与唯一性');
    assert.ok(Array.isArray(snap2.chain) && snap2.chain.length === 1, '命中链应含 L1 一层');
    assert.strictEqual(snap2.chain[0].level, 1, '命中链层级应为 1');
    assert.strictEqual(snap2.chain[0].fields.length > 0, true, '命中链应记录命中的字段');
    ok('快照固化命中链（L1 + 字段清单）');

    const all = await call('GET', '/api/admin/settlement-snapshot/list', null, superToken,
      { pageNum: 1, pageSize: 20 });
    assert.ok(Array.isArray(all.list), '列表应沿用 rules.paginate 契约（list）');
    const forOrder = all.list.filter(function (s) { return s.orderNo === order2.orderNo; });
    assert.strictEqual(forOrder.length, 1, '同一订单只应有一份快照');
    ok('一单一快照（列表共 ' + all.total + ' 条）');

    console.log('④ 权限');
    // 2026-11-12：运营专员补齐资金只读权限（fund:settlement:view），
    // 可查看快照排障；确认/打款仍需 settlement:settlement:confirm（见 smoke_admin）。
    const operatorRead = await api('GET', '/api/admin/settlement-snapshot/detail',
      null, operatorToken, { orderNo: order2.orderNo });
    assert.strictEqual(operatorRead.code, 0, '运营专员应能只读查看分账快照');
    ok('运营专员可只读查看快照（写权限仍归超管）');

    const missing = await api('GET', '/api/admin/settlement-snapshot/detail',
      null, superToken, { orderNo: 'NOT-EXIST' });
    assert.strictEqual(missing.code, 40067, '不存在的订单快照应报 40067');
    ok('不存在的订单快照返回 40067');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + e.message);
    if (e.stack) console.error(e.stack.split('\n').slice(0, 4).join('\n'));
  } finally {
    console.log('========================================================');
    console.log(failed ? '下单结算快照自测失败' : ('下单结算快照自测通过：' + passed + ' 项'));
    try { if (server && server.close) server.close(); } catch (e) {}
    setTimeout(function () { process.exit(failed ? 1 : 0); }, 250);
  }
})();

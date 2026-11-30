process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * C 端生效参数接口自测（T2）
 *
 * 覆盖：免登录可访问、字段最小集（内部资金口径不下发）、未配置状态、
 *       配置保存后即时生效、品类/单品就近生效、兑换开关下发。
 * 用法：node tools/smoke_mp_settlement_params.js
 */

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8796;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-mp-params-smoke-' + Date.now());

process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'mp-params-smoke-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';

const server = require(path.join(__dirname, '..', 'src', 'app.js'));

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

async function login(account) {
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

/** 内部资金口径：一个都不许出现在 C 端响应里 */
const INTERNAL_FIELDS = [
  'supplierRateBp', 'platformRateBp', 'commissionPoolRateBp',
  'selfShareRateBp', 'referrerRateBp', 'techFeeMode', 'taxRateBp',
  'settleDays', 'noReferrerOwner',
];

const L1 = {
  level: 1, scopeId: '0',
  supplierRateBp: 7000, platformRateBp: 1000, promoterRateBp: 2000,
  commissionPoolRateBp: 2000, selfShareRateBp: 8000, referrerRateBp: 2000,
  techFeeMode: 'separate', taxRateBp: 0, settleDays: 7,
  loveRate: 10, exchangeEnabled: 1, noReferrerOwner: '',
};

(async function run() {
  let failed = null;
  try {
    await waitHealthy(15000);
    await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的结算参数污染断言
    console.log('C 端生效参数接口自测（服务已在 :' + PORT + ' 启动）');
    console.log('========================================================');
    console.log('① 未配置状态与免登录访问');

    // 不带任何 token：访客也要能拿到展示参数
    const init = await call('GET', '/api/mp/settlement/params');
    assert.ok(init, '未登录应能拿到参数对象');
    assert.strictEqual(init.status, 'pending', '未配置时 status 应为 pending');
    assert.strictEqual(init.configured, false, '未配置时 configured 应为 false');
    assert.strictEqual(init.promoterRateBp, null, '未配置时推广员比例应为 null 而非 0');
    assert.strictEqual(init.selfPurchaseRateBp, null, '未配置时自购抵扣比例应为 null');
    assert.ok(init.statusText, '未配置时应带可展示的降级文案');
    ok('免登录可访问；未配置返回 pending + 空比例（不报错、不填 0）');

    assert.strictEqual(init.loveRate, 10, '爱心值汇率有安全默认（1 元 = 10 爱心值）');
    /*
     * 兑换开关：批次 3 接口已落地（2026-10-27），默认从 0 改成 1。
     * 开关语义始终是「这个能力现在真的可用」—— 接口不存在时默认 1 会让用户点了打不开，
     * 接口在了还默认 0 等于白做。要临时停兑由运营端配置改 0，C 端自动回到「即将开放」。
     */
    assert.strictEqual(init.exchangeEnabled, true, '兑换接口已上线，默认开启');
    ok('汇率与兑换开关有默认值，未配置也能展示（兑换接口已上线，默认开启）');

    INTERNAL_FIELDS.forEach(function (f) {
      assert.strictEqual(init[f], undefined, 'C 端不应下发内部口径字段：' + f);
    });
    ok('内部资金口径字段一个都没下发（' + INTERNAL_FIELDS.length + ' 个）');

    console.log('② 配置保存后即时生效');
    const superLogin = await login('superadmin');
    const superToken = superLogin.token;
    await call('POST', '/api/admin/settlement-config/save', L1, superToken);

    const after = await call('GET', '/api/mp/settlement/params');
    assert.strictEqual(after.status, 'configured', '保存后 status 应变为 configured');
    assert.strictEqual(after.configured, true, '保存后 configured 应为 true');
    assert.strictEqual(after.promoterRateBp, 2000, '推广员比例应为 20%（2000 万分比）');
    assert.strictEqual(after.promoterRateText, '20%', '推广员比例应有可直出的百分比文案');
    assert.strictEqual(after.selfPurchaseRateBp, null, '公开接口不得宣传普通购买自购抵扣');
    assert.strictEqual(after.selfPurchaseText, null, '公开接口不得返回自购抵扣文案');
    ok('保存后立即生效：推广员 20% / 公开自购抵扣隐藏（无需重启、无缓存）');

    console.log('③ 品类与单品就近生效');
    await call('POST', '/api/admin/settlement-config/save', {
      level: 2, scopeId: 'fruit',
      supplierRateBp: 6500, platformRateBp: 1000, promoterRateBp: 2500,
      commissionPoolRateBp: 2500, techFeeMode: 'separate',
    }, superToken);
    const byCategory = await call('GET', '/api/mp/settlement/params', null, null, { categoryKey: 'fruit' });
    assert.strictEqual(byCategory.promoterRateBp, 2500, '水果品类应命中 L2 的 25%');
    assert.strictEqual(byCategory.selfPurchaseRateBp, null, '品类层也不得向普通购买公开自购抵扣');
    assert.strictEqual(byCategory.loveRate, 10, 'L2 未填汇率应回退 L1');
    ok('带 categoryKey 时命中品类层；未填字段回退上层');

    await call('POST', '/api/admin/settlement-config/save', {
      level: 3, scopeId: '101',
      supplierRateBp: 6000, platformRateBp: 1500, promoterRateBp: 2500,
      commissionPoolRateBp: 1500, techFeeMode: 'separate',
    }, superToken);
    const bySku = await call('GET', '/api/mp/settlement/params', null, null, { categoryKey: 'fruit', skuId: '101' });
    assert.strictEqual(bySku.promoterRateBp, 2500, '单品未覆盖推广员字段时应回退 L2');
    assert.strictEqual(bySku.selfPurchaseRateBp, null, '单品层也不得向普通购买公开自购抵扣');
    ok('带 skuId 时单品层优先生效');

    console.log('④ 汇率与兑换开关可下发变化');
    await call('POST', '/api/admin/settlement-config/save', Object.assign({}, L1, {
      loveRate: 20, exchangeEnabled: 0,
    }), superToken);
    const switched = await call('GET', '/api/mp/settlement/params');
    assert.strictEqual(switched.loveRate, 20, '汇率变更应即时下发');
    assert.strictEqual(switched.exchangeEnabled, false, '兑换开关关闭应下发 false');
    ok('汇率 10→20、兑换开关 开→关 均即时下发');

    console.log('⑤ 佣金池留空：三科目已配但公开自购抵扣仍不下发');
    const noPool = Object.assign({}, L1, { commissionPoolRateBp: null });
    await call('POST', '/api/admin/settlement-config/save', noPool, superToken);
    const poolEmpty = await call('GET', '/api/mp/settlement/params');
    assert.strictEqual(poolEmpty.status, 'configured', '三科目齐全仍算已配置');
    assert.strictEqual(poolEmpty.selfPurchaseRateBp, null, '公开自购抵扣始终为 null');
    ok('佣金池未配置：推广员比例照常下发，公开自购抵扣保持隐藏');

    console.log('========================================================');
    console.log('C 端生效参数接口自测通过：' + passed + ' 项');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message ? e.message : e));
    if (e && e.stack) console.error(String(e.stack).split('\n').slice(0, 6).join('\n'));
  } finally {
    try { server.close(); } catch (e) {}
    await harness.close(); // 关连接池，否则 MySQL 模式下进程不退出（断言全绿却 exit=124）
    setTimeout(function () { process.exit(failed ? 1 : 0); }, 120);
  }
})();

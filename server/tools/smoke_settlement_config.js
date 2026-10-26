/**
 * 分账配置层自测（T1）
 *
 * 覆盖：三层配置保存/校验/就近生效/字段级回退/变更记录/回滚/试算/权限。
 * 用法：node tools/smoke_settlement_config.js
 */

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8794;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-settle-smoke-' + Date.now());

process.env.PORT = String(PORT);
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
  if (!process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_youxuan_smoke';
} else {
  process.env.XZ_DATA_DIR = DATA_DIR;
  process.env.DB_DRIVER = 'json';
}
process.env.XZ_JWT_SECRET = 'settle-smoke-secret';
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

function expectBiz(r, label, code) {
  assert.notStrictEqual(r.code, 0, label + ' 应被拒绝，但通过了');
  if (code) assert.strictEqual(r.code, code, label + ' 错误码应为 ' + code + '，实际 ' + r.code);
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

const L1 = {
  level: 1, scopeId: '0',
  supplierRateBp: 7000, platformRateBp: 1000, promoterRateBp: 2000,
  commissionPoolRateBp: 2000, selfShareRateBp: 10000, referrerRateBp: 2000,
  techFeeMode: 'separate', taxRateBp: 0, settleDays: 7,
  loveRate: 10, exchangeEnabled: 1, buyLoveRateBp: 0, noReferrerOwner: '',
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
    console.log('分账配置层自测（服务已在 :' + PORT + ' 启动）');
    console.log('========================================================');
    console.log('① 登录与初始状态');

    const superLogin = await login('superadmin');
    const superToken = superLogin.token;
    ok('超管登录成功');

    const operatorLogin = await login('operator');
    const operatorToken = operatorLogin.token;

    const initList = await call('GET', '/api/admin/settlement-config/list', null, superToken);
    assert.ok(initList, 'list 应返回对象');
    assert.strictEqual(initList.global, null, '初始 L1 应为空（未配置）');
    assert.deepStrictEqual(initList.category, [], '初始 L2 应为空数组');
    ok('初始三层均未配置');

    const blockedList = await api('GET', '/api/admin/settlement-config/list', null, operatorToken);
    expectBiz(blockedList, '运营专员读取分账配置', 40302);
    ok('运营专员读取被拒（40302）：分账配置仅超管可见');

    console.log('② 保存与校验');
    const saved = await call('POST', '/api/admin/settlement-config/save', L1, superToken);
    assert.strictEqual(saved.version, 1, '首次保存版本应为 1');
    assert.strictEqual(saved.config.supplierRateBp, 7000, '供货方比例应回显');
    assert.strictEqual(saved.config.settleDays, 7, 'T+N 应回显');
    ok('保存 L1 成功（版本 1，字段回显）');

    const badSum = Object.assign({}, L1, { platformRateBp: 800 });
    expectBiz(await api('POST', '/api/admin/settlement-config/save', badSum, superToken), '合计≠100%', 40061);
    ok('三科目合计≠100% 被拒（40061）');

    const badPartial = { level: 1, scopeId: '0', supplierRateBp: 7000 };
    expectBiz(await api('POST', '/api/admin/settlement-config/save', badPartial, superToken), '只填一个科目', 40062);
    ok('三科目半填被拒（40062）');

    const badPool = Object.assign({}, L1, { commissionPoolRateBp: 4500 });
    expectBiz(await api('POST', '/api/admin/settlement-config/save', badPool, superToken), '佣金池 45%', 40063);
    ok('佣金池比例 >40% 被拒（40063）');

    const badTech = Object.assign({}, L1, { techFeeMode: '' });
    expectBiz(await api('POST', '/api/admin/settlement-config/save', badTech, superToken), '技术服务费悬空', 40064);
    ok('技术服务费口径悬空被拒（40064）');

    const badScope = Object.assign({}, L1, { level: 2, scopeId: '' });
    expectBiz(await api('POST', '/api/admin/settlement-config/save', badScope, superToken), 'L2 缺品类', 40065);
    ok('L2 未指定品类被拒（40065）');

    const blockedSave = await api('POST', '/api/admin/settlement-config/save', L1, operatorToken);
    expectBiz(blockedSave, '运营专员保存', 40302);
    ok('运营专员保存被拒（40302）');

    console.log('③ 三层就近生效与字段级回退');
    const l2 = {
      level: 2, scopeId: 'fruit',
      supplierRateBp: 6500, platformRateBp: 1000, promoterRateBp: 2500,
      commissionPoolRateBp: 2500, techFeeMode: 'separate',
    };
    const l2Saved = await call('POST', '/api/admin/settlement-config/save', l2, superToken);
    assert.strictEqual(l2Saved.scopeId, 'fruit', 'L2 品类 key 应回显');
    ok('保存 L2（水果品类覆盖）成功');

    const trialL1 = await call('POST', '/api/admin/settlement-config/trial',
      { amountFen: 10000 }, superToken);
    assert.strictEqual(trialL1.before.sourceLevel, 1, '无品类时应命中 L1');
    assert.strictEqual(trialL1.before.supplierFen, 7000, '100 元按 70% 供货方应得 7000 分');
    assert.strictEqual(trialL1.before.promoterFen, 2000, '推广员科目应为 2000 分');
    ok('L1 试算：100 元 → 供货方 7000 / 平台 1000 / 推广员 2000');

    const trialL2 = await call('POST', '/api/admin/settlement-config/trial',
      { amountFen: 10000, categoryKey: 'fruit' }, superToken);
    assert.strictEqual(trialL2.before.sourceLevel, 2, '水果品类应命中 L2');
    assert.strictEqual(trialL2.before.supplierFen, 6500, '供货方命中 L2 的 65%');
    assert.strictEqual(trialL2.before.promoterFen, 2500, '推广员命中 L2 的 25%');
    assert.strictEqual(trialL2.before.settleDays, 7, 'L2 未填 settleDays 应回退 L1 的 7');
    assert.strictEqual(trialL2.before.loveRate, 10, 'L2 未填汇率应回退 L1 的 10');
    ok('L2 试算：供货方 6500 / 推广员 2500；未填字段回退 L1（T+7、汇率 10）');

    const l3 = {
      level: 3, scopeId: '101',
      supplierRateBp: 6000, platformRateBp: 1500, promoterRateBp: 2500,
      commissionPoolRateBp: 2500, techFeeMode: 'separate',
    };
    await call('POST', '/api/admin/settlement-config/save', l3, superToken);
    const trialL3 = await call('POST', '/api/admin/settlement-config/trial',
      { amountFen: 10000, categoryKey: 'fruit', skuId: '101' }, superToken);
    assert.strictEqual(trialL3.before.sourceLevel, 3, '单品 101 应命中 L3');
    assert.strictEqual(trialL3.before.supplierFen, 6000, '供货方命中 L3 的 60%');
    assert.strictEqual(trialL3.before.platformFen, 1500, '平台命中 L3 的 15%');
    ok('L3 试算：单品覆盖优先生效（供货方 6000 / 平台 1500）');

    const trialDraft = await call('POST', '/api/admin/settlement-config/trial',
      { amountFen: 10000, draft: { supplierRateBp: 6900, platformRateBp: 1100, promoterRateBp: 2000 } }, superToken);
    assert.strictEqual(trialDraft.before.supplierFen, 7000, '改前应为当前生效值 7000');
    assert.strictEqual(trialDraft.after.supplierFen, 6900, '改后应按草稿 6900');
    ok('试算面板：改前 vs 改后对比正确');

    console.log('④ 变更记录与回滚');
    const hit = await call('GET', '/api/admin/settlement-config/history', null, superToken,
      { level: 1, scopeId: '0' });
    assert.ok(hit.items.length >= 1, 'L1 应至少 1 条版本记录');
    const first = hit.items[hit.items.length - 1];
    assert.strictEqual(first.version, 1, '最早版本应为 1');
    assert.ok(first.operatorName, '变更记录应带操作人');
    ok('变更记录按版本返回（含操作人/时间/配置）');

    const rolled = await call('POST', '/api/admin/settlement-config/rollback',
      { id: first.id }, superToken);
    assert.strictEqual(rolled.version, 2, '回滚应生成新版本（版本 2）');
    assert.strictEqual(rolled.config.supplierRateBp, 7000, '回滚后配置应为历史版本的值');
    ok('回滚=写入新版本记录（只增不删，版本 2）');

    const afterList = await call('GET', '/api/admin/settlement-config/list', null, superToken);
    assert.ok(afterList.global, 'L1 应存在生效记录');
    assert.strictEqual(afterList.global.version, 2, '生效版本应为最新版 2');
    assert.strictEqual(afterList.category.length, 1, 'L2 应有 1 个品类配置');
    assert.strictEqual(afterList.sku.length, 1, 'L3 应有 1 个单品配置');
    ok('list 返回最新生效版本与各层覆盖清单');

    const historyAll = await call('GET', '/api/admin/settlement-config/history', null, superToken,
      { level: 1, scopeId: '0' });
    assert.strictEqual(historyAll.items.length, 2, 'L1 历史应有 2 条（原保存 + 回滚）');
    ok('历史记录只增不删（2 条）');

    console.log('⑤ 边界');
    const badLevel = await api('POST', '/api/admin/settlement-config/save',
      Object.assign({}, L1, { level: 9 }), superToken);
    expectBiz(badLevel, '非法层级', 40065);
    ok('非法层级被拒（40065）');

    const emptyTrial = await call('POST', '/api/admin/settlement-config/trial',
      { amountFen: 0 }, superToken);
    assert.strictEqual(emptyTrial.before.supplierFen, 0, '金额 0 时各科目应为 0');
    ok('金额 0 试算不报错（各项 0）');

    console.log('⑥ 回归：字段级回退不能被默认值破坏（代码评审发现）');
    const l1v3 = Object.assign({}, L1, { settleDays: 30, loveRate: 20 });
    await call('POST', '/api/admin/settlement-config/save', l1v3, superToken);
    const fallbackTrial = await call('POST', '/api/admin/settlement-config/trial',
      { amountFen: 10000, categoryKey: 'fruit' }, superToken);
    assert.strictEqual(fallbackTrial.before.settleDays, 30, 'L2 未填 T+N 应回退 L1 的 30（而非默认 7）');
    assert.strictEqual(fallbackTrial.before.loveRate, 20, 'L2 未填汇率应回退 L1 的 20（而非默认 10）');
    ok('L2 只改三科目时，T+N=30 / 汇率=20 正确继承 L1');

    const badRange = Object.assign({}, L1, { supplierRateBp: -5000, platformRateBp: 15000, promoterRateBp: 0 });
    expectBiz(await api('POST', '/api/admin/settlement-config/save', badRange, superToken), '单项超范围', 40065);
    ok('单科目比例越界（即使合计=100%）被拒（40065）');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + e.message);
    if (e.stack) console.error(e.stack.split('\n').slice(0, 4).join('\n'));
  } finally {
    console.log('========================================================');
    console.log(failed ? '分账配置层自测失败' : ('分账配置层自测通过：' + passed + ' 项'));
    try { if (server && server.close) server.close(); } catch (e) {}
    setTimeout(function () { process.exit(failed ? 1 : 0); }, 250);
  }
})();

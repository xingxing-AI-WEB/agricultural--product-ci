process.env.XZ_MFA_DEMO_CODE = '123456';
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
  // 本人份额 / 推荐奖励比互补，合计 100%（2026-10-27 客户拍板；曾经写成 10000+2000=120%）
  commissionPoolRateBp: 2000, selfShareRateBp: 8000, referrerRateBp: 2000,
  techFeeMode: 'separate', taxRateBp: 0, settleDays: 7,
  loveRate: 10, exchangeEnabled: 0, donateEnabled: 0, allowProcessedFood: 0, noReferrerOwner: '',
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

    // 2026-11-13 口径：OPERATOR 角色已带 fund:settlement:view（资金只读），读取放行、修改仍拦。
    const operatorList = await call('GET', '/api/admin/settlement-config/list', null, operatorToken);
    assert.ok(operatorList, '运营专员应可只读分账配置');
    assert.strictEqual(operatorList.global, null, '运营看到的初始 L1 也应为空');
    ok('运营专员可只读分账配置（fund:settlement:view）');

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

    const badTiming = Object.assign({}, L1, { settleDays: 3, afterSaleDays: 7 });
    expectBiz(await api('POST', '/api/admin/settlement-config/save', badTiming, superToken),
      '结算周期短于售后窗口', 40065);
    ok('结算天数小于售后窗口被拒（40065）');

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
    const afterL2Global = await call('GET', '/api/admin/settlement-config/list', null, superToken);
    assert.strictEqual(afterL2Global.global.config.exchangeEnabled, 0, 'L2 保存不能覆盖 L1 兑换开关');
    assert.strictEqual(afterL2Global.global.config.donateEnabled, 0, 'L2 保存不能覆盖 L1 捐赠开关');
    assert.strictEqual(afterL2Global.global.config.allowProcessedFood, 0, 'L2 保存不能覆盖 L1 加工食品开关');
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

    /*
     * ③b 本人份额 ↔ 推荐奖励比：互补约束
     * 这两项是同一个佣金池的两半。之前 selfShareRateBp 只落快照不参与计算，
     * 运营填 70% 也会按 80% 算（倒算「池 − 上级」），配置与账目对不上还没人发现。
     */
    console.log('③b 本人份额 ↔ 推荐奖励比（互补，合计 100%）');
    const badShare = Object.assign({}, L1, { selfShareRateBp: 9000, referrerRateBp: 2000 });
    expectBiz(await api('POST', '/api/admin/settlement-config/save', badShare, superToken),
      '互补不成立（90%+20%）', 40068);
    ok('本人份额 + 推荐奖励比 ≠100% 被拒（40068）');

    // 只填一个 → 另一个按互补补出来（运营只想改「推荐奖励给多少」，不该让他手算另一边）
    const onlyRef = { level: 2, scopeId: 'fruit', referrerRateBp: 3000 };
    const refSaved = await call('POST', '/api/admin/settlement-config/save', onlyRef, superToken);
    assert.strictEqual(refSaved.config.referrerRateBp, 3000, '推荐奖励比应回显 30%');
    assert.strictEqual(refSaved.config.selfShareRateBp, 7000, '只填推荐奖励比时应自动补出本人份额 70%');
    ok('只填推荐奖励比 30% → 本人份额自动补成 70%（互补，不用手算）');

    const trialShare = await call('POST', '/api/admin/settlement-config/trial',
      { amountFen: 10000, categoryKey: 'fruit' }, superToken);
    assert.strictEqual(trialShare.before.selfShareRateBp + trialShare.before.referrerRateBp, 10000,
      '生效配置里两个比例必须恒为互补，实际 ' + trialShare.before.selfShareRateBp + ' + ' + trialShare.before.referrerRateBp);
    ok('生效配置互补：本人 ' + (trialShare.before.selfShareRateBp / 100) + '% + 推荐奖励 ' +
      (trialShare.before.referrerRateBp / 100) + '% = 100%');

    // 老数据兜底：互补约束之前存过的 100% + 20% 在生效时必须被拉回 80% + 20%，
    // 否则正算会凭空多出 20% 的佣金池 —— 这是真金白银的差错，不是显示问题
    const settlementConfig = require('../src/settlementConfig');
    const legacyEff = settlementConfig.effective({
      settlementConfigs: [{ id: 1, level: 1, scopeId: '0', version: 1, config: { selfShareRateBp: 10000, referrerRateBp: 2000 } }],
    }, {});
    assert.strictEqual(legacyEff.config.selfShareRateBp, 8000, '老配置 100%+20% 应在生效时归一为 80%+20%');
    assert.strictEqual(legacyEff.config.referrerRateBp, 2000, '归一以推荐奖励比为准，不擅自改它');
    ok('历史配置 100%+20% → 生效时归一为 80%+20%（不会多分 20% 的池）');

    // 面板展示也必须是互补值：显示 100% 却按 80% 算，运营会拿一个不生效的数去对账
    const listNow = await call('GET', '/api/admin/settlement-config/list', null, superToken);
    assert.strictEqual(listNow.global.config.selfShareRateBp + listNow.global.config.referrerRateBp, 10000,
      'list 返回的两个比例必须互补（当前 ' + listNow.global.config.selfShareRateBp +
      ' + ' + listNow.global.config.referrerRateBp + '）');
    ok('配置面板展示互补值（本人 ' + (listNow.global.config.selfShareRateBp / 100) + '% + 推荐奖励 ' +
      (listNow.global.config.referrerRateBp / 100) + '%）');

    /*
     * ③c 佣金池必须装得进推广员科目
     * 自购抵扣额 = 佣金池全额，而且只能从推广员科目自身出（供货方一分不能少）。
     * 池比推广员科目还大时，多出来的部分没有承担方：要么倒扣供货方（客户明确反对），
     * 要么把推广员科目扣成负数（账目倒挂）。属于保存时就该拦掉的配置。
     */
    console.log('③c 佣金池必须装得进推广员科目（池 ≤ 推广员科目）');
    expectBiz(await api('POST', '/api/admin/settlement-config/save',
      Object.assign({}, L1, { commissionPoolRateBp: 3000 }), superToken),
      '池 30% > 推广员科目 20%', 40069);
    ok('佣金池 30% > 推广员科目 20% 被拒（40069）：池不能大于其所属科目');

    // 边界「池 = 推广员科目」是合法配置，由 ① 的 L1 基线（20% / 20%）已覆盖，
    // 这里不再重复保存 —— 多存一版会把下面 ④ 的版本号断言带偏
    ok('佣金池 = 推广员科目（L1 基线 20%/20%）保存通过，只有「池 > 推广员科目」才拦');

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

    /*
     * QA 严重项回归：回滚此前不走 validate()，历史里若有「三科目合计≠100%」的脏版本，
     * 回滚会把整层配置污染。现在回滚前校验目标版本自身合法。
     *
     * 本用例走 HTTP，无法直接往内存库塞脏版本；改为单元级验证：
     * 直接 require settlementConfig，用进程内数据构造脏版本并断言 rollback 抛 40061。
     */
    {
      const sc = require('../src/settlementConfig');
      const fakeDb = {
        settlementConfigs: [
          {
            id: 'qa-dirty',
            level: 1,
            scopeId: '0',
            version: 1,
            config: { supplierRateBp: 6000, platformRateBp: 2000, promoterRateBp: 1000 },
            createTime: Date.now(),
          },
        ],
        operationLogs: [],
        admins: [],
      };
      let threw = null;
      try {
        sc.rollback(fakeDb, { id: 1, name: 'qa' }, 'qa-dirty');
      } catch (e) {
        threw = e;
      }
      assert.ok(threw, '三科目合计 90% 的脏历史版本回滚必须抛错');
      assert.strictEqual(threw.code, 40061,
        '应为 40061（三科目合计非 100%），实际 ' + threw.code);
      // 脏版本不能产生新的生效版本
      assert.strictEqual(fakeDb.settlementConfigs.length, 1, '被拒的回滚不得写入新版本');
      ok('回滚前校验目标版本：三科目不足 100% 的脏历史被拒（40061）且不落库');
    }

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

    console.log('⑥b 取整尾差：33.33% / 33.33% / 33.34% × 99.99 元');
    const tail = settlementConfig.breakdown(9999, {
      supplierRateBp: 3333, platformRateBp: 3333, promoterRateBp: 3334,
      commissionPoolRateBp: 0, selfShareRateBp: 8000, referrerRateBp: 2000,
      techFeeMode: 'inside', settleDays: 7, loveRate: 10,
    });
    assert.strictEqual(tail.supplierFen + tail.platformFen + tail.promoterFen, 9999,
      '三科目合计必须正好等于实付 9999 分，不能多/少 1 分');
    assert.strictEqual(tail.roundingFen, -1, '各自四舍五入会多 1 分，取整尾差应记为 -1');
    ok('尾差按最大余额法重分配：33.33/33.33/33.34 × ¥99.99 → 合计正好 ¥99.99（尾差 -1 分已解释）');

    console.log('⑦ 加工食品开关与商品表单联动');
    const optionsOff = await call('GET', '/api/admin/goods/options', null, superToken);
    assert.strictEqual(optionsOff.allowProcessedFood, false, 'L1 关闭时商品性质应禁用加工食品');
    await call('POST', '/api/admin/settlement-config/save',
      Object.assign({}, L1, { allowProcessedFood: 1 }), superToken);
    const optionsOn = await call('GET', '/api/admin/goods/options', null, superToken);
    assert.strictEqual(optionsOn.allowProcessedFood, true, 'L1 打开后商品表单应立即读取到可选项');
    ok('L1 加工食品开关开/关均正确下发到商品表单选项');

    /*
     * ⑧ 审计 003：0 天是合法值（关闭售后 / 立即确认），不能被 `|| 默认值` 吞掉，
     * 且保存后必须立刻同步进 config.BIZ.order —— 否则后台改了、C 端入口还按旧值渲染。
     */
    console.log('⑧ 售后/自动确认天数：0 天合法且保存后立即同步到 BIZ');
    const bizCfg = require('../src/config').BIZ;
    const daysOf = require('../src/settlementConfig').daysOf;
    await call('POST', '/api/admin/settlement-config/save',
      Object.assign({}, L1, { afterSaleDays: 0, autoConfirmDays: 0 }), superToken);
    assert.strictEqual(bizCfg.order.afterSaleDays, 0, '售后窗口 0 天应同步进 BIZ.order');
    ok('保存 afterSaleDays=0 后 BIZ.order.afterSaleDays 为 0');
    assert.strictEqual(bizCfg.order.autoConfirmDays, 0, '自动确认 0 天应同步进 BIZ.order');
    ok('保存 autoConfirmDays=0 后 BIZ.order.autoConfirmDays 为 0');
    // 恢复默认值，避免影响后续用例与其它脚本的假设
    await call('POST', '/api/admin/settlement-config/save',
      Object.assign({}, L1, { afterSaleDays: 7, autoConfirmDays: 15 }), superToken);
    assert.strictEqual(bizCfg.order.afterSaleDays, 7, '恢复 7 天后 BIZ 应同步');
    ok('恢复 7 天后 BIZ.order 双向同步回 7');
    assert.strictEqual(daysOf(0, 7), 0, 'daysOf(0) 必须是 0');
    assert.strictEqual(daysOf(null, 7), 7, 'daysOf(null) 应回落');
    assert.strictEqual(daysOf(undefined, 7), 7, 'daysOf(undefined) 应回落');
    assert.strictEqual(daysOf('abc', 7), 7, 'daysOf(非法) 应回落');
    assert.strictEqual(daysOf(-1, 7), 7, 'daysOf(负数) 应回落');
    ok('daysOf：0 保留，null/undefined/非法/负数回落默认值');

    /* 入口侧端到端：0 天窗口下 C 端不能再看到「申请售后」 */
    const mpActions = require('../src/fulfill').mpActions;
    bizCfg.order.afterSaleDays = 0;
    const actionsZero = mpActions({ status: 3, receiveTime: Date.now() - 1000 });
    assert.ok(actionsZero.indexOf('refund') === -1,
      '售后窗口 0 天时 mpActions 不应下发 refund，实际 ' + JSON.stringify(actionsZero));
    ok('售后窗口 0 天 → C 端不再下发 refund 入口');
    bizCfg.order.afterSaleDays = 7;
    const actionsSeven = mpActions({ status: 3, receiveTime: Date.now() - 1000 });
    assert.ok(actionsSeven.indexOf('refund') > -1,
      '售后窗口 7 天时应有 refund，实际 ' + JSON.stringify(actionsSeven));
    ok('售后窗口恢复 7 天 → C 端 refund 入口回来');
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

process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * 单品比例覆盖、售罄停分发与硬编码清理自测（T7）
 *
 * 覆盖：
 *   ① L3 单品覆盖入口：GET /api/admin/settlement-config/goods
 *      未覆盖 SKU 回退 L2/L1，已覆盖 SKU 取自己的三科目，未填字段一律 null（不预置默认值）
 *   ② 下单快照真按 L3 命中：行 sourceLevel=3、命中链含 1/2/3 层、三科目按单品比例拆
 *      同单另一 SKU 仍按 L2 拆 —— 证明单品覆盖只作用于它自己
 *   ③ 农户到手额与「供货方科目」同源（INCOME_RATE 硬编码已删，改读配置层）
 *   ④ 售罄停分发：商品详情 promotion.enabled=false + 不下发比例 + 列表 soldOut + 下单拦截
 *   ⑤ 三处硬编码清零：INCOME_RATE / dist.commissionRate / platform.rate 全部不存在，
 *      旧 5% 计佣函数与计佣基数死代码一并删除
 *
 * 用法：node tools/smoke_goods_l3_cleanup.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8801;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-t7-smoke-' + Date.now());

process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 't7-smoke-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
// 不关掉真实微信登录，demo code 会真的去打 code2session → 40100（脚本待修项）
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';

const config = require(path.join(__dirname, '..', 'src', 'config.js'));
const rules = require(path.join(__dirname, '..', 'src', 'rules.js'));
const distribute = require(path.join(__dirname, '..', 'src', 'distribute.js'));
const settlementConfig = require(path.join(__dirname, '..', 'src', 'settlementConfig.js'));
const BIZ = config.BIZ;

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

async function readDb() {
  // MySQL 下没有 db.json：必须走驱动读快照（D5）
  if (USE_MYSQL) return (await require(path.join(__dirname, '..', 'src', 'store')).readScope()).data;
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'db.json'), 'utf8'));
}

async function main() {
  let failed = null;
  let server = null;
  try {
    console.log('单品比例覆盖 / 售罄停分发 / 硬编码清理自测（T7）');
    console.log('========================================================');

    await harness.prepare();
    server = require(path.join(__dirname, '..', 'src', 'app.js'));
    await waitHealthy(15000);
    console.log('  · 服务已在 :' + PORT + ' 启动');

    const superToken = (await loginAdmin('superadmin')).token;
    const mp = await call('POST', '/api/mp/auth/login', { code: 't7-goods-user' });
    const mpToken = mp.token;

    const dump = await readDb();
    const shopById = {};
    dump.shops.forEach(function (s) { shopById[s.shopId] = s; });

    // 选一个「有 2 个以上 SKU + 支持自提 + 库存充足」的商品：单品覆盖需要同商品多 SKU 对比
    const goods = dump.goods.filter(function (g) {
      const shop = shopById[g.shopId];
      return g.status === 1 && g.skus.length >= 2 && shop && Number(shop.deliveryEnabled) === 1 &&
        g.skus.every(function (s) { return Number(s.stock) > 3; });
    })[0];
    assert.ok(goods, '种子数据里应存在多 SKU 且支持快递的商品');
    const skuA = goods.skus[0];
    const skuB = goods.skus[1];
    const categoryKey = String(goods.categoryKey || '');

    console.log('========================================================');
    console.log('① L3 单品覆盖入口（运营端只读回显 + 覆盖项，不出现层级选项）');

    // 全局层
    await call('POST', '/api/admin/settlement-config/save', {
      level: 1, scopeId: '0',
      supplierRateBp: 7000, platformRateBp: 1000, promoterRateBp: 2000,
      commissionPoolRateBp: 2000, selfShareRateBp: 8000, referrerRateBp: 2000,
      techFeeMode: 'inside', settleDays: 7, loveRate: 10, exchangeEnabled: 0,
    }, superToken);
    // 品类层（只改比例与佣金池，T+N / 汇率留空 → 验证字段级回退）
    // 佣金池 30% 必须装得进推广员科目（40069），所以这里把推广员科目配到 30%、平台降到 5%
    await call('POST', '/api/admin/settlement-config/save', {
      level: 2, scopeId: categoryKey,
      supplierRateBp: 6500, platformRateBp: 500, promoterRateBp: 3000,
      commissionPoolRateBp: 3000, techFeeMode: 'inside',
    }, superToken);
    // 单品层：只覆盖 skuA
    await call('POST', '/api/admin/settlement-config/save', {
      level: 3, scopeId: String(skuA.skuId),
      supplierRateBp: 6000, platformRateBp: 1500, promoterRateBp: 2500,
      commissionPoolRateBp: 2500, techFeeMode: 'inside',
    }, superToken);
    ok('三层配置写入成功（L1 全局 / L2 品类 ' + categoryKey + ' / L3 单品 SKU ' + skuA.skuId + '）');

    const gd = await call('GET', '/api/admin/settlement-config/goods', undefined, superToken, { goodsId: goods.goodsId });
    const rowA = gd.skus.filter(function (s) { return String(s.skuId) === String(skuA.skuId); })[0];
    const rowB = gd.skus.filter(function (s) { return String(s.skuId) === String(skuB.skuId); })[0];

    assert.strictEqual(rowA.override.config.supplierRateBp, 6000, 'skuA 应回显自己的单品覆盖');
    assert.strictEqual(rowA.effective.sourceLevel, 3, 'skuA 生效层应为 L3');
    assert.strictEqual(rowA.effective.config.commissionPoolRateBp, 2500);
    assert.strictEqual(rowA.effective.config.settleDays, 7, 'L3 未填 T+N 应回退到 L1 的值');
    ok('已覆盖 SKU：生效层 L3，三科目取 6000/1500/2500，未填字段回退上层（T+N=7）');

    assert.strictEqual(rowB.override, null, '未设置过的 SKU 不预置默认值（override 为 null）');
    assert.strictEqual(rowB.effective.sourceLevel, 2, '未覆盖 SKU 应命中 L2 品类层');
    assert.strictEqual(rowB.effective.config.supplierRateBp, 6500);
    assert.strictEqual(rowB.effective.config.loveRate, 10, 'L2 未填汇率应回退 L1');
    ok('未覆盖 SKU：override=null，生效层回落到 L2（6500 / 汇率回退 L1=10）');

    assert.ok(gd.global && gd.global.config.platformRateBp === 1000, '应回显全局层');
    assert.ok(gd.category && gd.category.config.commissionPoolRateBp === 3000, '应回显品类层');
    ok('接口同时回显全局/品类两层，运营端无需自己拼配置链');

    console.log('========================================================');
    console.log('② 下单快照真按 L3 命中（不是只在下发接口里生效）');

    const created = await call('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: goods.shopId,
      items: [
        { goodsId: goods.goodsId, skuId: skuA.skuId, qty: 1 },
        { goodsId: goods.goodsId, skuId: skuB.skuId, qty: 1 },
      ],
    }, mpToken);
    const snapA = (await readDb()).settlementSnapshots.filter(function (s) {
      return s.orderNo === created.orderNo;
    })[0];
    assert.ok(snapA, '下单应生成结算快照');

    const lineA = snapA.lines.filter(function (l) { return String(l.skuId) === String(skuA.skuId); })[0];
    const lineB = snapA.lines.filter(function (l) { return String(l.skuId) === String(skuB.skuId); })[0];
    assert.strictEqual(lineA.sourceLevel, 3, 'skuA 行应命中 L3');
    assert.strictEqual(lineB.sourceLevel, 2, 'skuB 行应命中 L2');

    const levels = snapA.chain.map(function (c) { return c.level; }).sort();
    assert.deepStrictEqual(levels, [1, 2, 3], '整单命中链应完整序列化 1/2/3 层，实际 ' + JSON.stringify(levels));

    const amountA = lineA.amountFen;
    assert.strictEqual(lineA.supplierFen, Math.round(amountA * 6000 / 10000), 'skuA 供货方科目按 60% 拆');
    assert.strictEqual(lineA.platformFen, Math.round(amountA * 1500 / 10000), 'skuA 平台科目按 15% 拆');
    assert.strictEqual(lineA.poolFen, Math.round(amountA * 2500 / 10000), 'skuA 佣金池按 25% 拆');
    const sumA = lineA.supplierFen + lineA.platformFen + lineA.promoterFen;
    assert.strictEqual(sumA, amountA, '单品层三科目合计必须等于行实付');
    ok('skuA 行：' + amountA + ' 分 → 供货 ' + lineA.supplierFen + ' / 平台 ' + lineA.platformFen +
      ' / 推广 ' + lineA.promoterFen + '（合计恒等）');

    const amountB = lineB.amountFen;
    assert.strictEqual(lineB.supplierFen, Math.round(amountB * 6500 / 10000), 'skuB 行仍按 L2 的 65% 拆');
    assert.strictEqual(lineB.poolFen, Math.round(amountB * 3000 / 10000), 'skuB 佣金池按 L2 的 30% 拆');
    ok('同一订单两个 SKU 各按自己命中的层拆分（单品覆盖不外溢到兄弟 SKU）');

    console.log('========================================================');
    console.log('③ 农户到手额与供货方科目同源（INCOME_RATE 已删）');

    const order = (await readDb()).orders.filter(function (o) { return o.orderNo === created.orderNo; })[0];
    const itA = order.items.filter(function (i) { return String(i.skuId) === String(skuA.skuId); })[0];
    assert.strictEqual(itA.farmerIncome, Math.round(itA.price * itA.qty * 6000 / 10000),
      '农户到手应按该行命中的供货方科目 60% 计算');
    assert.strictEqual(itA.farmerIncome, lineA.supplierFen, '农户到手应与快照供货方科目完全一致');
    ok('订单项农户到手 ¥' + (itA.farmerIncome / 100).toFixed(2) + ' = 快照供货方科目（同一比例来源）');

    console.log('========================================================');
    console.log('④ 售罄停分发（US29：卖空后不再产生推广承诺）');

    const detail1 = await call('GET', '/api/mp/goods/detail', undefined, undefined, { goodsId: goods.goodsId });
    assert.strictEqual(detail1.soldOut, false, '有库存时不应判售罄');
    assert.strictEqual(detail1.promotion.enabled, true, '有库存时应允许推广');
    assert.strictEqual(detail1.promotion.promoterRateText, '20%', '推广比例取 L1 配置 20%');
    ok('有库存：promotion.enabled=true，推广比例 20%（配置层下发）');

    // 把该商品全部 SKU 清零 → 售罄
    const store = require(path.join(__dirname, '..', 'src', 'store'));
    await store.runInScope(async function (d) {
      d.skus.forEach(function (s) {
        if (String(s.goodsId) === String(goods.goodsId)) s.stock = 0;
      });
    });

    const detail2 = await call('GET', '/api/mp/goods/detail', undefined, undefined, { goodsId: goods.goodsId });
    assert.strictEqual(detail2.soldOut, true, '全部 SKU 清零应判售罄');
    assert.strictEqual(detail2.promotion.enabled, false, '售罄应停止推广分发');
    assert.ok(/售罄/.test(detail2.promotion.reason), '应给出售罄原因，实际：' + detail2.promotion.reason);
    assert.strictEqual(detail2.promotion.promoterRateText, '', '售罄不再下发推广比例（不给不存在的承诺）');
    ok('售罄：promotion.enabled=false，原因「' + detail2.promotion.reason + '」，比例置空');

    const list = await call('GET', '/api/mp/goods/list', undefined, undefined, { pageNum: 1, pageSize: 50 });
    const listRow = (list.list || []).filter(function (g) {
      return String(g.goodsId) === String(goods.goodsId);
    })[0];
    assert.ok(listRow && listRow.soldOut === true, '商品列表应带 soldOut=true（前端据此隐藏分享入口）');
    ok('商品列表 soldOut 标记生效（前端据此隐藏「分享得爱心值」）');

    const blocked = await api('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: goods.shopId,
      items: [{ goodsId: goods.goodsId, skuId: skuA.skuId, qty: 1 }],
    }, mpToken);
    assert.strictEqual(blocked.code, 40005, '售罄商品应被下单拦截');
    assert.ok(/售罄/.test(blocked.message), '拦截文案应明示售罄，实际：' + blocked.message);
    ok('售罄商品下单被拦截：' + blocked.message);

    // 恢复一个 SKU 的库存 → 不再是「全 SKU 售罄」
    await store.runInScope(async function (d) {
      d.skus.forEach(function (s) {
        if (String(s.skuId) === String(skuA.skuId)) s.stock = 20;
      });
    });
    const detail3 = await call('GET', '/api/mp/goods/detail', undefined, undefined, { goodsId: goods.goodsId });
    assert.strictEqual(detail3.soldOut, false, '只要还有 SKU 有货就不算售罄');
    assert.strictEqual(detail3.promotion.enabled, true, '补货后推广自动恢复');
    ok('补货后自动恢复推广（isSoldOut 判定为「全部 SKU 无货」）');

    console.log('========================================================');
    console.log('⑤ 三处硬编码清零');

    assert.strictEqual(rules.CONST.INCOME_RATE, undefined, '农户到手率硬编码应已删除');
    assert.strictEqual(BIZ.dist.commissionRate, undefined, '分销佣金率硬编码应已删除');
    assert.strictEqual(BIZ.platform.rate, undefined, '平台默认费率硬编码应已删除');
    ok('三处硬编码常量已从 rules / config 删除（INCOME_RATE / dist.commissionRate / platform.rate）');

    assert.strictEqual(distribute.createLegacyCommission, undefined, '旧 5% 计佣函数应已删除');
    assert.strictEqual(distribute.calcBaseFen, undefined, '计佣基数死代码应已删除');
    assert.strictEqual(typeof distribute.createPoolSplit, 'function', '唯一计佣口径仍在');
    ok('旧口径函数与死代码已删除，计佣只剩「按快照佣金池拆分」一条路');

    const srcDir = path.join(__dirname, '..', 'src');
    const offenders = [];
    (function walk(dir) {
      fs.readdirSync(dir).forEach(function (name) {
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        if (st.isDirectory()) return walk(full);
        if (!/\.js$/.test(name)) return;
        const text = fs.readFileSync(full, 'utf8');
        if (text.indexOf('INCOME_RATE') !== -1) offenders.push(path.relative(srcDir, full));
      });
    })(srcDir);
    assert.deepStrictEqual(offenders, [], '源码中不应再出现 INCOME_RATE，实际：' + offenders.join(','));
    ok('源码扫描：src 下已无 INCOME_RATE 残留引用');

    // 未配置时对外一律「未配置」，不兜默认比例
    assert.strictEqual(distribute.promoterRateText({ settlementConfigs: [] }), '未配置');
    assert.strictEqual(distribute.promoterRateBpOf({ settlementConfigs: [] }), null);
    assert.strictEqual(settlementConfig.effective({ settlementConfigs: [] }, {}).config.promoterRateBp, null);
    ok('未配置场景：比例返回 null / 文案「未配置」（不偷偷兜一个默认值）');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
  } finally {
    if (server) server.close();
    await harness.close();
    setTimeout(function () {
      try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (err) {}
      process.exit(failed ? 1 : 0);
    }, 300);
  }
}

main();

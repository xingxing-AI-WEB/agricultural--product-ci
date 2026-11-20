/**
 * 下单提交失败补偿 + 订单号精度回归（审计 002）
 *
 * 用法：
 *   node tools/smoke_order_commit_compensation.js                     # JSON 驱动
 *   SMOKE_DRIVER=mysql DB_NAME=xxx_smoke node tools/smoke_order_commit_compensation.js
 *
 * 修的是什么：
 *   下单时 claimStock 是独立提交，而订单本身在请求结束时才 commit。MySQL 下幂等键
 *   是纯 INSERT，撞键会让订单事务回滚、库存却不回滚 —— 弱网重试/双击就会白扣库存。
 *   修法是 app.js 在 commit 失败时调用 ctx.__onCommitError 归还库存。
 *
 * 注意：JSON 驱动有全局请求串行锁，同 key 的第二笔会直接命中幂等早退，本来就不会
 * 多扣库存。所以本脚本在 JSON 下只证明「正常路径没被改坏」，真正的补偿验证必须跑
 * MySQL（SMOKE_DRIVER=mysql）。不要因为 JSON 全绿就认为补偿逻辑已被验证。
 */

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8796;
const BASE = 'http://127.0.0.1:' + PORT;
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');

if (USE_MYSQL && !process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_youxuan_smoke';

process.env.PORT = String(PORT);
if (!USE_MYSQL) {
  process.env.XZ_DATA_DIR = path.join(os.tmpdir(), 'xz-commit-comp-' + Date.now());
  process.env.DB_DRIVER = 'json';
} else {
  process.env.DB_DRIVER = 'mysql';
}
process.env.XZ_PAY_MODE = 'mock';
process.env.XZ_JWT_SECRET = 'commit-comp-secret-0123456789abcdef';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
/* 拉长待付款超时，避免 sweep 在窗口内释放库存干扰断言 */
process.env.XZ_ORDER_TIMEOUT_MS = String(10 * 60 * 1000);
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';

let passed = 0;
function ok(name, cond, detail) {
  if (cond) {
    passed += 1;
    console.log('  [PASS] ' + name);
  } else {
    console.log('  [FAIL] ' + name + (detail ? ' → ' + detail : ''));
    process.exitCode = 1;
  }
}

async function api(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, {
    method: method,
    headers: headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.json();
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health').then(function (r) { return r.json(); }).then(function (j) {
        if (j.code === 0) return resolve(j.data);
        throw new Error('health 返回异常');
      }).catch(function (e) {
        if (Date.now() > deadline) return reject(new Error('服务启动超时：' + e.message));
        setTimeout(poll, 200);
      });
    })();
  });
}

/* MySQL 连不上时明确 SKIP，绝不伪装成 PASS */
async function mysqlReachable() {
  const mysql = require('mysql2/promise');
  try {
    const conn = await mysql.createConnection({
      host: process.env.DB_HOST || '127.0.0.1',
      port: Number(process.env.DB_PORT || 3306),
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || '',
      connectTimeout: 3000,
    });
    await conn.end();
    return true;
  } catch (e) {
    return false;
  }
}

(async function run() {
  if (USE_MYSQL && !(await mysqlReachable())) {
    console.log('SKIP: mysql not available —— 并发补偿未验证，需要可连的 MySQL 才能跑本用例');
    process.exit(0);
  }

  require(path.join(__dirname, '..', 'src', 'app.js'));
  await waitHealthy(15000);

  if (USE_MYSQL) {
    const store = require(path.join(__dirname, '..', 'src', 'store'));
    await store.init();
    await store.reset();
  }

  const login = await api('POST', '/api/mp/auth/login', { code: 'commit_comp_code' });
  assert.strictEqual(login.code, 0, '登录应成功');
  const token = login.data.token;

  const detail = (await api('GET', '/api/mp/goods/detail?goodsId=20')).data;
  assert.ok(detail && detail.skus && detail.skus.length, '商品详情应含 SKU');
  const sku = detail.skus.filter(function (s) { return Number(s.stock) >= 20; })[0] || detail.skus[0];
  const goodsId = Number(detail.goodsId);
  const skuId = sku.skuId;
  const shopId = Number(detail.shopId);

  const stockOf = async function () {
    const d = (await api('GET', '/api/mp/goods/detail?goodsId=' + goodsId)).data;
    const s = d.skus.filter(function (x) { return String(x.skuId) === String(skuId); })[0];
    return Number(s.stock);
  };
  const orderTotal = async function () {
    const r = await api('GET', '/api/mp/order/list?pageNum=1&pageSize=1', undefined, token);
    return Number((r.data && r.data.total) || 0);
  };
  const place = function (key, qty) {
    const body = {
      items: [{ goodsId: goodsId, skuId: skuId, qty: qty || 1 }],
      fulfillType: 2,
      shopId: shopId,
    };
    if (key) body.idempotentKey = key;
    return api('POST', '/api/mp/order/create', body, token);
  };

  console.log('驱动：' + (USE_MYSQL ? 'mysql' : 'json') +
    '；商品 ' + goodsId + ' / SKU ' + skuId + ' / 初始库存 ' + (await stockOf()));

  /* ---- 场景 1：并发 2 笔同一幂等键 ---- */
  const s0 = await stockOf();
  const o0 = await orderTotal();
  const keyA = 'cmp-a-' + Date.now();
  const r1 = await Promise.all([place(keyA), place(keyA)]);
  const s1 = await stockOf();
  const o1 = await orderTotal();
  ok('并发 2 笔同幂等键 → 库存只减 1', s0 - s1 === 1, s0 + '→' + s1);
  ok('并发 2 笔同幂等键 → 订单只增 1', o1 - o0 === 1, o0 + '→' + o1);
  ok('并发 2 笔同幂等键 → 至少一笔成功',
    r1.filter(function (r) { return r.code === 0; }).length >= 1,
    JSON.stringify(r1.map(function (r) { return r.code; })));

  /* ---- 场景 2：并发 5 笔同一幂等键 ---- */
  const keyB = 'cmp-b-' + Date.now();
  const r2 = await Promise.all([place(keyB), place(keyB), place(keyB), place(keyB), place(keyB)]);
  const s2 = await stockOf();
  const o2 = await orderTotal();
  ok('并发 5 笔同幂等键 → 库存只减 1', s1 - s2 === 1, s1 + '→' + s2);
  ok('并发 5 笔同幂等键 → 订单只增 1', o2 - o1 === 1, o1 + '→' + o2);
  ok('并发 5 笔同幂等键 → 至少一笔成功',
    r2.filter(function (r) { return r.code === 0; }).length >= 1,
    JSON.stringify(r2.map(function (r) { return r.code; })));

  /* ---- 场景 3：不同幂等键 2 笔（确认正常路径没改坏）---- */
  const r3 = await Promise.all([place(undefined), place(undefined)]);
  const s3 = await stockOf();
  const o3 = await orderTotal();
  ok('不同幂等键 2 笔 → 库存减 2', s2 - s3 === 2, s2 + '→' + s3);
  ok('不同幂等键 2 笔 → 订单增 2', o3 - o2 === 2, o2 + '→' + o3);
  ok('不同幂等键 2 笔 → 两笔都成功',
    r3.filter(function (r) { return r.code === 0; }).length === 2,
    JSON.stringify(r3.map(function (r) { return r.code; })));

  /* ---- 场景 4：库存不足 → 40005 且库存不变 ---- */
  const s4before = await stockOf();
  const short = await place(undefined, s4before + 100);
  const s4after = await stockOf();
  ok('库存不足下单返回 40005', short.code === 40005, 'code=' + short.code);
  ok('库存不足不残留扣减', s4before === s4after, s4before + '→' + s4after);

  console.log('');
  if (!USE_MYSQL) {
    console.log('NOTE: JSON 驱动有全局请求串行锁，本用例在 JSON 下只证明正常路径未改坏；');
    console.log('      提交失败补偿必须在 MySQL 下验证：SMOKE_DRIVER=mysql DB_NAME=xxx_smoke');
  }
  console.log((process.exitCode ? 'FAILED' : 'OK') + '：' + passed + ' 项断言通过');
  process.exit(process.exitCode || 0);
})().catch(function (e) {
  console.error('[FAIL] ' + (e && e.message ? e.message : e));
  if (e && e.stack) console.error(e.stack.split('\n').slice(0, 4).join('\n'));
  process.exit(1);
});

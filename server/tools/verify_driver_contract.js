/**
 * P2-04 JSON/MySQL 行为契约测试（同一套 API 操作，两种驱动都跑）。
 * 用法：node tools/verify_driver_contract.js（默认 JSON）；SMOKE_DRIVER=mysql 配合 DB_NAME 跑 MySQL。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');
process.env.PORT = '8802';
process.env.NODE_ENV = 'test';
process.env.XZ_JWT_SECRET = 'contract-secret-0123456789abcdef0123';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_ALLOW_OPENID_CLAIM = 'true';
process.env.XZ_PAY_MODE = 'mock';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_SWEEP_DISABLED = 'true';
process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD = 'true';
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
  process.env.DB_NAME = process.env.DB_NAME || 'xiangzhu_contract_smoke';
} else {
  process.env.DB_DRIVER = 'json';
  process.env.XZ_DATA_DIR = path.join(os.tmpdir(), 'xz-contract-' + Date.now());
}
require(path.join(process.cwd(), 'src', 'app.js'));

function req(method, url, body, token) {
  return new Promise(function (resolve, reject) {
    const data = body === undefined ? null : JSON.stringify(body);
    const h = { 'Content-Type': 'application/json' };
    if (token) h.Authorization = 'Bearer ' + token;
    if (data) h['Content-Length'] = Buffer.byteLength(data);
    const r = http.request({ host: '127.0.0.1', port: 8802, path: url, method: method, headers: h, agent: false }, function (res) {
      let raw = '';
      res.on('data', function (c) { raw += c; });
      res.on('end', function () {
        let json = null;
        try { json = JSON.parse(raw); } catch (e) {}
        resolve({ status: res.statusCode, code: json && json.code, message: json && json.message, data: json && json.data });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
async function waitHealth() {
  for (let i = 0; i < 50; i += 1) {
    try { const r = await req('GET', '/api/health'); if (r.status === 200) return; } catch (e) {}
    await new Promise(function (r) { setTimeout(r, 200); });
  }
  throw new Error('服务启动超时');
}
async function call(method, url, body, token) {
  const r = await req(method, url, body, token);
  assert.strictEqual(r.code, 0, (method + ' ' + url) + ' 应成功，实际：' + r.message);
  return r.data;
}

(async function main() {
  await waitHealth();
  const login = await call('POST', '/api/mp/auth/login', { code: 'contract_code' });
  const token = login.token;

  // 空值 / 校验
  const badAddr = await req('POST', '/api/mp/address/save', { name: '缺地址', phone: '13800138000' }, token);
  assert.strictEqual(badAddr.code, 40008, '缺少 detail 应返回 40008');
  const addr = await call('POST', '/api/mp/address/save', {
    name: '契约收货人', phone: '13800138000', region: '湖南省长沙市岳麓区', detail: '契约路 1 号',
  }, token);
  assert.ok(addr.addressId, '地址应返回 addressId');

  // 空结果 / 排序
  const empty = await call('GET', '/api/mp/goods/list?keyword=__contract_no_such__&pageNum=1&pageSize=20', undefined, token);
  assert.strictEqual(empty.list.length, 0, '不存在关键词应返回空列表');
  const sorted = await call('GET', '/api/mp/goods/list?sort=price_asc&pageNum=1&pageSize=20', undefined, token);
  const prices = sorted.list.map(function (g) { return g.price; });
  assert.deepStrictEqual(prices, prices.slice().sort(function (a, b) { return a - b; }), 'price_asc 应稳定升序');

  // 幂等 / 冲突边界
  const detail = await call('GET', '/api/mp/goods/detail?goodsId=1', undefined, token);
  const sku = detail.skus[0];
  const key = 'contract-' + Date.now();
  const payload = {
    items: [{ goodsId: 1, skuId: sku.skuId, qty: 1 }], fulfillType: 2, shopId: 1,
    idempotentKey: key, addressId: addr.addressId, remark: '契约原备注',
  };
  const order = await call('POST', '/api/mp/order/create', payload, token);
  const dup = await call('POST', '/api/mp/order/create', payload, token);
  assert.strictEqual(dup.orderNo, order.orderNo, '同 idempotentKey 必须返回同一订单');
  assert.strictEqual(dup.idempotent, true, '同 idempotentKey 重放必须标记 idempotent');

  // 冲突场景：同 idempotentKey + 不同 payload（数量/备注都变）
  // 显式预期：幂等键优先于 payload 差异，返回原订单且不新建订单（防止重复扣库存）。
  const beforeCount = await call('GET', '/api/mp/order/count', undefined, token);
  const conflict = await call('POST', '/api/mp/order/create', Object.assign({}, payload, {
    items: [{ goodsId: 1, skuId: sku.skuId, qty: 3 }],
    remark: '契约冲突用例：同键不同参数',
  }), token);
  assert.strictEqual(conflict.orderNo, order.orderNo, '同 idempotentKey 不同 payload 必须仍返回原订单');
  assert.strictEqual(conflict.idempotent, true, '同幂等键冲突必须标记 idempotent');
  const afterCount = await call('GET', '/api/mp/order/count', undefined, token);
  assert.strictEqual(afterCount.pay, beforeCount.pay, '同幂等键冲突不得新增待付款订单');
  const conflictDetail = await call('GET', '/api/mp/order/detail?orderNo=' + order.orderNo, undefined, token);
  assert.strictEqual(conflictDetail.remark, '契约原备注', '原订单内容不得被冲突请求覆盖');

  await call('POST', '/api/mp/order/pay', { orderNo: order.orderNo }, token);
  const dupPay = await call('POST', '/api/mp/order/pay', { orderNo: order.orderNo }, token);
  assert.strictEqual(dupPay.idempotent, true, '重复支付必须标记 idempotent');
  const rows = await call('GET', '/api/mp/order/list?pageNum=1&pageSize=20', undefined, token);
  assert.ok(rows.list.some(function (o) { return o.orderNo === order.orderNo; }), '订单应可在列表中读到');

  // 驱动特有断言：同一订单必须真实落库/落盘；MySQL 还要验证唯一约束语义
  if (USE_MYSQL) {
    const mysql = require('mysql2/promise');
    const config = require(path.join(process.cwd(), 'src', 'config')).mysql;
    const conn = await mysql.createConnection(config);
    try {
      const [r] = await conn.query('SELECT order_no, pay_amount FROM orders WHERE order_no = ?', [order.orderNo]);
      assert.strictEqual(r.length, 1, 'MySQL 中应有订单行');
      const [idem] = await conn.query('SELECT idempotent_key, order_no FROM `idempotents` WHERE order_no = ?', [order.orderNo]);
      assert.strictEqual(idem.length, 1, 'MySQL 幂等表应恰好一行');
      assert.ok(String(idem[0].idempotent_key).indexOf(key) > -1, 'MySQL 幂等键应包含请求幂等键');
      const [cols] = await conn.query(
        "SELECT COUNT(*) AS n FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'idempotents' AND column_name = 'idempotent_key' AND non_unique = 0"
      );
      assert.ok(Number(cols[0].n) >= 1, 'MySQL 幂等键必须有唯一索引（并发下不产生第二张单）');
    } finally {
      await conn.end();
    }
  } else {
    const text = fs.readFileSync(path.join(process.env.XZ_DATA_DIR, 'db.json'), 'utf8');
    assert.ok(text.indexOf(order.orderNo) > -1, 'JSON 落盘应包含订单号');
  }
  console.log('PASS driver contract：' + (USE_MYSQL ? 'mysql' : 'json') +
    '（空值/空结果/排序/幂等/同键冲突/重复支付/持久化' + (USE_MYSQL ? '/唯一索引' : '') + '）');
  process.exit(0);
})().catch(function (e) {
  console.error('FAIL ' + e.message);
  process.exit(1);
});

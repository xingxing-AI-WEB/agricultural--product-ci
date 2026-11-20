process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * P0-3 数据量压测 · 暴露「请求级快照」架构天花板
 *
 * 做法（不碰生产库）：
 *   ① 从主库 xiangzhu_youxuan 用 CREATE TABLE LIKE + INSERT SELECT 克隆一份到
 *      独立库 xiangzhu_youxuan_loadtest（结构 + 基础种子数据齐全）
 *   ② 清空交易流水表，批量造 1000 商品 / SKU 与 1000→5000→10000 订单 + 明细
 *   ③ 另起一个服务实例连压测库（端口 8091），用真实 HTTP 接口测响应时间，
 *      并从 /api/health 读服务端 RSS / 数据量守卫
 *   ④ 跑完默认 DROP 压测库并停止实例（--keep 保留现场）
 *
 * 用法：
 *   node tools/load_probe.js                    # 默认 1000 商品 / 10000 订单
 *   PROBE_ORDERS=20000 node tools/load_probe.js
 *   node tools/load_probe.js --keep             # 保留压测库供人工排查
 *
 * 前置：MySQL 可连、mysql2 已安装、8080 主服务可在跑也可不在跑（用 8091 独立端口）
 */
const mysql = require('mysql2/promise');
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const config = require('../src/config');

const SRC = config.mysql.database;
const DST = process.env.PROBE_DB || 'xiangzhu_youxuan_loadtest';
const PORT = Number(process.env.PROBE_PORT || 8091);
const TARGET_GOODS = Number(process.env.PROBE_GOODS || 1000);
const TARGET_ORDERS = Number(process.env.PROBE_ORDERS || 10000);
const KEEP = process.argv.indexOf('--keep') > -1;
const SERVER_ROOT = path.join(__dirname, '..');

let rootConn = null;
let child = null;
let childLog = '';

function q(name) { return '`' + name.replace(/`/g, '') + '`'; }

async function batchInsert(conn, prefix, rows) {
  const BATCH = 500;
  for (let i = 0; i < rows.length; i += BATCH) {
    await conn.query(prefix + ' VALUES ?', [rows.slice(i, i + BATCH)]);
  }
}

/** 克隆主库结构 + 基础数据到独立库（不用 mysqldump，纯 Node，跨平台） */
async function cloneDatabase() {
  const [tables] = await rootConn.query(
    "SELECT table_name AS t FROM information_schema.tables " +
    "WHERE table_schema = ? AND table_type = 'BASE TABLE' ORDER BY table_name", [SRC]);
  const names = tables.map(function (r) { return r.t; });

  // 两轮：第一轮可能因外键引用的表还没建好而失败，第二轮补齐
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < names.length; i++) {
      try {
        await rootConn.query('CREATE TABLE IF NOT EXISTS `' + DST + '`.' + q(names[i]) +
          ' LIKE `' + SRC + '`.' + q(names[i]));
      } catch (e) {
        if (round === 1) throw new Error('建表失败 ' + names[i] + '：' + e.message);
      }
    }
  }
  await rootConn.query('SET FOREIGN_KEY_CHECKS=0');
  for (let i = 0; i < names.length; i++) {
    await rootConn.query('INSERT INTO `' + DST + '`.' + q(names[i]) +
      ' SELECT * FROM `' + SRC + '`.' + q(names[i]));
  }
  await rootConn.query('SET FOREIGN_KEY_CHECKS=1');
  return names.length;
}

async function clearTransactions() {
  const tables = ['order_items', 'orders', 'platform_ledger', 'order_status_log', 'stock_rollback_log'];
  await rootConn.query('SET FOREIGN_KEY_CHECKS=0');
  for (let i = 0; i < tables.length; i++) {
    try { await rootConn.query('DELETE FROM `' + DST + '`.' + q(tables[i])); } catch (e) {}
  }
  await rootConn.query('SET FOREIGN_KEY_CHECKS=1');
}

async function seedGoods(target) {
  const [r] = await rootConn.query('SELECT COUNT(*) AS n FROM `' + DST + '`.`goods`');
  const have = Number(r[0].n);
  const need = Math.max(0, target - have);
  const goods = [], skus = [];
  for (let i = 0; i < need; i++) {
    const gid = 10000 + i;
    goods.push([gid, '压测商品-' + (i + 1), 'grain', 1, 1990, 100, 1, 1]);
    skus.push([20000 + i, gid, '默认规格', 1990, 100, 0]);
  }
  await batchInsert(rootConn, 'INSERT INTO `' + DST + '`.`goods` ' +
    '(`goods_id`,`name`,`category_key`,`farmer_id`,`price`,`stock`,`status`,`shop_id`) ', goods);
  await batchInsert(rootConn, 'INSERT INTO `' + DST + '`.`skus` ' +
    '(`sku_id`,`goods_id`,`spec_name`,`price`,`stock`,`sold_count`) ', skus);
  return { total: have + need, added: need };
}

/** 追加订单（fromIdx 起，共 count 条），每单 1 条明细 */
async function addOrders(fromIdx, count) {
  const orders = [], items = [];
  const now = Date.now();
  for (let i = fromIdx; i < fromIdx + count; i++) {
    const no = 'LT' + String(i).padStart(12, '0');
    orders.push([no, 1, 3, now, 2348, 1, 2]);
    items.push([no, 1, 101, '压测商品', '默认规格', '', 2348, 1, 1, '压测农户', 2000, 1]);
  }
  await batchInsert(rootConn, 'INSERT INTO `' + DST + '`.`orders` ' +
    '(`order_no`,`user_id`,`status`,`create_time`,`pay_amount`,`shop_id`,`fulfill_type`) ', orders);
  await batchInsert(rootConn, 'INSERT INTO `' + DST + '`.`order_items` ' +
    '(`order_no`,`goods_id`,`sku_id`,`goods_name`,`spec`,`image`,`price`,`qty`,' +
    '`farmer_id`,`farmer_name`,`farmer_income`,`shop_id`) ', items);
}

function httpCall(method, pathname, token, body) {
  const payload = body ? JSON.stringify(body) : null;
  const h = { 'Content-Type': 'application/json' };
  if (payload) h['Content-Length'] = Buffer.byteLength(payload);
  if (token) h.Authorization = 'Bearer ' + token;
  /* 2026-11-20：明细字段搬到 /api/health/detail，需带健康令牌 */
  if (process.env.XZ_HEALTH_TOKEN) h['x-health-token'] = String(process.env.XZ_HEALTH_TOKEN);
  return new Promise(function (resolve) {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method: method,
      headers: h, family: 4, timeout: 60000 }, function (res) {
      let b = '';
      res.on('data', function (c) { b += c; });
      res.on('end', function () {
        let j = null;
        try { j = JSON.parse(b); } catch (e) {}
        resolve(j || { code: -2, message: b.slice(0, 200) });
      });
    });
    req.on('error', function (e) { resolve({ code: -1, message: e.message }); });
    req.on('timeout', function () { req.destroy(); resolve({ code: -3, message: 'timeout' }); });
    if (payload) req.write(payload);
    req.end();
  });
}

async function timed(pathname, token, times) {
  const ts = [];
  let lastCode = 0;
  for (let i = 0; i < times; i++) {
    const t0 = Date.now();
    const r = await httpCall('GET', pathname, token);
    ts.push(Date.now() - t0);
    lastCode = r.code;
  }
  ts.sort(function (a, b) { return a - b; });
  return { p50: ts[Math.floor(times / 2)], max: ts[times - 1], code: lastCode };
}

async function waitHealthy(tries) {
  for (let i = 0; i < tries; i++) {
    const r = await httpCall('GET', '/api/health/detail');
    if (r.code === 0 && r.data && r.data.status === 'ok') return r.data;
    await new Promise(function (res) { setTimeout(res, 500); });
  }
  throw new Error('压测实例未就绪。子进程输出：\n' + childLog.slice(-1500));
}

async function loginAdmin() {
  const r = await httpCall('POST', '/api/admin/auth/login', null,
    { account: 'superadmin', password: '123456' });
  if (r.code !== 0) throw new Error('超管登录失败 ' + JSON.stringify(r));
  if (r.data && r.data.mfaRequired) {
    const m = await httpCall('POST', '/api/admin/auth/mfa', null,
      { mfaToken: r.data.mfaToken, code: '123456' });
    return m.data && m.data.token;
  }
  return r.data.token;
}

function startInstance() {
  const env = Object.assign({}, process.env, {
    DB_NAME: DST,
    PORT: String(PORT),
    XZ_DEMO_AUTO_SHIP: 'false',
    XZ_DEMO_AUTO_CERT: 'false',
    XZ_AUTO_REPAIR_COMMUNITY: 'false',
  });
  child = spawn(process.execPath, [path.join(SERVER_ROOT, 'src', 'app.js')], {
    cwd: SERVER_ROOT, env: env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', function (c) { childLog += c.toString(); });
  child.stderr.on('data', function (c) { childLog += c.toString(); });
  child.on('error', function (e) { childLog += '[spawn error] ' + e.message; });
}

const results = [];
async function main() {
  console.log('P0-3 数据量压测 · ' + new Date().toLocaleString('zh-CN'));
  console.log('源库 ' + SRC + ' → 压测库 ' + DST + '（独立库，不碰生产数据）');
  console.log('目标：' + TARGET_GOODS + ' 商品 / ' + TARGET_ORDERS + ' 订单；实例端口 ' + PORT + '\n');

  rootConn = await mysql.createConnection({
    host: config.mysql.host, port: config.mysql.port,
    user: config.mysql.user, password: config.mysql.password,
    multipleStatements: false,
  });
  await rootConn.query('DROP DATABASE IF EXISTS `' + DST + '`');
  await rootConn.query('CREATE DATABASE `' + DST + '` DEFAULT CHARSET utf8mb4');
  const tableCount = await cloneDatabase();
  await clearTransactions();
  const g = await seedGoods(TARGET_GOODS);
  console.log('准备完成：克隆 ' + tableCount + ' 张表；商品 ' + g.total + ' 个（新增 ' + g.added + '）\n');

  startInstance();
  await waitHealthy(50);
  const adminToken = await loginAdmin();
  if (!adminToken) throw new Error('未拿到超管 token');
  console.log('压测实例已就绪（超管登录成功）\n');

  const stages = [1000, 5000, 10000].filter(function (n) { return n <= TARGET_ORDERS; });
  if (stages[stages.length - 1] !== TARGET_ORDERS) stages.push(TARGET_ORDERS);
  let cursor = 0;
  for (let s = 0; s < stages.length; s++) {
    const target = stages[s];
    await addOrders(cursor, target - cursor);
    cursor = target;
    const health = await httpCall('GET', '/api/health/detail?fresh=1');
    const h = (health && health.data) || {};
    const orderApi = await timed('/api/admin/order/list?pageNum=1&pageSize=20', adminToken, 5);
    const goodsApi = await timed('/api/admin/goods/list?pageNum=1&pageSize=20', adminToken, 5);
    const cap = h.capacity || {};
    const row = {
      orders: target,
      orderP50: orderApi.p50, orderMax: orderApi.max, orderCode: orderApi.code,
      goodsP50: goodsApi.p50, goodsMax: goodsApi.max, goodsCode: goodsApi.code,
      rssMB: h.memoryMB, heapMB: h.heapUsedMB,
      snapshotRows: cap.snapshotRowsPerRequest, capLevel: cap.level,
    };
    results.push(row);
    console.log('订单 ' + String(target).padStart(6) + ' 行 | 订单列表 P50 ' +
      String(row.orderP50).padStart(5) + 'ms / max ' + String(row.orderMax).padStart(5) + 'ms' +
      ' | 商品列表 P50 ' + String(row.goodsP50).padStart(4) + 'ms' +
      ' | RSS ' + String(row.rssMB).padStart(4) + 'MB' +
      ' | 快照载入 ' + String(row.snapshotRows).padStart(7) + ' 行 | 守卫 ' + row.capLevel);
  }

  console.log('\n================ 压测结论 ================');
  const first = results[0], last = results[results.length - 1];
  console.log('订单 ' + first.orders + ' → ' + last.orders + ' 行（×' +
    (last.orders / first.orders).toFixed(1) + '）');
  console.log('订单列表 P50 ' + first.orderP50 + 'ms → ' + last.orderP50 + 'ms（×' +
    (last.orderP50 / Math.max(1, first.orderP50)).toFixed(1) + '）');
  console.log('服务端 RSS ' + first.rssMB + 'MB → ' + last.rssMB + 'MB');
  console.log('每请求全表载入 ' + first.snapshotRows + ' → ' + last.snapshotRows + ' 行');
  console.log('数据量守卫等级：' + last.capLevel + '（warn/critical 表示已越过预警/严重红线）');
  console.log('\n说明：压测库只造了订单/明细/商品/SKU，未造资金台账、状态流水等');
  console.log('      其余增长表；真实生产下每请求载入行数会更多，此处为**下限**。');
}

main()
  .catch(function (e) {
    console.error('\n压测失败：' + e.message);
    if (childLog) console.error('--- 实例输出 ---\n' + childLog.slice(-2000));
    process.exitCode = 1;
  })
  .finally(async function () {
    if (child) { try { child.kill(); } catch (e) {} }
    if (rootConn) {
      try {
        if (KEEP) console.log('\n--keep：压测库 ' + DST + ' 已保留');
        else { await rootConn.query('DROP DATABASE IF EXISTS `' + DST + '`'); console.log('\n已清理压测库 ' + DST); }
      } catch (e) {}
      try { await rootConn.end(); } catch (e) {}
    }
  });

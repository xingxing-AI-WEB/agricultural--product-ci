// MySQL 存储链路自测（真连 MySQL，包含「重启后数据仍在」的持久化验证）
//
// 用法：
//   DB_DRIVER=mysql DB_USER=root DB_PASSWORD=xxx node tools/smoke_mysql.js
//   或先建好 server/.env（推荐），直接 node tools/smoke_mysql.js
//
// 连不上 MySQL 时以 SKIP 退出（不视为失败），便于在没有数据库的机器上跑其它套件。
// 注意：本套件会重置目标库的业务数据（建表后灌种子），请指向测试库。

const assert = require('assert');
const config = require('../src/config');

if (config.driver !== 'mysql') {
  console.log('[SKIP] 当前 DB_DRIVER=' + config.driver + '，本套件仅验证 MySQL 驱动');
  process.exit(0);
}

const PORT = 8790;
const BASE = 'http://127.0.0.1:' + PORT;

process.env.PORT = String(PORT);
process.env.XZ_JWT_SECRET = 'mysql-smoke-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

async function api(method, url, body, token, params) {
  const qs = params
    ? '?' + Object.keys(params).map(function (k) {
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
  return { code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token, params) {
  const r = await api(method, url, body, token, params);
  assert.strictEqual(r.code, 0, url + ' 应成功：' + r.message);
  return r.data;
}

function sleep(ms) {
  return new Promise(function (r) { setTimeout(r, ms); });
}

async function reachable() {
  const mysql = require('mysql2/promise');
  let conn;
  try {
    conn = await mysql.createConnection(Object.assign({}, config.mysql, { connectTimeout: 3000 }));
    await conn.query('SELECT 1');
    return true;
  } catch (e) {
    console.log('[SKIP] 连不上 MySQL（' + e.message + '）');
    return false;
  } finally {
    if (conn) await conn.end().catch(function () {});
  }
}

(async function run() {
  if (!(await reachable())) {
    console.log('提示：先在 server/.env 配置 DB_USER / DB_PASSWORD，并执行 node tools/setup_mysql.js');
    process.exit(0);
  }

  const store = require('../src/store');
  const mysqlStore = require('../src/drivers/mysqlStore');
  const app = require('../src/app');

  try {
    await sleep(800);
    console.log('MySQL 存储链路自测');
    console.log('  库：' + config.mysql.user + '@' + config.mysql.host + ':' + config.mysql.port + '/' + config.mysql.database);
    console.log('========================================================');
    console.log('① 初始化与读取');

    const health = await (await fetch(BASE + '/api/health')).json();
    assert.strictEqual(health.code, 0);
    ok('MySQL 驱动启动成功（表已就绪，接口可用）');

    const d0 = (await store.readScope()).data;
    assert.ok(d0.goods.length >= 16 && d0.skus.length >= 32, '商品与 SKU 应从 MySQL 读出');
    assert.ok(d0.roles.length >= 3 && d0.roles[0].permissions.length >= 1, '角色-权限关联表应正确回填');
    assert.ok(d0.adminUsers[0].roleCodes.length >= 1, '账号-角色关联表应正确回填');
    ok('读取结构完整：商品 ' + d0.goods.length + ' / SKU ' + d0.skus.length +
      ' / 角色权限 ' + d0.roles.map(function (r) { return r.permissions.length; }).join(',') +
      ' / 账号角色 ' + d0.adminUsers[0].roleCodes.join('+'));

    console.log('========================================================');
    console.log('② 小程序端链路（写回 MySQL）');

    const login = await call('POST', '/api/mp/auth/login', { code: 'mysql-smoke' });
    const mpToken = login.token;
    ok('微信登录（openid 写入 mp_users）');

    const goods = await call('GET', '/api/mp/goods/list', null, null, { categoryKey: 'veg', pageNum: 1, pageSize: 20 });
    assert.ok(goods.total > 0);
    ok('商品列表 ' + goods.total + ' 个（来自 MySQL）');

    const detail = await call('GET', '/api/mp/goods/detail', null, null, { goodsId: 1 });
    const sku = detail.skus[0];
    const stockBefore = sku.stock;
    // 幂等键带时间戳：避免上一次运行的订单被幂等命中（那样不会扣库存）
    const idempotentKey = 'mysql-smoke-' + Date.now();
    // 批次 4：履约只剩全国快递（自提已下线，传 1 会被 40008 拒）
    assert.strictEqual(detail.shopId, 1, '商品应挂 1 号门店（结算页据此给履约方式）');
    const order = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: 1, skuId: sku.skuId, qty: 2 }], fulfillType: 2, shopId: detail.shopId,
      idempotentKey: idempotentKey,
    }, mpToken);
    assert.ok(order.orderNo);
    ok('下单成功 ' + order.orderNo + '（orders + order_items 落库，幂等键入表）');

    const afterOrder = await call('GET', '/api/mp/goods/detail', null, null, { goodsId: 1 });
    assert.strictEqual(afterOrder.skus[0].stock, stockBefore - 2, '库存扣减应写回 MySQL');
    ok('库存扣减写回：' + stockBefore + ' → ' + afterOrder.skus[0].stock);

    await call('POST', '/api/mp/order/pay', { orderNo: order.orderNo }, mpToken);
    ok('支付成功（订单状态写回）');

    await call('POST', '/api/mp/farmer/cert/submit', {
      name: '李大哥家庭农场', contactName: '李建国', phone: '13877218899',
      region: ['湖南省', '湘西州', '十八洞村'], regionText: '湖南省 湘西州 十八洞村',
      disabilityType: '肢体残疾', manageType: '种植',
      materials: [
        { type: 'id_card', name: '身份证正面.jpg' },
        { type: 'disability_card', name: '残疾人证.jpg' },
        { type: 'food_license', name: '食品经营许可证.jpg' },
      ],
      agreed: true,
    }, mpToken);
    ok('农户认证提交（farmer_profiles 落库）');

    console.log('========================================================');
    console.log('③ 运营端审核（跨端 + 审计留痕落库）');

    const step1 = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
    const adminSession = await call('POST', '/api/admin/auth/mfa', { mfaToken: step1.mfaToken, code: '123456' });
    const adminToken = adminSession.token;
    ok('运营端两步登录（last_login_time 写回）');

    const pending = await call('GET', '/api/admin/farmer/list', null, adminToken, { certStatus: 0, pageNum: 1, pageSize: 20 });
    assert.ok(pending.total >= 1, '待审核农户应来自 MySQL');
    const audit = await call('POST', '/api/admin/farmer/audit', { farmerId: pending.list[0].id, result: 1 }, adminToken);
    assert.strictEqual(audit.certStatus, 1);
    ok('一级审核通过（cert_status / 材料删除写回）');

    const cert = await call('GET', '/api/mp/farmer/cert', null, mpToken);
    assert.strictEqual(cert.certStatus, 1);
    assert.strictEqual(cert.materialDeleted, true);
    ok('小程序端同步：已认证 + 证件材料已删除');

    console.log('========================================================');
    console.log('④ 无内存镜像验证（换一个作用域/另一实例读到的就是库里的数据）');

    // 直接开一个新的数据作用域（相当于另一个服务实例/新进程）：不依赖任何进程内缓存
    const sc = await store.readScope();
    const orderAfter = sc.data.orders.filter(function (o) { return o.orderNo === order.orderNo; })[0];
    assert.ok(orderAfter, '新作用域应能读到刚写入的订单');
    assert.strictEqual(orderAfter.status, 1, '订单状态来自数据库');
    assert.ok(orderAfter.items.length >= 1, '订单明细（order_items）来自数据库');
    assert.strictEqual(sc.data.farmerSelf.certStatus, 1, '农户认证状态来自数据库');
    assert.deepStrictEqual(sc.data.farmerSelf.materials.map(function (m) { return m.type; }),
      ['food_license'], '证件材料删除、食品资质保留状态持久化正确');
    ok('新作用域读取一致：订单 ' + orderAfter.orderNo + '（状态 ' + orderAfter.status + '）、认证状态、明细齐全');

    // 关闭连接池再重新初始化，模拟进程重启
    await mysqlStore.close();
    await store.init();
    const sc2 = await store.readScope();
    assert.ok(sc2.data.orders.some(function (o) { return o.orderNo === order.orderNo; }), '重启后订单仍在');
    ok('关闭连接池 → 重新初始化后数据仍在（无内存镜像，进程重启不丢数据）');

    // 审计日志走「驱动级 SQL 分页」，同样验证一次
    const opLogPage = await store.listOperationLogs({ pageNum: 1, pageSize: 20 });
    assert.ok(opLogPage.total >= 5, '操作日志应可从库里分页查询');
    ok('操作日志 SQL 分页：共 ' + opLogPage.total + ' 条');

    console.log('========================================================');
    console.log('⑤ 直连 SQL 校验（证明数据真在 MySQL 里）');

    const mysql = require('mysql2/promise');
    const conn = await mysql.createConnection(config.mysql);
    try {
      const [orders] = await conn.query('SELECT COUNT(*) AS n FROM `orders`');
      const [items] = await conn.query('SELECT COUNT(*) AS n FROM `order_items` WHERE `order_no` = ?', [order.orderNo]);
      const [perms] = await conn.query('SELECT COUNT(*) AS n FROM `role_permissions`');
      const [admins] = await conn.query('SELECT COUNT(*) AS n FROM `admin_roles`');
      const [materials] = await conn.query('SELECT COUNT(*) AS n FROM `material_logs`');
      const [profiles] = await conn.query('SELECT `cert_status` FROM `farmer_profiles` WHERE `user_id` = 1');

      assert.ok(Number(orders[0].n) >= 5, 'orders 表应有订单');
      assert.strictEqual(Number(items[0].n), orderAfter.items.length, 'order_items 行数应与订单明细一致');
      assert.ok(Number(perms[0].n) >= 16, 'role_permissions 应有权限行（内置 3 个角色共 17 行）');
      assert.ok(Number(admins[0].n) >= 3, 'admin_roles 应有账号-角色行');
      assert.ok(Number(materials[0].n) >= 2, 'material_logs 应有材料访问留痕');
      assert.strictEqual(Number(profiles[0].cert_status), 1, 'farmer_profiles.cert_status = 1');

      ok('SQL 校验：orders ' + orders[0].n + ' 行 / 本单明细 ' + items[0].n + ' 行 / 角色权限 ' + perms[0].n +
        ' 行 / 账号角色 ' + admins[0].n + ' 行 / 材料留痕 ' + materials[0].n + ' 行');

      const [tables] = await conn.query(
        'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ?', [config.mysql.database]
      );
      ok('库中共 ' + tables[0].n + ' 张表');

      // 分账新表：配置版本表、结算快照表、爱心值两表 + 兑换单表必须随 schema.sql 一起建出来
      const [newTables] = await conn.query(
        "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ? AND table_name IN ('settlement_configs','settlement_snapshots','love_accounts','love_transactions','love_exchanges')",
        [config.mysql.database]
      );
      assert.strictEqual(Number(newTables[0].n), 5,
        'settlement_configs / settlement_snapshots / love_accounts / love_transactions / love_exchanges 应已建表');
      ok('分账与爱心值 5 张新表已随 schema.sql 建出（老库升级请用 setup_mysql.js --schema-only）');

      /*
       * 高风险列就位检查
       *
       * 这几张表都栽过同一类跟头：业务侧写了字段、表里没这列，MySQL 静默丢弃，JSON 驱动
       * 因为整对象落盘所以毫无异常。所以这里不查「表存不存在」，而是逐列点名：
       * 新加映射列时，schema.sql 与 ensureColumns 的 COLUMN_MIGRATIONS 两处都得改，
       * 漏了任何一处，这条断言会红。
       */
      const CRITICAL_COLUMNS = [
        ['platform_ledger', ['reverse_of', 'pay_channel'], '冲正链（缺了重复冲正防护失效）'],
        ['agents', ['referral_code'], '代理邀请码（缺了查重形同虚设）'],
        ['commission_records', ['share_role', 'settle_no'], '份额归属 / 打款凭证号'],
        ['admin_users', ['mfa_secret', 'fail_count', 'locked_until', 'password_updated_at'],
          '两步验证与锁定策略'],
      ];
      let checkedCols = 0;
      for (let i = 0; i < CRITICAL_COLUMNS.length; i++) {
        const table = CRITICAL_COLUMNS[i][0];
        const need = CRITICAL_COLUMNS[i][1];
        const [rows] = await conn.query(
          'SELECT `column_name` AS c FROM information_schema.`columns` WHERE `table_schema` = ? AND `table_name` = ?',
          [config.mysql.database, table]
        );
        const have = rows.map(function (r) { return r.c; });
        const missing = need.filter(function (c) { return have.indexOf(c) === -1; });
        assert.strictEqual(missing.length, 0,
          table + ' 缺列 ' + missing.join('/') + ' —— ' + CRITICAL_COLUMNS[i][2] +
          '；补 schema.sql 并在 ensureColumns 的 COLUMN_MIGRATIONS 登记');
        checkedCols += need.length;
      }
      ok('高风险列全部就位：' + checkedCols + ' 列 / ' + CRITICAL_COLUMNS.length +
        ' 张表（映射与表结构漏一处就红）');

      // 批次 4 反向断言：核销三件套已删（表不该再存在），快递单号列应就位
      const [legacyTables] = await conn.query(
        'SELECT COUNT(*) AS n FROM information_schema.`tables` WHERE `table_schema` = ? AND `table_name` = ?',
        [config.mysql.database, 'pickup_records']
      );
      assert.strictEqual(Number(legacyTables[0].n), 0, 'pickup_records 应已随自提下线删除（批次 4）');
      const [expressCol] = await conn.query(
        'SELECT COUNT(*) AS n FROM information_schema.`columns` WHERE `table_schema` = ? AND `table_name` = ? AND `column_name` = ?',
        [config.mysql.database, 'orders', 'express']
      );
      assert.strictEqual(Number(expressCol[0].n), 1, 'orders.express 应存在（快递公司 + 运单号 + 轨迹 JSON）');
      ok('批次 4 落库口径：pickup_records 已删、orders.express 就位');

      // 删除类操作必须真的删库：路由层用的是 `d.addresses = d.addresses.filter(...)`
      // 这种「整份替换集合」写法，早期 MySQL 驱动会漏掉删除（删了地址刷新又回来）
      const tmpAddr = await call('POST', '/api/mp/address/save', {
        name: '待删地址', phone: '13800001234',
        region: '湖南省 长沙市 岳麓区', detail: '待删地址 1 号', isDefault: 0,
      }, mpToken);
      await call('POST', '/api/mp/address/delete', { addressId: tmpAddr.addressId }, mpToken);
      const [addrLeft] = await conn.query('SELECT COUNT(*) AS n FROM `addresses` WHERE `address_id` = ?', [tmpAddr.addressId]);
      assert.strictEqual(Number(addrLeft[0].n), 0, '删除地址必须真的删库（整份替换集合的删除不能漏写）');
      ok('删除地址落库：address_id ' + tmpAddr.addressId + ' 已从 addresses 表移除');

      console.log('========================================================');
      console.log('⑥ 并发安全（库存原子扣减，不超卖）');

      // 把某个 SKU 的库存压到 1，然后并发下两单，应该只有一单成功
      await conn.query('UPDATE `skus` SET `stock` = 1 WHERE `sku_id` = 201');
      await conn.query('UPDATE `goods` SET `stock` = 1 WHERE `goods_id` = 2');
      // 批次 4：快递单（运费计入实付但库存断言只看成功/失败，不受影响）
      const results = await Promise.all([
        api('POST', '/api/mp/order/create', {
          items: [{ goodsId: 2, skuId: 201, qty: 1 }], fulfillType: 2, shopId: 2,
        }, mpToken),
        api('POST', '/api/mp/order/create', {
          items: [{ goodsId: 2, skuId: 201, qty: 1 }], fulfillType: 2, shopId: 2,
        }, mpToken),
      ]);
      const successCount = results.filter(function (r) { return r.code === 0; }).length;
      assert.strictEqual(successCount, 1, '并发下单应只有一单成功（另一单库存不足）');
      const failed = results.filter(function (r) { return r.code !== 0; })[0];
      assert.ok(String(failed.message).indexOf('库存不足') > -1, '失败原因应为库存不足');
      const [skuLeft] = await conn.query('SELECT `stock` FROM `skus` WHERE `sku_id` = 201');
      assert.strictEqual(Number(skuLeft[0].stock), 0, '库存应恰好扣到 0，不出现负库存');
      ok('并发下单不超卖：2 个并发请求 → 成功 1 / 失败 1（' + failed.message + '），剩余库存 0');
    } finally {
      await conn.end();
    }

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
    await store.flush();
    await mysqlStore.close();
    if (app && app.close) app.close();
    process.exit(0);
  } catch (e) {
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
    try {
      await store.flush();
      await mysqlStore.close();
    } catch (e2) {}
    process.exit(1);
  }
})();

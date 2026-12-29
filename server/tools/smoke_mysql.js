process.env.XZ_MFA_DEMO_CODE = '123456';
process.env.XZ_PAY_MODE = 'mock';
// MySQL 存储链路自测（真连 MySQL，包含「重启后数据仍在」的持久化验证）
//
// 用法：
//   DB_DRIVER=mysql DB_USER=root DB_PASSWORD=xxx node tools/smoke_mysql.js
//   或先建好 server/.env（推荐），直接 node tools/smoke_mysql.js
//
// 连不上 MySQL 时以 SKIP 退出（不视为失败），便于在没有数据库的机器上跑其它套件。
// 注意：本套件会重置目标库的业务数据（建表后灌种子），请指向测试库。

const assert = require('assert');
// smoke 使用固定假 code；必须在加载 config/app 前隔离真实微信凭据。
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';
process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD = 'true';
const config = require('../src/config');

if (config.driver !== 'mysql') {
  console.log('[SKIP] 当前 DB_DRIVER=' + config.driver + '，本套件仅验证 MySQL 驱动');
  process.exit(0);
}
if (!/_smoke/i.test(config.mysql.database)) {
  console.error('[REFUSE] MySQL smoke 只允许在 *_smoke 测试库运行，当前：' + config.mysql.database);
  console.error('         请先设置 DB_NAME=xiangzhu_youxuan_smoke3 并建好表。');
  process.exit(1);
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
    console.log('提示：先在 server/.env 配置 DB_USER / DB_PASSWORD，并执行 node tools/setup_mysql.js --init');
    process.exit(0);
  }

  const store = require('../src/store');
  const mysqlStore = require('../src/drivers/mysqlStore');
  await store.init();
  await store.reset();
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

    const viewTs = Date.now();
    await store.query(
      'INSERT INTO `track_events` (`event`,`params`,`page`,`ts`,`user_id`) VALUES (?, ?, ?, ?, ?)',
      ['page_view', JSON.stringify({ pageName: 'farmer_story', farmerId: 1 }), 'farmer-story', viewTs, 0]
    );
    const merchantViews = await store.countMerchantViewsToday(1, [], viewTs - 1000, viewTs + 1000);
    assert.ok(merchantViews >= 1, '商家今日浏览应直接读取 MySQL 埋点');
    const userViews = await store.listUserTrackEvents(0, ['page_view'], viewTs - 1000, 10);
    assert.ok(userViews.length >= 1, '用户浏览足迹应直接读取 MySQL 埋点');
    ok('商家今日浏览与用户浏览足迹 SQL 聚合正常');

    await store.runInScope(function (d) {
      d.storyVideos.push({
        storyVideoId: 99001, farmerId: 1, shopId: 1, goodsId: 1,
        displayName: 'MySQL往返测试', title: '往返', description: '',
        sourceName: 'zhang-san.mp4', sourceUrl: '/uploads/story-videos/99001/source.mp4',
        videoUrl: '/uploads/story-videos/99001/video.mp4',
        posterUrl: '/uploads/story-videos/99001/poster.jpg',
        durationSec: 12, width: 720, height: 1280, bytes: 100,
        status: 'ready', enabled: false, sort: 0, errorMessage: '', attemptCount: 1,
        uploadAdminName: 'MySQL smoke', publishTime: 1,
        createTime: '2026-11-06 10:00:00', updateTime: '2026-11-06 10:00:00',
      });
    });
    const videoBack = await store.runInScope(function (d) {
      return d.storyVideos.filter(function (row) { return row.storyVideoId === 99001; })[0];
    });
    assert.ok(videoBack && videoBack.sourceName === 'zhang-san.mp4' && videoBack.width === 720,
      'story_videos 字段应完整穿过 MySQL 映射');
    ok('短视频记录 MySQL 往返完整（含中文源文件名）');

    console.log('========================================================');
    console.log('② 小程序端链路（写回 MySQL）');

    const login = await call('POST', '/api/mp/auth/login', { code: 'mysql-smoke' });
    const mpToken = login.token;

    /*
     * 埋点必须走真实的 readScope -> track/batch -> ctx.save() -> commitScope。
     * 直接 INSERT track_events 只能证明表可写，无法覆盖 commitScope 漏判 trackEvents 的历史缺陷。
     */
    const trackMarker = 'mysql-track-commit-' + Date.now();
    await call('POST', '/api/mp/track/batch', {
      list: [{
        event: trackMarker,
        params: { marker: trackMarker },
        page: 'mysql-smoke',
        ts: Date.now(),
      }],
    }, mpToken);
    const committedTracks = await store.query(
      'SELECT `user_id` FROM `track_events` WHERE `event` = ? LIMIT 1',
      [trackMarker]
    );
    assert.strictEqual(committedTracks.length, 1, 'track/batch 应通过 ctx.save() 写入 track_events');
    assert.ok(Number(committedTracks[0].user_id) > 0, '登录用户埋点必须归属真实 userId');
    ok('登录埋点经 HTTP 接口提交并落库');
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
    /*
     * 2026-12-04 补收货地址：快递下单必须有地址，否则 40003「请先添加收货地址」。
     * 本脚本此前没建地址 —— 只在「还没有地址校验」的旧版本能跑通，
     * 加上校验后这条一直红（属脚本漏更新，不是产品缺陷）。
     * 地址按真实接口建，不做数据直插，保证走完整校验链。
     */
    const addr = await call('POST', '/api/mp/address/save', {
      name: 'MySQL冒烟收货人', phone: '13800001234',
      region: '湖南省长沙市岳麓区', detail: '麓谷大道 88 号 创客大厦 12F',
      isDefault: 1,
    }, mpToken);
    assert.ok(addr.addressId, '收货地址应创建成功');
    const order = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: 1, skuId: sku.skuId, qty: 2 }], fulfillType: 2, shopId: detail.shopId,
      addressId: addr.addressId,
      idempotentKey: idempotentKey,
    }, mpToken);
    assert.ok(order.orderNo);
    ok('下单成功 ' + order.orderNo + '（orders + order_items 落库，幂等键入表）');

    const afterOrder = await call('GET', '/api/mp/goods/detail', null, null, { goodsId: 1 });
    assert.strictEqual(afterOrder.skus[0].stock, stockBefore - 2, '库存扣减应写回 MySQL');
    ok('库存扣减写回：' + stockBefore + ' → ' + afterOrder.skus[0].stock);

    await call('POST', '/api/mp/order/pay', { orderNo: order.orderNo }, mpToken);
    const reviewOrderNo = 'REVIEW-CONCURRENT-' + Date.now();
    await store.runInScope(function (d) {
      const source = d.orders.filter(function (row) { return row.orderNo === order.orderNo; })[0];
      if (!source) throw new Error('source order missing');
      const reviewOrder = Object.assign({}, source, {
        orderNo: reviewOrderNo,
        status: 3,
        finishTime: Date.now(),
        createTime: Date.now(),
      });
      delete reviewOrder._versionLoaded;
      delete reviewOrder._version;
      d.orders.push(reviewOrder);
    });
    const reviewPayload = {
      orderNo: reviewOrderNo,
      items: [{ goodsId: 1, skuId: sku.skuId, rating: 5, content: '并发评价幂等' }],
    };
    await Promise.all([
      api('POST', '/api/mp/order/review', reviewPayload, mpToken),
      api('POST', '/api/mp/order/review', reviewPayload, mpToken),
    ]);
    const reviewRows = await store.query(
      'SELECT COUNT(*) AS n FROM `reviews` WHERE `order_no` = ? AND `goods_id` = ? AND `sku_id` = ?',
      [reviewOrderNo, 1, sku.skuId]
    );
    assert.strictEqual(Number(reviewRows[0].n), 1, '并发评价只能落一条');
    ok('并发评价由 MySQL 唯一键收敛为一条');
    ok('支付成功（订单状态写回）');

    await call('POST', '/api/mp/farmer/cert/submit', {
      name: '李大哥家庭农场', contactName: '李建国', phone: '13877218899',
      region: ['湖南省', '湘西州', '十八洞村'], regionText: '湖南省 湘西州 十八洞村',
      disabilityType: '肢体残疾', disabilityLevel: 2,
      materials: [
        { type: 'id_card_front', name: '身份证正面.jpg' },
        { type: 'id_card_back', name: '身份证反面.jpg' },
        { type: 'disability_card', name: '残疾人证.jpg' },
        { type: 'food_license', name: '食品经营许可证.jpg' },
      ],
      agreed: true,
    }, mpToken);
    ok('农户认证提交（farmers + farmer_cert_records 落库）');

    console.log('========================================================');
    console.log('③ 运营端审核（跨端 + 审计留痕落库）');

    const step1 = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
    const adminSession = step1;
    const adminToken = adminSession.token;
    ok('运营端两步登录（last_login_time 写回）');

    const pending = await call('GET', '/api/admin/farmer/list', null, adminToken, { certStatus: 0, pageNum: 1, pageSize: 20 });
    assert.ok(pending.total >= 1, '待审核农户应来自 MySQL');
    /*
     * 2026-12-04 修：必须审核「当前登录用户绑定的那位农户」。
     *
     * 原实现直接取 pending.list[0]（按 farmer_id 排序的第一条），
     * 而紧随其后的断言查的是 GET /api/mp/farmer/cert（当前 mpToken 的档案）。
     * 种子库里待审核的有两位（101 属于 user 1、23 是纯展示用无主档案），
     * 一旦排序把 23 排前面，审核通过的是 23，用户 1 仍然是 0 —— 断言必红。
     * 这是测试选错对象，不是审核逻辑有问题（审核本身写回正常）。
     */
    const myCert = await call('GET', '/api/mp/farmer/cert', null, mpToken);
    const myFarmerId = Number(myCert.farmerId || 0);
    const target = (myFarmerId
      ? pending.list.filter(function (f) { return Number(f.id) === myFarmerId; })[0]
      : null) || pending.list[0];
    assert.ok(target, '应能定位到待审核农户');
    const audit = await call('POST', '/api/admin/farmer/audit', { farmerId: target.id, result: 1 }, adminToken);
    assert.strictEqual(audit.certStatus, 1);
    ok('一级审核通过（cert_status / 材料删除写回）：farmer#' + target.id);

    const cert = await call('GET', '/api/mp/farmer/cert', null, mpToken);
    assert.strictEqual(cert.certStatus, 1);
    assert.strictEqual(cert.materialDeleted, true);
    ok('小程序端同步：已认证 + 证件材料已删除');

    const merchantContext = await call('GET', '/api/mp/merchant/context', null, mpToken);
    assert.strictEqual(merchantContext.canSwitch, true, '认证通过后商家版应可直接切换');
    const createdGoods = await call('POST', '/api/mp/merchant/goods/save', {
      name: '[MySQL SMOKE] 商家新增商品',
      categoryKey: 'veg',
      goodsType: 1,
      priceFen: 1880,
      stock: 12,
      specs: ['默认'],
    }, mpToken);
    const createdDetail = await call('GET', '/api/mp/merchant/goods/detail', null, mpToken, {
      goodsId: createdGoods.goodsId,
    });
    assert.strictEqual(createdDetail.skus.length, 1);
    assert.notStrictEqual(createdDetail.skus[0].skuId, 1, '新增商品不能复用历史 skuId=1');
    ok('商家新增商品写回 MySQL，SKU 使用全局唯一编号');

    console.log('========================================================');
    console.log('④ 无内存镜像验证（换一个作用域/另一实例读到的就是库里的数据）');

    // 直接开一个新的数据作用域（相当于另一个服务实例/新进程）：不依赖任何进程内缓存
    const sc = await store.readScope();
    const orderAfter = sc.data.orders.filter(function (o) { return o.orderNo === order.orderNo; })[0];
    assert.ok(orderAfter, '新作用域应能读到刚写入的订单');
    assert.strictEqual(orderAfter.status, 1, '订单状态来自数据库');
    assert.ok(orderAfter.items.length >= 1, '订单明细（order_items）来自数据库');
    assert.strictEqual(orderAfter.paymentStatus, 'paid', '订单支付状态应写回 MySQL');
    assert.ok(orderAfter.outTradeNo, '订单 out_trade_no 应写回 MySQL');
    assert.ok(orderAfter.transactionId, '订单 transaction_id 应写回 MySQL');
    assert.ok(orderAfter.items.every(function (it) {
      return Number(it.shopId) === Number(orderAfter.shopId);
    }), '订单明细必须回读 shopId，否则门店商家无法按商品行收窄');
    // 多租户后认证状态在 farmers + farmer_cert_records，不再写单例 farmerSelf
    const persistedFarmer = sc.data.farmers.filter(function (f) {
      return Number(f.userId) > 0 && f.name === '李大哥家庭农场';
    })[0];
    assert.ok(persistedFarmer, '新作用域应能读到刚绑定用户的农户档案');
    assert.strictEqual(Number(persistedFarmer.certStatus), 1, '农户认证状态来自数据库');
    const persistedCertRow = sc.data.farmerMaterials.filter(function (m) {
      return Number(m.farmerId) === Number(persistedFarmer.farmerId);
    })[0];
    assert.deepStrictEqual((persistedCertRow.materials || []).map(function (m) { return m.type; }),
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
      const [payments] = await conn.query(
        'SELECT COUNT(*) AS n FROM `payment_transactions` WHERE `order_no` = ?', [order.orderNo]
      );
      const [notifyEvents] = await conn.query(
        'SELECT COUNT(*) AS n FROM `payment_notify_events` WHERE `order_no` = ?', [order.orderNo]
      );
      const [perms] = await conn.query('SELECT COUNT(*) AS n FROM `role_permissions`');
      const [admins] = await conn.query('SELECT COUNT(*) AS n FROM `admin_roles`');
      const [materials] = await conn.query('SELECT COUNT(*) AS n FROM `material_logs`');
      const [farmerSavePerm] = await conn.query(
        'SELECT COUNT(*) AS n FROM `role_permissions` WHERE `role_code` = ? AND `permission` = ?',
        ['OPERATOR', 'farmer:farmer:save']
      );
      assert.strictEqual(Number(farmerSavePerm[0].n), 1, 'OPERATOR 应具备农户建档写权限');
      const [reviewUnique] = await conn.query(
        'SELECT `column_name` AS c FROM information_schema.statistics ' +
        'WHERE `table_schema` = ? AND `table_name` = ? AND `index_name` = ? ORDER BY `seq_in_index`',
        [config.mysql.database, 'reviews', 'uk_order_goods_sku']
      );
      assert.deepStrictEqual(reviewUnique.map(function (row) { return row.c; }),
        ['order_no', 'goods_id', 'sku_id'], 'reviews 必须有订单商品 SKU 唯一键');
      const [profiles] = await conn.query(
        'SELECT `farmer_id`, `cert_status` FROM `farmers` WHERE `name` = ? AND `user_id` IS NOT NULL LIMIT 1',
        ['李大哥家庭农场']
      );

      assert.ok(Number(orders[0].n) >= 5, 'orders 表应有订单');
      assert.strictEqual(Number(items[0].n), orderAfter.items.length, 'order_items 行数应与订单明细一致');
      assert.strictEqual(Number(payments[0].n), 1, 'payment_transactions 应有且仅有一条支付尝试');
      assert.strictEqual(Number(notifyEvents[0].n), 1, 'payment_notify_events 应有且仅有一条成功通知');
      assert.ok(Number(perms[0].n) >= 16, 'role_permissions 应有权限行（内置 3 个角色共 17 行）');
      assert.ok(Number(admins[0].n) >= 3, 'admin_roles 应有账号-角色行');
      assert.ok(Number(materials[0].n) >= 2, 'material_logs 应有材料访问留痕');
      assert.ok(profiles.length > 0, 'farmers 应有绑定用户的新农户行');
      assert.strictEqual(Number(profiles[0].cert_status), 1, 'farmers.cert_status = 1');

      ok('SQL 校验：orders ' + orders[0].n + ' 行 / 本单明细 ' + items[0].n + ' 行 / 角色权限 ' + perms[0].n +
        ' 行 / 账号角色 ' + admins[0].n + ' 行 / 材料留痕 ' + materials[0].n + ' 行');

      const [tables] = await conn.query(
        'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ?', [config.mysql.database]
      );
      ok('库中共 ' + tables[0].n + ' 张表');
      const [paymentTables] = await conn.query(
        'SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ? ' +
        'AND table_name IN (?, ?, ?)',
        [config.mysql.database, 'payment_transactions', 'payment_notify_events', 'refund_transactions']
      );
      assert.strictEqual(Number(paymentTables[0].n), 3, '支付/通知/退款三张流水表应存在');

      // 分账新表：配置版本表、结算快照表、爱心值两表 + 兑换单表必须随 schema.sql 一起建出来
      const [newTables] = await conn.query(
        "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ? AND table_name IN ('settlement_configs','settlement_snapshots','love_accounts','love_transactions','love_exchanges')",
        [config.mysql.database]
      );
      assert.strictEqual(Number(newTables[0].n), 5,
        'settlement_configs / settlement_snapshots / love_accounts / love_transactions / love_exchanges 应已建表');
      ok('分账与爱心值 5 张新表已随 schema.sql 建出（老库升级请用 setup_mysql.js --schema-only）');

      const [domainTables] = await conn.query(
        "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = ? AND table_name IN ('farmer_stores','pickup_points','farmer_qualifications','story_video_goods','goods_qualification_bindings')",
        [config.mysql.database]
      );
      assert.strictEqual(Number(domainTables[0].n), 5, '店铺/履约点/资质/多对多关联表应存在');
      const [storeCount] = await conn.query('SELECT COUNT(*) AS n FROM farmer_stores');
      assert.ok(Number(storeCount[0].n) >= 1, '认证农户应幂等生成专属店铺');
      ok('个体农户领域 5 张新表已建出，专属店铺回填 ' + storeCount[0].n + ' 家');

      /*
       * 高风险列就位检查
       *
       * 这几张表都栽过同一类跟头：业务侧写了字段、表里没这列，MySQL 静默丢弃，JSON 驱动
       * 因为整对象落盘所以毫无异常。所以这里不查「表存不存在」，而是逐列点名：
       * 新加映射列时，schema.sql 与 ensureColumns 的 COLUMN_MIGRATIONS 两处都得改，
       * 漏了任何一处，这条断言会红。
       */
      const CRITICAL_COLUMNS = [
        ['merchant_settlements', ['order_no', 'source_type', 'reverse_of', 'confirm_operator_id',
          'confirm_time', 'pay_operator_id', 'paid_time', 'voucher_url', 'state_history', 'freight_fen'],
          'merchant settlement state history'],
        ['platform_ledger', ['reverse_of', 'pay_channel'], '冲正链（缺了重复冲正防护失效）'],
        ['commission_records', ['share_role', 'settle_no'], '份额归属 / 打款凭证号'],
        ['admin_users', ['mfa_secret', 'fail_count', 'locked_until', 'password_updated_at'],
          '两步验证与锁定策略'],
        ['farmers', ['user_id', 'enroll_code'],
          '商家认领必须在 MySQL 往返，否则输码后店铺消失'],
        ['story_videos', ['story_video_id', 'farmer_id', 'shop_id', 'goods_id', 'video_url',
          'primary_goods_id', 'scope_type', 'poster_url', 'status', 'enabled', 'error_message', 'lease_until'],
          '短视频主链路字段'],
        ['goods', ['primary_video_id', 'offline_reason', 'offline_suggestion',
          'offline_by_admin_id', 'offline_by_name', 'offline_time',
          'review_status', 'review_submit_time'], '商品平台下架与复核状态'],
        ['messages', ['goods_id'], '商品下架消息跳转商品'],
        ['categories', ['nature_code', 'parent_key', 'selectable'], '商品性质与分类联动'],
        ['shops', ['farmer_id', 'freight_template_id',
          // 主体证照（《电商法》第二十七条）：缺列会让审核门禁永远拦，
          // 而运营端只看到「证照未就绪」，查不出是库没迁移
          'entity_type', 'license_no', 'license_name', 'license_img', 'license_expire',
          'license_verified_at', 'license_submit_at', 'license_reject_reason'],
          '农户即商家 + 主体证照（缺 farmer_id 会导致视频绑定和履约报门店不存在）'],
        ['orders', ['version', 'status_before_refund', 'discount_fen', 'deduct_fen', 'discount_detail', 'freight_detail'],
          '下单与退款状态机（缺任一列都会让真实 MySQL 创建订单 500）'],
        ['order_items', ['shop_id'], '订单明细门店归属（缺列会导致下单 500 / 商家串单）'],
        ['freight_templates', ['packaging_weight_g', 'region_rules'], '区域重量运费模板'],
        ['charity_projects', ['status', 'recommended', 'sort', 'start_time', 'end_time'], '多公益项目'],
        ['donations', ['target_project_id'], '项目捐赠归属'],
        ['platform_settings', [
          'launch_slogan_top', 'launch_hero_title', 'launch_hero_side',
          'launch_note1', 'launch_note2', 'launch_note3',
          'launch_go_text', 'launch_foot_tip', 'app_subtitle',
          'cert_slogan', 'cert_hero_slogan', 'cert_copy_tpl', 'stay_tip_suffix',
          'splash_campaign_url', 'splash_campaign_enabled',
          'service_phone', 'service_wechat', 'service_qr_url',
        ], '内容运营与客服公示（缺列时保存成功但 C 端不生效，最难排查）'],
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

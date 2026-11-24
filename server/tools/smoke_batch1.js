/**
 * 第一批运营端阻断/高危问题回归。
 *
 * 使用独立 JSON 临时库，不接触开发库。覆盖商家订单行隔离、曝光位 CRUD 边界、
 * 内容状态机、证书补发、财务冲正和结算状态白名单。
 *
 * 用法：node tools/smoke_batch1.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8797;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-batch1-' + Date.now());

process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'batch1-smoke-secret';
process.env.XZ_MFA_DEMO_CODE = '123456';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';

const server = require(path.join(__dirname, '..', 'src', 'app.js'));
const store = require(path.join(__dirname, '..', 'src', 'store.js'));
const password = require(path.join(__dirname, '..', 'src', 'password.js'));
const loveValue = require(path.join(__dirname, '..', 'src', 'loveValue.js'));

let passed = 0;
const failures = [];

function nowText() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

async function api(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, {
    method: method,
    headers: headers,
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json = await res.json();
  return { status: res.status, code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token) {
  const r = await api(method, url, body, token);
  assert.strictEqual(r.code, 0, url + ' 应成功，实际：' + r.message + '（' + r.code + '）');
  return r.data;
}

async function login(account, pwd) {
  const first = await call('POST', '/api/admin/auth/login', { account: account, password: pwd });
  if (!first.mfaRequired) return first;
  return call('POST', '/api/admin/auth/mfa', { mfaToken: first.mfaToken, code: '123456' });
}

async function check(label, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  [PASS] ' + label);
  } catch (e) {
    failures.push(label + ' → ' + (e && e.message ? e.message : String(e)));
    console.log('  [FAIL] ' + label + ' → ' + (e && e.message ? e.message : String(e)));
  }
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health')
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (j.code === 0) return resolve(j.data);
          throw new Error('health 返回异常');
        })
        .catch(function (e) {
          if (Date.now() > deadline) return reject(new Error('服务启动超时：' + e.message));
          setTimeout(poll, 200);
        });
    })();
  });
}

async function seedFixtures() {
  await store.runInScope(function (d) {
    // 该用例固定用农户 19 验证商家编辑；补齐认证档案，避免把测试夹具缺字段
    // 误判成业务代码没有保留助残标识。
    if (!d.farmers.some(function (f) { return Number(f.farmerId) === 19; })) {
      d.farmers.push({
        farmerId: 19,
        name: '批次测试农户 A',
        contactName: '批次测试农户 A',
        phone: '13800009999',
        regionText: '湖南省 长沙市 岳麓区',
        certStatus: 1,
        story: '批次回归测试农户',
      });
    } else {
      d.farmers.forEach(function (f) {
        if (Number(f.farmerId) === 19) f.certStatus = 1;
      });
    }
    const maxAdmin = d.adminUsers.reduce(function (m, a) { return Math.max(m, Number(a.adminId) || 0); }, 0);
    const pwd = password.hash('Merchant123');
    d.adminUsers.push({
      adminId: maxAdmin + 1,
      account: 'batch1_farmer19',
      password: pwd,
      name: '批次测试农户 A',
      orgName: '批次测试',
      shopId: 0,
      farmerId: 19,
      status: 1,
      mfaEnabled: false,
      lastLoginTime: '',
      roleCodes: ['AU'],
      mfaSecret: '',
      failCount: 0,
      lockedUntil: 0,
      passwordUpdatedAt: nowText(),
      activateCode: '',
      activateExpireAt: 0,
    });
    d.seq.admin = maxAdmin + 1;

    const operatorRole = d.roles.filter(function (r) { return r.roleCode === 'OPERATOR'; })[0];
    ['charity:content:publish', 'charity:content:save'].forEach(function (p) {
      if (operatorRole.permissions.indexOf(p) === -1) operatorRole.permissions.push(p);
    });

    const farmer19 = d.farmers.filter(function (f) { return Number(f.farmerId) === 19; })[0];
    if (farmer19) farmer19.userId = 19;
    d.goods.forEach(function (g) {
      if (Number(g.farmerId) === 19) g.stock = 100;
    });
    d.orders = [];
    d.orders.push({
      orderNo: 'BATCH1MERGED',
      userId: 1,
      status: 5,
      createTime: Date.now(),
      payTime: Date.now() - 1000,
      fulfillType: 2,
      shopId: 9,
      receiverName: '批次买家',
      receiverPhone: '13800009999',
      receiverAddress: '湖南省长沙市岳麓区测试路 1 号',
      remark: '',
      totalAmount: 10000,
      payAmount: 10000,
      items: [
        {
          goodsId: 101, skuId: 10101, goodsName: 'A 农户商品', spec: '默认',
          price: 1000, qty: 2, farmerId: 19, farmerName: '批次测试农户 A',
          farmerIncome: 1200, shopId: 9,
        },
        {
          goodsId: 109, skuId: 10901, goodsName: 'B 农户商品', spec: '默认',
          price: 8000, qty: 1, farmerId: 20, farmerName: '批次测试农户 B',
          farmerIncome: 4800, shopId: 9,
        },
      ],
    });
    d.orders.push({
      orderNo: 'ZT202611100001NFULFILL',
      userId: 1,
      status: 5,
      createTime: Date.now() + 1,
      payTime: Date.now(),
      fulfillType: 0,
      shopId: 9,
      receiverName: '批次买家',
      receiverPhone: '13800009999',
      receiverAddress: '湖南省长沙市岳麓区测试路 1 号',
      remark: '',
      totalAmount: 500,
      payAmount: 500,
      items: [{
        goodsId: 101, skuId: 10101, goodsName: 'A 农户商品', spec: '默认',
        price: 500, qty: 1, farmerId: 19, farmerName: '批次测试农户 A',
        farmerIncome: 300, shopId: 9,
      }],
    });
    let maxGoods = d.goods.reduce(function (m, g) { return Math.max(m, Number(g.goodsId) || 0); }, 0);
    for (let i = 0; i < 12; i++) {
      maxGoods += 1;
      d.goods.push({
        goodsId: maxGoods,
        name: '零库存测试商品 ' + i,
        categoryKey: 'veg',
        farmerId: 19,
        farmerName: '批次测试农户 A',
        shopId: 9,
        price: 100,
        stock: 0,
        status: 1,
        mainImage: '',
        images: [],
        specs: ['默认'],
        skus: [],
      });
    }
    d.seq.goods = maxGoods;

    let maxExposure = d.exposures.reduce(function (m, x) { return Math.max(m, Number(x.id) || 0); }, 0);
    d.exposures.push({
      id: maxExposure + 1,
      farmerId: 19,
      shopName: '批次测试农户 A',
      slot: 2,
      orderNo: 'BATCH1PAID',
      cycle: 'day',
      amountFen: 1990,
      payType: 2,
      loveCost: 100,
      lovePaidWelfare: 100,
      lovePaidCash: 0,
      status: 1,
      ad: true,
      title: '已支付曝光订单',
      image: '/assets/images/charity-1.jpg',
      linkType: 'goods',
      linkValue: '101',
      sort: 20,
      enabled: false,
      startAt: Date.now(),
      endAt: Date.now() + 86400000,
      payTime: Date.now(),
      auditTime: 0,
      auditNote: '',
      viewCount: 0,
      clickCount: 0,
      createTime: nowText(),
      updateTime: nowText(),
    });

    loveValue.credit(d, {
      userId: 19,
      type: loveValue.TX_TYPE.DONATION_INCOME_GIFT,
      bucket: 'welfare',
      amount: 100,
      refNo: 'BATCH1WELFARE',
      remark: '批次测试公益积分',
    });
    loveValue.debit(d, {
      userId: 19,
      type: loveValue.TX_TYPE.EXPOSURE,
      bucket: 'welfare',
      amount: 100,
      refNo: 'BATCH1PAID',
      remark: '批次测试购买曝光',
    });

    d.platformLedger = [
      {
        id: 1, bizType: 'order_in', orderNo: 'LEDGER1', shopId: 9, agentId: 0, userId: 1,
        direction: 1, amountFen: 1000, balanceFen: 1000, reverseOf: 0,
        remark: '测试入账', createTime: nowText(),
      },
      {
        id: 10, bizType: 'order_in', orderNo: 'LEDGER10', shopId: 9, agentId: 0, userId: 1,
        direction: 1, amountFen: 500, balanceFen: 1500, reverseOf: 0,
        remark: '测试入账 2', createTime: nowText(),
      },
    ];

    d.settlements.push({
      settlementNo: 'BATCH1SETTLE',
      farmerId: 19,
      farmerName: '批次测试农户 A',
      periodStart: '2026-11-01',
      periodEnd: '2026-11-06',
      orderCount: 0,
      incomeFen: 0,
      deductDebtFen: 0,
      actualFen: 0,
      status: 0,
      voucherUrl: '',
      remark: '',
      createTime: nowText(),
    });
    d.merchantSettlements.push({
      settlementNo: 'BATCH1SETTLE',
      orderNo: 'BATCH1ORDER',
      shopId: 1,
      shopName: '批次测试门店',
      periodStart: '2026-11-01',
      periodEnd: '2026-11-06',
      orderCount: 1,
      gmvFen: 0,
      platformFeeFen: 0,
      distFeeFen: 0,
      agentFeeFen: 0,
      deductDebtFen: 0,
      actualFen: 0,
      payChannel: 'mock',
      sourceType: 'income',
      status: 0,
      remark: '',
      stateHistory: [],
      createTime: nowText(),
    });
  });
}

(async function run() {
  try {
    // MySQL 下先重灌种子：本套件依赖种子账号与商品，脏库会让断言基线漂移
    await harness.prepare();
    await waitHealthy(15000);
    await seedFixtures();

    const superLogin = await login('superadmin', '123456');
    const superToken = superLogin.token;
    const operatorLogin = await login('operator', '123456');
    const operatorToken = operatorLogin.token;
    const merchantLogin = await login('batch1_farmer19', 'Merchant123');
    const merchantToken = merchantLogin.token;
    const merchant1Login = await login('merchant1', '123456');
    const merchant1Token = merchant1Login.token;

    console.log('\n【1】门店设置与死字段');
    const shopInfo = await call('GET', '/api/admin/merchant/shop', null, merchant1Token);
    assert.strictEqual(shopInfo.deliveryFromTemplate, true, '种子门店应绑定运费模板');
    await check('模板接管时只改营业时间/公告可以保存', async function () {
      const saved = await call('POST', '/api/admin/merchant/shop/save', {
        businessHours: '06:30-21:30',
        avgPrepareMin: 20,
        deliveryEnabled: 1,
        notice: '批次回归：只改公告',
      }, merchant1Token);
      assert.strictEqual(saved.notice, '批次回归：只改公告');
      assert.strictEqual(saved.businessHours, '06:30-21:30');
    });
    await check('门店列表不再下发已下线的自提/配送范围字段', async function () {
      const page = await call('GET', '/api/admin/shop/list', null, superToken);
      assert.ok(page.list.length > 0);
      assert.strictEqual(Object.prototype.hasOwnProperty.call(page.list[0], 'pickupEnabled'), false);
      assert.strictEqual(Object.prototype.hasOwnProperty.call(page.list[0], 'deliveryRangeM'), false);
    });
    await check('门店详情不再下发已下线的自提/配送范围字段', async function () {
      const detail = await call('GET', '/api/admin/shop/detail?shopId=1', null, superToken);
      assert.strictEqual(Object.prototype.hasOwnProperty.call(detail, 'pickupEnabled'), false);
      assert.strictEqual(Object.prototype.hasOwnProperty.call(detail, 'deliveryRangeM'), false);
    });

    console.log('\n【2】农户商家行级隔离');
    await check('订单列表只展示本人商品行', async function () {
      const page = await call('GET', '/api/admin/order/list', null, merchantToken);
      const row = page.list.filter(function (o) { return o.orderNo === 'BATCH1MERGED'; })[0];
      assert.ok(row, '应能看到包含本人商品的订单');
      assert.ok(row.goodsText.indexOf('A 农户商品') > -1);
      assert.strictEqual(row.goodsText.indexOf('B 农户商品'), -1);
    });
    await check('订单详情只展示本人商品行与本人金额', async function () {
      const detail = await call('GET', '/api/admin/order/detail?orderNo=BATCH1MERGED', null, merchantToken);
      assert.strictEqual(detail.items.length, 1);
      assert.strictEqual(detail.items[0].farmerId, 19);
      assert.strictEqual(detail.payAmountFen, 2000);
      assert.strictEqual(detail.farmerIncomeFen, 1200);
    });
    await check('履约列表不泄漏同店其他农户的商品', async function () {
      const page = await call('GET', '/api/admin/fulfill/orders', null, merchantToken);
      const row = page.list.filter(function (o) { return o.orderNo === 'BATCH1MERGED'; })[0];
      assert.ok(row);
      assert.strictEqual(row.goodsText.indexOf('B 农户商品'), -1);
    });
    await check('多农户合并单不能由单个农户整单发货', async function () {
      const r = await api('POST', '/api/admin/fulfill/accept', {
        orderNo: 'BATCH1MERGED',
        expressCompany: '中通快递',
        expressNo: 'ZT202611100001',
      }, merchantToken);
      assert.notStrictEqual(r.code, 0);
      assert.ok(String(r.message).indexOf('其他商家') > -1, r.message);
    });
    await check('多农户合并单不能由单个农户整单同意退款', async function () {
      const r = await api('POST', '/api/admin/order/aftersale/handle', {
        orderNo: 'BATCH1MERGED',
        result: 'agree',
        remark: '批次测试',
      }, merchantToken);
      assert.notStrictEqual(r.code, 0);
      assert.ok(String(r.message).indexOf('其他商家') > -1, r.message);
    });

    console.log('\n【3】商家工作台/统计口径');
    await check('工作台金额/最近订单按本人商品行计算', async function () {
      const overview = await call('GET', '/api/admin/merchant/overview', null, merchantToken);
      assert.strictEqual(overview.kpi.todayAmountFen, 2500);
      const row = overview.recentOrders.filter(function (o) {
        return o.orderNo === 'BATCH1MERGED';
      })[0];
      assert.ok(row);
      assert.strictEqual(row.goodsText.indexOf('B 农户商品'), -1);
      assert.strictEqual(row.payAmountFen, 2000);
    });
    await check('低库存数量不被列表前 10 条截断', async function () {
      const overview = await call('GET', '/api/admin/merchant/overview', null, merchantToken);
      assert.strictEqual(overview.kpi.lowStockCount, 12);
      assert.strictEqual(overview.lowStock.length, 12);
    });
    await check('售后待办数字与默认履约列表同口径', async function () {
      const overview = await call('GET', '/api/admin/merchant/overview', null, merchantToken);
      const summary = await call('GET', '/api/admin/fulfill/summary', null, merchantToken);
      const list = await call('GET', '/api/admin/fulfill/orders?status=5', null, merchantToken);
      assert.strictEqual(overview.kpi.afterSale, summary.afterSale);
      assert.strictEqual(summary.afterSale, list.total);
    });
    await check('履约金额按当前商家商品行计算', async function () {
      await store.runInScope(function (d) {
        d.orders.push({
          orderNo: 'BATCH1FULFILLDONE',
          userId: 1,
          status: 3,
          createTime: Date.now(),
          payTime: Date.now() - 2000,
          finishTime: Date.now() - 1000,
          receiveTime: Date.now() - 1000,
          fulfillType: 2,
          shopId: 9,
          receiverName: '批次买家',
          receiverPhone: '13800009999',
          receiverAddress: '湖南省长沙市岳麓区测试路 1 号',
          totalAmount: 10000,
          payAmount: 10000,
          items: [
            {
              goodsId: 101, skuId: 10101, goodsName: 'A 农户商品', spec: '默认',
              price: 1000, qty: 2, farmerId: 19, farmerName: '批次测试农户 A',
              farmerIncome: 1200, shopId: 9,
            },
            {
              goodsId: 109, skuId: 10901, goodsName: 'B 农户商品', spec: '默认',
              price: 8000, qty: 1, farmerId: 20, farmerName: '批次测试农户 B',
              farmerIncome: 4800, shopId: 9,
            },
          ],
        });
      });
      const summary = await call('GET', '/api/admin/fulfill/summary', null, merchantToken);
      assert.strictEqual(summary.todayAmountFen, 2000);
      assert.strictEqual(summary.shops[0].amountFen, 2000);
      await store.runInScope(function (d) {
        d.orders = d.orders.filter(function (o) { return o.orderNo !== 'BATCH1FULFILLDONE'; });
      });
    });
    await check('商家 GMV 与品类/商品榜统一按本人商品行计算', async function () {
      const stats = await call('GET', '/api/admin/merchant/stats?range=30', null, merchantToken);
      assert.strictEqual(stats.summary.gmvFen, 2500);
      const categorySum = stats.categoryPie.reduce(function (s, x) { return s + x.amountFen; }, 0);
      const goodsSum = stats.topGoods.reduce(function (s, x) { return s + x.amountFen; }, 0);
      assert.strictEqual(categorySum, 2500);
      assert.strictEqual(goodsSum, 2500);
      assert.strictEqual(stats.summary.avgAmountFen, Math.round(2500 / stats.summary.paidCount));
    });

    console.log('\n【4】曝光位与资金');
    await check('运营图片卡 CRUD 已彻底下线', async function () {
      const list = await api('GET', '/api/admin/exposure/list', null, superToken);
      const save = await api('POST', '/api/admin/exposure/save', {
        title: '不应存在的图片卡',
        image: '/assets/images/charity-1.jpg',
      }, superToken);
      assert.strictEqual(list.code, 40400);
      assert.strictEqual(save.code, 40400);
    });
    await check('付费曝光订单不能走运营卡编辑/启停/删除', async function () {
      const page = await call('GET', '/api/admin/exposure-order/list', null, superToken);
      const paid = page.list.filter(function (x) { return x.orderNo === 'BATCH1PAID'; })[0];
      assert.ok(paid);
      const edit = await api('POST', '/api/admin/exposure/save', { id: paid.id, title: '篡改' }, superToken);
      const toggle = await api('POST', '/api/admin/exposure/toggle', { id: paid.id }, superToken);
      const remove = await api('POST', '/api/admin/exposure/remove', { id: paid.id }, superToken);
      [edit, toggle, remove].forEach(function (r) { assert.notStrictEqual(r.code, 0); });
    });
    await check('取消视频加热订单退回已扣公益积分', async function () {
      const page = await call('GET', '/api/admin/exposure-order/list', null, superToken);
      const paid = page.list.filter(function (x) { return x.orderNo === 'BATCH1PAID'; })[0];
      await call('POST', '/api/admin/exposure-order/cancel', {
        id: paid.id, note: '批次测试取消视频加热',
      }, superToken);
      const state = await store.runInScope(function (d) {
        const acc = loveValue.findAccount(d, 19);
        return {
          balance: acc ? Number(acc.balance) : 0,
          refunds: (d.loveTransactions || []).filter(function (t) {
            return t.type === loveValue.TX_TYPE.EXPOSURE_REFUND && t.refNo === 'BATCH1PAID:refund:welfare';
          }).length,
        };
      });
      assert.strictEqual(state.refunds, 1);
      assert.strictEqual(state.balance, 100);
    });

    console.log('\n【5】内容、证书与拍摄任务状态机');
    await check('已发布内容编辑后自动下线并重新进入待审核', async function () {
      const created = await call('POST', '/api/admin/charity/content/save', {
        title: '批次内容状态测试', contentType: '农户故事', body: '内容', farmerId: 19,
      }, superToken);
      await call('POST', '/api/admin/charity/content/audit', {
        contentId: created.id, result: 1, reason: '',
      }, operatorToken);
      await call('POST', '/api/admin/charity/content/publish', {
        contentId: created.id, status: 1,
      }, operatorToken);
      const edited = await call('POST', '/api/admin/charity/content/save', {
        id: created.id, title: '批次内容状态测试-已编辑', body: '内容已变',
      }, superToken);
      assert.strictEqual(edited.status, 0);
      assert.strictEqual(edited.auditStatus, 0);
    });
    await check('作废证书后同业务单号补发新编号', async function () {
      const first = await call('POST', '/api/admin/cert/issue', {
        refNo: 'BATCH1CERT', holderName: '批次持有人', title: '批次证书',
      }, superToken);
      await call('POST', '/api/admin/cert/revoke', {
        id: first.id, revokeNote: '批次测试作废',
      }, superToken);
      const second = await call('POST', '/api/admin/cert/issue', {
        refNo: 'BATCH1CERT', holderName: '批次持有人', title: '重新补发',
      }, superToken);
      assert.notStrictEqual(second.id, first.id);
      assert.notStrictEqual(second.certNo, first.certNo);
      assert.strictEqual(second.status, 1);
    });
    await check('拍摄任务采用必须填写备注', async function () {
      const task = await call('POST', '/api/admin/shoot/save', {
        title: '批次拍摄任务', type: 1, farmerId: 19, goodsId: 101,
      }, superToken);
      await call('POST', '/api/admin/shoot/status', {
        id: task.id, status: 1, resultNote: '已回传素材',
      }, superToken);
      const r = await api('POST', '/api/admin/shoot/status', {
        id: task.id, status: 2, resultNote: '',
      }, superToken);
      assert.notStrictEqual(r.code, 0);
    });

    console.log('\n【6】财务与结算');
    await check('冲正 ID 取最大 ID + 1，不按数组长度生成', async function () {
      const row = await call('POST', '/api/admin/finance/ledger/adjust', {
        originalId: 1, reason: '批次测试冲正',
      }, superToken);
      assert.strictEqual(row.id, 11);
    });
    await check('冲正分录不能再次被冲正', async function () {
      const ledger = await call('GET', '/api/admin/finance/ledger', null, superToken);
      const adjust = ledger.list.filter(function (r) { return r.bizType === 'adjust'; })[0];
      assert.ok(adjust);
      const r = await api('POST', '/api/admin/finance/ledger/adjust', {
        originalId: adjust.id, reason: '尝试冲正冲正单',
      }, superToken);
      assert.notStrictEqual(r.code, 0);
    });
    await check('余额走势由全量筛选结果下发，不受当前页截断', async function () {
      const ledger = await call('GET', '/api/admin/finance/ledger?pageNum=1&pageSize=1', null, superToken);
      assert.strictEqual(ledger.list.length, 1);
      assert.ok(Array.isArray(ledger.balanceTrend));
      assert.strictEqual(ledger.balanceTrend.length, 3);
    });
    await check('结算确认拒绝非法状态值 9', async function () {
      const r = await api('POST', '/api/admin/settlement/confirm', {
        settlementNo: 'BATCH1SETTLE', status: 9,
      }, superToken);
      assert.notStrictEqual(r.code, 0);
      const state = await store.runInScope(function (d) {
        return d.merchantSettlements.filter(function (s) { return s.settlementNo === 'BATCH1SETTLE'; })[0].status;
      });
      assert.strictEqual(state, 0);
    });
    await check('结算确认允许合法状态 1 且落库', async function () {
      const row = await call('POST', '/api/admin/settlement/confirm', {
        settlementNo: 'BATCH1SETTLE',
        status: 1,
        remark: '批次测试确认',
      }, superToken);
      assert.strictEqual(row.status, 1);
    });

    console.log('\n【7】商品与运费模板');
    await check('运营端新建商品自动落到农户唯一门店，禁止 shopId=0', async function () {
      const created = await call('POST', '/api/admin/goods/save', {
        name: '批次门店归属测试商品',
        categoryKey: 'veg',
        farmerName: '李大哥家庭农场',
        priceFen: 990,
        stock: 10,
        specs: ['默认'],
      }, superToken);
      assert.strictEqual(Number(created.farmerId), 1);
      const stored = await store.runInScope(function (d) {
        return d.goods.filter(function (g) { return Number(g.goodsId) === Number(created.id); })[0];
      });
      assert.ok(Number(stored.shopId) > 0);
      const missing = await api('POST', '/api/admin/goods/save', {
        name: '无门店商品', categoryKey: 'veg', priceFen: 100, stock: 1, specs: ['默认'],
      }, superToken);
      assert.notStrictEqual(missing.code, 0);
      assert.ok(String(missing.message).indexOf('农户') > -1);
    });
    await check('已认证农户商家编辑自己的商品保留助残标识', async function () {
      const detail = await call('GET', '/api/admin/goods/detail?goodsId=101', null, merchantToken);
      await call('POST', '/api/admin/goods/save', {
        id: 101,
        name: detail.name,
        categoryKey: detail.categoryKey,
        priceFen: detail.priceFen,
        stock: detail.stock,
        goodsType: Number(detail.goodsType || 1),
        description: detail.description || '批次测试编辑',
        image: detail.image,
        specs: detail.specs,
      }, merchantToken);
      const after = await call('GET', '/api/admin/goods/detail?goodsId=101', null, merchantToken);
      assert.strictEqual(Boolean(after.isCharity), true);
      const stored = await store.runInScope(function (d) {
        return d.goods.filter(function (g) { return Number(g.goodsId) === 101; })[0];
      });
      assert.ok(stored.tags.some(function (t) { return String(t).indexOf('助残') > -1; }));
    });
    await check('SKU 行级价格/库存保存后原样回显', async function () {
      const detail = await call('GET', '/api/admin/goods/detail?goodsId=101', null, merchantToken);
      const skus = detail.skus.slice(0, 2).map(function (s, i) {
        return { skuId: s.skuId, spec: s.spec, priceFen: 1111 + i, stock: 21 + i };
      });
      await call('POST', '/api/admin/goods/save', {
        id: 101,
        name: detail.name,
        categoryKey: detail.categoryKey,
        priceFen: detail.priceFen,
        stock: detail.stock,
        goodsType: Number(detail.goodsType || 1),
        specs: skus.map(function (s) { return s.spec; }),
        skus: skus,
      }, merchantToken);
      const after = await call('GET', '/api/admin/goods/detail?goodsId=101', null, merchantToken);
      skus.forEach(function (want) {
        const got = after.skus.filter(function (s) { return s.skuId === want.skuId; })[0];
        assert.ok(got);
        assert.strictEqual(got.priceFen, want.priceFen);
        assert.strictEqual(got.stock, want.stock);
      });
    });
    await check('编辑已停用运费模板不会静默重新启用', async function () {
      const page = await call('GET', '/api/admin/freight-template/list', null, superToken);
      const tpl = page.list[0];
      if (tpl.enabled) await call('POST', '/api/admin/freight-template/toggle', { id: tpl.id }, superToken);
      await call('POST', '/api/admin/freight-template/save', {
        id: tpl.id,
        name: tpl.name,
        baseFeeFen: tpl.baseFeeFen,
        freeThresholdFen: tpl.freeThresholdFen,
        minOrderFen: tpl.minOrderFen,
        remoteProvinces: tpl.remoteProvinces.join(','),
        remoteSurchargeFen: tpl.remoteSurchargeFen,
      }, superToken);
      const after = await call('GET', '/api/admin/freight-template/list', null, superToken);
      assert.strictEqual(after.list.filter(function (x) { return x.id === tpl.id; })[0].enabled, false);
    });

    console.log('========================================================');
    if (failures.length) {
      console.error('FAILED ' + failures.length + ' / ' + (passed + failures.length));
      failures.forEach(function (f) { console.error(' - ' + f); });
      throw new Error('批次回归未通过');
    }
    console.log('全部通过 ✅ 共 ' + passed + ' 项断言');
  } catch (e) {
    if (!failures.length) console.error('[FAIL] ' + (e && e.stack || e));
  } finally {
    server.close();
    await harness.close();
    setTimeout(function () {
      try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
      process.exit(failures.length ? 1 : 0);
    }, 300);
  }
})();

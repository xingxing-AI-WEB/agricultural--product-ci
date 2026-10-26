/**
 * M3 履约链路自测（自提 / 配送）
 *
 * 覆盖：
 *   ① 下单：履约选项、自提免运费、配送费、配送范围、跨店拦截、纯自提点拦截、起送价
 *   ② 状态机：自提 0→1→2→3（商家核销）、配送 0→1→2→3（用户确认）
 *   ③ 自提码：接单才生成、6 位、一次性、重复核销被拒
 *   ④ 越权与幂等：老路径不受影响、非社区订单不能走履约接口
 *
 * 用法：
 *   node tools/smoke_fulfill.js                      # 默认 JSON 驱动
 *   SMOKE_DRIVER=mysql node tools/smoke_fulfill.js   # 同一批断言跑真 MySQL（会 reset 独立测试库）
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8791;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-smoke-fulfill-' + Date.now());
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');

process.env.PORT = String(PORT);
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
  if (!process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_youxuan_smoke';
} else {
  process.env.XZ_DATA_DIR = DATA_DIR;
  process.env.DB_DRIVER = 'json';
}
process.env.XZ_JWT_SECRET = 'smoke-fulfill-secret';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';

const server = require(path.join(__dirname, '..', 'src', 'app.js'));
// 用通用 store 而非 jsonStore：两种驱动都支持 runInScope，套件本身与存储无关
const store = require(path.join(__dirname, '..', 'src', 'store'));

let passed = 0;

function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

async function api(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, {
    method: method,
    headers: headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token, label) {
  const r = await api(method, url, body, token);
  assert.strictEqual(r.code, 0, (label || url) + ' 应成功，实际：' + r.message);
  return r.data;
}

/** 断言业务失败并返回 code */
async function expectFail(method, url, body, token, label) {
  const r = await api(method, url, body, token);
  assert.notStrictEqual(r.code, 0, (label || url) + ' 应被拦截，但成功了');
  return r;
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health')
        .then(function (r) { return r.json(); })
        .then(function (j) { return j.code === 0 ? resolve(j.data) : Promise.reject(new Error('health 异常')); })
        .catch(function (e) {
          if (Date.now() > deadline) return reject(new Error('服务启动超时：' + e.message));
          setTimeout(poll, 200);
        });
    })();
  });
}

/** 登录运营端（SUPER_ADMIN，permissions = ['*']）；超管需二次 MFA */
async function adminLogin() {
  const first = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
  if (!first.mfaRequired) return first.token;
  const second = await call('POST', '/api/admin/auth/mfa', { mfaToken: first.mfaToken, code: '123456' });
  return second.token;
}

/** 取某门店（shopId 为 null 表示任意）第一个支持指定履约方式的商品 */
function pickGoods(dump, shopId, need) {
  for (const s of dump.shops) {
    if (shopId !== null && shopId !== undefined && s.shopId !== shopId) continue;
    if (need === 'pickup' && Number(s.pickupEnabled) !== 1) continue;
    if (need === 'delivery' && Number(s.deliveryEnabled) !== 1) continue;
    for (const g of dump.goods) {
      if (shopId !== null && shopId !== undefined && g.shopId !== shopId) continue;
      const types = g.fulfillTypes || [];
      if (types.length && types.indexOf(need) === -1) continue;
      if (g.skus[0].stock <= 0) continue;
      return { shop: s, goods: g, sku: g.skus[0] };
    }
  }
  return null;
}

(async function run() {
  let failed = null;
  try {
    await waitHealthy(15000);
    if (USE_MYSQL) {
      // 断言依赖种子事实（门店、商品、初始订单数），先重灌保证可重复
      await store.init();
      await store.reset();
      const cfg = require(path.join(__dirname, '..', 'src', 'config'));
      console.log('驱动：mysql → ' + cfg.mysql.user + '@' + cfg.mysql.host + ':' + cfg.mysql.port +
        '/' + cfg.mysql.database + '（已重灌种子）');
    }
    console.log('M3 履约链路自测（服务已在 :' + PORT + ' 启动）');
    console.log('========================================================');

    const login = await call('POST', '/api/mp/auth/login', { code: 'fulfill_code' });
    const token = login.token;
    ok('小程序登录成功');

    const adminToken = await adminLogin();
    ok('运营端登录成功');

    // 直接从数据快照拿门店/商品，避免依赖列表接口分页。
    // 走 store.readScope() 而不是直读 db.json：后者只在 JSON 驱动下存在
    const sc = await store.readScope();
    const dump = sc.data;

    // 自提样本与配送样本必须来自不同门店，才能验证跨店拦截
    const pickupShop = dump.shops.filter(function (s) {
      return Number(s.pickupEnabled) === 1 && Number(s.deliveryEnabled) === 1;
    })[0];
    const deliveryShop = dump.shops.filter(function (s) {
      return Number(s.pickupEnabled) === 1 && Number(s.deliveryEnabled) === 1 && s.shopId !== pickupShop.shopId;
    })[0];
    const pickupTarget = pickGoods(dump, pickupShop.shopId, 'pickup');
    const deliveryTarget = pickGoods(dump, deliveryShop.shopId, 'delivery');
    const pickupOnlyShop = dump.shops.filter(function (s) {
      return Number(s.pickupEnabled) === 1 && Number(s.deliveryEnabled) !== 1;
    })[0];
    const pickupOnlyGoods = pickupOnlyShop
      ? (dump.goods.filter(function (g) {
        return g.shopId === pickupOnlyShop.shopId && g.status === 1 && g.skus[0].stock > 0;
      })[0] || null)
      : null;

    assert.ok(pickupTarget, '应有支持自提的门店商品');
    assert.ok(deliveryTarget, '应有支持配送的门店商品');
    console.log('  · 自提样本门店：' + pickupTarget.shop.name + ' / 商品：' + pickupTarget.goods.name);
    console.log('  · 配送样本门店：' + deliveryTarget.shop.name + ' / 商品：' + deliveryTarget.goods.name);

    console.log('========================================================');
    console.log('① 履约选项与下单校验');

    // 1.1 履约选项接口
    const opts = await call('GET', '/api/mp/fulfill/options?shopId=' + deliveryTarget.shop.shopId +
      '&goodsAmountFen=5000&lng=' + deliveryTarget.shop.lng + '&lat=' + deliveryTarget.shop.lat,
    undefined, token);
    assert.strictEqual(opts.options.length, 2, '应返回自提 + 配送两个选项');
    assert.strictEqual(opts.options[0].type, 1, '第一个选项应为自提');
    assert.strictEqual(opts.options[1].type, 2, '第二个选项应为配送');
    assert.strictEqual(opts.recommendType, 1, '默认应推荐自提（免运费）');
    ok('履约选项接口：自提 ' + opts.options[0].feeText + ' / 配送 ' + opts.options[1].feeText + '，推荐 ' + opts.recommendType);

    // 1.2 自提下单：免运费
    const pickupCreate = await call('POST', '/api/mp/order/create', {
      fulfillType: 1,
      shopId: pickupTarget.shop.shopId,
      items: [{ goodsId: pickupTarget.goods.goodsId, skuId: pickupTarget.sku.skuId, qty: 1 }],
    }, token);
    assert.strictEqual(pickupCreate.freightAmount, 0, '自提必须免运费');
    assert.strictEqual(pickupCreate.fulfillType, 1);
    ok('自提下单成功：运费 ¥0，履约类型 ' + pickupCreate.fulfillType);

    // 1.3 配送下单：有配送费
    //
    // 这里刻意把收货地址挪到配送门店附近：服务端 v0.4 起以「收货地址坐标」为准
    // 算距离（不再信前端传的定位），种子里的默认地址在开福/岳麓北侧，
    // 离门店几公里，配的配送门店会超范围 —— 这是正确行为，不是 bug。
    const deliverAddr = { lng: Number(deliveryTarget.shop.lng) + 0.004, lat: Number(deliveryTarget.shop.lat) + 0.002 };
    await call('POST', '/api/mp/address/save', {
      name: '配送测试收件人', phone: '13800001234',
      region: '湖南省 长沙市 岳麓区', detail: '门店附近测试地址',
      lng: deliverAddr.lng, lat: deliverAddr.lat, isDefault: 1,
    }, token);
    const addrList = await call('GET', '/api/mp/address/list', undefined, token);
    const nearAddr = (addrList.filter(function (a) { return a.isDefault; })[0]) || addrList[0];
    const deliveryCreate = await call('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: deliveryTarget.shop.shopId,
      addressId: nearAddr.addressId,
      // 故意传门店坐标：服务端应忽略它、以地址坐标为准
      lng: deliveryTarget.shop.lng,
      lat: deliveryTarget.shop.lat,
      items: [{ goodsId: deliveryTarget.goods.goodsId, skuId: deliveryTarget.sku.skuId, qty: 1 }],
    }, token);
    const expectFee = Number(deliveryTarget.shop.deliveryFeeFen || 300);
    assert.strictEqual(deliveryCreate.freightAmount, expectFee, '配送费应取门店配置');
    assert.ok(deliveryCreate.distanceM > 300 && deliveryCreate.distanceM < 700,
      '距离应相对收货地址计算（约 300~700m），实际 ' + deliveryCreate.distanceM + 'm');
    ok('配送下单成功：配送费 ¥' + (expectFee / 100).toFixed(2) +
      '，距离按收货地址算 ' + deliveryCreate.distanceM + 'm（忽略前端传的定位）');

    // 1.4 履约方式必传：v0.4 起 C 端不再产生「不传 fulfillType 就走快递」的老路径订单
    //     （与 smoke_api / smoke_mock 同口径）；历史老路径订单只作为只读数据存在，见第 ④ 段
    const noFt = await expectFail('POST', '/api/mp/order/create', {
      addressId: (dump.addresses[0] || {}).addressId,
      items: [{ goodsId: 1, skuId: dump.goods[0].skus[0].skuId, qty: 1 }],
    }, token, '缺 fulfillType');
    assert.strictEqual(noFt.message, '请选择履约方式');
    ok('缺 fulfillType 下单被拦截（40008）：' + noFt.message);

    // 1.5 非法履约方式
    await expectFail('POST', '/api/mp/order/create', {
      fulfillType: 9,
      shopId: deliveryTarget.shop.shopId,
      items: [{ goodsId: deliveryTarget.goods.goodsId, skuId: deliveryTarget.sku.skuId, qty: 1 }],
    }, token, '非法履约方式');
    ok('非法履约方式被拦截');

    // 1.6 跨店商品拦截
    await expectFail('POST', '/api/mp/order/create', {
      fulfillType: 1,
      shopId: pickupTarget.shop.shopId,
      items: [{ goodsId: deliveryTarget.goods.goodsId, skuId: deliveryTarget.sku.skuId, qty: 1 }],
    }, token, '跨店下单');
    ok('跨店下单被拦截（本期不支持拆单）');

    // 1.7 纯自提点选配送被拦截
    if (pickupOnlyGoods) {
      await expectFail('POST', '/api/mp/order/create', {
        fulfillType: 2,
        shopId: pickupOnlyShop.shopId,
        addressId: (dump.addresses[0] || {}).addressId,
        items: [{ goodsId: pickupOnlyGoods.goodsId, skuId: pickupOnlyGoods.skus[0].skuId, qty: 1 }],
      }, token, '纯自提点选配送');
      ok('纯自提点选择配送被拦截（' + pickupOnlyShop.name + '）');
    } else {
      ok('（种子无纯自提点，跳过该断言）');
    }

    // 1.8 配送超范围拦截
//     注意：服务端以收货地址坐标为准，所以要先把地址挪到远处，
//     只改前端传的 lng/lat 不再能触发超范围（那正是修复的目的）。
    await call('POST', '/api/mp/address/save', {
      addressId: nearAddr.addressId,
      name: nearAddr.name, phone: nearAddr.phone,
      region: nearAddr.region, detail: nearAddr.detail,
      lng: 112.938, lat: 28.113, isDefault: 1,
    }, token);
    await expectFail('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: deliveryTarget.shop.shopId,
      addressId: nearAddr.addressId,
      // 前端传门店坐标也不管用：地址才是准的
      lng: deliveryTarget.shop.lng,
      lat: deliveryTarget.shop.lat,
      items: [{ goodsId: deliveryTarget.goods.goodsId, skuId: deliveryTarget.sku.skuId, qty: 1 }],
    }, token, '配送超范围');
    ok('配送超范围被拦截（按收货地址算，不采信前端传的定位）');

    // 1.9 地址缺坐标不得默认放行配送（回归：曾用兜底坐标算出假距离，把几公里外判成范围内）
    // 必须「新建」而不是改现有地址：save 是合并语义，不传 lng/lat 会保留旧坐标，
    // 那样测到的会是「超范围」而不是「缺位置」，断言会因错误的理由通过。
    const createdNoGeo = await call('POST', '/api/mp/address/save', {
      name: '无坐标收件人', phone: '13800001234',
      region: '湖南省 长沙市 岳麓区', detail: '测试用无坐标地址',
      isDefault: 0,
    }, token);
    const noGeoAddrRow = (await call('GET', '/api/mp/address/list', undefined, token))
      .filter(function (a) { return a.addressId === createdNoGeo.addressId; })[0];
    assert.ok(!(Number(noGeoAddrRow.lng) > 0),
      '新建地址应确实没有经纬度，实际 lng=' + noGeoAddrRow.lng);
    await expectFail('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: deliveryTarget.shop.shopId,
      addressId: createdNoGeo.addressId,
      items: [{ goodsId: deliveryTarget.goods.goodsId, skuId: deliveryTarget.sku.skuId, qty: 1 }],
    }, token, '地址缺坐标的配送单');
    ok('收货地址缺坐标时配送下单被拦截（不拿兜底坐标默认放行）');

    // 地址无坐标 → 履约选项应把配送置灰并说明原因
    const optsNoLoc = await call('GET', '/api/mp/fulfill/options?shopId=' + deliveryTarget.shop.shopId +
      '&goodsAmountFen=5000&addressId=' + createdNoGeo.addressId, undefined, token);
    assert.strictEqual(optsNoLoc.distanceKnown, false, '地址缺坐标时应明确告知距离不可信');
    const deliveryOpt = optsNoLoc.options.filter(function (o) { return o.type === 2; })[0];
    assert.strictEqual(deliveryOpt.available, false, '距离不可信时配送应置灰不可选');
    assert.ok(/位置/.test(deliveryOpt.desc), '不可选原因应说明缺位置信息，实际：' + deliveryOpt.desc);
    ok('履约选项：缺坐标时配送置灰，原因「' + deliveryOpt.desc + '」');

    // 1.10 门店未配坐标也不得放行配送
    const noGeoShop = await store.runInScope(function (d) {
      const s = d.shops.filter(function (x) { return x.shopId === deliveryTarget.shop.shopId; })[0];
      const backup = { lng: s.lng, lat: s.lat };
      s.lng = 0;
      s.lat = 0;
      return backup;
    });
    try {
      await expectFail('POST', '/api/mp/order/create', {
        fulfillType: 2,
        shopId: deliveryTarget.shop.shopId,
        addressId: nearAddr.addressId,
        lng: nearAddr.lng,
        lat: nearAddr.lat,
        items: [{ goodsId: deliveryTarget.goods.goodsId, skuId: deliveryTarget.sku.skuId, qty: 1 }],
      }, token, '门店无坐标的配送单');
      ok('门店未配置坐标时配送下单被拦截');
    } finally {
      await store.runInScope(function (d) {
        const s = d.shops.filter(function (x) { return x.shopId === deliveryTarget.shop.shopId; })[0];
        s.lng = noGeoShop.lng;
        s.lat = noGeoShop.lat;
      });
      // 把地址坐标补回来，供 1.11 使用
      await call('POST', '/api/mp/address/save', {
        addressId: nearAddr.addressId,
        name: nearAddr.name, phone: nearAddr.phone,
        region: nearAddr.region, detail: nearAddr.detail,
        lng: nearAddr.lng, lat: nearAddr.lat, isDefault: 1,
      }, token);
    }

    // 1.11 前端传近点、地址在远处时，以地址为准（防篡改）
    const distCreate = await call('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: deliveryTarget.shop.shopId,
      addressId: nearAddr.addressId,
      // 故意传一个离门店几乎重合的坐标，若被采信则距离会接近 0
      lng: deliveryTarget.shop.lng,
      lat: deliveryTarget.shop.lat,
      items: [{ goodsId: deliveryTarget.goods.goodsId, skuId: deliveryTarget.sku.skuId, qty: 1 }],
    }, token);
    assert.ok(distCreate.distanceM > 300 && distCreate.distanceM < 700,
      '距离应按收货地址算（约 300~700m），若采信前端传的坐标则会接近 0，实际 ' + distCreate.distanceM + 'm');
    ok('配送下单以收货地址为准：' + distCreate.distanceM + 'm（忽略前端传的门店坐标）');

    console.log('========================================================');
    console.log('② 自提全链路（0→1→2→3）');

    // 2.1 未支付时状态文案与动作
    let det = await call('GET', '/api/mp/order/detail?orderNo=' + pickupCreate.orderNo, undefined, token);
    assert.strictEqual(det.status, 0);
    assert.strictEqual(det.statusText, '待付款');
    assert.ok(det.fulfill && det.fulfill.typeName === '到店自提', '详情应含履约信息');
    assert.deepStrictEqual(det.actions, ['pay', 'cancel']);
    ok('自提待付款：' + det.statusText + ' / ' + det.fulfill.typeName + ' / ' + det.fulfill.tips);

    // 2.2 未接单时取自提码应被拒
    await expectFail('GET', '/api/mp/order/pickup-code?orderNo=' + pickupCreate.orderNo, undefined, token, '未接单取码');
    ok('未接单取自提码被拦截');

    // 2.3 支付 → 待接单
    await call('POST', '/api/mp/order/pay', { orderNo: pickupCreate.orderNo }, token);
    det = await call('GET', '/api/mp/order/detail?orderNo=' + pickupCreate.orderNo, undefined, token);
    assert.strictEqual(det.status, 1);
    assert.strictEqual(det.statusText, '待接单');
    assert.deepStrictEqual(det.adminActions, ['accept']);
    ok('自提已支付：状态「待接单」，运营端动作为接单');

    // 2.4 未接单不能核销
    await expectFail('POST', '/api/admin/fulfill/verify', { orderNo: pickupCreate.orderNo }, adminToken, '未接单核销');
    ok('未接单核销被拦截');

    // 2.5 接单 → 生成自提码
    const acc = await call('POST', '/api/admin/fulfill/accept', { orderNo: pickupCreate.orderNo }, adminToken);
    assert.strictEqual(acc.status, 2);
    assert.ok(/^\d{6}$/.test(acc.fulfill.pickupCode), '自提码应为 6 位数字，实际 ' + acc.fulfill.pickupCode);
    const code = acc.fulfill.pickupCode;
    ok('自提接单成功：状态「待取货」，自提码 ' + code);

    // 2.6 用户可取码
    const codeInfo = await call('GET', '/api/mp/order/pickup-code?orderNo=' + pickupCreate.orderNo, undefined, token);
    assert.strictEqual(codeInfo.pickupCode, code, '用户看到的自提码应与商家一致');
    ok('用户可出示自提码：' + codeInfo.statusText);

    // 2.7 核销 → 已完成
    const done = await call('POST', '/api/admin/fulfill/verify', { pickupCode: code }, adminToken);
    assert.strictEqual(done.status, 3);
    ok('自提核销成功：订单已完成');

    // 2.8 一次性：同码不能重复核销
    await expectFail('POST', '/api/admin/fulfill/verify', { pickupCode: code }, adminToken, '重复核销');
    ok('自提码重复核销被拦截（一次性生效）');

    // 2.9 核销记录已落台账
    const recs = await call('GET', '/api/admin/fulfill/pickup-records?pickupCode=' + code, undefined, adminToken);
    assert.strictEqual(recs.list.length, 1, '应落 1 条核销记录');
    const rec0 = recs.list[0];
    assert.strictEqual(rec0.statusText, '已核销');
    // 这三个字段曾经只有 JSON 驱动存得下（MySQL 表里没这几列），必须在断言里卡住
    assert.ok(rec0.shopName, '台账应带门店名快照');
    assert.ok(rec0.verifyTimeText, '台账应带核销时间文本');
    assert.ok(rec0.verifyAdminName, '台账应带核销人姓名');
    assert.ok(Number(rec0.goodsAmountFen) > 0, '台账应带货款金额');
    ok('自提核销记录已落台账（' + rec0.shopName + ' / ' + rec0.verifyTimeText +
      ' / 核销人 ' + rec0.verifyAdminName + '）');

    // 2.10 无效自提码
    await expectFail('POST', '/api/admin/fulfill/verify', { pickupCode: '000000' }, adminToken, '无效自提码');
    ok('无效自提码被拦截');

    console.log('========================================================');
    console.log('③ 配送全链路（0→1→2→3）');

    await call('POST', '/api/mp/order/pay', { orderNo: deliveryCreate.orderNo }, token);
    det = await call('GET', '/api/mp/order/detail?orderNo=' + deliveryCreate.orderNo, undefined, token);
    assert.strictEqual(det.statusText, '待接单');
    ok('配送已支付：状态「待接单」');

    const dAcc = await call('POST', '/api/admin/fulfill/accept', { orderNo: deliveryCreate.orderNo }, adminToken);
    assert.strictEqual(dAcc.status, 2);
    assert.ok(dAcc.fulfill.pickupCode === '', '配送订单不应有自提码');
    ok('配送接单（=发货）成功：状态「待收货」，配送费 ¥' + (dAcc.fulfill.deliveryFee / 100).toFixed(2));

    det = await call('GET', '/api/mp/order/detail?orderNo=' + deliveryCreate.orderNo, undefined, token);
    assert.deepStrictEqual(det.actions, ['logistics', 'confirm'], '配送待收货应可确认收货');
    ok('配送待收货：C 端动作含确认收货');

    const c = await call('POST', '/api/mp/order/confirm', { orderNo: deliveryCreate.orderNo }, token);
    assert.strictEqual(c.status, 3);
    ok('用户确认收货：订单已完成');

    // 重复确认应被拒
    await expectFail('POST', '/api/mp/order/confirm', { orderNo: deliveryCreate.orderNo }, token, '重复确认收货');
    ok('重复确认收货被拦截');

    console.log('========================================================');
    console.log('④ 隔离性与台账');

    // 老路径历史订单（fulfillType=0，v0.4 之前的农产物流单）：
    // 现在只能作为**历史数据**存在（老库升级后就是这个形态），直接写进快照来验证隔离性
    const legacyOrder = {
      orderNo: '20250801001',
      userId: dump.user.userId,
      status: 1,
      createTime: Date.now() - 3 * 3600 * 1000,
      payTime: Date.now() - 3 * 3600 * 1000 + 60000,
      shipTime: null,
      receiveTime: null,
      finishTime: null,
      cancelTime: null,
      totalAmount: 1280,
      freightAmount: 800,
      payAmount: 2080,
      remark: '',
      receiverName: '杨小满',
      receiverPhone: '13800001234',
      receiverAddress: '湖南省长沙市岳麓区 麓谷大道 88 号',
      // 故意带上快递时代的运单与轨迹：接口层不能把它下发给前端
      express: {
        company: '圆通速递',
        no: '75543426495895',
        traces: [{ time: '2026-08-01 10:00', text: '【圆通速递】快件已揽收' }],
      },
      refund: null,
      items: dump.orders[0].items,
      shopId: 0,
      fulfillType: 0,
      pickupCode: '',
      deliveryFee: 0,
      distanceM: 0,
      parentOrderNo: '',
      inviterUserId: 0,
    };
    await store.runInScope(function (d) { d.orders.push(legacyOrder); });

    // 4.1 老路径订单不能走履约接单
    await expectFail('POST', '/api/admin/fulfill/accept', { orderNo: legacyOrder.orderNo }, adminToken, '老路径接单');
    ok('老农产物流订单不能走履约接单（提示回订单管理发货）');

    // 4.2 老路径订单详情无履约块
    det = await call('GET', '/api/mp/order/detail?orderNo=' + legacyOrder.orderNo, undefined, token);
    assert.strictEqual(det.fulfill, null, '老路径详情 fulfill 应为 null');
    assert.strictEqual(det.express, null, '老路径详情不得下发快递公司 / 运单号');
    assert.strictEqual(det.statusText, '待接单');
    ok('老路径订单详情不下发履约块与快递信息（fulfill=null / express=null）');

    // 4.2b 运营端订单详情同样不下发快递信息
    const adminDet = await call('GET', '/api/admin/order/detail?orderNo=' + legacyOrder.orderNo, undefined, adminToken);
    assert.strictEqual(adminDet.expressCompany, '', '运营端不应显示快递公司');
    assert.strictEqual(adminDet.expressNo, '', '运营端不应显示运单号');
    assert.strictEqual((adminDet.expressTraces || []).length, 0, '运营端不应显示快递轨迹');
    ok('运营端订单详情也不下发快递公司 / 运单号 / 轨迹');

    // 4.3 履约订单列表
    const fl = await call('GET', '/api/admin/fulfill/orders?pageNum=1&pageSize=20', undefined, adminToken);
    assert.ok(fl.total >= 2, '履约订单列表应至少有 2 单');
    assert.ok(fl.list.every(function (r) { return r.fulfillType === 1 || r.fulfillType === 2; }), '不应混进老路径订单');
    assert.ok(!fl.list.some(function (r) { return r.orderNo === legacyOrder.orderNo; }), '老路径订单不应出现在履约列表');
    ok('履约订单列表 ' + fl.total + ' 单，与老路径完全隔离');

    // 4.4 履约看板
    const sum = await call('GET', '/api/admin/fulfill/summary', undefined, adminToken);
    assert.ok(sum.pickupDoneToday >= 1 && sum.deliveryDoneToday >= 1, '今日完成应含自提与配送各 1');
    assert.ok(Array.isArray(sum.shops) && sum.shops.length >= 12, '看板应含门店维度');
    ok('履约看板：今日自提完成 ' + sum.pickupDoneToday + ' / 配送完成 ' + sum.deliveryDoneToday + '，待接单 ' + sum.pendingAccept);

    // 4.5 运营专员按角色权限执行履约接单（OPERATOR 已在 seed 授予 order:fulfill:accept）
    const opFirst = await call('POST', '/api/admin/auth/login', { account: 'operator', password: '123456' });
    const opToken = opFirst.token;
    const opOrder = await call('POST', '/api/mp/order/create', {
      fulfillType: 1,
      shopId: pickupTarget.shop.shopId,
      items: [{ goodsId: pickupTarget.goods.goodsId, skuId: pickupTarget.sku.skuId, qty: 1 }],
    }, token);
    await call('POST', '/api/mp/order/pay', { orderNo: opOrder.orderNo }, token);
    const opAccept = await call('POST', '/api/admin/fulfill/accept', { orderNo: opOrder.orderNo }, opToken);
    assert.strictEqual(opAccept.status, 2);
    assert.ok(/^\d{6}$/.test(opAccept.fulfill.pickupCode), '运营专员接单也应生成 6 位自提码');
    ok('运营专员按角色权限可执行履约接单（权限矩阵生效，自提码 ' + opAccept.fulfill.pickupCode + '）');

    // 4.6 自提码唯一性：两次接单生成不同码
    assert.ok(opAccept.fulfill.pickupCode !== code, '不同订单的自提码不能相同');
    ok('自提码全局唯一（' + code + ' ≠ ' + opAccept.fulfill.pickupCode + '）');

    // 4.7 后台履约看板门店维度字段（供 admin 履约管理页渲染，前端不硬编码口径）
    const shopRow = (sum.shops || []).filter(function (s) { return s.shopId === deliveryTarget.shop.shopId; })[0];
    assert.ok(shopRow, '看板应含该门店维度');
    assert.ok(shopRow.deliveryRangeText, '门店应下发配送范围文案');
    assert.ok(shopRow.deliveryFeeText, '门店应下发配送费文案');
    assert.ok('doneToday' in shopRow, '门店应下发今日完成数');
    ok('履约看板门店口径下发：配送范围 ' + shopRow.deliveryRangeText + ' / 配送费 ' + shopRow.deliveryFeeText +
      ' / 今日完成 ' + shopRow.doneToday);

    // 4.8 履约订单列表带 shopId（后台按门店筛选依赖该字段）
    const fl2 = await call('GET', '/api/admin/fulfill/orders?shopId=' + deliveryTarget.shop.shopId,
      undefined, adminToken);
    assert.ok(fl2.total >= 1, '按门店筛选应有结果');
    assert.ok(fl2.list.every(function (r) { return r.shopId === deliveryTarget.shop.shopId; }),
      '按门店筛选不应混入其他门店');
    assert.ok(fl2.list[0].pickupCode !== undefined && fl2.list[0].distanceM !== undefined,
      '履约列表应带自提码与距离字段');
    ok('履约列表按门店筛选正常（' + fl2.total + ' 单，带 shopId / pickupCode / distanceM）');
    

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
  } finally {
    server.close();
    if (USE_MYSQL) {
      const mysqlStore = require(path.join(__dirname, '..', 'src', 'drivers', 'mysqlStore'));
      setTimeout(function () {
        mysqlStore.close().catch(function () {}).then(function () { process.exit(failed ? 1 : 0); });
      }, 300);
      return;
    }
    setTimeout(function () {
      try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (err) {}
      process.exit(failed ? 1 : 0);
    }, 300);
  }
})();

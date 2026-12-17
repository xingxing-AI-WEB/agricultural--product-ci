process.env.XZ_MFA_DEMO_CODE = '123456';
process.env.XZ_PAY_MODE = 'mock';
/**
 * M3 履约链路自测（批次 4：全国发快递，自提已删除）
 *
 * 覆盖：
 *   ① 下单：履约选项唯一（快递）、运费/满额包邮/起送价、店铺开关、商品限制、跨店拦截
 *   ② 状态机：快递 0→1→2→3（接单即发货必填快递公司+运单号 → 用户确认收货）
 *   ③ 自提接口已删：pickup-code / verify / pickup-records 不再存在
 *   ④ 越权与隔离：老路径订单不能走履约接口、看板/列表新口径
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
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';
process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD = 'true';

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

/** 断言业务失败并返回响应 */
async function expectFail(method, url, body, token, label) {
  const r = await api(method, url, body, token);
  assert.notStrictEqual(r.code, 0, (label || url) + ' 应被拦截，但成功了');
  return r;
}

async function expectCode(method, url, body, token, code, label) {
  const r = await api(method, url, body, token);
  assert.strictEqual(r.code, code, (label || url) + ' 应返回 ' + code + '，实际：' + r.code + ' ' + r.message);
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
  const second = first;
  return second.token;
}

/** 取指定店铺第一个可下单商品 */
function pickGoods(dump, shopId) {
  for (const g of dump.goods) {
    if (g.shopId !== shopId) continue;
    if (g.status !== 1) continue;
    const types = g.fulfillTypes || [];
    if (types.length && types.indexOf('delivery') === -1) continue;
    if (g.skus[0].stock <= 0) continue;
    return { goods: g, sku: g.skus[0] };
  }
  return null;
}

(async function run() {
  let failed = null;
  try {
    await waitHealthy(15000);
    if (USE_MYSQL) {
      // 断言依赖种子事实（店铺、商品、初始订单数），先重灌保证可重复
      await store.init();
      await store.reset();
      const cfg = require(path.join(__dirname, '..', 'src', 'config'));
      console.log('驱动：mysql → ' + cfg.mysql.user + '@' + cfg.mysql.host + ':' + cfg.mysql.port +
        '/' + cfg.mysql.database + '（已重灌种子）');
    }
    console.log('M3 履约链路自测（批次 4：全国发快递）');
    console.log('========================================================');

    const login = await call('POST', '/api/mp/auth/login', { code: 'fulfill_code' });
    const token = login.token;
    /*
     * 2026-12-04 修：把登录用户 id 记下来，后面造历史订单必须用它。
     *
     * 原实现注入老路径订单时写 `userId: dump.users[0].userId`，
     * 但种子用户（userId=1）的 openid 是空串，登录会**新建** userId=2 的用户，
     * 于是订单挂在 1 上、请求带着 2 的 token → GET /order/detail 判「不是我的单」→ 40403。
     * 这不是权限逻辑的问题（越权拦截是对的），是夹具用错了人。
     */
    const meUserId = Number(login.userInfo.userId);
    ok('小程序登录成功（userId=' + meUserId + '）');

    const adminToken = await adminLogin();
    ok('运营端登录成功');

    // 直接从数据快照拿店铺/商品，避免依赖列表接口分页。
    // 走 store.readScope() 而不是直读 db.json：后者只在 JSON 驱动下存在
    const sc = await store.readScope();
    const dump = sc.data;

    // 两个不同店铺的样本（验证跨店拦截）
    const shopsWithGoods = dump.shops.filter(function (s) {
      return Number(s.deliveryEnabled) === 1 && pickGoods(dump, s.shopId);
    });
    const shopA = shopsWithGoods[0];
    const shopB = shopsWithGoods[1];
    const targetA = pickGoods(dump, shopA.shopId);
    const targetB = pickGoods(dump, shopB.shopId);
    assert.ok(targetA && targetB, '至少两家店铺有可下单商品');
    console.log('  · 样本店铺 A：' + shopA.name + ' / 商品：' + targetA.goods.name);
    console.log('  · 样本店铺 B：' + shopB.name + ' / 商品：' + targetB.goods.name);

    // 测试用户先有收货地址（快递必填）
    await call('POST', '/api/mp/address/save', {
      name: '快递测试收件人', phone: '13800001234',
      region: '湖南省 长沙市 岳麓区', detail: '麓谷大道 88 号 创客大厦 12F', isDefault: 1,
    }, token);
    const addr = (await call('GET', '/api/mp/address/list', undefined, token))
      .filter(function (a) { return a.isDefault; })[0] || (await call('GET', '/api/mp/address/list', undefined, token))[0];
    assert.ok(addr, '测试用户应有收货地址');

    console.log('========================================================');
    console.log('① 履约选项与下单校验');

    // 1.1 履约选项：快递是唯一方式，不再有定位/距离参数
    const opts = await call('GET', '/api/mp/fulfill/options?shopId=' + shopA.shopId +
      '&goodsAmountFen=5000&lng=' + shopA.lng + '&lat=' + shopA.lat,
    undefined, token);
    assert.strictEqual(opts.options.length, 1, '履约选项应只剩快递 1 项，实际 ' + opts.options.length);
    assert.strictEqual(opts.options[0].type, 2, '唯一选项应为快递（type=2）');
    assert.strictEqual(opts.options[0].name, '快递配送');
    assert.strictEqual(opts.recommendType, 2, '默认应推荐快递');
    assert.strictEqual(opts.distanceKnown, undefined, '不应再下发距离字段（全国范围无意义）');
    ok('履约选项：唯一「快递配送」，运费 ' + opts.options[0].feeText);

    // 1.2 快递下单：运费取店铺配置；传不传定位都一样（坐标已不参与任何判断）
    const create1 = await call('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: shopA.shopId,
      addressId: addr.addressId,
      items: [{ goodsId: targetA.goods.goodsId, skuId: targetA.sku.skuId, qty: 1 }],
    }, token);
    const expectFee = Number(shopA.deliveryFeeFen === undefined ? 300 : shopA.deliveryFeeFen);
    assert.strictEqual(create1.freightAmount, expectFee, '快递费应取店铺配置');
    assert.strictEqual(create1.fulfillType, 2);
    ok('快递下单成功：运费 ¥' + (expectFee / 100).toFixed(2) + '（未传坐标，服务端也不再需要）');

    // 1.3 传伪造坐标也不影响运费与下单（距离校验已随自提一起删除）
    const create2 = await call('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: shopA.shopId,
      addressId: addr.addressId,
      lng: 116.404, lat: 39.915, // 故意传北京坐标：应被完全忽略
      items: [{ goodsId: targetA.goods.goodsId, skuId: targetA.sku.skuId, qty: 1 }],
    }, token);
    assert.strictEqual(create2.freightAmount, expectFee, '伪造坐标不得影响运费');
    ok('伪造定位坐标被忽略（北京坐标下单成功，运费不变）——距离攻击面随自提一起删除');

    // 1.4 缺 fulfillType
    const noFt = await expectFail('POST', '/api/mp/order/create', {
      shopId: shopA.shopId,
      addressId: addr.addressId,
      items: [{ goodsId: targetA.goods.goodsId, skuId: targetA.sku.skuId, qty: 1 }],
    }, token, '缺 fulfillType');
    assert.strictEqual(noFt.code, 40008);
    ok('缺 fulfillType 下单被拦截（40008）：' + noFt.message);

    // 1.5 自提已下线：传 fulfillType=1 明确告知
    const oldPickup = await expectCode('POST', '/api/mp/order/create', {
      fulfillType: 1,
      shopId: shopA.shopId,
      addressId: addr.addressId,
      items: [{ goodsId: targetA.goods.goodsId, skuId: targetA.sku.skuId, qty: 1 }],
    }, token, 40008, '自提已停用');
    assert.ok(/自提已停用/.test(oldPickup.message), '错误信息应说明自提已停用，实际：' + oldPickup.message);
    ok('fulfillType=1 被拒（40008）：' + oldPickup.message);

    // 1.6 非法履约方式
    await expectFail('POST', '/api/mp/order/create', {
      fulfillType: 9,
      shopId: shopA.shopId,
      addressId: addr.addressId,
      items: [{ goodsId: targetA.goods.goodsId, skuId: targetA.sku.skuId, qty: 1 }],
    }, token, '非法履约方式');
    ok('非法履约方式被拦截');

    // 1.7 跨店商品拦截
    await expectFail('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: shopA.shopId,
      addressId: addr.addressId,
      items: [{ goodsId: targetB.goods.goodsId, skuId: targetB.sku.skuId, qty: 1 }],
    }, token, '跨店下单');
    ok('跨店下单被拦截（本期不支持拆单）');

    // 1.8 店铺不支持快递（店铺级开关，动态造）
    const disabledShopId = await store.runInScope(function (d) {
      const s = d.shops.filter(function (x) { return x.shopId === shopB.shopId; })[0];
      s.deliveryEnabled = 0;
      return s.shopId;
    });
    const offRes = await expectCode('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: disabledShopId,
      addressId: addr.addressId,
      items: [{ goodsId: targetB.goods.goodsId, skuId: targetB.sku.skuId, qty: 1 }],
    }, token, 40011, '店铺不支持快递');
    assert.ok(/不支持快递/.test(offRes.message), '错误应说明店铺不支持快递，实际：' + offRes.message);
    const optsOff = await call('GET', '/api/mp/fulfill/options?shopId=' + disabledShopId + '&goodsAmountFen=5000',
      undefined, token);
    assert.strictEqual(optsOff.options[0].available, false, '店铺关闭快递时选项应置灰');
    await store.runInScope(function (d) {
      const s = d.shops.filter(function (x) { return x.shopId === shopB.shopId; })[0];
      s.deliveryEnabled = 1;
    });
    ok('店铺级开关生效：关闭快递后下单 40011 / 选项置灰');

    // 1.9 商品级限制：fulfillTypes 不含 delivery → 拒；空数组 = 不限制 → 过
    await store.runInScope(function (d) {
      const g = d.goods.filter(function (x) { return x.goodsId === targetB.goods.goodsId; })[0];
      g.fulfillTypes = ['pickup'];
    });
    await expectCode('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: shopB.shopId,
      addressId: addr.addressId,
      items: [{ goodsId: targetB.goods.goodsId, skuId: targetB.sku.skuId, qty: 1 }],
    }, token, 40011, '商品不支持快递');
    await store.runInScope(function (d) {
      const g = d.goods.filter(function (x) { return x.goodsId === targetB.goods.goodsId; })[0];
      g.fulfillTypes = [];
    });
    await call('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: shopB.shopId,
      addressId: addr.addressId,
      items: [{ goodsId: targetB.goods.goodsId, skuId: targetB.sku.skuId, qty: 1 }],
    }, token);
    await store.runInScope(function (d) {
      const g = d.goods.filter(function (x) { return x.goodsId === targetB.goods.goodsId; })[0];
      g.fulfillTypes = ['delivery'];
    });
    ok('商品级限制：不含 delivery 拒（40011）、空数组不限制、恢复 delivery 可下单');

    // 1.10 起送价与满额包邮（动态改店铺配置，改完必须还原）
    /*
     * 前置：把门店从「运费模板」上摘下来。
     * seed 会给每家门店默认挂模板 1，而 calcDeliveryFee 是「模板优先、无模板才回退门店字段」，
     * 所以直接改 s.minOrderFen 根本不会生效 —— 这不是产品 bug，是这段用例的前提没说清。
     * 本用例要验的是「门店字段即时生效」，因此先解绑，跑完再还原。
     */
    const savedTplId = await store.runInScope(function (d) {
      const s = d.shops.filter(function (x) { return x.shopId === shopA.shopId; })[0];
      const prev = Number(s.freightTemplateId || 0);
      s.freightTemplateId = 0;
      return prev;
    });
    await store.runInScope(function (d) {
      const s = d.shops.filter(function (x) { return x.shopId === shopA.shopId; })[0];
      s.minOrderFen = 100000; // ¥1000 起送
    });
    const minRes = await expectCode('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: shopA.shopId,
      addressId: addr.addressId,
      items: [{ goodsId: targetA.goods.goodsId, skuId: targetA.sku.skuId, qty: 1 }],
    }, token, 40011, '未达起送价');
    assert.ok(/起送/.test(minRes.message), '错误应说明未达起送价，实际：' + minRes.message);
    await store.runInScope(function (d) {
      const s = d.shops.filter(function (x) { return x.shopId === shopA.shopId; })[0];
      s.minOrderFen = 0;
      s.freeDeliveryFen = 100; // 满 ¥1 包邮
    });
    const freeCreate = await call('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: shopA.shopId,
      addressId: addr.addressId,
      items: [{ goodsId: targetA.goods.goodsId, skuId: targetA.sku.skuId, qty: 1 }],
    }, token);
    assert.strictEqual(freeCreate.freightAmount, 0, '满额后运费应为 0（包邮）');
    await store.runInScope(function (d) {
      const s = d.shops.filter(function (x) { return x.shopId === shopA.shopId; })[0];
      s.freeDeliveryFen = 0;
      s.freightTemplateId = savedTplId; // 还原模板绑定，别污染后面的用例
    });
    ok('起送价（40011）与满额包邮（运费 0）按店铺配置即时生效');

    console.log('========================================================');
    console.log('② 快递全链路（0→1→2→3）');

    // 2.1 待付款
    let det = await call('GET', '/api/mp/order/detail?orderNo=' + create1.orderNo, undefined, token);
    assert.strictEqual(det.status, 0);
    assert.strictEqual(det.statusText, '待付款');
    assert.ok(det.fulfill && det.fulfill.typeName === '快递配送', '详情应含快递履约信息');
    assert.deepStrictEqual(det.actions, ['pay', 'cancel']);
    ok('待付款：' + det.statusText + ' / ' + det.fulfill.typeName + ' / ' + det.fulfill.tips);

    // 2.2 支付 → 待发货
    await call('POST', '/api/mp/order/pay', { orderNo: create1.orderNo }, token);
    det = await call('GET', '/api/mp/order/detail?orderNo=' + create1.orderNo, undefined, token);
    assert.strictEqual(det.status, 1);
    assert.strictEqual(det.statusText, '待发货');
    assert.deepStrictEqual(det.adminActions, ['accept']);
    ok('已支付：状态「待发货」，发货动作由商家执行');

    // 后续链路换商家账号跑（商家自发），平台代发必须被拒绝。
    const merchantAdmin = dump.adminUsers.filter(function (a) {
      return Number(a.shopId) === Number(shopA.shopId) &&
        (a.roleCodes || []).indexOf('AU') > -1;
    })[0];
    assert.ok(merchantAdmin, '样本店铺应有已开通的商家账号');
    const merchantLogin = await call('POST', '/api/admin/auth/login', {
      account: merchantAdmin.account,
      password: '123456',
    });
    const merchantToken = merchantLogin.token;
    const platformProbe = await expectCode('POST', '/api/admin/fulfill/accept', {
      orderNo: create1.orderNo,
      expressCompany: '中通快递',
    }, adminToken, 40307, '平台运营代发货');
    assert.ok(/商家发货/.test(platformProbe.message));
    ok('平台运营代发货被拒（40307）：订单必须由所属商家发货');

    // 2.3 缺快递公司 / 缺运单号
    await expectCode('POST', '/api/admin/fulfill/accept', { orderNo: create1.orderNo }, merchantToken,
      40002, '缺快递公司');
    await expectCode('POST', '/api/admin/fulfill/accept',
      { orderNo: create1.orderNo, expressCompany: '中通快递' }, merchantToken, 40002, '缺运单号');
    await expectCode('POST', '/api/admin/fulfill/accept',
      { orderNo: create1.orderNo, expressCompany: '中通快递', expressNo: '111' }, merchantToken, 40002, '无效运单号');
    ok('发货必填快递公司与运单号（缺一 40002）——不打真单号用户端查不到物流');

    // 2.4 接单即发货
    const acc = await call('POST', '/api/admin/fulfill/accept', {
      orderNo: create1.orderNo,
      expressCompany: '中通快递',
      expressNo: 'ZT7531289900567',
    }, merchantToken);
    assert.strictEqual(acc.status, 2);
    assert.ok(acc.expressTraces && acc.expressTraces.length >= 1, '发货应写物流轨迹');
    ok('接单即发货：状态「待收货」，中通快递 ZT7531289900567');

    // 2.5 C 端详情：动作与状态
    det = await call('GET', '/api/mp/order/detail?orderNo=' + create1.orderNo, undefined, token);
    assert.deepStrictEqual(det.actions, ['logistics', 'confirm', 'refund'], '待收货应可确认收货或申请仅退款');
    assert.ok(det.express && det.express.company === '中通快递' && det.express.no === 'ZT7531289900567',
      'C 端详情应下发快递公司与运单号');
    assert.strictEqual(det.express.verifyStatus, 'format_valid', '默认模式应明确标记仅完成格式校验');
    ok('C 端可见物流：' + det.express.company + ' ' + det.express.no);

    // 2.6 重复发货被拒（状态机）
    await expectCode('POST', '/api/admin/fulfill/accept',
      { orderNo: create1.orderNo, expressCompany: '中通快递', expressNo: 'ZTx2' }, merchantToken, 40901, '重复发货');
    ok('重复发货被拦截（40901）：状态已是待收货，运费/单号不可被二次改写');

    // 2.7 确认收货 → 已完成
    const c = await call('POST', '/api/mp/order/confirm', { orderNo: create1.orderNo }, token);
    assert.strictEqual(c.status, 3);
    ok('用户确认收货：订单已完成');
    await expectFail('POST', '/api/mp/order/confirm', { orderNo: create1.orderNo }, token, '重复确认收货');
    ok('重复确认收货被拦截');

    console.log('========================================================');
    console.log('③ 自提接口已随自提一起删除');

    const gone1 = await api('GET', '/api/mp/order/pickup-code?orderNo=' + create1.orderNo, undefined, token);
    assert.notStrictEqual(gone1.code, 0, 'pickup-code 接口应已不存在');
    const gone2 = await api('POST', '/api/admin/fulfill/verify', { pickupCode: '123456' }, adminToken);
    assert.notStrictEqual(gone2.code, 0, 'verify 接口应已不存在');
    const gone3 = await api('GET', '/api/admin/fulfill/pickup-records', undefined, adminToken);
    assert.notStrictEqual(gone3.code, 0, 'pickup-records 接口应已不存在');
    ok('自提三接口（取码 / 核销 / 核销台账）均已下线');

    console.log('========================================================');
    console.log('④ 隔离性与台账');

    // 老路径历史订单（fulfillType=0）：只能作为**历史数据**存在，直接写进快照来验证隔离性
    const legacyOrder = {
      orderNo: '20250801001',
      // 必须用当前登录用户，不能拿 dump.users[0]（种子用户登录后会被新建用户顶掉）
      userId: meUserId,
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
      // 旧快递时代的运单：接口层不能把它当当前履约下发
      express: {
        company: '圆通速递',
        no: '75543426495895',
        traces: [{ time: '2026-08-01 10:00', text: '【圆通速递】快件已揽收' }],
      },
      refund: null,
      items: dump.orders[0].items,
      shopId: 0,
      fulfillType: 0,
      deliveryFee: 0,
      parentOrderNo: '',
      inviterUserId: 0,
    };
    await store.runInScope(function (d) { d.orders.push(legacyOrder); });

    // 4.1 老路径订单不能走履约发货
    await expectFail('POST', '/api/admin/fulfill/accept', {
      orderNo: legacyOrder.orderNo, expressCompany: '中通快递', expressNo: 'ZTx',
    }, adminToken, '老路径发货');
    ok('老农产物流订单不能走履约发货（提示回订单管理发货）');

    // 4.2 老路径订单详情无履约块
    det = await call('GET', '/api/mp/order/detail?orderNo=' + legacyOrder.orderNo, undefined, token);
    assert.strictEqual(det.fulfill, null, '老路径详情 fulfill 应为 null');
    assert.strictEqual(det.express, null, '老路径详情不得下发快递公司 / 运单号');
    assert.strictEqual(det.statusText, '待发货');
    ok('老路径订单详情不下发履约块与快递信息（fulfill=null / express=null）');

    // 4.3 履约订单列表
    const fl = await call('GET', '/api/admin/fulfill/orders?pageNum=1&pageSize=20', undefined, adminToken);
    assert.ok(fl.total >= 2, '履约订单列表应至少有 2 单');
    assert.ok(fl.list.every(function (r) { return r.fulfillType === 2; }), '不应混进老路径/自提订单');
    assert.ok(!fl.list.some(function (r) { return r.orderNo === legacyOrder.orderNo; }), '老路径订单不应出现在履约列表');
    ok('履约订单列表 ' + fl.total + ' 单，全是快递单，与旧履约完全隔离');

    // 4.4 履约看板（新口径：无 pickup 指标，店铺行带快递费口径）
    const sum = await call('GET', '/api/admin/fulfill/summary', undefined, adminToken);
    assert.strictEqual(sum.pickupPending, undefined, '看板不应再有自提指标');
    assert.ok(sum.deliveryDoneToday >= 1, '今日完成应含快递单');
    assert.ok(Array.isArray(sum.shops) && sum.shops.length >= 12, '看板应含店铺维度');
    const shopRow = (sum.shops || []).filter(function (s) { return s.shopId === shopA.shopId; })[0];
    assert.ok(shopRow, '看板应含样本店铺维度');
    assert.strictEqual(shopRow.deliveryRangeText, undefined, '店铺行不应再下发配送范围');
    assert.ok(shopRow.deliveryFeeText, '店铺行应下发快递费文案');
    assert.ok('freeDeliveryFen' in shopRow, '店铺行应下发包邮门槛');
    assert.ok('doneToday' in shopRow, '店铺行应下发今日完成数');
    if (savedTplId) {
      assert.strictEqual(shopRow.fromTemplate, true, '绑定运费模板的门店应标记 fromTemplate');
      assert.ok(shopRow.templateName, '绑定模板时应下发模板名称，运营才知道按哪套规则计费');
      assert.ok(shopRow.deliveryFeeText.indexOf('¥') === 0 || shopRow.deliveryFeeText === '暂停配送',
        '模板接管时快递费应展示生效值，实际：' + shopRow.deliveryFeeText);
    }
    ok('履约看板：快递费 ' + shopRow.deliveryFeeText + ' / 包邮门槛 ' + shopRow.freeDeliveryFen +
      ' 分 / 今日完成 ' + shopRow.doneToday);

    // 4.5 运营专员即使拥有发货权限，也不能代商家发货。
    const opFirst = await call('POST', '/api/admin/auth/login', { account: 'operator', password: '123456' });
    const opToken = opFirst.token;
    const opOrder = await call('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: shopB.shopId,
      addressId: addr.addressId,
      items: [{ goodsId: targetB.goods.goodsId, skuId: targetB.sku.skuId, qty: 1 }],
    }, token);
    await call('POST', '/api/mp/order/pay', { orderNo: opOrder.orderNo }, token);
    const opAccept = await expectCode('POST', '/api/admin/fulfill/accept', {
      orderNo: opOrder.orderNo, expressCompany: '韵达快递', expressNo: 'YD1000000001',
    }, opToken, 40307, '运营专员代发货');
    assert.ok(/商家发货/.test(opAccept.message));
    ok('运营专员代发货被拒（40307）：权限不能绕过商家归属');

    // 4.6 履约订单列表带 shopId（后台按店铺筛选依赖该字段）
    const fl2 = await call('GET', '/api/admin/fulfill/orders?shopId=' + shopB.shopId, undefined, adminToken);
    assert.ok(fl2.total >= 1, '按店铺筛选应有结果');
    assert.ok(fl2.list.every(function (r) { return r.shopId === shopB.shopId; }),
      '按店铺筛选不应混入其他店铺');
    ok('履约列表按店铺筛选正常（' + fl2.total + ' 单，带 shopId）');

    // 4.7 订单状态页签：前端传 key（ship）或数字（1）都必须落到同一状态；
    // 历史故障是前端传 key、后端 Number('ship')=NaN，导致除「全部」外全是空表。
    const shipByKey = await call('GET', '/api/admin/order/list?status=ship&pageNum=1&pageSize=50', undefined, adminToken);
    const shipByNumber = await call('GET', '/api/admin/order/list?status=1&pageNum=1&pageSize=50', undefined, adminToken);
    assert.ok(shipByKey.total > 0, '待发货页签应有数据');
    assert.strictEqual(shipByKey.total, shipByNumber.total, '页签 key 与数字状态应返回同一批订单');
    assert.ok(shipByKey.list.every(function (o) { return o.status === 1; }), '待发货页签不得混入其他状态');
    ok('订单页签筛选正常：待发货 ' + shipByKey.total + ' 单，key/数字口径一致');

    // 4.8 门店/履约点联系信息格式校验
    const storePage = await call('GET', '/api/admin/store/list?pageNum=1&pageSize=1', undefined, adminToken);
    assert.ok(storePage.list[0], '应至少有一家农户店铺');
    const sampleStore = storePage.list[0];
    const badStorePhone = await expectCode('POST', '/api/admin/store/save', {
      storeId: sampleStore.storeId,
      storeName: sampleStore.storeName,
      dispatchContactName: '测试发货人',
      dispatchPhone: '1',
      dispatchRegion: '湖南省 长沙市',
      dispatchAddress: '测试发货地址 1 号',
    }, adminToken, 40030, '发货电话格式');
    assert.ok(/发货电话/.test(badStorePhone.message));
    const badPickupHours = await expectCode('POST', '/api/admin/pickup-point/save', {
      storeId: sampleStore.storeId,
      name: '格式校验履约点',
      pointType: 'pickup',
      contactName: '测试联系人',
      contactPhone: '13800138000',
      province: '湖南省',
      city: '长沙市',
      district: '岳麓区',
      address: '湖南省长沙市岳麓区麓谷大道 88 号',
      businessHours: '99点',
      status: 'active',
    }, adminToken, 40030, '履约点营业时间格式');
    assert.ok(/营业时间/.test(badPickupHours.message));
    ok('发货电话、履约点营业时间的非法格式均被服务端拒绝');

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

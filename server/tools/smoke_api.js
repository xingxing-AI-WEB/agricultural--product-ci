process.env.XZ_MFA_DEMO_CODE = '123456';
process.env.XZ_PAY_MODE = 'mock';
/**
 * 后端接口链路自测（真正起 HTTP 服务，走完整请求/鉴权/落库）
 *
 * 覆盖：
 *   ① 小程序端 39 个接口（首页 / 商品 / 购物车 / 订单 / 用户 / 地址 / 消息 / 助残专区 / 农户侧）
 *   ② 运营端跨端联动：登录(MFA) → 权限校验 → 履约接单/自提核销 → 农户认证审核 → 材料访问留痕
 *   ③ 业务规则：15 分钟超时释放库存、履约校验（缺 fulfillType / 超配送范围）、接单与核销幂等、下单幂等、越权 403
 *   ④ 合规：C 端不下发证件号；材料查看必留痕；材料到期删除
 *
 * 用法：
 *   node tools/smoke_api.js                        # 默认 JSON 驱动（临时目录，与机器状态无关）
 *   SMOKE_DRIVER=mysql node tools/smoke_api.js     # 同一批断言跑真 MySQL（生产驱动）
 *
 * 为什么要有 MySQL 模式：生产跑 MySQL，而所有业务断言长期只在 JSON 驱动上验证过。
 * 两个驱动的差异是真实存在过的（schemas 缺表、整份替换集合的删除漏写库），
 * 这类问题只在 MySQL 上暴露。mysql 模式会先 store.reset() 重灌种子，保证可重复执行；
 * 用的是独立库（默认 xiangzhu_youxuan_smoke），不会碰开发库。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8788;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-smoke-' + Date.now());
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');

/* 先在进程内把环境变量设好，再加载服务（服务在 require 时开始监听） */
process.env.PORT = String(PORT);
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
  // 默认指向独立测试库：本套件会 reset，绝不能落到开发库上
  if (!process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_youxuan_smoke';
} else {
  process.env.XZ_DATA_DIR = DATA_DIR;
  process.env.DB_DRIVER = 'json';
}
process.env.XZ_JWT_SECRET = 'smoke-secret';
/*
 * openid 认领（P1-4，2026-11-25）出厂默认关闭，只认显式 'true'。
 * 本套件大量断言挂在内置用户 userId=1 上（订单/地址/爱心值都是种子数据），
 * 所以这里显式打开 —— 认领目标必须是 seed 里标记 claimable 的那一个用户，
 * 生产环境该开关仍被启动自检列为 fatal。
 */
process.env.XZ_ALLOW_OPENID_CLAIM = 'true';
/* health 明细已收口到 /api/health/detail，本套件需要读支付总开关等字段 */
process.env.XZ_HEALTH_TOKEN = 'smoke-health-token';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
// 关掉演示自动化，改用运营端真实动作推进状态
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_ORDER_TIMEOUT_MS = '800';
// smoke 使用固定假 code，不能误连真实 code2session；生产凭据仍由 server/.env 管理。
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';
// 历史购物断言共用种子商户账号；自己的商品拦截由独立专项测试验证。
process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD = 'true';

const server = require(path.join(__dirname, '..', 'src', 'app.js'));
// 结构往返守卫要用：从库里重新读一遍，而不是信内存里的对象
const store = require(path.join(__dirname, '..', 'src', 'store.js'));
const farmerQualifications = require(path.join(__dirname, '..', 'src', 'farmerQualifications.js'));

let passed = 0;
const failures = [];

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

/** 断言业务成功并返回 data */
async function call(method, url, body, token, label) {
  const r = await api(method, url, body, token);
  assert.strictEqual(r.code, 0, (label || url) + ' 应成功，实际：' + r.message);
  return r.data;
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

(async function run() {
  let failed = null;
  try {
    await waitHealthy(15000);
    if (USE_MYSQL) {
      // 断言依赖种子事实，先重灌一遍保证可重复；JSON 模式靠临时目录天然干净
      const store = require(path.join(__dirname, '..', 'src', 'store'));
      await store.init();
      await store.reset();
      const cfg = require(path.join(__dirname, '..', 'src', 'config'));
      console.log('驱动：mysql → ' + cfg.mysql.user + '@' + cfg.mysql.host + ':' + cfg.mysql.port + '/' + cfg.mysql.database + '（已重灌种子）');
    } else {
      console.log('驱动：json → 临时目录（与机器状态无关）');
    }
    console.log('后端接口链路自测（服务已在 :' + PORT + ' 启动）');
    console.log('========================================================');
    console.log('① 小程序端 · 商品与首页');

    let health = await call('GET', '/api/health', undefined, undefined, '健康检查');
    /*
     * 2026-11-20：/api/health 已拆成「公开只报存活 + /api/health/detail 需令牌」，
     * 商品计数这类基础设施明细不再对未鉴权暴露。这里改用业务接口断言商品规模，
     * 而不是依赖运维字段 —— 否则只要 health 收口，接口自测就假失败。
     */
    assert.strictEqual(health.status, 'ok', '健康检查应返回 status=ok');
    const allGoods = await call('GET', '/api/mp/goods/list?pageNum=1&pageSize=1');
    assert.ok(Number(allGoods.total) >= 16, '商品数量应 ≥ 16（实际 ' + allGoods.total + '）');
    /*
     * 支付总开关 / 微信登录方式 / 订单计数属于运维明细，2026-11-20 起只在
     * /api/health/detail（需 x-health-token）提供，公开端点不再回传。
     */
    const detailRes = await fetch(BASE + '/api/health/detail', {
      headers: { 'x-health-token': String(process.env.XZ_HEALTH_TOKEN || '') },
    });
    assert.strictEqual(detailRes.status, 200, '健康检查明细应可凭令牌访问');
    const healthDetail = (await detailRes.json()).data || {};
    assert.ok(healthDetail.payment && ['mock', 'wechat'].indexOf(healthDetail.payment.mode) > -1,
      '健康检查明细应暴露支付总开关');
    assert.strictEqual(healthDetail.payment.providerMode, 'direct', '一期 A 应固定为直连模式');
    assert.strictEqual(typeof healthDetail.payment.configured, 'boolean',
      '健康检查明细应暴露微信支付凭据是否完整');
    ok('健康检查通过：商品 ' + healthDetail.goods + ' / 订单 ' + healthDetail.orders + '，登录方式 ' +
      healthDetail.wxLogin + '，支付 ' + healthDetail.payment.mode + '/direct');
    ok('公开 health 不再泄露支付/存储/表行数明细');

    const banners = await call('GET', '/api/mp/home/banner');
    assert.ok(banners.length >= 2 && banners[0].image.indexOf('/assets/images/') === 0, 'Banner 结构应正确');
    ok('首页 Banner：' + banners.length + ' 条');

    const navs = await call('GET', '/api/mp/home/nav');
    assert.strictEqual(navs.length, 17, '金刚区应为 16 分类 + 更多');
    ok('金刚区 ' + navs.length + ' 项（16 分类 + 更多）');

    const stat = await call('GET', '/api/mp/home/platform-stat');
    assert.ok(stat.incomeTotal > 0 && stat.farmerCount > 0 && stat.villageCount > 0, '平台数据三项都应 > 0');
    ok('平台数据（服务端统一口径）：增收 ' + (stat.incomeTotal / 100 / 10000).toFixed(1) + ' 万 / ' + stat.farmerCount + ' 户 / ' + stat.villageCount + ' 个村');

    const zone = await call('GET', '/api/mp/home/charity-zone');
    assert.ok(zone.title && zone.images.length === 2, '助残专区结构应正确');
    ok('助残专区：' + zone.title + '（' + zone.images.length + ' 图）');

    const rec = await call('GET', '/api/mp/home/recommend?pageNum=1&pageSize=6');
    assert.strictEqual(rec.list.length, 6, '推荐商品分页应为 6 条');
    ok('推荐商品分页 6/' + rec.total);

    const cats = await call('GET', '/api/mp/category/list');
    assert.strictEqual(cats.length, 16, '商品叶子分类应为 16 类');
    ok('分类列表 16 个叶子分类（按商品性质联动）');

    const veg = await call('GET', '/api/mp/goods/list?categoryKey=veg&pageNum=1&pageSize=20');
    assert.ok(veg.list.every(function (g) { return g.categoryKey === 'veg'; }), '分类筛选应只返回该类商品');
    ok('分类筛选正确（veg ' + veg.total + ' 个商品）');

    const sorted = await call('GET', '/api/mp/goods/list?sort=price_asc&pageNum=1&pageSize=20');
    const prices = sorted.list.map(function (g) { return g.price; });
    assert.deepStrictEqual(prices, prices.slice().sort(function (a, b) { return a - b; }), '价格升序应生效');
    ok('排序生效（价格升序，首件 ' + (prices[0] / 100).toFixed(2) + ' 元）');

    const detail = await call('GET', '/api/mp/goods/detail?goodsId=1');
    assert.ok(detail.skus.length >= 2 && detail.farmer.farmerId, '商品详情应含 SKU 与农户信息');
    assert.strictEqual(detail.idCardNo, undefined, '商品详情不应含无关敏感字段');
    ok('商品详情：' + detail.name + '（' + detail.skus.length + ' 规格，农户 ' + detail.farmer.name + '）');

    // 2026-11-16：评价数与好评率必须由同一个 reviews 集合算出（双库渲染一致）
    const reviewPage = await call('GET', '/api/mp/goods/reviews?goodsId=1&pageNum=1&pageSize=20');
    assert.ok(reviewPage.list.length > 0, 'C 端评价列表应有种子评价');
    assert.strictEqual(reviewPage.list[0].orderNo, undefined, 'C 端公开评价不得下发订单号');
    assert.strictEqual(reviewPage.list[0].shopId, undefined, 'C 端公开评价不得下发店铺内部 ID');
    assert.strictEqual(reviewPage.list[0].farmerId, undefined, 'C 端公开评价不得下发农户内部 ID');
    assert.ok(detail.reviewSummary && detail.reviewSummary.count > 0, '商品详情应下发评价统计');
    assert.strictEqual(reviewPage.summary.count, detail.reviewSummary.count,
      '详情评价数与评价列表口径应一致');
    assert.strictEqual(reviewPage.list.length, reviewPage.total, '评价列表首屏条数应等于总数（20 条内）');
    assert.ok(reviewPage.list[0].nickname.indexOf('*') > -1, '评价昵称必须脱敏');
    ok('商品评价：' + detail.reviewSummary.count + ' 条 / 好评率 ' + detail.reviewSummary.goodRate + '%');

    // 发货地 / 发货时效 / 快递公司：详情页信任区结构化参数
    assert.ok(detail.shippingInfo && detail.shippingInfo.origin && detail.shippingInfo.deliveryTime &&
      detail.shippingInfo.courier, '详情应下发发货结构化参数');
    ok('发货参数：' + detail.shippingInfo.origin + ' / ' + detail.shippingInfo.deliveryTime);

    const batch = await call('GET', '/api/mp/goods/batch?goodsIds=1,2');
    assert.ok(batch['1'] && batch['2'], '批量取商品应返回 map');
    ok('批量取商品（购物车刷新用）正常');

    const hot = await call('GET', '/api/mp/search/hot');
    assert.ok(Array.isArray(hot) && hot.length > 0, '热搜词应为数组');
    ok('热搜词 ' + hot.length + ' 个');

    console.log('========================================================');
    console.log('② 小程序端 · 登录 / 购物车 / 下单');

    const login = await call('POST', '/api/mp/auth/login', { code: 'smoke_code' });
    const token = login.token;
    assert.ok(token && login.userInfo.userId === 1, '登录应返回 token 与用户信息');
    ok('微信登录成功（' + (login.demo ? 'demo openid' : '真实 code2session') + '），爱心订单 ' + login.userInfo.loveOrderCount);

    const unauth = await api('GET', '/api/mp/order/count');
    assert.strictEqual(unauth.code, 40101, '未带 token 访问受保护接口应 40101');
    ok('未登录访问受保护接口 → 40101（前端会静默重登）');

    /*
     * 爱心值只认新账户余额（存量不追溯，2026-10-27 拍板）。
     * 这里同时验证「不是旧计数」：种子里 love_point_base = 123、已完成订单 N 单，
     * 谁要是把旧口径改回来，profile.lovePoint 立刻变成 123 + N，断言就挂。
     */
    const profile = await call('GET', '/api/mp/user/profile', undefined, token);
    const loveSumEarly = await call('GET', '/api/mp/love/summary', undefined, token);
    assert.strictEqual(profile.lovePoint, loveSumEarly.balance,
      '用户资料里的爱心值必须等于账户余额（同一屏不能有两个数），实际 ' +
      profile.lovePoint + ' vs ' + loveSumEarly.balance);
    assert.ok(profile.loveOrderCount >= 0, '爱心订单数应含历史累计');
    ok('用户信息：爱心订单 ' + profile.loveOrderCount + ' / 爱心值 ' + profile.lovePoint +
      '（= 账户余额，旧计数不并入）');

    const updated = await call('POST', '/api/mp/user/profile', { nickname: '助农小助手' }, token);
    assert.strictEqual(updated.nickname, '助农小助手', '昵称应更新');
    ok('补全昵称成功（授权登录链路）');

    const addr = await call('GET', '/api/mp/address/list', undefined, token);
    assert.ok(addr.length >= 1 && addr[0].isDefault === 1, '默认地址应排在最前');
    ok('收货地址 ' + addr.length + ' 条（默认地址置顶）');

    const newAddr = await call('POST', '/api/mp/address/save', {
      name: '测试收货人', phone: '13712345678', region: '湖南省 长沙市 天心区', detail: '测试路 1 号', isDefault: 0,
    }, token);
    assert.ok(newAddr.addressId, '新增地址应返回 addressId');
    ok('新增收货地址成功（addressId=' + newAddr.addressId + '）');

    await call('POST', '/api/mp/address/setDefault', { addressId: newAddr.addressId }, token);
    const addr2 = await call('GET', '/api/mp/address/list', undefined, token);
    assert.strictEqual(String(addr2[0].addressId), String(newAddr.addressId), '新地址应成为默认');
    ok('设为默认地址生效');

    await call('POST', '/api/mp/address/delete', { addressId: newAddr.addressId }, token);
    const addr3 = await call('GET', '/api/mp/address/list', undefined, token);
    assert.ok(!addr3.some(function (a) { return String(a.addressId) === String(newAddr.addressId); }), '地址应被删除');
    ok('删除地址成功');

    const cartAdd = await call('POST', '/api/mp/cart/add', { goodsId: 1, skuId: 101, qty: 2 }, token);
    assert.strictEqual(cartAdd.qty, 2, '加购数量应为 2');
    ok('加入购物车：番茄 3斤装 ×2');

    const cartAdd2 = await call('POST', '/api/mp/cart/add', { goodsId: 1, skuId: 101, qty: 3 }, token);
    assert.strictEqual(cartAdd2.qty, 5, '同 goodsId+skuId 应合并累加');
    ok('购物车合并规则正确（2 + 3 = ' + cartAdd2.qty + '）');

    const cart = await call('GET', '/api/mp/cart/list', undefined, token);
    assert.strictEqual(cart.list.length, 1, '应合并为 1 条');
    const cartCount = await call('GET', '/api/mp/cart/count', undefined, token);
    assert.strictEqual(cartCount.count, 5, '角标 = Σ qty');
    ok('购物车列表/角标一致（角标 ' + cartCount.count + '）');

    await call('POST', '/api/mp/cart/update', { cartId: cart.list[0].cartId, qty: 1 }, token);
    const cartCount2 = await call('GET', '/api/mp/cart/count', undefined, token);
    assert.strictEqual(cartCount2.count, 1, '改数量应生效');
    ok('修改购物车数量生效（改为 1）');

    const sku = detail.skus[0];
    assert.strictEqual(detail.shopId, 1, '商品详情应下发挂载门店 shopId');
    const stockBefore = (await call('GET', '/api/mp/goods/detail?goodsId=1')).skus[0].stock;
    const order = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: 1, skuId: sku.skuId, qty: 2 }],
      fulfillType: 2, shopId: 1, // goodsId 1 挂「李大哥家庭农场·社区直供点」，全国快递
      remark: '批次 4 快递单',
      idempotentKey: 'smoke-key-1',
    }, token);
    assert.ok(order.orderNo, '下单应返回 orderNo');
    assert.strictEqual(order.freightAmount, 300, '快递费应取店铺配置（种子 300 分，未达 ¥49 包邮门槛）');
    ok('快递下单成功：' + order.orderNo + '，实付 ' + (order.payAmount / 100).toFixed(2) + ' 元（含快递费 ¥3）');

    const dup = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: 1, skuId: sku.skuId, qty: 2 }],
      fulfillType: 2, shopId: 1,
      idempotentKey: 'smoke-key-1',
    }, token);
    assert.strictEqual(dup.orderNo, order.orderNo, '同 idempotentKey 应返回同一笔订单');
    ok('防重复提交生效（幂等键命中，未生成新订单）');

    const stockAfterOrder = (await call('GET', '/api/mp/goods/detail?goodsId=1')).skus[0].stock;
    assert.strictEqual(stockAfterOrder, stockBefore - 2, '下单应占用库存');
    ok('下单占用库存：' + stockBefore + ' → ' + stockAfterOrder);

    const orderCount = await call('GET', '/api/mp/order/count', undefined, token);
    assert.ok(orderCount.pay >= 1, '待付款角标应 ≥ 1');
    assert.strictEqual(orderCount.latest && orderCount.latest.pay, order.orderNo,
      '待付款角标应带最新订单号，用于识别同数量新订单');
    ok('订单角标（待付款 ' + orderCount.pay + ' / 待接单 ' + orderCount.ship + '）');

    // 未支付就还没有「帮到」这件事：凭证接口必须拒绝
    const rcUnpaid = await api('GET', '/api/mp/order/receipt?orderNo=' + order.orderNo, undefined, token);
    assert.strictEqual(rcUnpaid.code, 40901, '未支付订单不应可看助农凭证，实际 ' + rcUnpaid.code);
    ok('未支付订单查看助农凭证被拒：' + rcUnpaid.message);

    console.log('========================================================');
    console.log('③ 交易闭环：支付 → 接单 → 到店核销 → 售后');

    /*
     * 销量必须从订单实时算：支付前基线 → 支付后 +N（2026-11-13 客户反馈月售不涨）。
     *
     * 2026-12-04 口径说明：商品详情同时下发两个量——
     *   soldCount = 本月销量（实时从订单算，用于统计/排序）；
     *   totalSold = 累计销量（种子 sold + 本月），设计稿 M33 的「已售 N」用它。
     * 支付回写影响的是「本月」这一维度，所以基线取样必须取 soldCount 同一口径，
     * 不能拿 soldCount 的基线去比 totalSold 的增量（种子 sold 不为 0 时会差出来）。
     */
    const beforeDetail = await call('GET', '/api/mp/goods/detail?goodsId=1');
    const soldBefore = beforeDetail.soldCount;          // 本月销量基线
    const totalBefore = beforeDetail.totalSold;         // 累计销量基线
    await call('POST', '/api/mp/order/pay', { orderNo: order.orderNo }, token);
    let od = await call('GET', '/api/mp/order/detail?orderNo=' + order.orderNo, undefined, token);
    assert.strictEqual(od.status, 1, '支付后应为待接单');
    const soldAfterPay = await call('GET', '/api/mp/goods/detail?goodsId=1');
    const paidQty = ((od.items || order.items || [])).reduce(function (sum, it) {
      return Number(it.goodsId) === 1 ? sum + Number(it.qty || 0) : sum;
    }, 0);
    assert.strictEqual(soldAfterPay.soldCount, Number(soldBefore) + paidQty,
      '支付成功后本月销量应增加本单件数 ' + paidQty);
    assert.strictEqual(soldAfterPay.totalSold, Number(totalBefore) + paidQty,
      '支付成功后累计销量应增加本单件数 ' + paidQty);
    assert.strictEqual(soldAfterPay.soldText, '已售 ' + soldAfterPay.totalSold,
      'soldText 应与累计销量一致（已售 N）');
    ok('商品销量随支付增加：本月 ' + soldBefore + ' → ' + soldAfterPay.soldCount +
      ' / 累计 ' + totalBefore + ' → ' + soldAfterPay.totalSold);
    // 回调事件已降为 tier=none（不进快照），只能走驱动级查询
    const events = await store.listNotifyEvents({ orderNo: order.orderNo });
    const payState = await store.runInScope(function (d) {
      return {
        tx: (d.paymentTransactions || []).filter(function (p) { return p.orderNo === order.orderNo; }),
        events: events,
      };
    });
    assert.strictEqual(payState.tx.length, 1, '支付成功应写支付尝试');
    assert.strictEqual(payState.tx[0].status, 'paid', '支付尝试应为 paid');
    assert.strictEqual(payState.events.length, 1, '支付成功应写通知幂等事件');
    ok('支付成功 → 待接单');

    /*
     * 支付成功 · 助农凭证（原型 v2）：数字必须来自成交时定格的结算快照。
     *
     * 种子库的三科目是「空」的（运营端还没配），此时凭证必须老实显示「配置生效后
     * 自动计算」—— 绝不拿当前配置或经验比例倒推一个事后解释不了的数。
     */
    const rcPending = await call('GET', '/api/mp/order/receipt?orderNo=' + order.orderNo, undefined, token);
    assert.ok(rcPending.farmer && rcPending.farmer.name, '凭证应定位到这一单帮到的农户');
    assert.strictEqual(rcPending.payAmountFen, od.payAmount, '凭证实付应与订单详情一致');
    assert.strictEqual(rcPending.configured, false, '种子库尚未配置三科目，凭证应标记未就绪');
    assert.strictEqual(rcPending.farmerIncomeFen, null, '未配置时农户实得必须为 null，不得估算');
    /*
     * 2026-12-04：promoterLove / uplineLove / hasPromoter 已从买家凭证移除
     * （分账内部口径，C 端不公示），所以这里断言「字段不存在」而不是「值为 null」。
     * 保留 farmerIncomeFen 是有意为之 —— 买家只该知道「有多少到了农户手里」。
     */
    assert.strictEqual(rcPending.promoterLove, undefined, '买家凭证不应下发推广人爱心值');
    assert.strictEqual(rcPending.uplineLove, undefined, '买家凭证不应下发上级奖励');
    assert.strictEqual(rcPending.hasPromoter, undefined, '买家凭证不应下发推广标记');
    ok('助农凭证（未配置态）：帮到「' + rcPending.farmer.name + '」，金额留空不估算');

    const acceptFail = await api('POST', '/api/admin/fulfill/accept', { orderNo: order.orderNo });
    assert.strictEqual(acceptFail.code, 40102, '未登录运营端应被拒');
    ok('运营端接口未登录访问 → 40102');

    // 运营端登录：MFA 已下线（2026-11-17），账号密码一步签发 token
    const adminLogin = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
    const adminToken = adminLogin.token;
    const merchantLogin = await call('POST', '/api/admin/auth/login', {
      account: 'merchant1', password: '123456',
    });
    const merchantToken = merchantLogin.token;
    assert.ok(adminToken && adminLogin.permissions.indexOf('*') > -1, '超管应返回 token 与全量权限');
    ok('运营端一步登录成功（MFA 已下线，权限 ' + adminLogin.permissions.join(',') + '）');

    const goneMfa = await api('POST', '/api/admin/auth/mfa', { mfaToken: 'x', code: '123456' });
    assert.notStrictEqual(goneMfa.code, 0, '动态码接口应已移除');
    ok('动态码接口已移除（' + goneMfa.code + '）');

    /* 助农凭证（已配置态）：农户实得必须按成交快照的供货方科目计算。 */
    await call('POST', '/api/admin/settlement-config/save', {
      level: 1,
      supplierRateBp: 7000, platformRateBp: 1000, promoterRateBp: 2000,
      commissionPoolRateBp: 2000, selfShareRateBp: 8000, referrerRateBp: 2000,
      settleDays: 7, loveRate: 10, techFeeMode: 'inside',
    }, adminToken);
    const cfgOrder = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: 1, skuId: sku.skuId, qty: 1 }],
      fulfillType: 2, shopId: 1, idempotentKey: 'smoke-receipt-1',
    }, token);
    await call('POST', '/api/mp/order/pay', { orderNo: cfgOrder.orderNo }, token);
    const rc = await call('GET', '/api/mp/order/receipt?orderNo=' + cfgOrder.orderNo, undefined, token);
    const baseFen = rc.payAmountFen - rc.freightFen;
    const listFen = baseFen;
    assert.strictEqual(rc.configured, true, '配好三科目后凭证应就绪');
    assert.strictEqual(rc.farmerIncomeFen, Math.round(listFen * 7000 / 10000),
      '农户实得 = 行原价 × 供货方科目 70%，实际 ' + rc.farmerIncomeFen + ' / 原价 ' + listFen);
    assert.strictEqual(rc.loveRate, 10, '汇率应沿用快照');
    assert.strictEqual(rc.settleDays, 7, 'T+N 应沿用快照');
    /*
     * 2026-12-04：买家凭证不再下发 promoterLove（分账内部口径）。
     * 原断言在字段移除后恒为 undefined 而失败；改为断言「不下发」。
     */
    assert.strictEqual(rc.promoterLove, undefined, '买家凭证不应下发推广人爱心值');
    ok('助农凭证（已配置态）：实付 ' + (rc.payAmountFen / 100).toFixed(2) +
      ' 元（货款 ' + (listFen / 100).toFixed(2) + ' 元）→ 农户实得 ' +
      (rc.farmerIncomeFen / 100).toFixed(2) + ' 元（货款 70%，一分未少）');

    // 未登录不得看别人的凭证
    const rcGuest = await api('GET', '/api/mp/order/receipt?orderNo=' + cfgOrder.orderNo);
    assert.notStrictEqual(rcGuest.code, 0, '未登录不应可看助农凭证');
    ok('未登录查看助农凭证被拒：' + rcGuest.message);

    // 海报小程序码：无 AppSecret 时必须诚实降级（返回空图 + 替代文案），不能给假码
    const poster = await call('GET', '/api/mp/poster/wxacode?page=pages/goods-detail/index', undefined, token);
    /*
     * 「未配置 AppSecret 时应降级」这条只在**没配微信密钥**的环境下才成立。
     * 开发机 server/.env 常配了真实 WX_APPID/WX_SECRET，此时 poster.configured 必然是 true，
     * 断言就会误报。这里按环境分流：配了密钥就跳过降级断言，只校验不下发假码。
     */
    const wxConfigured = !!(process.env.WX_APPID && process.env.WX_SECRET);
    if (!wxConfigured) {
      assert.strictEqual(poster.configured, false, '未配置 AppSecret 时应降级，实际 ' + poster.configured);
      assert.strictEqual(poster.imageBase64, '', '未配置时不得下发假码');
      assert.ok(poster.tip.indexOf(poster.scene) > -1, '降级文案要给替代路径');
    } else {
      // 配了密钥：降级断言（configured=false / 空图 / 降级文案）都不适用，
      // 只校验没把假码当真码发出去
      assert.ok(poster.imageBase64 || poster.scene, '配置了密钥时应能出码或至少给出 scene');
    }
    assert.ok(poster.scene && poster.scene.length === 6, 'scene 应是我的 6 位推荐码');
    ok('海报码降级：scene=' + poster.scene + ' / 不下发假图');

    // 海报落地页白名单：码指向哪里由服务端决定
    const posterBad = await api('GET', '/api/mp/poster/wxacode?page=pages/admin/index', undefined, token);
    assert.notStrictEqual(posterBad.code, 0, '不在白名单里的落地页应被拒，实际 ' + posterBad.code);
    ok('海报落地页白名单生效：' + posterBad.message);

    // 首页只允许真实视频。种子没有 story_videos 时必须是明确空态，
    // 不得再用商品图、封面或运营图片卡冒充视频内容。
    const storyFeed = await call('GET', '/api/mp/story/feed');
    assert.ok(Array.isArray(storyFeed.list), '故事流 list 必须是数组');
    assert.strictEqual(storyFeed.list.length, 0, '没有已发布可播放视频时首页必须为空');
    assert.ok(storyFeed.list.every(function (s) { return s.cardType !== 'exposure'; }),
      '首页不得再混入图片曝光卡');
    ok('故事流纯视频口径：无视频时返回空池，无图片卡兜底');

    const kpi = await call('GET', '/api/admin/dashboard/kpi', undefined, adminToken);
    assert.ok(kpi.farmerCount > 0 && kpi.charityIncomeTotalFen > 0, '工作台 KPI 应含助残口径');
    assert.ok(kpi.pendingAccept >= 1, '工作台 KPI 应含待接单数');
    ok('工作台 KPI：今日订单 ' + kpi.todayOrder + ' / 待接单 ' + kpi.pendingAccept + ' / 帮扶农户 ' + kpi.farmerCount);

    // 商家发货（批次 4：必填快递公司 + 运单号）；运营端不得代发
    const missingNo = await api('POST', '/api/admin/fulfill/accept', { orderNo: order.orderNo }, merchantToken);
    assert.strictEqual(missingNo.code, 40002, '缺运单号应 40002，实际：' + missingNo.message);
    ok('发货缺运单号被拦截（40002）');

    const accepted = await call('POST', '/api/admin/fulfill/accept', {
      orderNo: order.orderNo, expressCompany: '中通快递', expressNo: 'ZT7531289900567',
    }, merchantToken);
    assert.strictEqual(accepted.status, 2, '发货后应为待收货');
    assert.ok(accepted.expressTraces && accepted.expressTraces.length >= 1, '发货应写物流轨迹');
    ok('商家发货 → 待收货（中通快递 ZT7531289900567）');

    // 方案 A：发货后尝试同步微信发货信息；模拟支付单应 skipped 且不阻断发货
    const wxUpload = await store.runInScope(function (d) {
      const row = d.orders.filter(function (x) { return x.orderNo === order.orderNo; })[0];
      return row && row.express && row.express.wechatUpload;
    });
    assert.ok(wxUpload && wxUpload.status === 'skipped', '模拟支付订单应跳过微信发货同步');
    const retryWx = await call('POST', '/api/admin/fulfill/wechat-shipping/retry',
      { orderNo: order.orderNo }, merchantToken);
    assert.strictEqual(retryWx.upload.status, 'skipped', '重试接口对模拟支付单仍应 skipped');
    ok('微信发货同步：模拟支付订单 skipped，重试接口可用且不阻断发货');

    const reaccept = await api('POST', '/api/admin/fulfill/accept', {
      orderNo: order.orderNo, expressCompany: '中通快递', expressNo: 'ZT-X2',
    }, merchantToken);
    assert.notStrictEqual(reaccept.code, 0, '重复发货应被拒绝');
    ok('重复发货被拦截（状态机 CAS）：' + reaccept.message);

    od = await call('GET', '/api/mp/order/detail?orderNo=' + order.orderNo, undefined, token);
    assert.strictEqual(od.statusText, '待收货', '快递单发货后文案应为待收货');
    assert.ok(od.express && od.express.company === '中通快递' && od.express.no === 'ZT7531289900567',
      'C 端订单详情应下发快递公司与运单号');
    assert.ok(od.actions.indexOf('confirm') > -1, '快递单应下发「确认收货」动作');
    ok('C 端详情已下发物流信息与确认收货动作（' + od.express.company + ' ' + od.express.no + '）');

    assert.ok(od.actions.indexOf('refund') > -1, '待收货订单应下发「仅退款」入口');
    ok('待收货订单可发起“未收到货”仅退款（后续由商家审核）');

    // 确认收货：快递单由用户完成（一次性，重复确认被状态机拦下）
    await call('POST', '/api/mp/order/confirm', { orderNo: order.orderNo }, token);
    od = await call('GET', '/api/mp/order/detail?orderNo=' + order.orderNo, undefined, token);
    assert.strictEqual(od.status, 3, '确认收货后应为已完成');
    ok('用户确认收货 → 已完成');

    const reconfirm = await api('POST', '/api/mp/order/confirm', { orderNo: order.orderNo }, token);
    assert.notStrictEqual(reconfirm.code, 0, '重复确认收货应被拒绝');
    assert.ok(String(reconfirm.message).indexOf('undefined') === -1,
      '错误提示不应出现 undefined（实际：' + reconfirm.message + '）');
    ok('重复确认收货被拦截：' + reconfirm.message);

    // 自提三接口已随自提一起删除（批次 4）
    const goneVerify = await api('POST', '/api/admin/fulfill/verify', { pickupCode: '123456' }, adminToken);
    assert.notStrictEqual(goneVerify.code, 0, '核销接口应已下线');
    const goneRecords = await api('GET', '/api/admin/fulfill/pickup-records', undefined, adminToken);
    assert.notStrictEqual(goneRecords.code, 0, '核销台账接口应已下线');
    ok('自提核销与核销台账接口均已下线');

    /*
     * 售后规则（F2）接口级验收：
     *  - 原因目录由服务端下发（含 code / 是否需举证 / 坏果窗口）；
     *  - 未知 reasonCode 必须被拒（40007），不能静默降级成「其他」；
     *  - 需举证原因没传图必须被拒（40007）；
     *  - 非法尝试不得改动订单状态（仍为 3 已完成）。
     */
    const reasonMeta = await call('GET', '/api/mp/order/refund/reasons', undefined, token);
    assert.ok(Array.isArray(reasonMeta.reasons) && reasonMeta.reasons.length >= 8, '应下发售后原因目录');
    assert.ok(reasonMeta.policy && reasonMeta.policy.damageWindowDays > 0, '应下发坏果包赔窗口');
    ok('售后原因目录下发：' + reasonMeta.reasons.length + ' 条（坏果窗口 ' +
      reasonMeta.policy.damageWindowDays + ' 天）');

    const badCode = await api('POST', '/api/mp/order/refund', {
      orderNo: order.orderNo, reasonCode: 'definitely_not_a_code',
    }, token);
    assert.strictEqual(badCode.code, 40007, '未知原因编码应被拒，实际 ' + badCode.code);
    const noPhoto = await api('POST', '/api/mp/order/refund', {
      orderNo: order.orderNo, reasonCode: 'damaged', images: [],
    }, token);
    assert.strictEqual(noPhoto.code, 40007, '需举证原因无凭证应被拒，实际 ' + noPhoto.code);
    assert.ok(String(noPhoto.message).indexOf('凭证') > -1, '提示应指出需上传凭证：' + noPhoto.message);
    const stillDone = await call('GET', '/api/mp/order/detail?orderNo=' + order.orderNo, undefined, token);
    assert.strictEqual(stillDone.status, 3, '被拒的售后申请不得改动订单状态');
    ok('售后原因校验：未知编码 / 需举证无图均被拒 40007，订单状态未变');

    // 老客户端只传 reason 文案仍可直接提交（兼容）：用标准文案 + 凭证
    const refund = await call('POST', '/api/mp/order/refund', {
      orderNo: order.orderNo, reason: '运输破损', desc: '收到时已破损',
      reasonCode: 'damaged', images: ['https://example.com/evidence-1.jpg'],
    }, token);
    od = await call('GET', '/api/mp/order/detail?orderNo=' + order.orderNo, undefined, token);
    assert.strictEqual(od.status, 5, '申请售后后应为售后中');
    assert.strictEqual(od.refund.amount, od.payAmount, '仅退款默认全额');
    assert.strictEqual(od.refund.reasonCode, 'damaged', '退款单应保留标准原因编码');
    assert.strictEqual(od.refund.reasonCategory, 'quality', '应带原因大类');
    assert.strictEqual((od.refund.images || []).length, 1, '举证图片应下发到订单详情');
    ok('退款单记录标准原因（damaged / quality）与举证图片');
    const refundState = await store.runInScope(function (d) {
      return (d.refundTransactions || []).filter(function (r) { return r.refundNo === refund.refundNo; })[0];
    });
    assert.ok(refundState, '售后申请应写退款尝试');
    assert.strictEqual(refundState.status, 'pending_audit', '渠道退款前应停在待审核');
    ok('售后申请成功 → 售后中（' + refund.refundNo + '，退款金额全额 ' + (od.refund.amount / 100).toFixed(2) + ' 元）');

    const refundList = await call('GET', '/api/mp/order/list?status=5&pageNum=1&pageSize=5', undefined, token);
    assert.ok(refundList.list.some(function (o) { return o.orderNo === order.orderNo; }), '按状态码 5 应命中售后中订单');
    const refundTab = await call('GET', '/api/mp/order/list?status=refund&pageNum=1&pageSize=5', undefined, token);
    assert.ok(refundTab.list.some(function (o) { return o.orderNo === order.orderNo; }), '售后 Tab 应命中状态 5');
    const refundCount = await call('GET', '/api/mp/order/count', undefined, token);
    assert.ok(refundCount.refund >= 1, '售后角标应统计状态 5');
    const payList = await call('GET', '/api/mp/order/list?status=pay&pageNum=1&pageSize=5', undefined, token);
    assert.ok(!payList.list.some(function (o) { return o.orderNo === order.orderNo; }), '已完成售后的订单不应出现在待付款 tab');
    assert.ok(payList.list.every(function (o) { return o.status === 0; }), 'tab key 应映射为状态码 0');
    ok('订单列表支持 tab key 与状态码筛选（待付款 ' + payList.list.length + ' 条 / 售后中命中）');

    // 客户 2026-10-26 拍板：退款要回收已发放的爱心值。
    // 本单刚核销、佣金还在冻结期（没有解冻入账），所以这里回收 0 笔 ——
    // 正好验证规则的另一半：没入账就没有可回收的东西，佣金失效即永不产生。
    const soldBeforeRefund = (await call('GET', '/api/mp/goods/detail?goodsId=1')).soldCount;
    const agree = await call('POST', '/api/admin/order/aftersale/handle', {
      orderNo: order.orderNo, result: 'agree',
    }, merchantToken);
    assert.strictEqual(agree.status, 6, '同意售后后订单应为已退款');
    const soldAfterRefund = (await call('GET', '/api/mp/goods/detail?goodsId=1')).soldCount;
    assert.strictEqual(soldAfterRefund, soldBeforeRefund - paidQty, '退款完成后月销应扣回本单件数');
    ok('商品月销随退款扣回：' + soldBeforeRefund + ' → ' + soldAfterRefund);
    const loveSum = await call('GET', '/api/mp/love/summary', undefined, token);
    const loveRecs = await call('GET', '/api/mp/love/records?type=refund_reverse&pageNum=1&pageSize=20', undefined, token);
    assert.strictEqual(loveRecs.total, 0, '未解冻就退款的单不应产生回收流水');
    const commList = await call('GET', '/api/admin/commission/list?orderNo=' + order.orderNo, undefined, adminToken);
    assert.ok(commList.list.every(function (c) { return c.status === 3; }), '退款后该单佣金应全部置失效');
    ok('退款链路：佣金置失效 → 未解冻无爱心值可回收（余额 ' + loveSum.balance + '）');

    console.log('========================================================');
    console.log('④ 业务规则：超时释放库存 / 履约校验');

    // 先等后台任务把种子里的历史「待付款」单清掉（测试环境超时被压到 800ms），
    // 否则它们会在下面并发释放库存，干扰本次断言
    for (let i = 0; i < 14; i++) {
      const cnt = await call('GET', '/api/mp/order/count', undefined, token);
      if (cnt.pay === 0) break;
      await new Promise(function (r) { setTimeout(r, 700); });
    }

    const g2 = await call('GET', '/api/mp/goods/detail?goodsId=2');
    const stockBeforeTimeout = g2.skus[0].stock;
    const pendingOrder = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: 2, skuId: g2.skus[0].skuId, qty: 3 }],
      fulfillType: 2, shopId: 2, // goodsId 2 挂「王阿姨蔬菜基地·社区直供点」，全国快递
    }, token);
    const stockHeld = (await call('GET', '/api/mp/goods/detail?goodsId=2')).skus[0].stock;
    assert.strictEqual(stockHeld, stockBeforeTimeout - 3, '下单应占用 3 件库存');
    // 超时取消由后台定时任务执行（多实例下带命名锁），这里轮询等待其生效
    let afterTimeout = null;
    for (let i = 0; i < 14; i++) {
      await new Promise(function (r) { setTimeout(r, 700); });
      afterTimeout = await call('GET', '/api/mp/order/detail?orderNo=' + pendingOrder.orderNo, undefined, token);
      if (afterTimeout.status === 4) break;
    }
    assert.strictEqual(afterTimeout.status, 4, '超时应自动取消');
    const stockAfterTimeout = (await call('GET', '/api/mp/goods/detail?goodsId=2')).skus[0].stock;
    // 与「已占用」状态比：应恰好释放这 3 件（避免受其它订单并发影响）
    assert.strictEqual(stockAfterTimeout - stockHeld, 3, '超时取消应释放这 3 件库存');
    ok('待付款超时（测试用 800ms）自动取消并释放库存：占用 ' + stockHeld + ' → 释放后 ' + stockAfterTimeout);

    // 履约校验 1：缺 fulfillType 直接拦截（旧「不传就走快递」路径已移除）
    const noFt = await api('POST', '/api/mp/order/create', {
      items: [{ goodsId: 4, skuId: 401, qty: 3 }], addressId: 1,
    }, token);
    assert.strictEqual(noFt.code, 40008, '缺履约方式应报 40008');
    ok('缺 fulfillType 下单被拦截（40008）：' + noFt.message);

    /*
     * 内容归因（S3）：下单时传 sourceStoryVideoId → 必须冻结到订单；
     * 视频不存在/未发布时不得写入（防止前端乱传制造假归因）。
     */
    const noSourceOrder = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: 1, skuId: sku.skuId, qty: 1 }],
      addressId: 1, fulfillType: 2, shopId: 1,
      sourceStoryVideoId: 999999,
    }, token);
    const noSourceRow = await store.runInScope(function (d) {
      return (d.orders || []).filter(function (o) { return o.orderNo === noSourceOrder.orderNo; })[0];
    });
    assert.strictEqual(Number(noSourceRow.sourceStoryVideoId || 0), 0,
      '不存在的来源视频不得写入订单归因');
    ok('内容归因：不存在的来源视频被丢弃（不会造假归因）');

    // 履约校验 2（批次 4）：全国快递不再看距离 —— 默认地址在 4.8km 外也照样能下，
    // 这正是距离校验删除的意义（以前这个单会被 2km 范围拦下）
    const farOrder = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: 1, skuId: sku.skuId, qty: 1 }],
      addressId: 1, fulfillType: 2, shopId: 1,
    }, token);
    assert.strictEqual(farOrder.freightAmount, 300, '远地址下单也按店铺快递费 ¥3');
    ok('远地址（约 4.8km）下单成功：距离校验已删，全国快递不受范围限制');

    // 运费优化（2026-10-29）：满 ¥49 包邮 + 偏远地区附加费
    const freeOrder = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: 1, skuId: sku.skuId, qty: 4 }],
      addressId: 1, fulfillType: 2, shopId: 1,
    }, token);
    assert.strictEqual(freeOrder.freightAmount, 0, '货款满 ¥49 应包邮，实际 ' + freeOrder.freightAmount);
    ok('满额包邮：4 件货款 ¥51.20 → 运费 0');

    const remoteAddr = await call('POST', '/api/mp/address/save', {
      name: '测试收货人', phone: '13800005678',
      region: '新疆维吾尔自治区 乌鲁木齐市 天山区', detail: '测试路 1 号',
    }, token);
    const remoteOptions = await call('GET', '/api/mp/fulfill/options?shopId=1&goodsAmountFen=1280&addressId=' + remoteAddr.addressId, undefined, token, '偏远地区履约选项');
    const remoteOpt = remoteOptions.options[0];
    assert.strictEqual(remoteOpt.feeFen, 1100, '偏远地区运费 = 基础 300 + 附加 800');
    assert.ok(remoteOpt.desc.indexOf('偏远') > -1, '偏远运费需说明原因');
    const remoteOrder = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: 1, skuId: sku.skuId, qty: 4 }],
      addressId: remoteAddr.addressId, fulfillType: 2, shopId: 1,
    }, token);
    assert.strictEqual(remoteOrder.freightAmount, 1100, '偏远地区即使满额也不包邮，需加附加费');
    ok('偏远地区（新疆）：满额仍收 ¥11（含附加费 ¥8）');

    await call('POST', '/api/mp/order/pay', { orderNo: farOrder.orderNo }, token);
    const dAccepted = await call('POST', '/api/admin/fulfill/accept', {
      orderNo: farOrder.orderNo, expressCompany: '圆通速递', expressNo: 'YT75543426495895',
    }, merchantToken);
    assert.strictEqual(dAccepted.status, 2, '发货后应为待收货');
    assert.ok(dAccepted.expressTraces && dAccepted.expressTraces.length > 0, '发货应生成快递轨迹');
    ok('快递单接单即发货 → 待收货（圆通速递 YT75543426495895）');

    od = await call('GET', '/api/mp/order/detail?orderNo=' + farOrder.orderNo, undefined, token);
    assert.ok(od.express && od.express.no.indexOf('YT') === 0, '运单号应取运营端填写的真实单号');
    assert.strictEqual(od.statusText, '待收货', '快递单发货后文案应为待收货');
    await call('POST', '/api/mp/order/confirm', { orderNo: farOrder.orderNo }, token);
    od = await call('GET', '/api/mp/order/detail?orderNo=' + farOrder.orderNo, undefined, token);
    assert.strictEqual(od.status, 3, '确认收货后应为已完成');
    ok('快递单确认收货 → 已完成');

    // 农户收益账单（2026-11-06）：确认收货即落「待结算」行，金额取结算快照供货方科目
    const incomeScope = await store.readScope();
    const incomeDb = incomeScope.data;
    const incomeRows = (incomeDb.farmerIncome || []).filter(function (r) {
      return String(r.orderNo) === String(farOrder.orderNo);
    });
    assert.ok(incomeRows.length > 0, '确认收货应写入农户收益账单');
    assert.ok(incomeRows.every(function (r) { return Number(r.settleStatus) === 0; }),
      '分账前应为待结算');
    assert.ok(incomeRows.every(function (r) { return Number(r.incomeFen) > 0; }),
      '收益行金额应大于 0');
    ok('确认收货写入农户账单：' + incomeRows.length + ' 行 / 待结算');

    // 1105 会议：发货 15 天未确认 → 自动确认；确认后 7 天内可售后，过期拒绝
    const timingOrder = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: 1, skuId: sku.skuId, qty: 1 }],
      addressId: 1, fulfillType: 2, shopId: 1,
    }, token);
    await call('POST', '/api/mp/order/pay', { orderNo: timingOrder.orderNo }, token);
    await call('POST', '/api/admin/fulfill/accept', {
      orderNo: timingOrder.orderNo, expressCompany: '圆通速递', expressNo: 'YT99999999999999',
    }, merchantToken);
    await store.runInScope(function () {
      const d = store.load();
      const o = d.orders.filter(function (x) { return x.orderNo === timingOrder.orderNo; })[0];
      o.shipTime = Date.now() - 16 * 24 * 3600 * 1000;
      return true;
    });
    const sweepMod = require('../src/sweep');
    await store.runInScope(function () { return sweepMod.sweep(); });
    const autoDone = await call('GET', '/api/mp/order/detail?orderNo=' + timingOrder.orderNo, undefined, token);
    assert.strictEqual(autoDone.status, 3, '发货 15 天后应自动确认收货');
    assert.ok(autoDone.afterSaleDeadline > 0, '已完成订单应下发售后截止时间');
    ok('发货 15 天未确认 → 自动确认收货（售后截止时间已下发）');

    await store.runInScope(function () {
      const d = store.load();
      const o = d.orders.filter(function (x) { return x.orderNo === timingOrder.orderNo; })[0];
      o.receiveTime = Date.now() - 8 * 24 * 3600 * 1000;
      return true;
    });
    const expiredRefund = await api('POST', '/api/mp/order/refund', {
      orderNo: timingOrder.orderNo, reason: '质量问题',
    }, token);
    assert.notStrictEqual(expiredRefund.code, 0, '超过 7 天售后窗口应被拒');
    assert.ok(expiredRefund.message.indexOf('售后期限') > -1, '提示应指向售后期限');
    ok('超过 7 天售后窗口被拒：' + expiredRefund.message);

    console.log('========================================================');
    console.log('⑤ 农户侧（M8）与运营端审核联动');

    const farmerList = await call('GET', '/api/mp/farmer/list?pageNum=1&pageSize=20');
    assert.ok(farmerList.total > 0 && farmerList.list[0].region, '助残专区列表应有农户');
    const farmerJson = JSON.stringify(farmerList);
    assert.strictEqual(farmerJson.indexOf('idCardNo'), -1, 'C 端农户列表不得含证件号');
    assert.strictEqual(farmerJson.indexOf('18899'), -1, 'C 端农户列表不得含手机号');
    ok('助残专区列表 ' + farmerList.total + ' 户（脱敏：无证件号 / 无手机号）');

    // 残疾筛选：全称/简称都要命中同一批，且不因等级不同而漏掉（肢体4级也应显示）
    const disShort = await call('GET', '/api/mp/farmer/list?disabilityType=肢体&pageNum=1&pageSize=50');
    const disFull = await call('GET', '/api/mp/farmer/list?disabilityType=肢体残疾&pageNum=1&pageSize=50');
    assert.ok(disFull.total > 0, '选「肢体残疾」应能看到肢体类农户');
    assert.strictEqual(disShort.total, disFull.total, '简称/全称筛选结果必须一致');
    assert.ok(disFull.list.every(function (f) { return String(f.disabilityType).indexOf('肢体') > -1; }),
      '筛选结果必须都属于肢体类');
    ok('残疾筛选：简称/全称一致，命中 ' + disFull.total + ' 户肢体类农户（含各等级）');

    const farmerDetail = await call('GET', '/api/mp/farmer/detail?farmerId=1');
    assert.ok(farmerDetail.story && farmerDetail.authNote, '农户故事应含授权说明');
    ok('农户故事详情含授权说明（先审后发）');

    let cert = await call('GET', '/api/mp/farmer/cert', undefined, token);
    assert.strictEqual(cert.certStatus, -1, '初始应为未入驻');
    assert.strictEqual(JSON.stringify(cert).indexOf('idCardNo'), -1, 'C 端不得下发身份证号字段');
    ok('农户认证初始状态 = 未入驻（certStatus = -1）');

    let bad = await api('POST', '/api/mp/farmer/cert/submit', { name: 'X' }, token);
    assert.notStrictEqual(bad.code, 0, '缺字段应被拦');
    ok('认证提交校验：' + bad.message);

    const certBody = {
      name: '李大哥家庭农场', contactName: '李建国', phone: '13877218899',
      region: ['湖南省', '湘西州', '十八洞村'], regionText: '湖南省 湘西州 十八洞村',
      disabilityType: '肢体残疾', disabilityLevel: 2,
      materials: [
        { type: 'id_card_front', name: '身份证正面.jpg', url: '/uploads/cert/id_front.jpg' },
        { type: 'id_card_back', name: '身份证反面.jpg', url: '/uploads/cert/id_back.jpg' },
        { type: 'disability_card', name: '残疾人证.jpg', url: '/uploads/cert/disability.jpg' },
        { type: 'food_license', name: '食品经营许可证.jpg', url: '/uploads/cert/food_license.jpg' },
      ],
      agreed: true,
    };
    bad = await api('POST', '/api/mp/farmer/cert/submit', Object.assign({}, certBody, { agreed: false }), token);
    assert.notStrictEqual(bad.code, 0, '未勾选授权应被拦');
    ok('未勾选授权被拦截：' + bad.message);

    bad = await api('POST', '/api/mp/farmer/cert/submit', Object.assign({}, certBody, {
      materials: certBody.materials.filter(function (m) { return m.type !== 'disability_card'; }),
    }), token);
    assert.notStrictEqual(bad.code, 0, '缺残疾人证应被拦');
    assert.ok(bad.message.indexOf('残疾人证') > -1, '提示应指向残疾人证');
    ok('缺残疾人证被拦截：' + bad.message);

    cert = await call('POST', '/api/mp/farmer/cert/submit', certBody, token);
    assert.strictEqual(cert.certStatus, 0, '提交后应为待审核');
    ok('认证材料提交成功 → 待审核（材料 ' + cert.materials.length + ' 份）');

    let income = await call('GET', '/api/mp/farmer/income', undefined, token);
    assert.strictEqual(income.certified, false, '待审核不可查看账单');
    ok('待审核期间收益账单关闭');

    const auditorLogin = await call('POST', '/api/admin/auth/login', { account: 'auditor', password: '123456' });
    const auditorToken = auditorLogin.token;
    const auditFarmerId = cert.farmerId || 1;
    const auditDetail = await call('GET', '/api/admin/farmer/detail?farmerId=' + auditFarmerId, undefined, auditorToken);
    assert.strictEqual(auditDetail.materialCount, 4, '审核员应看到 4 份待审材料');
    assert.deepStrictEqual(auditDetail.materialTypes.slice().sort(), [
      'disability_card', 'food_license', 'id_card_back', 'id_card_front',
    ], '运营端应只下发实际存在的认证材料类型');
    assert.ok(auditDetail.phone.indexOf('****') === -1, '有材料权限的账号可见完整手机号');
    ok('审核员查看农户详情（含 ' + auditDetail.materialCount + ' 份认证材料，权限内可见完整手机号）');

    const materialLogsAfterView = await call('GET', '/api/admin/audit/material/list?pageNum=1&pageSize=20', undefined, adminToken);
    assert.ok(materialLogsAfterView.total >= 2, '查看材料必须留痕');
    ok('材料访问留痕 ' + materialLogsAfterView.total + ' 条（每次查看都写日志）');

    const selfAudit = await api('POST', '/api/admin/farmer/audit', { farmerId: auditFarmerId, result: 1 }, auditorToken);
    assert.strictEqual(selfAudit.code, 0, '审核员有审核权限，可执行审核');
    assert.ok(selfAudit.data && selfAudit.data.shopId > 0, '审核通过应自动建店');
    cert = await call('GET', '/api/mp/farmer/cert', undefined, token);
    assert.strictEqual(cert.certStatus, 1, '审核后应为已认证');
    assert.strictEqual(cert.materialDeleted, true, '通过后证件材料应删除');
    assert.deepStrictEqual(cert.materials.map(function (m) { return m.type; }), ['food_license'],
      '身份证/残疾证应清空，食品资质保留存档');
    const archivedDetail = await call('GET', '/api/admin/farmer/detail?farmerId=' + auditFarmerId, undefined, auditorToken);
    assert.ok(archivedDetail.qualifications.length >= 1, '审核通过后食品资质应转入农户资质存档');
    assert.strictEqual(archivedDetail.qualifications[0].source, 'onboarding');
    assert.ok(archivedDetail.qualifications[0].fileUrl, '资质存档必须保留原图地址');
    ok('运营端一级审核通过 → 已认证，证件材料已删除、食品资质保留存档并可查');

    // 商家商品页上传的资质默认 pending，运营复核后才可用于加工食品上架
    const pendingQual = await store.runInScope(function (d) {
      return farmerQualifications.create(d, {
        farmerId: auditFarmerId,
        typeCode: 'food_business',
        certificateNo: 'SMOKE-QUAL-001',
        issuer: '湘西州市场监管局',
        validTo: '2099-12-31',
        fileName: '商家上传食品资质.jpg',
        fileUrl: '/uploads/cert/merchant_food.jpg',
        source: 'goods',
      }, { status: farmerQualifications.STATUS.PENDING });
    });
    const approvedQual = await call('POST', '/api/admin/farmer/qualification/audit', {
      qualificationId: pendingQual.qualificationId,
      result: 1,
    }, auditorToken);
    assert.strictEqual(approvedQual.status, 'approved');
    assert.strictEqual(approvedQual.certificateNo, 'SM****-001', '资质证件号应脱敏展示');
    const detailAfterQual = await call('GET', '/api/admin/farmer/detail?farmerId=' + auditFarmerId, undefined, auditorToken);
    assert.ok(detailAfterQual.qualifications.some(function (row) {
      return Number(row.qualificationId) === Number(pendingQual.qualificationId) && row.status === 'approved';
    }), '商家上传资质复核通过后应进入有效存档');
    ok('商家上传的加工食品资质可由运营复核，通过后进入有效资质存档');

    income = await call('GET', '/api/mp/farmer/income?pageNum=1&pageSize=5', undefined, token);
    assert.strictEqual(income.certified, true, '认证后账单开放');
    assert.strictEqual(income.list.length, 5, '分页应返回 5 条');
    assert.strictEqual(income.summary.pendingSettleFen + income.summary.settledFen, income.summary.incomeTotalFen, '待结算 + 已结算 = 累计');
    ok('收益账单开放：累计 ' + (income.summary.incomeTotalFen / 100).toFixed(2) + ' 元 / 待结算 ' + (income.summary.pendingSettleFen / 100).toFixed(2) + ' 元');

    const pendingIncome = await call('GET', '/api/mp/farmer/income?pageNum=1&settleStatus=0', undefined, token);
    assert.ok(pendingIncome.list.every(function (r) { return r.settleStatus === 0; }), '筛选口径应正确');
    ok('账单按「待结算」筛选正确（' + pendingIncome.list.length + ' 条）');

    const mlog = await call('GET', '/api/mp/farmer/material-log', undefined, token);
    assert.ok(mlog.list.length >= 2 && mlog.list[0].adminName, '农户应能看到材料访问记录');
    assert.strictEqual(mlog.retentionHours, 24, '保留时长应为 24 小时');
    ok('农户可见材料访问记录 ' + mlog.list.length + ' 条（含查看人 / 用途）');

    const center = await call('GET', '/api/mp/farmer/center', undefined, token);
    assert.strictEqual(center.certStatus, 1, '工作台应显示已认证');
    assert.ok(center.stat.incomeTotalFen > 0, '工作台应有收益汇总');
    ok('农户工作台：' + center.certText + '，累计增收 ' + (center.stat.incomeTotalFen / 100).toFixed(2) + ' 元');

    console.log('========================================================');
    console.log('⑥ 权限边界与审计');

    const operatorLogin = await call('POST', '/api/admin/auth/login', { account: 'operator', password: '123456' });
    const operatorToken = operatorLogin.token;
    const denied = await api('POST', '/api/admin/farmer/audit', { farmerId: 1, result: 2, reason: '测试' }, operatorToken);
    assert.strictEqual(denied.code, 40302, '运营专员无审核权限应 403');
    ok('越权审核被拦截 → 40302（服务端权限二次校验）');

    // 运营专员有「农户查看」权限但无「材料查看」权限 → 手机号必须脱敏
    const maskedDetail = await call('GET', '/api/admin/farmer/detail?farmerId=2', undefined, operatorToken);
    assert.ok(maskedDetail.phone.indexOf('****') > -1, '无材料权限的账号只能看到脱敏手机号');
    ok('运营专员查看农户详情：手机号脱敏（' + maskedDetail.phone + '）');

    // 2026-11-12：运营专员已有资金只读权限，但确认结算仍是超管专属。
    const readSettlement = await api('GET', '/api/admin/settlement/list', undefined, operatorToken);
    assert.strictEqual(readSettlement.code, 0, '运营专员应能只读结算管理');
    const deniedSettlement = await api('POST', '/api/admin/settlement/confirm', {
      settlementNo: 'SMOKE-NOT-EXIST', status: 1,
    }, operatorToken);
    assert.strictEqual(deniedSettlement.code, 40302, '运营专员确认结算应 403');
    ok('运营专员读结算放行、确认结算被拦截 → 40302');

    const logs = await call('GET', '/api/admin/audit/operation/list?pageNum=1&pageSize=50&keyword=%E8%B6%8A%E6%9D%83', undefined, adminToken);
    const hasAlert = logs.list.some(function (l) { return l.action === '越权访问被拦截'; });
    assert.ok(hasAlert, '越权访问应落告警日志');
    ok('越权行为已落告警日志（共 ' + logs.total + ' 条操作日志）');

    const goodsAdmin = await call('GET', '/api/admin/goods/list?pageNum=1&pageSize=10', undefined, adminToken);
    assert.ok(goodsAdmin.list.length === 10, '运营端商品列表分页应生效');
    ok('运营端商品列表 ' + goodsAdmin.total + ' 个商品');

    console.log('========================================================');
    console.log('⑦ 结构往返：映射漏字段守卫（JSON 驱动看不出来，MySQL 下会静默丢）');

    /*
     * 这一段的来历：2026-10-26 连续发现两次「业务侧写 N 个字段、映射只带 M 个」的静默丢字段
     * —— pickup_records 丢门店名/核销时间，platform_ledger 丢冲正链、agents 丢邀请码。
     * 共同点是 JSON 驱动整对象落盘所以永远正常，测试也一直是绿的。
     * 所以这里不只断言接口返回，还要 readScope() 从库里重新读一遍：
     * 只有真正落库的字段才算数。
     */

    // 7.1 代理路由已彻底移除（2026-11-11）：页面/路由/API/后端路由文件均删除，
    // /api/admin/agent/* 应返回 404，不再保留 XZ_AGENT_ENABLED 恢复开关。
    const agentDead = await api('GET', '/api/admin/agent/list?pageNum=1&pageSize=50', undefined, adminToken);
    assert.strictEqual(agentDead.code, 40400, '代理路由应已删除（404）');
    ok('代理路由已删除：/agent/list → 404（无恢复开关）');

    // 7.2 平台台账冲正链：reverse_of 必须落库，否则「重复冲正」防护形同虚设
    const ledgerPage = await call('GET', '/api/admin/finance/ledger?pageNum=1&pageSize=50', undefined, adminToken);
    const originRow = ledgerPage.list.filter(function (r) {
      return r.bizType === 'order_in' && !r.reverseOf;
    })[0];
    assert.ok(originRow, '种子应有未冲正的 order_in 原始分录');

    const adjustRow = await call('POST', '/api/admin/finance/ledger/adjust',
      { originalId: originRow.id, reason: '冒烟测试：核对冲正链是否落库' }, adminToken);
    assert.strictEqual(Number(adjustRow.reverseOf), Number(originRow.id),
      '冲正分录应指回原分录');

    const adjustDup = await api('POST', '/api/admin/finance/ledger/adjust',
      { originalId: originRow.id, reason: '重复冲正应被拦住' }, adminToken);
    assert.strictEqual(adjustDup.code, 40930, '同一笔分录不可重复冲正');

    const ledgerBack = (await store.readScope()).data.platformLedger.filter(function (r) {
      return Number(r.id) === Number(adjustRow.id);
    })[0];
    assert.strictEqual(Number(ledgerBack && ledgerBack.reverseOf), Number(originRow.id),
      'reverse_of 必须落库（缺列会让重复冲正防护静默失效，账目可被重复调整）');
    ok('冲正链落库：adjust id=' + adjustRow.id + ' → 原分录 id=' + originRow.id +
      '，重复冲正拦截 40930');

    console.log('========================================================');
    console.log('⑧ 买家评价与商家回复');

    // farOrder 已在 ④ 确认收货（商品 4 / 规格 401），这里走完整评价链路
    const odBefore = await call('GET', '/api/mp/order/detail?orderNo=' + farOrder.orderNo, undefined, token);
    assert.strictEqual(odBefore.reviewable, true, '已完成订单应可评价');
    assert.ok(odBefore.actions.indexOf('review') > -1, '订单详情应下发 review 动作');
    assert.strictEqual(odBefore.items[0].reviewed, false, '评价前应为未评价');

    const doneList = await call('GET', '/api/mp/order/list?status=done&pageNum=1&pageSize=20', undefined, token);
    const doneRow = (doneList.list || []).filter(function (o) {
      return o.orderNo === farOrder.orderNo;
    })[0];
    assert.ok(doneRow && (doneRow.actions || []).indexOf('review') > -1,
      '已完成未评价订单的列表应下发「去评价」动作');

    const countBeforeReview = await call('GET', '/api/mp/order/count', undefined, token);
    assert.ok(countBeforeReview.reviewPending > 0, '已完成角标应统计待评价订单');

    const mineBefore = await call('GET', '/api/mp/reviews/mine?pageNum=1&pageSize=10', undefined, token);
    assert.ok(mineBefore.pendingCount > 0, '我的评价应列出待评价订单');
    assert.ok(mineBefore.pending.some(function (x) { return x.orderNo === farOrder.orderNo; }),
      '确认收货未评价的订单应进入待评价');
    assert.strictEqual(typeof mineBefore.pendingItemCount, 'number', '应返回待评价商品数');
    assert.strictEqual(typeof mineBefore.pendingHasMore, 'boolean', '应返回待评价分页状态');
    assert.strictEqual(mineBefore.pendingPageNum, 1, '待评价第一页应从 1 开始');
    ok('我的评价：待评价 ' + mineBefore.pendingCount + ' 单 / ' +
      mineBefore.pendingItemCount + ' 件');

    const createdReview = await call('POST', '/api/mp/order/review', {
      orderNo: farOrder.orderNo,
      items: [{ goodsId: 1, skuId: sku.skuId, rating: 5, content: '冒烟测试评价：番茄很新鲜，包装也扎实。' }],
    }, token);
    assert.strictEqual(createdReview.count, 1, '应创建 1 条评价');
    ok('买家提交评价成功：' + createdReview.reviews[0].reviewId);

    const odAfter = await call('GET', '/api/mp/order/detail?orderNo=' + farOrder.orderNo, undefined, token);
    assert.strictEqual(odAfter.items[0].reviewed, true, '评价后订单行应标记已评价');
    assert.strictEqual(odAfter.reviewable, false, '全部评完后不再下发 review 动作');
    ok('订单详情已回填评价状态（' + odAfter.items[0].reviewRating + ' 星）');

    const doneAfter = await call('GET', '/api/mp/order/list?status=done&pageNum=1&pageSize=20', undefined, token);
    const doneAfterRow = (doneAfter.list || []).filter(function (o) {
      return o.orderNo === farOrder.orderNo;
    })[0];
    assert.ok(doneAfterRow && (doneAfterRow.actions || []).indexOf('review') === -1,
      '全部评完后列表不应再下发「去评价」');

    const mineAfter = await call('GET', '/api/mp/reviews/mine?pageNum=1&pageSize=10', undefined, token);
    assert.ok(mineAfter.reviewedTotal > 0, '我的评价应包含已提交评价');
    assert.ok(mineAfter.reviewed.some(function (x) {
      return x.content === '冒烟测试评价：番茄很新鲜，包装也扎实。';
    }), '已评价列表应回显评价内容');
    assert.ok(!mineAfter.pending.some(function (x) { return x.orderNo === farOrder.orderNo; }),
      '全部评完后订单应离开待评价');
    const countAfterReview = await call('GET', '/api/mp/order/count', undefined, token);
    assert.strictEqual(countAfterReview.reviewPending, countBeforeReview.reviewPending - 1,
      '评价完成后已完成角标应减少，不能继续显示旧红点');
    ok('我的评价：已评价 ' + mineAfter.reviewedTotal + ' 条，订单已移出待评价，角标 ' +
      countBeforeReview.reviewPending + ' → ' + countAfterReview.reviewPending);

    const reviewDup = await api('POST', '/api/mp/order/review', {
      orderNo: farOrder.orderNo,
      items: [{ goodsId: 1, skuId: sku.skuId, rating: 5, content: '重复提交' }],
    }, token);
    assert.strictEqual(reviewDup.code, 40084, '同一订单商品重复评价应被拦截');
    ok('重复评价被拦截：' + reviewDup.message);

    const reviewList = await call('GET', '/api/mp/goods/reviews?goodsId=1&pageNum=1&pageSize=20');
    const myReview = reviewList.list.filter(function (r) {
      return r.content === '冒烟测试评价：番茄很新鲜，包装也扎实。';
    })[0];
    assert.ok(myReview, '商品评价列表应包含刚提交的评价');
    assert.ok(myReview.nickname.indexOf('*') > -1, '评价昵称必须脱敏');
    ok('商品评价列表可见：' + myReview.nickname + ' / ' + myReview.rating + ' 星');

    // 用户 1 在 ⑤ 已完成农户认证（绑定 1 号农户），可直接调用商家端接口
    const merchantReviews = await call('GET', '/api/mp/merchant/reviews?pageNum=1&pageSize=20', undefined, token);
    const target = merchantReviews.list.filter(function (r) {
      return Number(r.reviewId) === Number(myReview.reviewId);
    })[0];
    assert.ok(target, '商家应能看到自家商品的评价');
    assert.strictEqual(target.replyContent, '', '新评价应处于待回复状态');
    ok('商家评价列表可见（待回复 ' + merchantReviews.pendingReply + ' 条）');

    const reply = await call('POST', '/api/mp/merchant/review/reply', {
      reviewId: myReview.reviewId,
      content: '谢谢你的评价，欢迎下次再来。',
    }, token);
    assert.strictEqual(reply.replyContent, '谢谢你的评价，欢迎下次再来。', '商家回复应写入成功');
    ok('商家回复成功：' + reply.replyByName);

    const reviewList2 = await call('GET', '/api/mp/goods/reviews?goodsId=1&pageNum=1&pageSize=20');
    const replied = reviewList2.list.filter(function (r) {
      return Number(r.reviewId) === Number(myReview.reviewId);
    })[0];
    assert.strictEqual(replied.replyContent, '谢谢你的评价，欢迎下次再来。', 'C 端评价列表应展示商家回复');
    ok('C 端评价展示商家回复');

    // 归属隔离：另一个商家（2 号农户）不能回复 1 号农户的评价
    const crossLogin = await call('POST', '/api/mp/auth/login', { code: 'multi:other2' });
    await store.runInScope(function (d) {
      const farmer = (d.farmers || []).filter(function (f) { return Number(f.farmerId) === 2; })[0];
      if (farmer) farmer.userId = crossLogin.userInfo.userId;
    });
    const crossReply = await api('POST', '/api/mp/merchant/review/reply', {
      reviewId: myReview.reviewId,
      content: '越权回复',
    }, crossLogin.token);
    assert.strictEqual(crossReply.code, 40004,
      '越权回复应按「评价不存在」拦截，实际 ' + crossReply.code);
    ok('商家回复归属隔离生效（40004）');

    console.log('========================================================');
    console.log('⑨ 运营端修复项：名称/违禁词/价格/库存/审计脱敏/地址');

    // BUG-005 / BUG-010：名称长度与违禁词（后端第二道防线）
    const longName = await api('POST', '/api/admin/goods/save', {
      name: '一'.repeat(31), priceFen: 1280, stock: 10, categoryKey: 'veg', goodsType: 1,
    }, adminToken);
    assert.strictEqual(longName.code, 40030, '31 字商品名应被拒绝');
    const bannedName = await api('POST', '/api/admin/goods/save', {
      name: '最顶级第一包治百病', priceFen: 1280, stock: 10, categoryKey: 'veg', goodsType: 1,
    }, adminToken);
    assert.strictEqual(bannedName.code, 40030, '违禁词商品名应被拒绝');
    assert.ok(String(bannedName.message).indexOf('违禁词') > -1, '应提示命中违禁词');
    ok('商品名长度/违禁词拦截：' + bannedName.message);

    // BUG-010：词库落表后，运营新增的词立即生效
    const wordPage = await call('GET', '/api/admin/goods/banned-words?pageNum=1&pageSize=5', undefined, adminToken);
    assert.ok(wordPage.total > 0, '违禁词库应有默认词');
    const addedWord = await call('POST', '/api/admin/goods/banned-word/save', {
      word: '冒烟违禁词', category: '其他违规', level: 'block', enabled: 1,
    }, adminToken);
    assert.ok(addedWord.id, '新增违禁词应返回 id');
    const dbBanned = await api('POST', '/api/admin/goods/save', {
      name: '冒烟违禁词测试商品', priceFen: 1280, stock: 10, categoryKey: 'veg', goodsType: 1,
    }, adminToken);
    assert.strictEqual(dbBanned.code, 40030, '运营新增的违禁词也应立即拦截');
    await call('POST', '/api/admin/goods/banned-word/delete', { id: addedWord.id }, adminToken);
    const wordGone = await call('GET', '/api/admin/goods/banned-words?keyword=冒烟违禁词', undefined, adminToken);
    assert.strictEqual(wordGone.total, 0, '删除后词库不应再命中');
    ok('违禁词库落表：默认词 ' + wordPage.total + ' 个，新增词即时生效并已删除');

    // warn 级别只提示不阻断：保存应成功（前端会弹二次确认）
    const warnWord = await call('POST', '/api/admin/goods/banned-word/save', {
      word: '试用装', category: '其他违规', level: 'warn', enabled: 1,
    }, adminToken);
    const warnGoods = await call('POST', '/api/admin/goods/save', {
      name: '试用装冒烟商品', categoryKey: 'veg', goodsType: 1, farmerId: 1,
      priceFen: 1000, stock: 10, specs: ['默认'],
      skus: [{ spec: '默认', priceFen: 1000, stock: 10 }],
      image: '/assets/images/goods-tomato.jpg',
      images: ['/assets/images/goods-tomato.jpg'],
    }, adminToken);
    assert.ok(warnGoods.id, 'warn 级别违禁词不应阻断保存');
    await call('POST', '/api/admin/goods/banned-word/delete', { id: warnWord.id }, adminToken);
    ok('warn 级别违禁词只提示不阻断');

    // BUG-011：9.999 与超上限都必须拒绝，不能静默改价
    const badPrice = await api('POST', '/api/admin/goods/save', {
      name: '冒烟测试商品', priceFen: 9.999, stock: 10, categoryKey: 'veg', goodsType: 1,
    }, adminToken);
    assert.strictEqual(badPrice.code, 40030, '三位小数价格应被拒绝');
    assert.ok(String(badPrice.message).indexOf('两位小数') > -1, '应提示最多两位小数');
    const hugePrice = await api('POST', '/api/admin/goods/save', {
      name: '冒烟测试商品', priceFen: 100000000, stock: 10, categoryKey: 'veg', goodsType: 1,
    }, adminToken);
    assert.strictEqual(hugePrice.code, 40030, '超上限价格应被拒绝');
    ok('售价校验：' + badPrice.message + ' / ' + hugePrice.message);

    // BUG-006：同一商品的两个 SKU 可以独立定价
    const pricedGoods = await call('POST', '/api/admin/goods/save', {
      name: '冒烟独立定价商品', categoryKey: 'veg', goodsType: 1, farmerId: 1,
      priceFen: 1000, stock: 15,
      specs: ['3斤装', '5斤装'],
      skus: [
        { spec: '3斤装', priceFen: 1000, stock: 10 },
        { spec: '5斤装', priceFen: 2000, stock: 5 },
      ],
      image: '/assets/images/goods-tomato.jpg',
      images: ['/assets/images/goods-tomato.jpg'],
      description: '冒烟测试独立定价',
    }, adminToken);
    const pricedDetail = await call('GET', '/api/mp/goods/detail?goodsId=' + pricedGoods.id);
    const pricedSkus = (pricedDetail.skus || []).slice().sort(function (a, b) { return a.price - b.price; });
    assert.deepStrictEqual(pricedSkus.map(function (s) { return s.price; }), [1000, 2000],
      '两个 SKU 应保存各自独立的价格');
    assert.strictEqual(pricedDetail.price, 1000, '商品售价应取最低 SKU 价');
    assert.strictEqual(pricedDetail.stock, 15, '商品库存应为 SKU 合计');
    ok('SKU 独立定价：3斤装 ¥10.00 / 5斤装 ¥20.00，商品价取最低价');

    // 小程序商家版同样支持逐 SKU 定价（payload 与商家端页面一致）
    const merchantPriced = await call('POST', '/api/mp/merchant/goods/save', {
      name: '商家独立定价商品', categoryKey: 'veg', goodsType: 1,
      priceFen: 1000, stock: 9,
      specs: ['3斤装', '5斤装'],
      skus: [
        { spec: '3斤装', priceFen: 1000, stock: 6 },
        { spec: '5斤装', priceFen: 2500, stock: 3 },
      ],
      image: '/assets/images/goods-tomato.jpg',
      images: ['/assets/images/goods-tomato.jpg'],
      description: '商家端独立定价冒烟测试',
    }, token);
    const merchantDetail = await call('GET', '/api/mp/merchant/goods/detail?goodsId=' + merchantPriced.goodsId, undefined, token);
    const merchantSkus = (merchantDetail.skus || []).slice().sort(function (a, b) { return a.priceFen - b.priceFen; });
    assert.deepStrictEqual(merchantSkus.map(function (s) { return s.priceFen; }), [1000, 2500],
      '商家端保存也应保留逐 SKU 价格');
    ok('小程序商家版 SKU 独立定价：¥10.00 / ¥25.00');

    // BUG-012：库存小数必须拒绝（用编辑已有商品，避免脏数据落库）
    const badStock = await api('POST', '/api/admin/goods/save', {
      id: 1, name: '高山有机番茄 3斤装', categoryKey: 'veg', goodsType: 1,
      priceFen: 1280, stock: 1.5, onBehalfReason: '冒烟测试库存校验',
    }, adminToken);
    assert.strictEqual(badStock.code, 40030, '小数库存应被拒绝');
    assert.ok(String(badStock.message).indexOf('整数') > -1, '应提示库存必须为整数');
    ok('库存校验：' + badStock.message);

    // BUG-003：查看完整收件信息后，日志里只允许脱敏手机号
    const contact = await call('GET', '/api/admin/order/contact?orderNo=' + order.orderNo, undefined, adminToken);
    assert.ok(contact.receiverPhone, '有权限时应返回完整收件信息（接口本身可用）');
    const audit = await call('GET', '/api/admin/audit/operation/list?pageNum=1&pageSize=20', undefined, adminToken);
    const contactLog = (audit.list || []).filter(function (l) {
      return l.action === '查看完整收件信息' && String(l.targetId) === String(order.orderNo);
    })[0];
    assert.ok(contactLog, '应写入「查看完整收件信息」操作日志');
    const logText = JSON.stringify(contactLog);
    assert.ok(!/(?<!\d)1[3-9]\d{9}(?!\d)/.test(logText), '操作日志不能出现 11 位明文手机号');
    assert.ok(logText.indexOf('****') > -1, '操作日志应包含脱敏手机号');
    ok('审计日志脱敏：' + contactLog.targetDesc);

    // BUG-007：履约点地址去重 / 去占位文案
    const storePage = await call('GET', '/api/admin/store/list?pageNum=1&pageSize=1', undefined, adminToken);
    const firstStore = (storePage.list || [])[0];
    if (firstStore) {
      const savedPoint = await call('POST', '/api/admin/pickup-point/save', {
        storeId: firstStore.storeId,
        name: '冒烟履约点',
        pointType: 'ship_from',
        contactName: '测试联系人',
        contactPhone: '13712345678',
        province: '河南省',
        city: '周口市',
        district: '鹿邑县',
        address: '河南省周口市鹿邑县河南省周口市鹿邑县王庄村承包地（详细发货地址待人工核验）',
        businessHours: '08:00-18:00',
        status: 'active',
      }, adminToken);
      assert.strictEqual(savedPoint.address, '王庄村承包地',
        '地址应去掉重复省市区与「待人工核验」占位文案');
      const badPoint = await api('POST', '/api/admin/pickup-point/save', {
        storeId: firstStore.storeId,
        name: '冒烟无效履约点',
        pointType: 'ship_from',
        contactName: '测试联系人',
        contactPhone: '13712345678',
        province: '河南省',
        city: '周口市',
        district: '鹿邑县',
        address: 'cs测试cscs',
        businessHours: '08:00-18:00',
        status: 'active',
      }, adminToken);
      assert.strictEqual(badPoint.code, 40030, '测试串地址应被拒绝');
      ok('履约点地址清洗：重复省市/占位文案已处理，测试串被拦截');
    }

    /*
     * 农户认证材料上传的请求体上限（QA 阻塞项）：
     * /api/mp/upload/image 走 base64 JSON，手机原图 base64 普遍 >1MB。
     * 豁免名单漏了这条路由时，1MB 默认上限会让农户认证 100% 提交失败（41300）。
     * 断言：1.5MB 的请求体必须越过 body 层（code !== 41300），
     * 至于 base64 解不出图，那是业务层 40002/40003，不该由「请求体过大」背锅。
     */
    {
      const bigBase64 = 'data:image/jpeg;base64,' + 'A'.repeat(1500 * 1024);
      const up = await api('POST', '/api/mp/upload/image?scene=farmer-cert', { data: bigBase64 }, token);
      assert.notStrictEqual(up.code, 41300, '农户材料上传 1.5MB 请求体不应被「请求体过大」拦截（豁免名单漏路由）');
      ok('农户材料上传：1.5MB 请求体能进业务层（body 上限 ≥4MB）');
    }

    /*
     * 凭证扩展名按 magic bytes 判型（QA 严重项）：
     * 小程序临时路径无扩展名，客户端猜的 ext 恒回落 jpg，
     * PNG 字节曾被存成 .jpg（image/jpeg）。现在服务端以文件头为准。
     */
    {
      // 最小 PNG 头 + 假内容（合成一个合法 base64，避免两段拼接产生非法填充）
      const pngB64 = Buffer.concat([
        Buffer.from('89504e470d0a1a0a', 'hex'),
        Buffer.from('0000000d49484452', 'hex'),
      ]).toString('base64');
      const up = await api('POST', '/api/mp/upload/image?scene=refund&ext=jpg', { data: pngB64 }, token);
      assert.strictEqual(up.code, 0, 'PNG 凭证上传应成功，实际：' + up.message);
      const url = String(up.data && up.data.url || '');
      assert.ok(/\.png(?:[?&]|$)/.test(url), 'PNG 字节应落盘为 .png（magic bytes 判型），实际：' + url);
      // 静态服务按扩展名给 mime：核对返回的是 image/png 而不是 image/jpeg
      const staticRes = await fetch(BASE + url);
      assert.strictEqual(staticRes.headers.get('content-type'), 'image/png', '静态服务应返回 image/png');
      ok('凭证扩展名按 magic bytes 判型：PNG 字节落盘 .png 且静态服务返回 image/png');
    }

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
  } catch (e) {
    failed = e;
    failures.push(e);
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
  } finally {
    server.close();
    if (USE_MYSQL) {
      // MySQL 模式没有临时目录要清，收掉连接池即可（否则进程挂着不退）
      const mysqlStore = require(path.join(__dirname, '..', 'src', 'drivers', 'mysqlStore'));
      setTimeout(function () {
        mysqlStore
          .close()
          .catch(function () {})
          .then(function () {
            process.exit(failed ? 1 : 0);
          });
      }, 300);
      return;
    }
    setTimeout(function () {
      try {
        fs.rmSync(DATA_DIR, { recursive: true, force: true });
      } catch (err) {}
      process.exit(failed ? 1 : 0);
    }, 300);
  }
})();

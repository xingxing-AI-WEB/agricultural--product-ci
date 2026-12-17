process.env.XZ_MFA_DEMO_CODE = '123456';
process.env.XZ_PAY_MODE = 'mock';
/**
 * 修复验收 · 评价准入 & 故事页视频（双库专项）
 *
 * 客户 2026-11-17 提出的四个问题里，有两条是「上线前红线」，必须在 JSON 与 MySQL
 * 两个驱动上各跑一遍才算过：
 *
 *  ① 确认收货后即可评价 —— 评价与售后是两个独立模块
 *     验收口径：确认收货解锁评价入口 + 评价正确写库；
 *     且「申请售后（status 3→5）」「退款完成（status 5→6）」都不得回收评价权。
 *     历史 bug：rules.reviewable 用 `status === 3` 判定，用户一申请售后就永久丧失评价权。
 *
 *  ② 点屏幕暂停视频 —— 前置条件是服务端真的下发了 videoUrl
 *     小程序 story 页 `<block wx:if="{{videoUrl}}">` 包住整个播放器与手势层，
 *     videoUrl 为空则整块不渲染，「点屏幕暂停」无从谈起。
 *     所以这里断言两库下 story feed / farmer detail 都能取到非空 videoUrl。
 *
 * 用法：
 *   node tools/smoke_review_unlock.js                     # JSON 驱动（临时目录）
 *   SMOKE_DRIVER=mysql node tools/smoke_review_unlock.js   # MySQL 驱动（独立测试库，会 reset）
 *
 * 为什么要双库：生产跑 MySQL，历史上 schemas 缺列 / 整份替换集合的删除漏写库这类
 * 问题只在 MySQL 上暴露。评价表 `reviews` 的写入就是典型 —— JSON 落整份、MySQL 写脏实体，
 * 「接口返回成功但库里没有」这种事故只有真库能抓到。
 */

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = Number(process.env.SMOKE_PORT || 8791);
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-review-unlock-' + Date.now());
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');

process.env.PORT = String(PORT);
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
  // 专用库：本套件会 reset，绝不能落到开发库或生产库上
  if (!process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_youxuan_smoke_review_unlock';
} else {
  process.env.DB_DRIVER = 'json';
  process.env.XZ_DATA_DIR = DATA_DIR;
}
process.env.XZ_JWT_SECRET = 'review-unlock-secret';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD = 'true';
process.env.NODE_ENV = 'test';

if (USE_MYSQL) {
  require('./smoke_database_guard').requireSafeMysqlDatabase(require('../src/config'));
}
const server = require(path.join(__dirname, '..', 'src', 'app.js'));
const store = require(path.join(__dirname, '..', 'src', 'store.js'));

let passed = 0;
const failures = [];

function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

function fail(msg) {
  throw new Error(msg);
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
  assert.strictEqual(r.code, 0, (label || url) + ' 应成功，实际：' + r.code + ' ' + r.message);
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

/** 直接从库里读评价行，验证「接口说成功」= 「库里真的有」 */
async function reviewsOfOrder(orderNo) {
  return store.runInScope(function (d) {
    return (d.reviews || []).filter(function (r) {
      return String(r.orderNo) === String(orderNo);
    }).map(function (r) {
      return {
        id: r.id, orderNo: r.orderNo, goodsId: Number(r.goodsId),
        skuId: Number(r.skuId), rating: Number(r.rating),
        content: r.content, status: Number(r.status),
      };
    });
  });
}

async function orderRow(orderNo) {
  return store.runInScope(function (d) {
    const o = (d.orders || []).filter(function (x) { return String(x.orderNo) === String(orderNo); })[0];
    if (!o) return null;
    return { orderNo: o.orderNo, status: Number(o.status), finishTime: Number(o.finishTime || 0) };
  });
}

(async function run() {
  let failed = null;
  const driverName = USE_MYSQL ? 'mysql' : 'json';
  try {
    await waitHealthy(20000);
    await store.init();
    if (USE_MYSQL) {
      // 断言依赖种子事实，先重灌保证可重复；JSON 模式靠临时目录天然干净
      await store.reset();
      const cfg = require(path.join(__dirname, '..', 'src', 'config'));
      console.log('驱动：mysql → ' + cfg.mysql.user + '@' + cfg.mysql.host + ':' +
        cfg.mysql.port + '/' + cfg.mysql.database + '（已重灌种子）');
    } else {
      console.log('驱动：json → 临时目录（与机器状态无关）');
    }
    console.log('========================================================');
    console.log('修复验收 · 评价准入 & 故事页视频（DB_DRIVER=' + driverName + '）');
    console.log('========================================================');

    /* ---------------- 登录三件套 ---------------- */
    const login = await call('POST', '/api/mp/auth/login', { code: 'review_unlock_code' });
    const token = login.token;
    assert.ok(token, '微信登录应返回 token');

    const adminStep1 = await call('POST', '/api/admin/auth/login', {
      account: 'superadmin', password: '123456',
    });
    const adminLogin = adminStep1;
    const adminToken = adminLogin.token;

    const merchantLogin = await call('POST', '/api/admin/auth/login', {
      account: 'merchant1', password: '123456',
    });
    const merchantToken = merchantLogin.token;
    ok('登录就绪：买家 userId=' + login.userInfo.userId + ' / 商家 merchant1 / 超管');

    let seq = 0;
    const stamp = Date.now();

    /**
     * 下单 + 支付，停在「待发货」(status 1)
     *
     * 2026-12-04：快递下单必须带收货地址（否则 40003）。
     * 本脚本此前没建地址，只在「还没有地址校验」的旧版本能跑；
     * 地址只建一次、后续复用（newPaidOrder 会被调用多次）。
     */
    let _addressId = 0;
    async function ensureAddress() {
      if (_addressId) return _addressId;
      const r = await call('POST', '/api/mp/address/save', {
        name: '评价准入收货人', phone: '13800001234',
        region: '湖南省长沙市岳麓区', detail: '麓谷大道 88 号 12F', isDefault: 1,
      }, token);
      _addressId = r.addressId;
      return _addressId;
    }

    async function newPaidOrder(tag) {
      seq += 1;
      const detail = await call('GET', '/api/mp/goods/detail?goodsId=1');
      const sku = detail.skus[0];
      const addressId = await ensureAddress();
      const order = await call('POST', '/api/mp/order/create', {
        items: [{ goodsId: 1, skuId: sku.skuId, qty: 1 }],
        fulfillType: 2, shopId: 1,
        addressId: addressId,
        remark: '评价准入验收 ' + tag,
        idempotentKey: 'ru-' + driverName + '-' + stamp + '-' + seq,
      }, token);
      await call('POST', '/api/mp/order/pay', { orderNo: order.orderNo }, token);
      return { orderNo: order.orderNo, goodsId: 1, skuId: Number(sku.skuId) };
    }

    /** 商家发货 → 待收货 (status 2)。中通格式：^ZT?\d{10,18}$，位数不够会被 40002 拦下 */
    async function ship(orderNo) {
      seq += 1;
      const r = await call('POST', '/api/admin/fulfill/accept', {
        orderNo: orderNo,
        expressCompany: '中通快递',
        expressNo: 'ZT' + String(7531289900567 + seq * 137),
      }, merchantToken);
      assert.strictEqual(r.status, 2, '发货后应为待收货');
      return r;
    }

    /** 买家确认收货 → 已完成 (status 3)，finishTime 写入 */
    async function confirm(orderNo) {
      await call('POST', '/api/mp/order/confirm', { orderNo: orderNo }, token);
      const row = await orderRow(orderNo);
      assert.strictEqual(row.status, 3, '确认收货后应已完成');
      assert.ok(row.finishTime > 0, '确认收货必须写入 finishTime（评价准入靠这个历史事实）');
      return row;
    }

    async function detailOf(orderNo) {
      return call('GET', '/api/mp/order/detail?orderNo=' + orderNo, undefined, token);
    }

    /* ============================================================
     * ① 状态机：六种订单状态的评价准入
     * ============================================================ */
    console.log('');
    console.log('① 评价准入状态机（待付款 / 待发货 / 待收货 / 已完成 / 售后中 / 已退款 / 已取消）');

    // --- 待付款 (status 0)：绝不可评价
    const unpaidAddressId = await ensureAddress();
    const unpaid = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: 1, skuId: 101, qty: 1 }],
      fulfillType: 2, shopId: 1,
      addressId: unpaidAddressId,
      remark: '待付款拦截验收',
      idempotentKey: 'ru-' + driverName + '-' + stamp + '-unpaid',
    }, token);
    const d0 = await detailOf(unpaid.orderNo);
    assert.strictEqual(d0.status, 0, '新单应为待付款');
    assert.strictEqual(d0.reviewable, false, '待付款订单不应可评价');
    assert.strictEqual(d0.actions.indexOf('review'), -1, '待付款订单不应下发「去评价」动作');
    const r0 = await api('POST', '/api/mp/order/review', {
      orderNo: unpaid.orderNo, items: [{ goodsId: 1, skuId: 101, rating: 5, content: '不该成功' }],
    }, token);
    assert.strictEqual(r0.code, 40006, '待付款评价应被拒（40006），实际 ' + r0.code);
    ok('待付款（status 0）：reviewable=false，接口拒绝 → ' + r0.message);

    // --- 待发货 (status 1)：付了钱但没收到，不可评价
    const o1 = await newPaidOrder('待发货');
    const d1 = await detailOf(o1.orderNo);
    assert.strictEqual(d1.status, 1, '支付后应为待发货');
    assert.strictEqual(d1.reviewable, false, '待发货不应可评价');
    const r1 = await api('POST', '/api/mp/order/review', {
      orderNo: o1.orderNo, items: [{ goodsId: o1.goodsId, skuId: o1.skuId, rating: 5, content: '没收到就评价' }],
    }, token);
    assert.strictEqual(r1.code, 40006, '待发货评价应被拒（40006），实际 ' + r1.code);
    ok('待发货（status 1）：reviewable=false，接口拒绝 → ' + r1.message);

    // --- 待收货 (status 2)：货在路上，仍不可评价
    await ship(o1.orderNo);
    const d2 = await detailOf(o1.orderNo);
    assert.strictEqual(d2.status, 2, '发货后应为待收货');
    assert.strictEqual(d2.reviewable, false, '待收货不应可评价');
    const r2 = await api('POST', '/api/mp/order/review', {
      orderNo: o1.orderNo, items: [{ goodsId: o1.goodsId, skuId: o1.skuId, rating: 5, content: '在途就评价' }],
    }, token);
    assert.strictEqual(r2.code, 40006, '待收货评价应被拒（40006），实际 ' + r2.code);
    ok('待收货（status 2）：reviewable=false，接口拒绝 → ' + r2.message);

    // --- 已完成 (status 3)：解锁评价 + 写库
    await confirm(o1.orderNo);
    const d3 = await detailOf(o1.orderNo);
    assert.strictEqual(d3.reviewable, true, '确认收货后必须解锁评价');
    assert.ok(d3.actions.indexOf('review') > -1,
      '确认收货后应下发「去评价」动作，实际 actions=' + JSON.stringify(d3.actions));
    ok('确认收货（status 3）：reviewable=true，actions 含 review ← 红线①解锁入口');

    const beforeRows = await reviewsOfOrder(o1.orderNo);
    assert.strictEqual(beforeRows.length, 0, '评价前库里不应有该单评价');
    const created = await call('POST', '/api/mp/order/review', {
      orderNo: o1.orderNo,
      items: [{ goodsId: o1.goodsId, skuId: o1.skuId, rating: 5, content: '萝卜干很香，包装扎实，残友手作的' }],
    }, token);
    assert.strictEqual(created.count, 1, '应写入 1 条评价');

    const afterRows = await reviewsOfOrder(o1.orderNo);
    assert.strictEqual(afterRows.length, 1, '评价必须真的落到 reviews（实际 ' + afterRows.length + ' 条）');
    assert.strictEqual(afterRows[0].goodsId, o1.goodsId, '评价 goodsId 应匹配');
    assert.strictEqual(afterRows[0].skuId, o1.skuId, '评价 skuId 应匹配');
    assert.strictEqual(afterRows[0].rating, 5, '评价星级应为 5');
    assert.strictEqual(afterRows[0].status, 1, '新评价 status 应为 1（可见）');
    ok('评价写库（' + driverName + '）：reviews 表新增 1 条，goodsId=' + afterRows[0].goodsId +
      ' skuId=' + afterRows[0].skuId + ' 5 星 ← 红线①写表');

    // --- 已评价后：reviewable 收敛为 false，重复评价被幂等拦下
    const d3b = await detailOf(o1.orderNo);
    assert.strictEqual(d3b.reviewable, false, '全部评完后 reviewable 应变 false');
    assert.strictEqual(d3b.actions.indexOf('review'), -1, '全部评完后不应再下发「去评价」');
    const dupReview = await api('POST', '/api/mp/order/review', {
      orderNo: o1.orderNo, items: [{ goodsId: o1.goodsId, skuId: o1.skuId, rating: 1, content: '重复评价' }],
    }, token);
    assert.notStrictEqual(dupReview.code, 0, '重复评价应被拒');
    assert.strictEqual(dupReview.code, 40084, '重复评价应返回 40084，实际 ' + dupReview.code);
    ok('评完收敛：reviewable=false，重复评价 → ' + dupReview.message);

    // --- 已取消 (status 4)：取消后不可评价
    const o4 = await newPaidOrder('已取消');
    await call('POST', '/api/mp/order/cancel', { orderNo: o4.orderNo }, token);
    const d4 = await detailOf(o4.orderNo);
    assert.strictEqual(d4.status, 4, '取消后应为已取消');
    assert.strictEqual(d4.reviewable, false, '已取消订单不应可评价');
    const r4 = await api('POST', '/api/mp/order/review', {
      orderNo: o4.orderNo, items: [{ goodsId: o4.goodsId, skuId: o4.skuId, rating: 5, content: '取消了还评价' }],
    }, token);
    assert.strictEqual(r4.code, 40006, '已取消评价应被拒（40006），实际 ' + r4.code);
    ok('已取消（status 4）：reviewable=false，接口拒绝 → ' + r4.message);

    /* ============================================================
     * ② 售后独立性：服务中 / 退款完成后评价权不得被回收
     *    —— 这是本次修复的核心，历史 bug 就死在这里
     * ============================================================ */
    console.log('');
    console.log('② 售后与评价相互独立（status 3 → 5 → 6 全过程不回收评价权）');

    // --- 售后中 (status 5)：确认收货后申请售后，仍应可评价
    const o5 = await newPaidOrder('售后中');
    await ship(o5.orderNo);
    await confirm(o5.orderNo);
    await call('POST', '/api/mp/order/refund', {
      orderNo: o5.orderNo, reason: '商品变质或损坏', desc: '收到时有破损',
    }, token);
    const d5 = await detailOf(o5.orderNo);
    assert.strictEqual(d5.status, 5, '申请售后后应为售后中');
    assert.strictEqual(d5.reviewable, true,
      '售后中仍应可评价（售后与评价独立），实际 reviewable=' + d5.reviewable);
    ok('售后中（status 5）：reviewable=true ← 历史 bug 在此处会变 false');

    const created5 = await call('POST', '/api/mp/order/review', {
      orderNo: o5.orderNo,
      items: [{ goodsId: o5.goodsId, skuId: o5.skuId, rating: 3, content: '有破损，但商家处理很及时' }],
    }, token, '售后中提交评价');
    assert.strictEqual(created5.count, 1, '售后中应能成功写入评价');
    const rows5 = await reviewsOfOrder(o5.orderNo);
    assert.strictEqual(rows5.length, 1, '售后中的评价必须真的落库');
    ok('售后中评价成功并落库（' + driverName + '）：reviews 新增 1 条 3 星');

    // --- 已退款 (status 6)：同意售后后，之前收过货的事实仍在，评价权不得消失
    const o6 = await newPaidOrder('已退款');
    await ship(o6.orderNo);
    await confirm(o6.orderNo);
    const d6done = await detailOf(o6.orderNo);
    assert.strictEqual(d6done.reviewable, true, '确认收货后应先解锁评价');
    await call('POST', '/api/mp/order/refund', {
      orderNo: o6.orderNo, reason: '质量问题', desc: '口味不符',
    }, token);
    const handled = await call('POST', '/api/admin/order/aftersale/handle', {
      orderNo: o6.orderNo, result: 'agree',
    }, merchantToken);
    assert.strictEqual(handled.status, 6, '同意售后后应为已退款');

    const d6 = await detailOf(o6.orderNo);
    assert.strictEqual(d6.status, 6, '退款完成后应为已退款');
    assert.strictEqual(d6.reviewable, true,
      '退款完成后仍应保留评价权（凭「曾确认收货」这一历史事实），实际 reviewable=' + d6.reviewable);
    const created6 = await call('POST', '/api/mp/order/review', {
      orderNo: o6.orderNo,
      items: [{ goodsId: o6.goodsId, skuId: o6.skuId, rating: 2, content: '口味不合，已退款，留个记录' }],
    }, token, '退款完成后提交评价');
    assert.strictEqual(created6.count, 1, '退款完成后应能成功写入评价');
    const rows6 = await reviewsOfOrder(o6.orderNo);
    assert.strictEqual(rows6.length, 1, '退款后的评价必须真的落库');
    const row6 = await orderRow(o6.orderNo);
    assert.strictEqual(row6.status, 6, '落库校验时订单仍应为已退款');
    assert.ok(row6.finishTime > 0, '退款不得清除 finishTime（评价准入的唯一历史依据）');
    ok('已退款（status 6）：reviewable=true，评价落库，finishTime 未被清除 ← 红线①核心');

    // --- 商品详情侧：评价真的参与了聚合（好评率 / 评价数联动）
    const gd = await call('GET', '/api/mp/goods/detail?goodsId=1');
    assert.ok(gd.reviewSummary && gd.reviewSummary.count >= 3,
      '商品详情评价数应随本次评价增长，实际 ' + (gd.reviewSummary && gd.reviewSummary.count));
    ok('商品详情评价聚合联动：goodsId=1 共 ' + gd.reviewSummary.count + ' 条 / 好评率 ' +
      gd.reviewSummary.goodRate + '%');

    /* ============================================================
     * ③ 故事页视频：两库都必须下发非空 videoUrl
     *    —— 「点屏幕暂停」的前置条件；视频块 wx:if 依赖它
     * ============================================================ */
    console.log('');
    console.log('③ 故事页视频数据下发（点屏幕暂停的前置条件）');

    /*
     * 种子数据里通常没有可发布视频（视频由商家上传 + 转码后才 ready），
     * 而这条红线的验收点是「两库读取链路都能把 videoUrl 吐到小程序」。
     * 所以没有真视频时注入一条只走读取路径的夹具行：
     * 它必须同时满足 eligible() 的五个条件（ready / enabled / 农户已认证 / 店铺营业中 / 已到发布时间），
     * 否则断言会假通过或假失败。MySQL 侧这一步同时验证 story_videos 建表列齐全。
     */
    const fixture = await store.runInScope(function (d) {
      const storyVideos = require(path.join(__dirname, '..', 'src', 'storyVideos.js'));
      const now = Date.now();
      const live = storyVideos.eligible(d, now);
      if (live.length) {
        return { injected: false, farmerId: Number(live[0].farmerId), videoUrl: live[0].videoUrl };
      }
      const certFarmers = (d.farmers || []).filter(function (f) { return Number(f.certStatus) === 1; });
      for (let i = 0; i < certFarmers.length; i += 1) {
        const f = certFarmers[i];
        const shop = (d.shops || []).filter(function (s) {
          return Number(s.farmerId) === Number(f.farmerId) && Number(s.status) === 1;
        })[0];
        if (!shop) continue;
        if (!d.storyVideos) d.storyVideos = [];
        const row = {
          storyVideoId: storyVideos.nextId(d),
          farmerId: Number(f.farmerId),
          shopId: Number(shop.shopId),
          title: '验收夹具视频',
          description: '',
          videoUrl: 'https://fixture.invalid/review-unlock/clip.mp4',
          posterUrl: 'https://fixture.invalid/review-unlock/poster.jpg',
          durationSec: 12,
          status: storyVideos.STATUS.READY,
          enabled: true,
          publishTime: now - 1000,
          createTime: now - 2000,
        };
        d.storyVideos.push(row);
        return { injected: true, farmerId: row.farmerId, videoUrl: row.videoUrl };
      }
      return null;
    });
    assert.ok(fixture, '找不到「已认证农户 + 营业中店铺」的种子，无法构造视频夹具');
    if (fixture.injected) {
      console.log('  [INFO] 种子无可发布视频，已注入夹具行（farmerId=' + fixture.farmerId + '）');
    }
    ok('视频数据就绪（' + (fixture.injected ? '夹具注入' : '种子自带') + '）：farmerId=' + fixture.farmerId);

    const feed = await call('GET', '/api/mp/story/feed?pageNum=1&pageSize=10');
    assert.ok(feed && Array.isArray(feed.list), '故事流应返回 list');
    assert.ok(feed.list.length > 0, '故事流不应为空（上面已保证至少一条可发布视频）');
    const badFeed = feed.list.filter(function (s) { return !s.videoUrl; });
    assert.strictEqual(badFeed.length, 0,
      '故事流每条都必须带 videoUrl，实际有 ' + badFeed.length + ' 条缺失');
    ok('故事流 ' + feed.list.length + ' 条，videoUrl 全部非空');

    const farmerId = fixture.farmerId;
    const fd = await call('GET', '/api/mp/farmer/detail?farmerId=' + farmerId);
    assert.ok(fd.video, '农户详情应下发 video（故事页顶部播放器数据源）');
    assert.ok(fd.video.videoUrl, 'video.videoUrl 非空 → 小程序 videoUrl 才有值，播放器才渲染');
    assert.ok(fd.video.posterUrl, 'video.posterUrl 非空 → 首帧封面可用');
    assert.ok(fd.video.durationSec > 0, 'video.durationSec 应 > 0');
    ok('农户详情（farmerId=' + farmerId + '）：videoUrl 非空，时长 ' +
      fd.video.durationSec + 's，封面已下发');

    // 同一农户的商品详情不得混入故事视频（两个数据源刻意分离，但都不能为空导致空白页）
    const storyGoods = await call('GET', '/api/mp/goods/detail?goodsId=1');
    assert.ok(Array.isArray(storyGoods.images) && storyGoods.images.length > 0,
      '商品主图应下发（故事页封面回退依赖 mainImage→images[0]）');
    ok('商品主图正常下发（' + storyGoods.images.length + ' 张），故事页封面回退链可用');

    console.log('');
    console.log('--------------------------------------------------------');
    console.log('驱动 ' + driverName + ' 全部通过：' + passed + ' 项');
    console.log('--------------------------------------------------------');
  } catch (e) {
    failed = e;
    failures.push(e.message);
    console.error('');
    console.error('  [FAIL] ' + e.message);
  } finally {
    try { await store.close && await store.close(); } catch (e) { /* ignore */ }
    try { server.close && server.close(); } catch (e) { /* ignore */ }
    setTimeout(function () { process.exit(failed ? 1 : 0); }, 300);
  }
})();

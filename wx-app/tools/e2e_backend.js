/**
 * 小程序端 ↔ 真实后端 契约自测
 *
 * 用小程序端**真实代码**（config + utils/request + api/mp）打到真实后端
 * （server/，进程内启动），逐字段核对两端契约，不依赖微信开发者工具。
 *
 * 用法：node tools/e2e_backend.js      （需在 wx-app 目录下执行）
 */

const assert = require('assert');
const path = require('path');
const os = require('os');

const DATA_DIR = path.join(os.tmpdir(), 'xz-e2e-' + Date.now());
const E2E_PORT = process.env.XZ_E2E_PORT || String(20000 + Math.floor(Math.random() * 20000));
process.env.PORT = E2E_PORT;
/*
 * 驱动开关：默认 JSON（行为与历史一致），SMOKE_DRIVER=mysql 时打 MySQL。
 *
 * 为什么必须两种都跑：本脚本用小程序端**真实代码**（utils/request + api/mp）打真实后端，
 * 能抓到「后端字段改名了但小程序还在读老字段」。而 MySQL 的 dateStrings / BIGINT /
 * NULL vs undefined 会让小程序端的字段判断走完全不同的分支 —— JSON 下绿不代表线上绿。
 */
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
  if (!process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_wx_e2e_smoke';
  // MySQL 下复用 DATA_DIR 只会造成「以为隔离了其实没隔离」的错觉
  delete process.env.XZ_DATA_DIR;
} else {
  process.env.DB_DRIVER = 'json';
  process.env.XZ_DATA_DIR = DATA_DIR;
}
// 脚本自锁支付模式：server/.env 一旦配成 wechat，演示下单会被真实支付拦下，
// 单独跑必 FAIL 且原因极难看出（计划 Stage 4.5 实测踩到）。
process.env.XZ_PAY_MODE = 'mock';
process.env.XZ_JWT_SECRET = 'e2e-secret';
process.env.XZ_DEMO_AUTO_CERT = 'false'; // 认证改由运营端真实审核
process.env.XZ_DEMO_AUTO_SHIP = 'false'; // 自动接单关闭，改由运营端真实操作
// wx.login 桩固定返回 e2e_code，必须用演示登录而不是请求真实微信 code2session。
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';
// 旧 E2E 种子把买家与商户放在同一账号；自己的商品拦截由独立专项测试验证。
process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD = 'true';

/* ---------------- wx 运行时桩 ---------------- */
const storage = new Map();

function toQuery(data) {
  if (!data) return '';
  const parts = Object.keys(data)
    .filter(function (k) { return data[k] !== undefined && data[k] !== null; })
    .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(data[k]); });
  return parts.length ? '?' + parts.join('&') : '';
}

global.wx = {
  getStorageSync: function (k) { return storage.has(k) ? storage.get(k) : ''; },
  setStorageSync: function (k, v) { storage.set(k, v); },
  removeStorageSync: function (k) { storage.delete(k); },
  showToast: function () {},
  showLoading: function () {},
  hideLoading: function () {},
  login: function (opt) { if (opt && opt.success) opt.success({ code: 'e2e_code' }); },
  request: function (opt) {
    const method = (opt.method || 'GET').toUpperCase();
    const url = method === 'GET' ? opt.url + toQuery(opt.data) : opt.url;
    fetch(url, {
      method: method,
      headers: opt.header || { 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(opt.data || {}),
    })
      .then(function (res) {
        return res.text().then(function (text) {
          let data;
          try { data = JSON.parse(text); } catch (e) { data = text; }
          if (opt.success) opt.success({ statusCode: res.status, data: data });
        });
      })
      .catch(function (err) { if (opt.fail) opt.fail(err); });
  },
};

let server = null;

/* 小程序端真实代码 */
const config = require('../config/index');
const auth = require('../utils/auth');
const api = require('../api/mp');
const money = require('../utils/money');
const store = require(path.join(__dirname, '..', '..', 'server', 'src', 'store.js'));
const farmerProfile = require(path.join(__dirname, '..', '..', 'server', 'src', 'farmerProfile.js'));

/**
 * 本套件需要一个**可控的本地后端**（隔离数据、可反复重置），而 config 的 dev
 * 现在指向生产域名（https://xsj.xingxingjob.com）。这里只覆盖本次进程的 baseUrl，
 * 小程序端的页面调用代码一行不动，契约断言才有意义。
 */
config.baseUrl = 'http://127.0.0.1:' + E2E_PORT;

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch('http://127.0.0.1:' + E2E_PORT + '/api/health')
        .then(function (r) { return r.json(); })
        .then(function () { resolve(); })
        .catch(function () {
          if (Date.now() > deadline) return reject(new Error('后端启动超时'));
          setTimeout(poll, 200);
        });
    })();
  });
}

/** 运营端动作（小程序端不调，用直连 HTTP 模拟运营在后台操作） */
async function adminCall(pathname, body, token) {
  const json = await adminCallRaw(pathname, body, token);
  assert.strictEqual(json.code, 0, pathname + ' 应成功：' + json.message);
  return json.data;
}

/** 同 adminCall，但不断言业务码 —— 用来验证「应当被拦截」的运营动作 */
async function adminCallRaw(pathname, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch('http://127.0.0.1:' + E2E_PORT + pathname, {
    method: 'POST',
    headers: headers,
    body: JSON.stringify(body || {}),
  });
  return res.json();
}

/** 运营端登录（超管两步：账号密码 → MFA 动态码） */
async function adminLogin(account) {
  const first = await adminCall('/api/admin/auth/login', { account: account, password: '123456' });
  if (first.mfaRequired) {
    const second = await adminCall('/api/admin/auth/mfa', { mfaToken: first.mfaToken, code: '123456' });
    return second.token;
  }
  return first.token;
}

(async function run() {
  let failed = null;
  try {
    // 每次随机独占本机端口，避免被开发服务占用后静默跳过。
    if (USE_MYSQL) {
      // 契约用例依赖固定种子（userId=1 的预置买家等），脏库会让断言基线漂移。
      // 表不存在时 reset 会报 SQL 错 —— 门禁段负责先跑 server/tools/setup_mysql.js 建库。
      await store.init();
      await store.reset();
    }
    server = require(path.join(__dirname, '..', '..', 'server', 'src', 'app.js'));
    await waitHealthy(15000);
    assert.strictEqual(config.mock.enable, false, 'config.ENV 应为 dev（关闭 Mock）');
    assert.strictEqual(config.baseUrl, 'http://127.0.0.1:' + E2E_PORT, 'baseUrl 应指向隔离后端');
    console.log('小程序端 ↔ 真实后端 契约自测');
    console.log('  环境 ENV=' + config.env + '  baseUrl=' + config.baseUrl + '  mock.enable=' + config.mock.enable);
    console.log('========================================================');
    console.log('① 静默登录');

    const profile = await auth.silentLogin();
    assert.ok(profile && profile.userId === 1, '静默登录应返回用户信息');
    assert.ok(auth.getToken(), 'token 应已写入 Storage');
    ok('wx.login → /auth/login → token 落盘（昵称：' + profile.nickname + '）');

    console.log('========================================================');
    console.log('② 故事流 / 详情（v2：无分类、无购物车）');

    const videoFixture = await store.runInScope(function (d) {
      const farmer = d.farmers.filter(function (f) { return Number(f.certStatus) === 1; })[0];
      const goods = d.goods.filter(function (g) {
        return Number(g.farmerId) === Number(farmer.farmerId) && Number(g.status) === 1 && Number(g.stock) > 0;
      })[0];
      const shop = farmerProfile.shopOfFarmer(d, farmer.farmerId);
      if (!shop) throw new Error('E2E 找不到商家门店');
      d.storyVideos.push({
        storyVideoId: 1, farmerId: farmer.farmerId, shopId: shop.shopId, goodsId: goods.goodsId,
        displayName: 'E2E联系人' + goods.name, title: goods.name, description: 'E2E 视频',
        sourceName: 'e2e.mp4', sourceUrl: '/uploads/story-videos/1/source.mp4',
        videoUrl: '/uploads/story-videos/1/video.mp4', posterUrl: '/uploads/story-videos/1/poster.jpg',
        durationSec: 12, width: 720, height: 1280, bytes: 100,
        status: 'ready', enabled: true, sort: 0, errorMessage: '', attemptCount: 1,
        uploadAdminName: 'E2E', publishTime: 1,
        createTime: '2026-11-06 10:00:00', updateTime: '2026-11-06 10:00:00',
      });
      return { farmerId: farmer.farmerId, goodsId: goods.goodsId };
    });
    const feed = await api.getStoryFeed();
    assert.strictEqual(feed.list.length, 1, '故事流只应展示已发布视频');
    const storyCards = feed.list;
    assert.strictEqual(storyCards[0].farmerId, videoFixture.farmerId);
    assert.strictEqual(storyCards[0].goodsId, videoFixture.goodsId);
    assert.ok(storyCards[0].displayName.indexOf('E2E联系人') === 0);
    assert.ok(storyCards[0].videoUrl);
    assert.strictEqual(storyCards.every(function (c) { return c.cardType === 'story'; }), true);
    ok('纯视频故事流 1 条（绑定商家 + 商品，无图片卡）');
    assert.strictEqual(JSON.stringify(feed).indexOf('idCardNo'), -1, '故事流数据不得含证件号');
    ok('首屏（故事流）数据无敏感字段泄漏');

    assert.ok(storyCards.every(function (s) {
      return typeof s.videoUrl === 'string' && typeof s.videoPoster === 'string' &&
        typeof s.videoDurationSec === 'number';
    }), '故事流每条都要下发 videoUrl / videoPoster / videoDurationSec');
    assert.ok(storyCards.every(function (s) { return s.videoDurationSec > 0; }));
    assert.ok(storyCards.every(function (s) { return !!s.videoPoster; }));
    ok('视频字段齐备：play URL / poster / duration 均来自视频记录');

    const list = await api.getGoodsList({ farmerId: storyCards[0].farmerId, pageNum: 1, pageSize: 20 });
    assert.ok(list.list.length > 0 && list.hasMore !== undefined, '她的产品分页结构齐备');
    assert.ok(list.list.every(function (g) { return Object.prototype.hasOwnProperty.call(g, 'tag') && typeof g.mainImage === 'string'; }), '商品行需要 tag/mainImage');
    assert.ok(list.list.every(function (g) { return String(g.farmerId) === String(feed.list[0].farmerId); }),
      '按 farmerId 过滤必须命中所属农户');
    ok('她的产品 ' + list.total + ' 个（按 farmerId 过滤，含 tag/mainImage/分页）');

    const detail = await api.getGoodsDetail({ goodsId: storyCards[0].goodsId });
    assert.ok(detail.skus[0].spec && detail.skus[0].price > 0, '详情 SKU 字段应为 spec/price/stock');
    assert.ok(detail.farmer && detail.farmer.name && detail.farmer.storyEntry !== undefined, '详情农户卡字段齐备');
    assert.ok(detail.services.length > 0 && detail.tags.length > 0, '服务承诺与标签齐备');
    ok('商品详情：' + detail.name + '（' + detail.skus.length + ' 规格 / 农户 ' + detail.farmer.name + '）');

    // 后续下单都用首规格（购物车下线后，「立即购买」就是拿详情页选中的 SKU 直购）
    const buySku = detail.skus[0];

    const batch = await api.getGoodsBatch({ goodsIds: '1,2' });
    assert.ok(batch['1'] && batch['1'].skus.length, '批量取商品应返回 SKU');
    ok('批量取商品正常（海报 / 分享卡等批量刷新场景）');

    console.log('========================================================');
    console.log('③ 快递链路（批次 4）：下单 → 支付 → 运营接单发货 → 确认收货 → 售后');

    const addrList = await api.getAddressList();
    assert.ok(addrList.length > 0 && addrList[0].addressId, '地址簿可用');
    assert.strictEqual(addrList[0].isDefault, 1, '默认地址置顶');
    ok('收货地址 ' + addrList.length + ' 条（默认地址置顶）');

    assert.strictEqual(detail.shopId, 1, '商品详情应下发挂载店铺 shopId');
    assert.deepStrictEqual(detail.fulfillTypes, ['delivery'], '商品详情应下发快递履约方式');
    ok('商品挂载店铺：' + detail.shopId + '（履约 ' + detail.fulfillTypes.join('/') + '）');

    // 服务端口径：不传 addressId 时回落地址簿第一条；地址簿为空才 40003
    const fbCreated = await api.createOrder({
      items: [{ goodsId: detail.goodsId, skuId: buySku.skuId, qty: 1 }],
      fulfillType: 2, shopId: detail.shopId,
      idempotentKey: 'e2e-addrfb',
    });
    const fbDetail = await api.getOrderDetail({ orderNo: fbCreated.orderNo });
    assert.ok(fbDetail.receiverName && fbDetail.receiverAddress, '应按地址簿回落落收件快照');
    ok('不传 addressId 回落地址簿第一条（' + fbDetail.receiverName + ' / ' + fbDetail.receiverAddress + '）');
    await api.cancelOrder({ orderNo: fbCreated.orderNo });

    // 自提已下线：历史枚举值必须被拒绝
    const ftPickup = await api.createOrder({
      items: [{ goodsId: detail.goodsId, skuId: buySku.skuId, qty: 1 }],
      fulfillType: 1, shopId: detail.shopId, addressId: addrList[0].addressId,
    }).catch(function (e) { return e; });
    assert.ok(ftPickup && ftPickup.code === 40008 && /自提已下线/.test(ftPickup.message),
      '自提应已下线（40008），实际 ' + JSON.stringify(ftPickup));
    ok('fulfillType=1（自提）下单被拒：' + ftPickup.message);

    // 全国快递下单：远地址照样能发（不再有配送范围拦截）
    const created = await api.createOrder({
      items: [{ goodsId: detail.goodsId, skuId: buySku.skuId, qty: 2 }],
      fulfillType: 2, shopId: detail.shopId, addressId: addrList[0].addressId,
      remark: '契约自测单',
      idempotentKey: 'e2e-1',
    });
    assert.ok(created.orderNo && created.payAmount > 0, '下单应返回 orderNo / payAmount');
    assert.strictEqual(created.fulfillType, 2, '履约方式应为快递');
    ok('快递下单成功 ' + created.orderNo + '（实付 ' + money.fen2yuan(created.payAmount) +
      ' 元，含快递费 ' + money.fen2yuan(created.freightAmount) + '）');

    const pending = await api.getOrderDetail({ orderNo: created.orderNo });
    assert.strictEqual(pending.statusText, '待付款', '订单详情状态文案应与状态机一致');
    assert.ok(pending.expireAt > Date.now(), '待付款应返回倒计时截止时间');
    assert.ok(pending.actions.indexOf('pay') > -1 && pending.actions.indexOf('cancel') > -1, '按钮应由状态机下发');
    assert.strictEqual(pending.items[0].goodsName, detail.name, '订单明细字段齐备');
    assert.ok(pending.fulfill && pending.fulfill.shopName, '订单详情应下发发货店铺');
    ok('订单详情：' + pending.statusText + '，发货店铺「' + pending.fulfill.shopName + '」');

    await api.payOrder({ orderNo: created.orderNo });
    const paid = await api.getOrderDetail({ orderNo: created.orderNo });
    assert.strictEqual(paid.status, 1, '支付后应为待接单');
    ok('演示支付成功 → 待接单');

    // 支付成功 · 助农凭证：金额口径来自成交快照；未配置时必须为 null（页面显示「自动计算」）
    const receipt = await api.getOrderReceipt({ orderNo: created.orderNo });
    assert.ok(receipt.farmer && receipt.farmer.name, '凭证应定位到这一单帮到的农户');
    assert.strictEqual(receipt.payAmountFen, paid.payAmount, '凭证实付应与订单详情一致');
    if (receipt.configured) {
      assert.ok(receipt.farmerIncomeFen > 0 && receipt.farmerIncomeFen < receipt.payAmountFen,
        '已配置时农户实得应在 0 与实付之间');
    } else {
      assert.strictEqual(receipt.farmerIncomeFen, null, '未配置时不得给估算金额');
    }
    ok('助农凭证：帮到「' + receipt.farmer.name + '」' +
      (receipt.configured ? '，农户实得 ¥' + money.fen2yuan(receipt.farmerIncomeFen) : '（结算配置未就绪，金额留空）'));

    // 海报小程序码：服务端没有 AppSecret 时必须走降级分支，不能返回一张假图
    const poster = await api.getPosterCode({ page: 'pages/goods-detail/index' });
    assert.ok(poster.scene && poster.scene.length === 6, '海报 scene 应是我的 6 位推荐码');
    assert.strictEqual(poster.page, 'pages/goods-detail/index');
    if (poster.configured) {
      assert.ok(poster.imageBase64.length > 100, '已配置时应返回可用的小程序码图');
    } else {
      assert.strictEqual(poster.imageBase64, '', '未配置 AppSecret 时不得下发空图或假图');
      assert.ok(poster.tip.indexOf(poster.scene) > -1, '降级文案要给出替代路径');
    }
    ok('海报小程序码：' + (poster.configured ? '已出码' : '未配置 AppSecret，降级为推荐码 ' + poster.scene));

    // 多商户口径：发货只能由订单所属商家操作，平台运营不得代发
    const adminToken = await adminLogin('superadmin');
    const platformAccept = await adminCallRaw('/api/admin/fulfill/accept',
      { orderNo: created.orderNo, expressCompany: '中通快递', expressNo: 'ZT7852012345678' }, adminToken);
    assert.ok(platformAccept && platformAccept.code === 40307,
      '平台运营代商家发货应 40307，实际 ' + JSON.stringify(platformAccept));
    ok('平台运营代发货被拒：' + platformAccept.message);

    // 商家端接单即发货：必填快递公司 + 运单号
    const merchantToken = await adminLogin('merchant1');
    const missingNo = await adminCallRaw('/api/admin/fulfill/accept',
      { orderNo: created.orderNo, expressCompany: '中通快递' }, merchantToken);
    assert.ok(missingNo && missingNo.code === 40002, '缺运单号应 40002，实际 ' + JSON.stringify(missingNo));
    ok('发货缺运单号被拦截：' + missingNo.message);

    await adminCall('/api/admin/fulfill/accept',
      { orderNo: created.orderNo, expressCompany: '中通快递', expressNo: 'ZT7852012345678' }, merchantToken);
    const accepted = await api.getOrderDetail({ orderNo: created.orderNo });
    assert.strictEqual(accepted.status, 2, '接单即发货 → 待收货');
    assert.strictEqual(accepted.statusText, '待收货');
    assert.ok(accepted.express && accepted.express.company === '中通快递', '应回显快递公司');
    assert.strictEqual(accepted.express.no, 'ZT7852012345678', '应回显运单号');
    assert.ok(accepted.express.traces.length >= 1, '应带发货轨迹');
    assert.ok(accepted.actions.indexOf('confirm') > -1, '待收货应可确认收货');
    ok('运营端接单发货 → 待收货（' + accepted.express.company + ' ' + accepted.express.no + '）');

    // 确认收货 → 已完成
    await api.confirmOrder({ orderNo: created.orderNo });
    const doneDetail = await api.getOrderDetail({ orderNo: created.orderNo });
    assert.strictEqual(doneDetail.status, 3, '确认收货后应为已完成');
    assert.strictEqual(doneDetail.statusText, '已完成');
    assert.ok(doneDetail.actions.indexOf('refund') > -1, '已完成订单应下发「申请售后」');
    ok('确认收货 → 已完成（可申请售后）');

    const refund = await api.refundOrder({ orderNo: created.orderNo, reason: config.REFUND_REASONS[1], desc: '测试售后' });
    const refundDetail = await api.getOrderDetail({ orderNo: created.orderNo });
    assert.strictEqual(refundDetail.status, 5, '售后中');
    assert.strictEqual(refundDetail.refund.amount, refundDetail.payAmount, '仅退款默认全额');
    assert.ok(refund.refundNo, '应返回退款单号');
    ok('售后申请成功 → 售后中（' + refund.refundNo + '）');
    const aftersaleTab = await api.getOrderList({ status: 'refund', pageNum: 1, pageSize: 10 });
    assert.ok(aftersaleTab.list.some(function (o) { return o.orderNo === created.orderNo; }),
      '售后 Tab 应筛出正在售后中的订单');
    ok('售后 Tab 命中当前售后订单');

    // 待付款取消 → 释放库存
    const stockBefore = (await api.getGoodsDetail({ goodsId: 2 })).skus[0].stock;
    const order2 = await api.createOrder({
      items: [{ goodsId: 2, skuId: 201, qty: 3 }],
      fulfillType: 2, shopId: 2, addressId: addrList[0].addressId, // goodsId 2 挂「王阿姨蔬菜基地」
    });
    const stockHeld = (await api.getGoodsDetail({ goodsId: 2 })).skus[0].stock;
    assert.strictEqual(stockHeld, stockBefore - 3, '下单应占用库存');
    await api.cancelOrder({ orderNo: order2.orderNo });
    const stockBack = (await api.getGoodsDetail({ goodsId: 2 })).skus[0].stock;
    assert.strictEqual(stockBack, stockBefore, '取消应释放库存');
    ok('取消订单释放库存：' + stockBefore + ' → ' + stockHeld + ' → ' + stockBack);

    const badges = await api.getOrderCount();
    assert.ok(['pay', 'ship', 'receive', 'done', 'refund'].every(function (k) { return badges[k] !== undefined; }), '我的页角标字段齐备');
    assert.ok(badges.refund >= 1, '售后中订单应计入售后角标');
    ok('订单角标（我的页 4 入口）：待付款 ' + badges.pay + ' / 待接单 ' + badges.ship + ' / 待收货 ' + badges.receive + ' / 已完成 ' + badges.done);

    const orderPage = await api.getOrderList({ status: 5, pageNum: 1, pageSize: 5 });
    assert.ok(orderPage.list.some(function (o) { return o.orderNo === created.orderNo; }), '售后中列表应命中');
    ok('订单列表筛选与分页正常（售后中 ' + orderPage.total + ' 单）');

    console.log('========================================================');
    console.log('⑤ 助残专区与农户侧');

    const farmers = await api.getFarmerList({ pageNum: 1, pageSize: 20 });
    assert.ok(farmers.list.length > 0 && farmers.list[0].incomeTotal !== undefined, '农户列表字段齐备');
    assert.ok(farmers.list[0].region && farmers.list[0].disabilityType, '农户列表需脱敏地区与残疾类型');
    ok('助残专区 ' + farmers.total + ' 户（脱敏：地区 + 残疾类型）');

    const story = await api.getFarmerDetail({ farmerId: farmers.list[0].farmerId });
    assert.ok(story.story && story.authNote, '农户故事需带授权说明');
    ok('农户故事详情（含书面授权说明）');

    let center = await api.getFarmerCenter();
    assert.strictEqual(center.certStatus, -1, '初始未入驻');
    ok('农户中心初始状态：' + center.certText);

    const cert = await api.getFarmerCert();
    assert.ok(cert.materialTypes.length >= 3 && cert.disabilityTypes.length === 4, '认证表单字典应由服务端下发');
    assert.strictEqual(JSON.stringify(cert).indexOf('idCardNo'), -1, 'C 端不得下发证件号字段');
    ok('认证档案：字典下发（' + cert.materialTypes.length + ' 类材料 / ' + cert.disabilityTypes.length + ' 种残疾类型），无证件号');

    let submitErr = null;
    try {
      await api.submitFarmerCert({ name: '', agreed: false });
    } catch (e) {
      submitErr = e;
    }
    assert.ok(submitErr && submitErr.message, '非法提交应被服务端拦截并回传文案');
    ok('认证提交校验回传：' + submitErr.message);

    await api.submitFarmerCert({
      name: '李大哥家庭农场', contactName: '李建国', phone: '13877218899',
      region: ['湖南省', '湘西州', '十八洞村'], regionText: '湖南省 湘西州 十八洞村',
      disabilityType: '肢体残疾', disabilityLevel: 2,
      materials: [
        { type: 'id_card_front', name: '身份证正面.jpg' },
        { type: 'id_card_back', name: '身份证反面.jpg' },
        { type: 'disability_card', name: '残疾人证.jpg' },
      ],
      agreed: true,
    });
    center = await api.getFarmerCenter();
    assert.strictEqual(center.certStatus, 0, '提交后应为待审核');
    ok('提交认证 → ' + center.certText + '（等待运营审核）');

    const lockedIncome = await api.getFarmerIncome({ pageNum: 1 });
    assert.strictEqual(lockedIncome.certified, false, '待审核不可查看账单');
    ok('待审核期间收益账单关闭（certified=false）');

    // 运营端审核通过
    await adminCall('/api/admin/farmer/audit', { farmerId: center.farmerId, result: 1 }, adminToken);
    center = await api.getFarmerCenter();
    assert.strictEqual(center.certStatus, 1, '审核后应已认证');
    assert.strictEqual(center.materialDeleted, true, '证件材料应删除');
    ok('运营端一级审核通过 → ' + center.certText + '，证件材料已删除');

    const income = await api.getFarmerIncome({ pageNum: 1, pageSize: 5 });
    assert.strictEqual(income.certified, true, '认证后账单开放');
    assert.ok(income.summary.incomeTotalFen > 0 && income.list.length === 5, '账单分页与汇总');
    assert.ok(income.list[0].settleText && income.list[0].settleTone, '账单行需带结算状态');
    ok('收益账单开放：累计 ' + money.fen2yuan(income.summary.incomeTotalFen) + ' 元 / 待结算 ' + money.fen2yuan(income.summary.pendingSettleFen) + ' 元');

    const pendingIncome = await api.getFarmerIncome({ pageNum: 1, settleStatus: '0' });
    assert.ok(pendingIncome.list.every(function (r) { return r.settleStatus === 0; }), '待结算筛选口径');
    ok('账单「待结算」筛选正确（' + pendingIncome.list.length + ' 条）');

    const logs = await api.getFarmerMaterialLogs();
    assert.ok(logs.list.length >= 2 && logs.list[0].adminName && logs.list[0].timeText, '材料访问记录字段齐备');
    assert.strictEqual(logs.retentionHours, 24);
    ok('材料访问记录 ' + logs.list.length + ' 条（查看人 / 用途 / 时间 / 24h 保留）');

    console.log('========================================================');
    console.log('⑥ 换零钱（批次 3，真服务端）');

    /*
     * 这一段的用处：验证 api/mp.js 的两个新方法在**真后端**上的请求/响应契约。
     * smoke_mock 验的是 Mock 口径、server/tools/smoke_love_exchange 验的是后端逻辑，
     * 只有这里能同时证明「小程序发出的字段名」和「服务端读的字段名」是同一个。
     */
    const loveSum = await api.getLoveSummary();
    assert.strictEqual(loveSum.exchangeEnabled, true, '兑换接口已上线，开关默认开');
    assert.strictEqual(loveSum.exchangeMinFen, 100, '起兑额 1 元');
    assert.strictEqual(loveSum.loveRate, 10, '汇率 1 元 = 10 爱心值');

    // 余额不足/金额非法都该被服务端挡住，且错误码是业务码（不是 500）
    let bizCode = 0;
    try {
      await api.exchangeLove({ amountFen: 350 });
    } catch (e) {
      bizCode = e.code;
    }
    assert.strictEqual(bizCode, 40073, '带角分应被服务端拒（40073），实际：' + bizCode);

    // 用余额能覆盖的整数元提交；余额为 0 时跳过（e2e 账号是新注册用户，可能没有爱心值）
    if (loveSum.balance >= 10) {
      const yuan = Math.max(1, Math.floor(loveSum.balance / loveSum.loveRate));
      const ex = await api.exchangeLove({ amountFen: yuan * 100 });
      assert.ok(/^EX\d{14}$/.test(ex.exchangeNo), '单号格式，实际：' + ex.exchangeNo);
      // 期望值取「客户拍板的 1 元 = 10」这个规格常量，不拿 loveSum.loveRate 当期望 ——
      // 用服务端下发的参数去验服务端自己的计算，汇率下发错了这条也照样绿
      assert.strictEqual(ex.loveAmount, yuan * 10, '爱心值 = 元数 × 10（1 元 = 10 爱心值）');
      assert.strictEqual(ex.status, 0, '新单待打款');
      assert.strictEqual(ex.summary.balance, loveSum.balance - yuan * 10, '余额已同步扣减');

      const mine = await api.getLoveExchanges({ pageNum: 1, pageSize: 10 });
      assert.strictEqual(mine.list[0].exchangeNo, ex.exchangeNo, '兑换记录应能看到刚提交的单');
      ok('真后端兑换：兑 ¥' + yuan + ' 扣 ' + ex.loveAmount + ' 爱心值，单号 ' + ex.exchangeNo);
    } else {
      // 余额不够时必须是业务码 40072 而不是 500：新用户点兑换要看到「爱心值不够」，
      // 而不是「服务器开小差」——这条比"能不能兑成功"更常被用户碰到
      let poor = 0;
      try {
        await api.exchangeLove({ amountFen: 100 });
      } catch (e) {
        poor = e.code;
      }
      assert.strictEqual(poor, 40072, '余额不足应 40072，实际：' + poor);
      ok('真后端兑换：余额 ' + loveSum.balance + ' 时兑 ¥1 被拒（40072 余额不足，不是 500）');
    }

    console.log('========================================================');
    console.log('⑦ 消息中心与埋点');

    const msgs = await api.getMessageList({});
    assert.ok(msgs.list.length > 0 && msgs.unread >= 0, '消息列表结构齐备');
    const certMsg = msgs.list.filter(function (m) { return m.type === 'cert'; });
    assert.ok(certMsg.length > 0, '认证类站内信应已推送');
    await api.readMessage({ msgId: certMsg[0].msgId });
    const msgs2 = await api.getMessageList({});
    const readBack = (msgs2.list.filter(function (m) { return String(m.msgId) === String(certMsg[0].msgId); })[0] || {});
    assert.strictEqual(readBack.read, true, '标记的那条消息应为已读');
    assert.ok(msgs2.unread <= msgs.unread, '未读数不应增加（后台可能同时推送新消息）');
    ok('消息中心：3 类消息 / 标记已读生效（未读 ' + msgs.unread + ' → ' + msgs2.unread + '）');

    // 埋点上报（utils/track.js 在真实环境下会批量 POST 到这里）
    const trackRes = await fetch('http://127.0.0.1:' + E2E_PORT + '/api/mp/track/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ list: [{ event: 'e2e_contract', params: { step: 1 }, page: 'home', ts: Date.now() }] }),
    });
    const trackJson = await trackRes.json();
    assert.strictEqual(trackJson.code, 0, '埋点批量上报接口应可用');
    assert.strictEqual(trackJson.data.received, 1);
    ok('埋点上报接口可用（/api/mp/track/batch 接收 1 条）');

    // health 只暴露存活信息，业务量必须走业务接口（明细端点要令牌，契约层不该依赖）
    const healthRes = await fetch('http://127.0.0.1:' + E2E_PORT + '/api/health');
    const health = (await healthRes.json()).data;
    assert.strictEqual(health.status, 'ok', '健康检查应报存活');
    assert.ok(health.version && health.time, '健康检查应带版本与时间');
    assert.strictEqual(health.orders, undefined, 'health 不得回传内部业务量');
    const allOrders = await api.getOrderList({ status: 'all', pageNum: 1, pageSize: 20 });
    assert.ok(allOrders.total >= 5, '订单应已写库，实际 ' + allOrders.total);
    ok('后端落库正常（我的订单 ' + allOrders.total + ' 单；health 仅存活信息）');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言（小程序端未改任何调用代码，仅切换 ENV）');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
  } finally {
    if (server) server.close();
    if (USE_MYSQL) {
      try { await store.close(); } catch (e) {} // 不关连接池会让进程挂住，看起来像超时
    }
    setTimeout(function () {
      try {
        require('fs').rmSync(DATA_DIR, { recursive: true, force: true });
      } catch (err) {}
      process.exit(failed ? 1 : 0);
    }, 300);
  }
})();

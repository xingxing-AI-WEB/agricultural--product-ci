/**
 * 微信发货信息同步（方案 A）纯逻辑回归。
 *
 * 不调用微信接口：只验证 buildPayload 的跳过条件、普通商户/服务商两种 mchid、
 * 运单/快递公司/payer_openid/时间格式等契约。真实上传由线上凭证决定。
 */

process.env.WX_APPID = 'wxtest123';
process.env.WX_SECRET = 'secret-test';
process.env.WX_PAY_MODE = 'direct';
process.env.WX_PAY_MCHID = '1900000109';

const assert = require('assert');
const config = require('../src/config');
const payment = require('../src/payment');
const wxLogistics = require('../src/wechatLogistics');

let passed = 0;
function ok(msg) { passed += 1; console.log('  [PASS] ' + msg); }

function makeWorld(overrides) {
  const o = overrides || {};
  const order = Object.assign({
    orderNo: '202611160001',
    userId: 1,
    shopId: 9,
    status: 2,
    shipTime: Date.UTC(2026, 10, 16, 3, 20, 0),
    receiverPhone: '13800001234',
    items: [{ goodsName: '高山有机番茄 3斤装' }, { goodsName: '现摘菜心 2斤装' }],
    express: { company: '中通快递', no: 'ZT123456789012', carrierCode: 'zto' },
  }, o.order || {});
  const d = {
    users: [{ userId: 1, openid: 'o-test-openid', nickname: '测试用户' }],
    shops: [{ shopId: 9, name: '测试门店', phone: '0731-88886666' }],
    orders: [order],
    paymentTransactions: [Object.assign({
      id: 1,
      orderNo: order.orderNo,
      provider: 'wechat',
      providerMode: 'direct',
      status: payment.PAYMENT_STATUS.PAID,
      transactionId: '4200000000202611160000000001',
      subMchid: '',
    }, o.tx || {})],
  };
  return { d: d, order: order };
}

function build(overrides) {
  const w = makeWorld(overrides);
  const tx = w.d.paymentTransactions[0];
  return wxLogistics.buildPayload(w.d, w.order, tx, w.order.shipTime);
}

// 1) 正常直连商户：完整 payload
const direct = build();
assert.ok(direct.payload, '正常订单应构造出 payload：' + JSON.stringify(direct));
const p = direct.payload;
assert.strictEqual(p.order_key.order_number_type, 2);
assert.strictEqual(p.order_key.transaction_id, '4200000000202611160000000001');
assert.strictEqual(p.order_key.mchid, '1900000109', 'direct 模式应使用 WX_PAY_MCHID');
assert.strictEqual(p.logistics_type, 1);
assert.strictEqual(p.delivery_mode, 1);
assert.strictEqual(p.payer_openid, 'o-test-openid');
assert.strictEqual(p.shipping_list.length, 1);
assert.strictEqual(p.shipping_list[0].tracking_no, 'ZT123456789012');
assert.strictEqual(p.shipping_list[0].express_company, 'ZTO', '中通应映射为微信编码 ZTO');
assert.ok(p.shipping_list[0].item_desc.indexOf('高山有机番茄') > -1);
assert.strictEqual(p.shipping_list[0].contact.consignor_contact, '0731-88886666');
assert.strictEqual(p.shipping_list[0].contact.receiver_contact, '13800001234');
assert.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(p.upload_time), 'upload_time 应为 +08:00 格式');
ok('直连商户：交易号 / mchid / 运单 / 快递编码 / openid / 时间格式正确');

// 2) 服务商模式：mchid 取支付流水上的 sub_mchid
const oldMode = config.payment.wechat.mode;
config.payment.wechat.mode = 'partner';
const partner = build({ tx: { providerMode: 'partner', subMchid: '1900000108' } });
assert.ok(partner.payload, '服务商订单应构造出 payload');
assert.strictEqual(partner.payload.order_key.mchid, '1900000108', 'partner 模式应使用二级商户号');
config.payment.wechat.mode = oldMode;
ok('服务商模式：mchid 使用支付流水 sub_mchid');

// 3) 各种跳过条件
assert.ok(build({ tx: { provider: 'mock' } }).skip.indexOf('非微信支付') > -1);
assert.ok(build({ tx: { transactionId: 'MOCKTX20261116' } }).skip.indexOf('交易号') > -1);
assert.ok(build({ order: { express: { company: '某快递', no: 'X1', carrierCode: 'other' } } })
  .skip.indexOf('未映射') > -1);
assert.ok(build({ order: { receiverPhone: '' }, tx: { status: payment.PAYMENT_STATUS.PENDING } })
  .skip.indexOf('已支付') > -1);
const noOpenid = build();
assert.ok(noOpenid.payload, '默认世界应可构造');
const wNoOpenid = makeWorld();
wNoOpenid.d.users[0].openid = '';
const skipOpenid = wxLogistics.buildPayload(wNoOpenid.d, wNoOpenid.order, wNoOpenid.d.paymentTransactions[0]);
assert.ok(skipOpenid.skip.indexOf('openid') > -1, '缺 openid 应跳过');
ok('跳过条件：模拟支付 / MOCKTX / 未知快递 / 未支付 / 缺 openid');

// 4) uploadShippingInfo 对跳过订单不发网络请求，返回 skipped
(async function () {
  const w = makeWorld({ tx: { provider: 'mock' } });
  const res = await wxLogistics.uploadShippingInfo({ d: w.d }, w.order);
  assert.strictEqual(res.status, 'skipped');
  assert.ok(res.reason.indexOf('非微信支付') > -1);
  ok('uploadShippingInfo：模拟支付订单返回 skipped，不请求微信');
  // 5) Concurrent callers for one order share one external upload task.
  let onceCalls = 0;
  const onceResults = await Promise.all([
    wxLogistics.runOnce('order-once', async function () {
      onceCalls += 1;
      await new Promise(function (resolve) { setTimeout(resolve, 20); });
      return { status: 'uploaded' };
    }),
    wxLogistics.runOnce('order-once', async function () {
      onceCalls += 1;
      return { status: 'uploaded' };
    }),
  ]);
  assert.strictEqual(onceCalls, 1, 'concurrent retries must share one upload task');
  assert.strictEqual(onceResults[0].status, 'uploaded');
  assert.strictEqual(onceResults[1].status, 'uploaded');
  ok('concurrent retry for one order runs the external upload once');

  console.log('========================================================');
  console.log('微信发货信息同步回归通过：' + passed + ' 项');
})().catch(function (e) {
  console.error(e);
  process.exit(1);
});

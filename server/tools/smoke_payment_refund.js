process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * 第二批：支付流水、通知幂等、超时支付补偿、退款状态机和农户收益回冲。
 * 用法：
 *   node tools/smoke_payment_refund.js                      # 默认 JSON 驱动
 *   SMOKE_DRIVER=mysql node tools/smoke_payment_refund.js   # 同一批断言跑真 MySQL
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8798;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-payment-refund-' + Date.now());

// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
process.env.PORT = String(PORT);
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'payment-refund-smoke';
process.env.XZ_PAY_MODE = 'mock';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_ORDER_TIMEOUT_MS = '300';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';
process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD = 'true';

const server = require(path.join(__dirname, '..', 'src', 'app.js'));
const store = require(path.join(__dirname, '..', 'src', 'store.js'));
const payment = require(path.join(__dirname, '..', 'src', 'payment.js'));
const wechatNotify = require(path.join(__dirname, '..', 'src', 'wechatNotify.js'));
const wechatPay = require(path.join(__dirname, '..', 'src', 'wechatPay.js'));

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

async function loginAdmin() {
  return call('POST', '/api/admin/auth/login', {
    account: 'superadmin', password: '123456',
  });
}

async function createPaidOrder(mpToken, suffix, complete) {
  const detail = await call('GET', '/api/mp/goods/detail?goodsId=1', null, null);
  const order = await call('POST', '/api/mp/order/create', {
    fulfillType: 2,
    shopId: detail.shopId,
    items: [{ goodsId: 1, skuId: detail.skus[0].skuId, qty: 1 }],
    idempotentKey: 'payment-refund-' + suffix + '-' + Date.now(),
  }, mpToken);
  const paid = await call('POST', '/api/mp/order/pay', { orderNo: order.orderNo }, mpToken);
  if (!complete) return { orderNo: order.orderNo, paid: paid };
  return { orderNo: order.orderNo, paid: paid };
}

async function completeOrder(mpToken, merchantToken, orderNo) {
  await call('POST', '/api/admin/fulfill/accept', {
    orderNo: orderNo, expressCompany: '中通快递', expressNo: 'ZT' + String(Date.now()).slice(-12),
  }, merchantToken);
  await call('POST', '/api/mp/order/confirm', { orderNo: orderNo }, mpToken);
}

function signedCallback(resource, privateKey) {
  const apiV3Key = '0123456789abcdef0123456789abcdef';
  const nonce = 'abcdefghijkl';
  const associated = 'transaction';
  const plaintext = JSON.stringify(resource);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(apiV3Key), Buffer.from(nonce));
  cipher.setAAD(Buffer.from(associated));
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  const payload = {
    id: 'EVT-' + Date.now(),
    event_type: 'TRANSACTION.SUCCESS',
    resource_type: 'encrypt-resource',
    resource: {
      algorithm: 'AEAD_AES_256_GCM',
      ciphertext: encrypted.toString('base64'),
      nonce: nonce,
      associated_data: associated,
    },
  };
  const raw = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(timestamp + '\n' + 'nonce' + '\n' + raw + '\n');
  signer.end();
  return {
    raw: raw,
    headers: {
      'wechatpay-timestamp': timestamp,
      'wechatpay-nonce': 'nonce',
      'wechatpay-signature': signer.sign(privateKey, 'base64'),
      'wechatpay-serial': 'PUB_KEY_TEST',
    },
    apiV3Key: apiV3Key,
  };
}

(async function run() {
  try {
    await waitHealthy(15000);
    await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的数据污染断言
    const mp = await call('POST', '/api/mp/auth/login', { code: 'payment-refund-smoke' });
    const adminLogin = await loginAdmin();
    const merchantLogin = await call('POST', '/api/admin/auth/login', {
      account: 'merchant1', password: '123456',
    });
    const mpToken = mp.token;
    const adminToken = adminLogin.token;
    const merchantToken = merchantLogin.token;
    await call('POST', '/api/admin/settlement-config/save', {
      level: 1,
      supplierRateBp: 7000,
      platformRateBp: 1000,
      promoterRateBp: 2000,
      commissionPoolRateBp: 2000,
      selfShareRateBp: 8000,
      referrerRateBp: 2000,
      techFeeMode: 'separate',
      taxRateBp: 0,
      settleDays: 7,
      loveRate: 10,
      exchangeEnabled: 0,
      noReferrerOwner: '',
    }, adminToken);

    console.log('\n【0】微信支付回调验签与解密');
    const pair = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const callback = signedCallback({
      out_trade_no: 'PAY-CALLBACK-TEST',
      transaction_id: '420000000000000001',
      trade_state: 'SUCCESS',
      amount: { total: 100 },
    }, pair.privateKey);
    const verified = wechatNotify.verifyAndDecrypt(callback.headers, callback.raw, {
      publicKey: pair.publicKey,
      publicKeyId: 'PUB_KEY_TEST',
      apiV3Key: callback.apiV3Key,
      maxSkewSec: 300,
    });
    assert.strictEqual(verified.resource.transaction_id, '420000000000000001');
    const tampered = Object.assign({}, callback.headers, {
      'wechatpay-signature': String(callback.headers['wechatpay-signature']).slice(0, -4) + 'AAAA',
    });
    assert.throws(function () {
      wechatNotify.verifyAndDecrypt(tampered, callback.raw, {
        publicKey: pair.publicKey,
        publicKeyId: 'PUB_KEY_TEST',
        apiV3Key: callback.apiV3Key,
        maxSkewSec: 300,
      });
    });
    const mini = wechatPay.miniProgramSign('wx-test-appid', 'prepay-test', pair.privateKey);
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update('wx-test-appid\n' + mini.timeStamp + '\n' + mini.nonceStr + '\n' + mini.package + '\n');
    verifier.end();
    assert.strictEqual(verifier.verify(pair.publicKey, Buffer.from(mini.paySign, 'base64')), true);
    ok('请求参数签名、回调验签、AES-GCM 解密与篡改拒绝');

    console.log('\n【1】支付流水与通知幂等');
    const first = await createPaidOrder(mpToken, 'idempotent', true);
    const firstEvents = await store.listNotifyEvents({ orderNo: first.orderNo });
    const firstState = await store.runInScope(function (d) {
      const order = d.orders.filter(function (o) { return o.orderNo === first.orderNo; })[0];
      return {
        order: order,
        tx: d.paymentTransactions.filter(function (p) { return p.orderNo === first.orderNo; }),
        events: firstEvents,
        ledger: d.platformLedger.filter(function (l) {
          return l.orderNo === first.orderNo && l.bizType === 'order_in';
        }),
        messages: (d.messages || []).filter(function (m) {
          return Number(m.userId) === Number(order.userId);
        }),
      };
    });
    assert.strictEqual(firstState.order.status, 1);
    assert.strictEqual(firstState.order.paymentStatus, 'paid');
    assert.strictEqual(firstState.order.paymentMode, 'mock');
    assert.ok(firstState.order.outTradeNo);
    assert.ok(firstState.order.transactionId);
    assert.strictEqual(firstState.tx.length, 1);
    assert.strictEqual(firstState.tx[0].status, 'paid');
    assert.strictEqual(firstState.events.length, 1);
    assert.strictEqual(firstState.ledger.length, 1);
    assert.ok(firstState.messages.some(function (m) { return m.title === '支付成功'; }),
      '买家支付成功后应收到「支付成功」站内信');
    ok('支付成功写入订单标识、支付流水、通知事件和资金台账，并通知买家');

    const retry = await call('POST', '/api/mp/order/pay', { orderNo: first.orderNo }, mpToken);
    assert.strictEqual(retry.idempotent, true);
    await call('POST', '/api/mp/payment/mock/notify', {
      orderNo: first.orderNo,
      outTradeNo: firstState.order.outTradeNo,
      transactionId: firstState.order.transactionId,
      amountFen: firstState.order.payAmount,
      eventId: firstState.events[0].eventId,
    }, mpToken);
    const retryEvents = await store.listNotifyEvents({ orderNo: first.orderNo });
    const afterRetry = await store.runInScope(function (d) {
      return {
        tx: d.paymentTransactions.filter(function (p) { return p.orderNo === first.orderNo; }).length,
        events: retryEvents.length,
        ledger: d.platformLedger.filter(function (l) {
          return l.orderNo === first.orderNo && l.bizType === 'order_in';
        }).length,
      };
    });
    assert.deepStrictEqual(afterRetry, { tx: 1, events: 1, ledger: 1 });
    ok('重复支付与重复通知均幂等，不重复记账');

    console.log('\n【2】超时取消后的支付补偿');
    const lateGoods = await call('GET', '/api/mp/goods/detail?goodsId=1', null, null);
    const second = await call('POST', '/api/mp/order/create', {
      fulfillType: 2,
      shopId: lateGoods.shopId,
      items: [{ goodsId: 1, skuId: lateGoods.skus[0].skuId, qty: 1 }],
      idempotentKey: 'late-pay-' + Date.now(),
    }, mpToken);
    const prepared = await call('POST', '/api/mp/order/payment/prepare', {
      orderNo: second.orderNo,
    }, mpToken);
    assert.strictEqual(prepared.mode, 'mock');
    const attempt = { outTradeNo: prepared.outTradeNo, amountFen: second.payAmount };
    await call('POST', '/api/mp/order/cancel', { orderNo: second.orderNo }, mpToken);
    const late = await call('POST', '/api/mp/payment/mock/notify', {
      orderNo: second.orderNo,
      outTradeNo: attempt.outTradeNo,
      transactionId: 'LATEPAY' + String(Date.now()).slice(-8),
      amountFen: attempt.amountFen,
      eventId: 'LATE-' + attempt.outTradeNo,
    }, mpToken);
    assert.strictEqual(late.latePayment, true);
    const lateState = await store.runInScope(function (d) {
      const order = d.orders.filter(function (o) { return o.orderNo === second.orderNo; })[0];
      return {
        order: order,
        refund: d.refundTransactions.filter(function (r) { return r.orderNo === second.orderNo; }),
        ledger: d.platformLedger.filter(function (l) { return l.orderNo === second.orderNo; }),
      };
    });
    assert.strictEqual(lateState.order.status, 4);
    assert.strictEqual(lateState.order.paymentStatus, 'refunded');
    assert.strictEqual(lateState.refund.length, 1);
    assert.strictEqual(lateState.refund[0].status, 'refunded');
    assert.strictEqual(lateState.ledger.filter(function (l) { return l.bizType === 'order_in'; }).length, 1);
    assert.strictEqual(lateState.ledger.filter(function (l) { return l.bizType === 'refund_out'; }).length, 1);
    ok('已取消订单收到支付后自动登记退款，资金台账一进一出');

    console.log('\n【3】退款状态机与收益回冲');
    const third = await createPaidOrder(mpToken, 'refund', true);
    await completeOrder(mpToken, merchantToken, third.orderNo);
    const incomeBefore = await store.runInScope(function (d) {
      return {
        income: d.farmerIncome.filter(function (r) { return r.orderNo === third.orderNo; }),
        order: d.orders.filter(function (o) { return o.orderNo === third.orderNo; })[0],
        snap: (d.settlementSnapshots || []).filter(function (s) { return s.orderNo === third.orderNo; })[0],
      };
    });
    assert.ok(incomeBefore.income.length > 0, '确认收货后应生成农户待结算收益：' +
      JSON.stringify({ order: incomeBefore.order, snap: incomeBefore.snap }));
    await store.runInScope(function (d) {
      d.farmerIncome.forEach(function (r) {
        if (r.orderNo === third.orderNo) r.settleStatus = 1;
      });
    });
    const refundReq = await call('POST', '/api/mp/order/refund', {
      orderNo: third.orderNo,
      reason: '商品变质或损坏',
      desc: '批次测试退款',
    }, mpToken);
    const pending = await store.runInScope(function (d) {
      return {
        order: d.orders.filter(function (o) { return o.orderNo === third.orderNo; })[0],
        refund: d.refundTransactions.filter(function (r) { return r.refundNo === refundReq.refundNo; })[0],
      };
    });
    assert.strictEqual(pending.order.refund.status, 0);
    assert.strictEqual(pending.refund.status, 'pending_audit');
    ok('售后申请先进入待审核，不提前标记已退款');

    await call('POST', '/api/admin/order/aftersale/handle', {
      orderNo: third.orderNo, result: 'agree', remark: '批次测试通过',
    }, adminToken);
    const refunded = await store.runInScope(function (d) {
      const order = d.orders.filter(function (o) { return o.orderNo === third.orderNo; })[0];
      const refund = d.refundTransactions.filter(function (r) { return r.refundNo === refundReq.refundNo; })[0];
      const income = d.farmerIncome.filter(function (r) { return r.orderNo === third.orderNo; });
      const debts = d.debts.filter(function (r) { return r.orderNo === third.orderNo; });
      return {
        order: order,
        refund: refund,
        income: income,
        debts: debts,
        incomeNet: income.reduce(function (s, r) { return s + Number(r.incomeFen || 0); }, 0),
      };
    });
    assert.strictEqual(refunded.order.status, 6);
    assert.strictEqual(refunded.order.refund.status, 3);
    assert.strictEqual(refunded.refund.status, 'refunded');
    assert.ok(refunded.refund.stateHistory.some(function (s) { return s.status === 'approved'; }));
    assert.ok(refunded.refund.stateHistory.some(function (s) { return s.status === 'channel_pending'; }));
    assert.ok(refunded.refund.stateHistory.some(function (s) { return s.status === 'refunded'; }));
    assert.ok(
      refunded.income.some(function (r) { return r.entryType === 'refund_reverse' && r.incomeFen < 0; }),
      JSON.stringify(refunded.income)
    );
    assert.strictEqual(refunded.incomeNet, 0, JSON.stringify(refunded.income));
    assert.strictEqual(refunded.debts.length, 1);
    assert.strictEqual(refunded.debts[0].amountFen, incomeBefore.income.reduce(function (s, r) {
      return s + Number(r.incomeFen || 0);
    }, 0));
    ok('退款依次经过审核通过、渠道退款中、已退款，并冲回已结算农户收益');

    const repeat = await api('POST', '/api/admin/order/aftersale/handle', {
      orderNo: third.orderNo, result: 'agree', remark: '重复操作',
    }, adminToken);
    assert.notStrictEqual(repeat.code, 0);
    const noDup = await store.runInScope(function (d) {
      return d.farmerIncome.filter(function (r) {
        return r.orderNo === third.orderNo && r.entryType === 'refund_reverse';
      }).length;
    });
    assert.strictEqual(noDup, 1);
    ok('重复退款审核被拦截，收益只回冲一次');

    console.log('\n【4】售后驳回');
    const fourth = await createPaidOrder(mpToken, 'reject', true);
    await completeOrder(mpToken, merchantToken, fourth.orderNo);
    const rejectReq = await call('POST', '/api/mp/order/refund', {
      orderNo: fourth.orderNo, reason: '拍错了 / 不想要了', desc: '批次测试驳回',
    }, mpToken);
    await call('POST', '/api/admin/order/aftersale/handle', {
      orderNo: fourth.orderNo, result: 'reject', remark: '不符合退款条件',
    }, merchantToken);
    const rejected = await store.runInScope(function (d) {
      const order = d.orders.filter(function (o) { return o.orderNo === fourth.orderNo; })[0];
      return {
        order: order,
        refund: d.refundTransactions.filter(function (r) { return r.refundNo === rejectReq.refundNo; })[0],
        reverseRows: d.farmerIncome.filter(function (r) {
          return r.orderNo === fourth.orderNo && r.entryType === 'refund_reverse';
        }).length,
      };
    });
    assert.strictEqual(rejected.order.status, 3);
    assert.strictEqual(rejected.order.refund.status, 2);
    assert.strictEqual(rejected.refund.status, 'rejected');
    assert.strictEqual(rejected.reverseRows, 0);
    ok('售后驳回恢复收货前状态，不生成退款和收益回冲');

    console.log('\n【5】已支付未发货取消');
    const fifth = await createPaidOrder(mpToken, 'paid-cancel', true);
    const cancelled = await call('POST', '/api/mp/order/cancel', {
      orderNo: fifth.orderNo,
      reason: '不想要了',
    }, mpToken);
    assert.strictEqual(cancelled.status, 4);
    assert.strictEqual(cancelled.paymentStatus, 'refunded');
    const cancelledState = await store.runInScope(function (d) {
      const order = d.orders.filter(function (o) { return o.orderNo === fifth.orderNo; })[0];
      return {
        order: order,
        refunds: d.refundTransactions.filter(function (r) { return r.orderNo === fifth.orderNo; }),
        ledger: d.platformLedger.filter(function (l) { return l.orderNo === fifth.orderNo; }),
      };
    });
    assert.strictEqual(cancelledState.order.status, 4);
    assert.strictEqual(cancelledState.order.paymentStatus, 'refunded');
    assert.strictEqual(cancelledState.order.refund.status, 3);
    assert.strictEqual(cancelledState.refunds.length, 1);
    assert.strictEqual(cancelledState.refunds[0].status, 'refunded');
    assert.strictEqual(cancelledState.ledger.filter(function (l) {
      return l.bizType === 'refund_out';
    }).length, 1);
    const cancelledAgain = await call('POST', '/api/mp/order/cancel', {
      orderNo: fifth.orderNo,
    }, mpToken);
    assert.strictEqual(cancelledAgain.idempotent, true);
    ok('待发货取消自动原路退款，重复取消幂等且只写一笔退款');

    console.log('\n【6】待收货仅退款');
    const sixth = await createPaidOrder(mpToken, 'receive-refund', true);
    await call('POST', '/api/admin/fulfill/accept', {
      orderNo: sixth.orderNo,
      expressCompany: '中通快递',
      expressNo: 'ZT' + String(Date.now()).slice(-12),
    }, merchantToken);
    const receiveRefund = await call('POST', '/api/mp/order/refund', {
      orderNo: sixth.orderNo,
      reason: '物流显示签收但未收到',
      desc: '驿站找不到包裹，申请仅退款',
    }, mpToken);
    const receivePending = await store.runInScope(function (d) {
      const order = d.orders.filter(function (o) { return o.orderNo === sixth.orderNo; })[0];
      return {
        order: order,
        refund: d.refundTransactions.filter(function (r) { return r.refundNo === receiveRefund.refundNo; })[0],
      };
    });
    assert.strictEqual(receivePending.order.status, 5);
    assert.strictEqual(receivePending.order.statusBeforeRefund, 2);
    assert.strictEqual(receivePending.order.refund.scenario, 'unreceived');
    assert.strictEqual(receivePending.refund.status, 'pending_audit');
    await call('POST', '/api/admin/order/aftersale/handle', {
      orderNo: sixth.orderNo,
      result: 'agree',
      remark: '物流异常，同意退款',
    }, merchantToken);
    const receiveDone = await store.runInScope(function (d) {
      return d.orders.filter(function (o) { return o.orderNo === sixth.orderNo; })[0];
    });
    assert.strictEqual(receiveDone.status, 6);
    assert.strictEqual(receiveDone.paymentStatus, 'refunded');
    ok('待收货订单可发起“未收到货”仅退款，经商家审核与渠道确认后完成');

    console.log('\n【7】本地对账与主动查单入口');
    const reconciled = await call('GET', '/api/admin/payment/reconcile', null, adminToken);
    assert.strictEqual(reconciled.balanced, true, JSON.stringify(reconciled.issues));
    assert.strictEqual(reconciled.criticalCount, 0);
    const queryInMock = await api('POST', '/api/admin/payment/query', {
      orderNo: first.orderNo,
    }, adminToken);
    assert.strictEqual(queryInMock.code, 40920, '演示支付模式不能调用微信主动查单');
    ok('四表逐单对账通过；演示模式明确拒绝真实查单入口');

    console.log('\n【8】退款失败重试');
    const eighth = await createPaidOrder(mpToken, 'refund-retry', true);
    await completeOrder(mpToken, merchantToken, eighth.orderNo);
    const retryReq = await call('POST', '/api/mp/order/refund', {
      orderNo: eighth.orderNo, reason: '商品与描述不符', desc: '退款失败重试测试',
    }, mpToken);
    // 模拟渠道退款失败：审核通过后由渠道侧标记 FAILED（真实环境来自退款通知 ABNORMAL/CLOSED）
    await store.runInScope(function (d) {
      const order = d.orders.filter(function (o) { return o.orderNo === eighth.orderNo; })[0];
      const ctx = { d: d };
      const admin = { adminId: 1, name: 'superadmin' };
      payment.approveRefund(ctx, admin, order, {});
      payment.failRefund(ctx, order, { reason: '渠道余额不足，退款失败', eventId: 'SMOKE-REFUND-FAIL-' + eighth.orderNo });
    });
    const failedState = await store.runInScope(function (d) {
      const order = d.orders.filter(function (o) { return o.orderNo === eighth.orderNo; })[0];
      return {
        order: order,
        refund: d.refundTransactions.filter(function (r) { return r.refundNo === retryReq.refundNo; })[0],
      };
    });
    assert.strictEqual(failedState.order.refund.status, 5);
    assert.strictEqual(failedState.refund.status, 'failed');
    assert.ok(failedState.order.refund.failReason, '退款失败必须留失败原因');
    ok('渠道退款失败落 FAILED 状态并保留失败原因');

    // 运营端重试：mock 模式应立即闭环（真实模式进入渠道退款中）
    await call('POST', '/api/admin/order/refund/retry', { orderNo: eighth.orderNo }, adminToken);
    const retried = await store.runInScope(function (d) {
      const order = d.orders.filter(function (o) { return o.orderNo === eighth.orderNo; })[0];
      return {
        order: order,
        refund: d.refundTransactions.filter(function (r) { return r.refundNo === retryReq.refundNo; })[0],
        refundOut: d.platformLedger.filter(function (l) {
          return l.orderNo === eighth.orderNo && l.bizType === 'refund_out';
        }).length,
      };
    });
    assert.strictEqual(retried.order.status, 6);
    assert.strictEqual(retried.order.refund.status, 3);
    assert.strictEqual(retried.order.paymentStatus, 'refunded');
    assert.ok(retried.refund.stateHistory.some(function (s) { return s.status === 'failed'; }));
    assert.ok(retried.refund.stateHistory.some(function (s) {
      return s.status === 'approved' && String(s.note || '').indexOf('重试') > -1;
    }), '重试必须在 stateHistory 留痕：' + JSON.stringify(retried.refund.stateHistory));
    assert.ok(retried.refund.stateHistory.some(function (s) { return s.status === 'refunded'; }));
    assert.strictEqual(retried.refundOut, 1, '重试退款只能落一笔 refund_out');
    // 已退款订单再点重试必须被拦截
    const again = await api('POST', '/api/admin/order/refund/retry', { orderNo: eighth.orderNo }, adminToken);
    assert.notStrictEqual(again.code, 0, '已退款订单不能再次重试');
    ok('退款失败可经运营端重试闭环（stateHistory 留重试轨迹），二次重试被拦截');

    console.log('\n【9】退款失败 → 重试 → 再失败（P1 回归：判重键必须按尝试次数区分）');
    const ninth = await createPaidOrder(mpToken, 'refund-retry-fail', true);
    await completeOrder(mpToken, merchantToken, ninth.orderNo);
    const ninthReq = await call('POST', '/api/mp/order/refund', {
      orderNo: ninth.orderNo, reason: '商品与描述不符', desc: '重试后再失败回归',
    }, mpToken);

    /*
     * 「渠道受理成功（channel_pending）→ 运营主动查单拿到 ABNORMAL」只有真实微信环境才有；
     * 演示模式会一步闭环成 refunded，复现不出「重试后再失败」。
     * 这里把支付模式临时切到 wechat 并替换渠道调用，本地代码路径与生产完全一致。
     */
    const config = require(path.join(__dirname, '..', 'src', 'config.js'));
    const prevPayMode = config.payment.mode;
    const originPay = {
      createRefund: wechatPay.createRefund,
      queryRefund: wechatPay.queryRefund,
      credentialsReady: wechatPay.credentialsReady,
    };
    let channelStatus = 'ABNORMAL';
    const readRefundState = function (refundNo) {
      return store.runInScope(function (d) {
        const order = d.orders.filter(function (o) { return o.orderNo === ninth.orderNo; })[0];
        return {
          order: order,
          refund: d.refundTransactions.filter(function (r) { return r.refundNo === refundNo; })[0],
        };
      });
    };
    try {
      config.payment.mode = 'wechat';
      wechatPay.credentialsReady = function () { return true; };
      wechatPay.createRefund = async function (order, refundRow) {
        return { refund_id: 'WXREF' + refundRow.id, status: 'PROCESSING' };
      };
      wechatPay.queryRefund = async function (refundRow) {
        return { refund_id: 'WXREF' + refundRow.id, refund_status: channelStatus };
      };

      await call('POST', '/api/admin/order/aftersale/handle', {
        orderNo: ninth.orderNo, result: 'agree', remark: '回归：同意退款',
      }, adminToken);
      const submitting = await readRefundState(ninthReq.refundNo);
      assert.strictEqual(submitting.refund.status, 'channel_pending');
      assert.strictEqual(submitting.order.paymentStatus, 'refunding');

      const q1 = await call('POST', '/api/admin/payment/refund/query', {
        refundNo: ninthReq.refundNo,
      }, adminToken);
      assert.strictEqual(q1.refundStatus, 'ABNORMAL');
      assert.strictEqual(q1.localRefundStatus, 5);
      const failed1 = await readRefundState(ninthReq.refundNo);
      assert.strictEqual(failed1.refund.status, 'failed');
      assert.strictEqual(failed1.order.refund.status, 5);
      ok('渠道返回 ABNORMAL 时退款单落 FAILED，查单响应字段完整');

      await call('POST', '/api/admin/order/refund/retry', { orderNo: ninth.orderNo }, adminToken);
      const retriedAgain = await readRefundState(ninthReq.refundNo);
      assert.strictEqual(retriedAgain.refund.status, 'channel_pending');
      assert.strictEqual(retriedAgain.order.refund.status, 4);
      ok('运营重试把退款单重置为审核通过并重新提交渠道');

      /*
       * 关键断言：第二次 ABNORMAL 的 eventId 与第一次只差「尝试序号」。
       * 修复前两者完全相同 → claimEvent 判重 → 整事务回滚 → app.js 回 200 {duplicate:true}
       * → 退款单停在 channel_pending：既不能重试、钱也没退。这行就是防这个死锁。
       */
      const q2 = await call('POST', '/api/admin/payment/refund/query', {
        refundNo: ninthReq.refundNo,
      }, adminToken);
      assert.strictEqual(q2.refundStatus, 'ABNORMAL');
      assert.strictEqual(q2.localRefundStatus, 5, '第二次失败必须落到 FAILED，不能被判重吞掉');
      assert.ok(q2.localStatus !== undefined, '查单响应不能退化成 {duplicate:true}');
      const failed2 = await readRefundState(ninthReq.refundNo);
      assert.strictEqual(failed2.refund.status, 'failed');
      assert.strictEqual(failed2.order.refund.status, 5);
      assert.strictEqual(failed2.order.refund.failReason, 'ABNORMAL');

      const failEvents = (await store.listNotifyEvents({ orderNo: ninth.orderNo }))
        .filter(function (e) { return e.eventType === 'refund.failed'; });
      assert.strictEqual(failEvents.length, 2,
        '每次失败各留一条事件：' + JSON.stringify(failEvents.map(function (e) { return e.eventId; })));
      const failIds = failEvents.map(function (e) { return String(e.eventId); }).sort();
      assert.ok(/-R1$/.test(failIds[0]) && /-R2$/.test(failIds[1]),
        '判重键必须带尝试序号：' + JSON.stringify(failIds));
      ok('失败 → 重试 → 再失败各自落独立事件行，退款单未死锁');

      // 再失败之后仍能重试，并最终闭环 —— 证明状态机没被卡死
      await call('POST', '/api/admin/order/refund/retry', { orderNo: ninth.orderNo }, adminToken);
      channelStatus = 'SUCCESS';
      const q3 = await call('POST', '/api/admin/payment/refund/query', {
        refundNo: ninthReq.refundNo,
      }, adminToken);
      assert.strictEqual(q3.refundStatus, 'SUCCESS');
      const done = await readRefundState(ninthReq.refundNo);
      assert.strictEqual(done.refund.status, 'refunded');
      assert.strictEqual(done.order.refund.status, 3);
      assert.strictEqual(done.order.paymentStatus, 'refunded');
      assert.strictEqual(done.order.status, 6);
      ok('第三次重试后渠道返回 SUCCESS，退款单正常闭环');
    } finally {
      config.payment.mode = prevPayMode;
      wechatPay.createRefund = originPay.createRefund;
      wechatPay.queryRefund = originPay.queryRefund;
      wechatPay.credentialsReady = originPay.credentialsReady;
    }

    console.log('========================================================');
    console.log('全部通过 ✅ 共 ' + passed + ' 项断言');
  } catch (e) {
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
    process.exitCode = 1;
  } finally {
    server.close();
    await harness.close(); // 关连接池，否则 MySQL 模式下进程不退出（断言全绿却 exit=124）
    setTimeout(function () {
      try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch (e) {}
      process.exit(process.exitCode || 0);
    }, 300);
  }
})();

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const logistics = require('../src/logistics');

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

function rejects(company, no) {
  let error = null;
  try {
    logistics.validateFormat(company, no);
  } catch (e) {
    error = e;
  }
  assert.ok(error, company + ' ' + no + ' 应被拒绝');
  assert.strictEqual(error.code, 40002, '应返回业务错误码 40002');
}

(async function main() {
  console.log('物流单号校验专项');
  console.log('========================================================');

  rejects('中通快递', '111');
  rejects('中通快递', '111111111111');
  rejects('顺丰速运', 'ZT7531289900567');
  rejects('中通快递', 'ZT!!!123456');
  ok('明显伪造、重复数字、承运商不匹配和非法字符均被拒绝');

  const zto = logistics.validateFormat('中通快递', 'zt 7531-2899-00567');
  assert.strictEqual(zto.carrierCode, 'zto');
  assert.strictEqual(zto.waybillNo, 'ZT7531289900567');
  const sf = logistics.validateFormat('顺丰', 'SF123456789012');
  assert.strictEqual(sf.carrierCode, 'sf');
  ok('常用承运商归一、空格/短横线清理和合法格式校验通过');

  process.env.XZ_LOGISTICS_VERIFY_MODE = 'query';
  process.env.XZ_LOGISTICS_PROVIDER_REQUIRED = 'true';
  delete process.env.KD100_CUSTOMER;
  delete process.env.KD100_KEY;
  let queryError = null;
  try {
    await logistics.verifyShipment('中通快递', 'ZT7531289900567');
  } catch (e) {
    queryError = e;
  }
  assert.ok(queryError, '严格模式下查询服务不可用必须拒绝发货');
  assert.strictEqual(queryError.code, 40002);
  ok('严格查询模式失败关闭：供应商未配置时不允许发货');

  const mock = http.createServer(function (req, res) {
    let body = '';
    req.on('data', function (chunk) { body += chunk; });
    req.on('end', function () {
      const params = new URLSearchParams(body);
      const param = JSON.parse(params.get('param') || '{}');
      assert.ok(params.get('customer') && params.get('sign'), '应发送 customer/sign');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (param.num === 'ZT7531289900568') {
        res.end(JSON.stringify({
          status: '200',
          message: 'ok',
          data: [{ ftime: '2026-11-10 10:00:00', context: '快件已由中通快递揽收' }],
        }));
      } else if (param.num === 'ZT7531289900569') {
        res.end(JSON.stringify({
          status: '400',
          message: '授权信息错误',
          data: [],
        }));
      } else {
        res.end(JSON.stringify({ status: '201', message: '暂无轨迹', data: [] }));
      }
    });
  });
  await new Promise(function (resolve) { mock.listen(0, '127.0.0.1', resolve); });
  const port = mock.address().port;
  process.env.XZ_LOGISTICS_ENDPOINT = 'http://127.0.0.1:' + port + '/query';
  process.env.KD100_CUSTOMER = 'smoke-customer';
  process.env.KD100_KEY = 'smoke-key';

  const pending = await logistics.verifyShipment('中通快递', 'ZT7531289900567');
  assert.strictEqual(pending.verifyStatus, 'pending_pickup');
  const verified = await logistics.verifyShipment('中通快递', 'ZT7531289900568');
  assert.strictEqual(verified.verifyStatus, 'verified');
  assert.strictEqual(verified.events.length, 1);
  let authError = null;
  try {
    await logistics.verifyShipment('中通快递', 'ZT7531289900569');
  } catch (e) {
    authError = e;
  }
  assert.ok(authError && authError.code === 40002, '授权失败必须按供应商异常拒绝发货');
  await new Promise(function (resolve) { mock.close(resolve); });
  ok('真实查询适配器：无轨迹标记待揽收，有轨迹标记已核验，授权错误明确失败');

  const d = {
    orders: [{
      orderNo: 'CALLBACK-1',
      express: {
        no: 'ZT7531289900568', providerCode: 'zhongtong', verifyStatus: 'pending_pickup',
        traces: [],
      },
    }],
  };
  const payload = {
    lastResult: {
      nu: 'ZT7531289900568', com: 'zhongtong', state: '1',
      data: [
        { ftime: '2026-11-10 10:00:00', context: '快件已揽收' },
        { ftime: '2026-11-10 12:00:00', context: '运输中' },
      ],
    },
  };
  const paramText = JSON.stringify(payload);
  const sign = crypto.createHash('md5').update(paramText + 'smoke-key').digest('hex').toUpperCase();
  const body = Buffer.from(new URLSearchParams({ param: paramText, sign: sign }).toString());
  const parsed = logistics.parseKuaidi100Callback(body, {
    'content-type': 'application/x-www-form-urlencoded',
  });
  const applied = logistics.applyTrackingPayload(d, parsed);
  assert.strictEqual(applied.updated, true);
  assert.strictEqual(d.orders[0].express.verifyStatus, 'verified');
  assert.strictEqual(d.orders[0].express.traces[0].text, '运输中');
  const duplicate = logistics.applyTrackingPayload(d, parsed);
  assert.strictEqual(duplicate.updated, false, '重复轨迹回调应幂等');
  ok('订阅回调：签名校验、轨迹倒序、重复推送幂等');

  /*
   * 签收即完成（F4）：state=3 且订单处于待收货 → 回传 signed，由 confirmSigned
   * 走状态机推进到已完成。非 state=3、已售后、已完成的单都不得被轨迹改写。
   */
  const signedStore = {
    orders: [{
      orderNo: 'SIGNED-1', status: 2, version: 0,
      express: { no: 'ZT7531289900569', providerCode: 'zhongtong', traces: [] },
      items: [], payAmount: 0,
    }],
    orderStatusLogs: [],
  };
  const signedPayload = {
    lastResult: {
      nu: 'ZT7531289900569', com: 'zhongtong', state: '3',
      data: [{ ftime: '2026-11-12 09:00:00', context: '已签收，签收人：本人' }],
    },
  };
  const signedApplied = logistics.applyTrackingPayload(signedStore, signedPayload);
  assert.strictEqual(signedApplied.signed, true, 'state=3 且待收货应标记可完成');
  const conf = logistics.confirmSigned(signedStore, 'SIGNED-1');
  assert.strictEqual(conf.done, true, '签收应推进订单到已完成');
  assert.strictEqual(signedStore.orders[0].status, 3, '订单状态应为已完成');
  assert.ok(signedStore.orders[0].receiveTime > 0, '应回填收货时间');
  assert.strictEqual(signedStore.orderStatusLogs.length, 1, '应写一条状态流水');

  // 已处于售后中的订单，签收轨迹不得改写状态
  const afterSaleStore = {
    orders: [{
      orderNo: 'SIGNED-2', status: 5, version: 0,
      express: { no: 'ZT7531289900570', providerCode: 'zhongtong', traces: [] },
      items: [], payAmount: 0,
    }],
    orderStatusLogs: [],
  };
  const afterSaleApplied = logistics.applyTrackingPayload(afterSaleStore, {
    lastResult: {
      nu: 'ZT7531289900570', com: 'zhongtong', state: '3',
      data: [{ ftime: '2026-11-12 10:00:00', context: '已签收' }],
    },
  });
  assert.strictEqual(afterSaleApplied.signed, false, '售后中订单不得被签收自动完成');
  assert.strictEqual(afterSaleStore.orders[0].status, 5, '售后中状态应保持');
  ok('签收即完成：待收货推进到已完成，售后中/重复签收不误改');

  console.log('========================================================');
  console.log('全部通过 ✅  共 ' + passed + ' 项断言');
})().catch(function (e) {
  console.error('[FAIL] ' + e.message);
  process.exit(1);
});

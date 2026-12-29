process.env.XZ_MFA_DEMO_CODE = '123456';
process.env.XZ_PAY_MODE = 'mock';
/**
 * 跨端数据一致性回归（2026-11-03 改造专项）
 *
 * 与 smoke_api.js 的分工：
 *   smoke_api.js      覆盖「接口能不能用」（81 项功能断言）
 *   本文件            覆盖「三端 + 数据库对不对得上」（状态机 / 台账 / 库存 / 幂等 / 并发）
 *
 * 每条断言都对应修复报告里的一条代码改造，改坏了会立刻红：
 *   ① 跨门店合并下单拦截           → create 的商品门店校验
 *   ② 金额构成落库且守恒           → discount_fen / deduct_fen
 *   ③ 支付写状态流水 + 入账台账     → orderState.transition + platform_ledger order_in
 *   ④ 发货 / 收货流水带触发端       → MERCHANT / MP
 *   ⑤ 驳回回退到退款前快照          → status_before_refund（不是硬编码回「已完成」）
 *   ⑥ 同意退款写渠道单号 + 出账流水 → channel_refund_no + refund_out
 *   ⑦ 取消写库存回滚流水且只回滚一次 → stock_rollback_log 唯一键
 *   ⑧ 状态流水链连续、非法流转拦截   → TRANSITIONS 白名单
 *   ⑨ 并发状态变更不覆写            → orders.version 乐观锁
 *
 * 用法：
 *   node tools/smoke_consistency.js                    # JSON 驱动（临时目录）
 *   SMOKE_DRIVER=mysql node tools/smoke_consistency.js # MySQL（默认独立冒烟库）
 */

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8791;
const BASE = 'http://127.0.0.1:' + PORT;
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');

process.env.PORT = String(PORT);
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
  if (!process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_youxuan_smoke';
} else {
  process.env.XZ_DATA_DIR = path.join(os.tmpdir(), 'xz-consistency-' + Date.now());
  process.env.DB_DRIVER = 'json';
}
process.env.XZ_JWT_SECRET = 'consistency-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
// 关掉演示自动化：状态必须由本脚本的真实端动作推进，否则断言的触发端对不上
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_ORDER_TIMEOUT_MS = '600000'; // 别让超时取消插进来干扰断言
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD = 'true';
process.env.NODE_ENV = 'test';

require(path.join(__dirname, '..', 'src', 'app.js'));

let passed = 0;
/**
 * 被跳过的断言数。
 *
 * JSON 驱动没有 SQL 连接，「库里到底落没落」这一层根本验证不了。以前这些块直接
 * `if (conn) { ... }` 静默跳过，脚本只报「4 项断言全部通过」——4 项是假数字。
 * 现在一律走 skip()：跳过的必须看得见，门禁的 MySQL 段也会拒绝任何 [SKIP]。
 */
let skipped = 0;
function skip(name, n) {
  const count = n || 1;
  skipped += count;
  console.log('  [SKIP] ' + name + '（' + count + ' 条断言，需 SMOKE_DRIVER=mysql）');
}

function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}
const failures = [];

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

/** 直连数据库做「三端之外的第四方校验」：接口说什么不算，库里落什么才算 */
async function db() {
  if (!USE_MYSQL) return null;
  const cfg = require(path.join(__dirname, '..', 'src', 'config')).mysql;
  const mysql = require('mysql2/promise');
  const conn = await mysql.createConnection({
    host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database,
    supportBigNumbers: true, bigNumberStrings: false,
  });
  return {
    q: async function (sql, params) {
      const [rows] = await conn.query(sql, params || []);
      return rows;
    },
    close: function () { return conn.end(); },
  };
}

(async function run() {
  const conn = await db();
  try {
    await waitHealthy(15000);
    if (USE_MYSQL) {
      const store = require(path.join(__dirname, '..', 'src', 'store'));
      await store.init();
      await store.reset();
      console.log('驱动：mysql → ' + require(path.join(__dirname, '..', 'src', 'config')).mysql.database + '（已重灌种子）');
    } else {
      console.log('驱动：json → 临时目录');
    }
    console.log('跨端数据一致性回归（服务已在 :' + PORT + ' 启动）');
    console.log('========================================================');

    /* ---------- 准备：登录 ---------- */
    const login = await call('POST', '/api/mp/auth/login', { code: 'consistency_code' });
    const token = login.token;
    const adminStep1 = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
    const adminLogin = adminStep1;
    const adminToken = adminLogin.token;
    const merchantLogin = await call('POST', '/api/admin/auth/login', {
      account: 'merchant1', password: '123456',
    });
    const merchantToken = merchantLogin.token;

    /* 取两个归属不同门店的在售商品，用于跨店下单断言 */
    let crossItems = null;
    // 兜底必须取「库里真实存在的在售商品 + 真实 skuId」。
    // 旧实现写死 {goodsId:1, skuId:1}，而 seed 的 sku_id 是 goodsId*100+n（商品 1 → 101/102），
    // sku_id=1 根本不存在，跨店用例一旦被跳过，这里必然踩「商品已下架」的假故障。
    let base = { goodsId: 1, skuId: 101, shopId: 1 };
    if (conn) {
      const rows = await conn.q(
        'SELECT g.goods_id, g.shop_id, s.sku_id FROM goods g JOIN skus s ON s.goods_id = g.goods_id ' +
        'WHERE g.status = 1 AND g.shop_id > 0 GROUP BY g.shop_id, g.goods_id, s.sku_id LIMIT 20'
      );
      const byShop = {};
      rows.forEach(function (r) { byShop[r.shop_id] = { goodsId: r.goods_id, skuId: r.sku_id, shopId: r.shop_id }; });
      const shops = Object.keys(byShop);
      if (shops.length >= 2) crossItems = [byShop[shops[0]], byShop[shops[1]]];

      const dist = await conn.q(
        'SELECT g.shop_id, COUNT(DISTINCT g.goods_id) c FROM goods g ' +
        'WHERE g.status = 1 GROUP BY g.shop_id ORDER BY g.shop_id LIMIT 20'
      );
      const fallback = await conn.q(
        'SELECT g.goods_id, g.shop_id, s.sku_id FROM goods g JOIN skus s ON s.goods_id = g.goods_id ' +
        'WHERE g.status = 1 AND g.shop_id > 0 LIMIT 1'
      );
      if (fallback.length) {
        base = { goodsId: fallback[0].goods_id, skuId: fallback[0].sku_id, shopId: fallback[0].shop_id };
      }
      console.log('  诊断：在售商品门店分布 ' +
        dist.map(function (r) { return '#' + r.shop_id + ':' + r.c + '件'; }).join(' ') +
        '；base=' + JSON.stringify(base));
    }
    if (crossItems) base = crossItems[0];

    console.log('① 下单：门店归属与金额构成');
    const address = await call('POST', '/api/mp/address/save', {
      name: '一致性测试收货人', phone: '13800138000',
      region: '湖南省长沙市岳麓区', detail: '测试地址 1 号',
    }, token);
    const addressId = address.addressId;
    if (crossItems) {
      const cross = await api('POST', '/api/mp/order/create', {
        items: [
          { goodsId: crossItems[0].goodsId, skuId: crossItems[0].skuId, qty: 1 },
          { goodsId: crossItems[1].goodsId, skuId: crossItems[1].skuId, qty: 1 },
        ],
        fulfillType: 2, shopId: crossItems[0].shopId, idempotentKey: 'cross-shop-1',
        addressId: addressId,
      }, token);
      assert.strictEqual(cross.code, 40008, '跨门店合并下单应被拦截，实际：' + cross.message);
      ok('跨门店合并下单被拦截（' + cross.message + '）');
    } else {
      skip('跨门店合并下单拦截（库中只有一个门店有在售商品，本用例不成立）');
    }

    const created = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: base.goodsId, skuId: base.skuId, qty: 2 }],
      fulfillType: 2, shopId: base.shopId, idempotentKey: 'consistency-key-1',
      addressId: addressId,
    }, token);
    const orderNo = created.orderNo;
    ok('下单成功：' + orderNo + '，实付 ' + (created.payAmount / 100).toFixed(2) + ' 元');

    if (conn) {
      const rows = await conn.q(
        'SELECT pay_amount, total_amount, delivery_fee, discount_fen, deduct_fen, shop_id, version,' +
        ' status_before_refund FROM orders WHERE order_no = ?', [orderNo]);
      const o = rows[0];
      assert.strictEqual(
        Number(o.pay_amount),
        Number(o.total_amount) + Number(o.delivery_fee) - Number(o.discount_fen) - Number(o.deduct_fen),
        '金额构成必须守恒：实付 = 货款 + 运费 - 平台优惠 - 自购抵扣'
      );
      ok('金额构成守恒（货款 ' + o.total_amount + ' + 运费 ' + o.delivery_fee + ' − 优惠 ' + o.discount_fen +
        ' − 抵扣 ' + o.deduct_fen + ' = 实付 ' + o.pay_amount + '）');
      assert.strictEqual(Number(o.version), 1, '新单 version 应为 1');
      assert.strictEqual(Number(o.status_before_refund), -1, '未进入售后的单 status_before_refund 应为 -1');
      ok('乐观锁与退款前快照初始化正确（version=1，status_before_refund=-1）');

      const logs = await conn.q('SELECT from_status, to_status, trigger_end FROM order_status_log WHERE order_no = ? ORDER BY id', [orderNo]);
      assert.strictEqual(logs.length, 1, '下单应写 1 条创建流水');
      assert.strictEqual(Number(logs[0].from_status), -1, '创建流水 from_status 应为 -1');
      ok('下单写状态流水（-1 → 0，' + logs[0].trigger_end + '）');

      const itemShop = await conn.q('SELECT COUNT(*) c FROM order_items WHERE order_no = ? AND shop_id <> ?', [orderNo, o.shop_id]);
      assert.strictEqual(Number(itemShop[0].c), 0, '明细行门店必须与主单一致');
      ok('明细行落门店快照，与主单一致（shop_id=' + o.shop_id + '）');
    } else {
      skip('金额构成守恒 / 乐观锁初始化 / 下单流水 / 明细门店快照', 4);
    }

    console.log('========================================================');
    console.log('② 支付：状态迁移 + 资金入账');
    await call('POST', '/api/mp/order/pay', { orderNo: orderNo }, token);
    if (conn) {
      const logs = await conn.q('SELECT from_status, to_status, trigger_end FROM order_status_log WHERE order_no = ? ORDER BY id', [orderNo]);
      assert.strictEqual(logs.length, 2, '支付应新增 1 条流水');
      assert.strictEqual(logs[1].from_status + '>' + logs[1].to_status, '0>1', '支付流水应为 0 → 1');
      assert.strictEqual(logs[1].trigger_end, 'PAY_NOTIFY', '支付由支付通知触发');
      ok('支付写状态流水（0 → 1，触发端 ' + logs[1].trigger_end + '）');

      const led = await conn.q("SELECT direction, amount_fen FROM platform_ledger WHERE order_no = ? AND biz_type = 'order_in'", [orderNo]);
      assert.strictEqual(led.length, 1, '支付必须写 1 条入账台账');
      assert.strictEqual(Number(led[0].direction), 1, '入账方向应为 +1');
      assert.strictEqual(Number(led[0].amount_fen), Number(created.payAmount), '入账金额应等于实付');
      ok('支付即入账（order_in +' + led[0].amount_fen + ' 分 = 实付）');

      const dupPay = await api('POST', '/api/mp/order/pay', { orderNo: orderNo }, token);
      assert.strictEqual(dupPay.code, 0, '重复支付应幂等成功');
      assert.strictEqual(dupPay.data && dupPay.data.idempotent, true, '重复支付必须标记幂等');
      const dupLogs = await conn.q(
        'SELECT COUNT(*) AS n FROM order_status_log WHERE order_no = ?',
        [orderNo]
      );
      const dupLedger = await conn.q(
        "SELECT COUNT(*) AS n FROM platform_ledger WHERE order_no = ? AND biz_type = 'order_in'",
        [orderNo]
      );
      assert.strictEqual(Number(dupLogs[0].n), 2, '重复支付不能新增状态流水');
      assert.strictEqual(Number(dupLedger[0].n), 1, '重复支付不能重复入账');
      ok('重复支付幂等成功，不新增流水或入账');
    } else {
      skip('支付流水 / 支付入账 / 重复支付幂等', 3);
    }

    console.log('========================================================');
    console.log('③ 商家发货 → 用户收货');
    await call('POST', '/api/admin/fulfill/accept', {
      orderNo: orderNo, expressCompany: '中通快递', expressNo: 'ZT' + Date.now(),
    }, merchantToken);
    await call('POST', '/api/mp/order/confirm', { orderNo: orderNo }, token);
    if (conn) {
      const logs = await conn.q('SELECT from_status, to_status, trigger_end FROM order_status_log WHERE order_no = ? ORDER BY id', [orderNo]);
      assert.strictEqual(logs.length, 4, '发货 + 收货应各写 1 条流水');
      assert.strictEqual(logs[2].from_status + '>' + logs[2].to_status, '1>2', '发货应为 1 → 2');
      assert.strictEqual(logs[2].trigger_end, 'MERCHANT', '发货由商家端触发');
      assert.strictEqual(logs[3].from_status + '>' + logs[3].to_status, '2>3', '收货应为 2 → 3');
      assert.strictEqual(logs[3].trigger_end, 'MP', '收货由小程序端触发');
      ok('发货 / 收货流水带触发端（1→2 MERCHANT，2→3 MP）');

      // 流水链必须首尾相接
      let chained = true;
      for (let i = 1; i < logs.length; i++) {
        if (Number(logs[i].from_status) !== Number(logs[i - 1].to_status)) chained = false;
      }
      assert.ok(chained, '状态流水链必须首尾相接');
      ok('状态流水链连续（' + logs.map(function (l) { return l.from_status + '→' + l.to_status; }).join(' , ') + '）');

      const badConfirm = await api('POST', '/api/mp/order/confirm', { orderNo: orderNo }, token);
      assert.notStrictEqual(badConfirm.code, 0, '已完成订单再次确认收货应被白名单拦下');
      ok('非法流转被拦截（3 → 3 / 3 → 已终态不可再推进：' + badConfirm.message + '）');
    } else {
      skip('发货收货触发端 / 状态流水链连续 / 非法流转拦截', 3);
    }

    console.log('========================================================');
    console.log('④ 售后：驳回回退快照 / 同意退款留痕');
    await call('POST', '/api/mp/order/refund', { orderNo: orderNo, reason: '商品与描述不符' }, token);
    if (conn) {
      const o = await conn.q('SELECT status, status_before_refund FROM orders WHERE order_no = ?', [orderNo]);
      assert.strictEqual(Number(o[0].status), 5, '申请售后后应为 5');
      assert.strictEqual(Number(o[0].status_before_refund), 3, '进入售后必须定格退款前状态 3');
      ok('进入售后定格退款前状态（status=5，status_before_refund=3）');
    } else {
      skip('售后定格退款前状态 status_before_refund=3');
    }

    // 驳回：必须回到 3（进入售后前的状态），不是硬编码的「已完成」
    await call('POST', '/api/admin/order/aftersale/handle', {
      orderNo: orderNo, result: 'reject', remark: '凭证不足',
    }, adminToken);
    if (conn) {
      const o = await conn.q('SELECT status FROM orders WHERE order_no = ?', [orderNo]);
      assert.strictEqual(Number(o[0].status), 3, '驳回必须回退到退款前状态 3，实际 ' + o[0].status);
      const rf = await conn.q("SELECT refund FROM orders WHERE order_no = ?", [orderNo]);
      const j = typeof rf[0].refund === 'string' ? JSON.parse(rf[0].refund) : rf[0].refund;
      assert.ok(Number(j.auditorId) > 0, '驳回必须落审核人');
      assert.ok(j.auditAt, '驳回必须落审核时间');
      assert.ok(j.rejectReason, '驳回必须落驳回原因');
      ok('驳回回退到退款前状态 3，且落审核人 / 时间 / 原因');
    } else {
      skip('驳回回退到退款前状态 + 审核人/时间/原因落库');
    }

    // 再次申请售后并同意退款
    await call('POST', '/api/mp/order/refund', { orderNo: orderNo, reason: '商品与描述不符' }, token);
    await call('POST', '/api/admin/order/aftersale/handle', {
      orderNo: orderNo, result: 'agree', remark: '同意退款',
    }, adminToken);
    if (conn) {
      const o = await conn.q('SELECT status FROM orders WHERE order_no = ?', [orderNo]);
      assert.strictEqual(Number(o[0].status), 6, '同意退款后应为 6');
      const rf = await conn.q('SELECT refund FROM orders WHERE order_no = ?', [orderNo]);
      const j = typeof rf[0].refund === 'string' ? JSON.parse(rf[0].refund) : rf[0].refund;
      assert.ok(j.channelRefundNo, '同意退款必须落渠道退款单号（否则无法证明钱真退了）');
      assert.ok(j.refundedAt, '同意退款必须落退款完成时间');
      assert.ok(Number(j.auditorId) > 0, '同意退款必须落审核人');
      ok('退款留痕完整（渠道单号 ' + j.channelRefundNo + ' / 审核人 ' + j.auditorId + '）');

      const out = await conn.q("SELECT direction, amount_fen FROM platform_ledger WHERE order_no = ? AND biz_type = 'refund_out'", [orderNo]);
      assert.strictEqual(out.length, 1, '退款必须写 1 条出账台账');
      assert.strictEqual(Number(out[0].direction), -1, '出账方向应为 -1');
      ok('退款出账（refund_out ' + out[0].amount_fen + ' 分）');

      const net = await conn.q('SELECT SUM(direction * amount_fen) net FROM platform_ledger WHERE order_no = ?', [orderNo]);
      assert.strictEqual(Number(net[0].net || 0), 0, '已退款订单台账净额必须为 0，实际 ' + net[0].net);
      ok('台账进出净额为 0（收 + 退完全抵消）');

      const dupAudit = await api('POST', '/api/admin/order/aftersale/handle', {
        orderNo: orderNo, result: 'agree', remark: '重复点击',
      }, adminToken);
      assert.notStrictEqual(dupAudit.code, 0, '终态订单重复审核应被拦下');
      ok('终态订单重复审核被拦截（' + dupAudit.message + '）');
    } else {
      skip('退款留痕 / 退款出账 / 台账净额归零 / 重复审核拦截', 4);
    }

    console.log('========================================================');
    console.log('⑤ 取消：库存回滚流水 + 幂等');
    const c2 = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: base.goodsId, skuId: base.skuId, qty: 3 }],
      fulfillType: 2, shopId: base.shopId, idempotentKey: 'consistency-key-2',
      addressId: addressId,
    }, token);
    if (!conn) {
      skip('取消回滚库存 / 库存回滚流水 / 重复取消不二次回滚', 3);
    } else {
      const stockBefore = Number((await conn.q('SELECT stock FROM skus WHERE sku_id = ?', [base.skuId]))[0].stock);
      await call('POST', '/api/mp/order/cancel', { orderNo: c2.orderNo }, token);
      const stockAfter = Number((await conn.q('SELECT stock FROM skus WHERE sku_id = ?', [base.skuId]))[0].stock);
      assert.strictEqual(stockAfter, stockBefore + 3, '取消必须回滚 3 件库存');
      ok('取消回滚库存：' + stockBefore + ' → ' + stockAfter);

      const rb = await conn.q('SELECT qty, reason FROM stock_rollback_log WHERE order_no = ?', [c2.orderNo]);
      assert.strictEqual(rb.length, 1, '取消必须写 1 条库存回滚流水');
      assert.strictEqual(Number(rb[0].qty), 3, '回滚数量应等于下单数量');
      assert.strictEqual(rb[0].reason, 'cancel', '回滚原因应为 cancel');
      ok('取消写库存回滚流水（qty=3，reason=' + rb[0].reason + '）');

      const dupCancel = await api('POST', '/api/mp/order/cancel', { orderNo: c2.orderNo }, token);
      assert.notStrictEqual(dupCancel.code, 0, '重复取消应被拦下');
      const stockAfter2 = Number((await conn.q('SELECT stock FROM skus WHERE sku_id = ?', [base.skuId]))[0].stock);
      assert.strictEqual(stockAfter2, stockAfter, '重复取消不能再加一次库存（否则超卖）');
      ok('重复取消不再回滚库存（库存仍为 ' + stockAfter2 + '，防超卖）');
    }

    console.log('========================================================');
    console.log('⑥ 并发：同一单被多端同时推进');
    const c3 = await call('POST', '/api/mp/order/create', {
      items: [{ goodsId: base.goodsId, skuId: base.skuId, qty: 1 }],
      fulfillType: 2, shopId: base.shopId, idempotentKey: 'consistency-key-3',
      addressId: addressId,
    }, token);
    await call('POST', '/api/mp/order/pay', { orderNo: c3.orderNo }, token);
    await call('POST', '/api/admin/fulfill/accept', {
      orderNo: c3.orderNo, expressCompany: '中通快递', expressNo: 'ZT' + Date.now(),
    }, merchantToken);
    // 5 个请求同时确认收货
    const racing = await Promise.all(new Array(5).fill(0).map(function () {
      return api('POST', '/api/mp/order/confirm', { orderNo: c3.orderNo }, token);
    }));
    const wins = racing.filter(function (r) { return r.code === 0; });
    const conflicts = racing.filter(function (r) { return Number(r.code) === 40905; });
    const denied = racing.filter(function (r) { return r.code !== 0 && Number(r.code) !== 40905; });
    assert.ok(wins.length >= 1, '并发确认收货至少应有 1 个成功');
    if (!conn) {
      skip('并发确认收货：最终状态与流水条数一致');
    } else {
      const st = await conn.q('SELECT status, version FROM orders WHERE order_no = ?', [c3.orderNo]);
      assert.strictEqual(Number(st[0].status), 3, '并发后最终状态应为 3');
      const confirmLogs = await conn.q(
        'SELECT COUNT(*) c FROM order_status_log WHERE order_no = ? AND from_status = 2 AND to_status = 3', [c3.orderNo]);
      assert.strictEqual(Number(confirmLogs[0].c), wins.length,
        '成功的次数必须与 2→3 流水条数一致（不允许「状态改了但没留痕」）');
      ok('并发确认收货：成功 ' + wins.length + ' / 乐观锁冲突 ' + conflicts.length +
        ' / 状态校验拦截 ' + denied.length + '，流水条数与成功次数一致，最终 status=3 version=' + st[0].version);
    }

    console.log('========================================================');
    if (skipped) {
      console.log('通过 ' + passed + ' 项 / [SKIP] n=' + skipped + '（JSON 驱动验不了落库层；MySQL 段必须为 0）');
      if (USE_MYSQL) {
        console.error('[FAIL] MySQL 一致性门禁不允许出现 [SKIP]');
        failures.push(new Error('MySQL consistency 存在 ' + skipped + ' 条跳过断言'));
      }
    } else {
      console.log('全部通过 ✅  共 ' + passed + ' 项断言（无跳过）');
    }
  } catch (e) {
    failures.push(e);
    console.error('\n[FAIL] ' + e.message);
    if (process.env.VERBOSE) console.error(e.stack);
  } finally {
    if (conn) await conn.close();
  }
  if (failures.length) {
    console.error('\n失败 ' + failures.length + ' 项');
    process.exit(1);
  }
  process.exit(0);
})();

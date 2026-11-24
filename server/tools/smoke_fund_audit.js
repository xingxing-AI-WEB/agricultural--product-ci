process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * 资金三层对账冒烟测试
 *
 * 覆盖：
 *   - 实时对账汇总：三层结构 / 分账差额 / 余额实时公式
 *   - 对账单导出：必含「系统订单号 / 微信交易号 / 支付金额 / 支付状态」
 *   - 每日对账跑批：写 operation_logs（auditLogs）+ 超管站内信
 *   - 退款与结算互斥：存在退款流水时禁止确认/打款结算
 *   - 爱心值透支：负余额告警只定向发给 SUPER_ADMIN
 *   - 主动查单补偿：mock 支付下跳过，候选单选择逻辑正确
 *
 * 用法：node tools/smoke_fund_audit.js
 */

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8799;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-fund-audit-' + Date.now());

// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
process.env.PORT = String(PORT);
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'fund-audit-smoke';
process.env.XZ_PAY_MODE = 'mock';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';

const server = require(path.join(__dirname, '..', 'src', 'app.js'));
const store = require(path.join(__dirname, '..', 'src', 'store.js'));
const fundAudit = require(path.join(__dirname, '..', 'src', 'fundAudit.js'));
const paymentWatch = require(path.join(__dirname, '..', 'src', 'paymentWatch.js'));

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

async function api(method, url, body, token, params) {
  const qs = params
    ? '?' + Object.keys(params).filter(function (k) {
        return params[k] !== undefined && params[k] !== null;
      }).map(function (k) {
        return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
      }).join('&')
    : '';
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url + qs, {
    method: method,
    headers: headers,
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json = await res.json();
  return { status: res.status, code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token, params) {
  const r = await api(method, url, body, token, params);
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

async function login(account) {
  const first = await call('POST', '/api/admin/auth/login', { account: account, password: '123456' });
  if (first.mfaRequired) {
    return call('POST', '/api/admin/auth/mfa', { mfaToken: first.mfaToken, code: '123456' });
  }
  return first;
}

function orderOf(d, orderNo) {
  return (d.orders || []).filter(function (o) { return String(o.orderNo) === String(orderNo); })[0];
}

(async function run() {
  let failed = null;
  try {
    await waitHealthy(15000);
    await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的数据污染断言
    console.log('资金三层对账冒烟测试（服务已在 :' + PORT + ' 启动）');
    console.log('========================================================');

    const superToken = (await login('superadmin')).token;
    const operatorToken = (await login('operator')).token;
    ok('超管 / 运营专员登录成功');

    /* ------------------------------------------------------------------ *
     * 1. 实时对账汇总
     * ------------------------------------------------------------------ */
    const summary = await call('GET', '/api/admin/fund-audit/summary', null, superToken);
    ['checkedAt', 'ok', 'severity', 'issueCount', 'criticalCount', 'highCount', 'layers', 'balance', 'watch']
      .forEach(function (f) {
        assert.ok(summary[f] !== undefined, '对账汇总缺少字段 ' + f);
      });
    ['payment', 'refund', 'ledger'].forEach(function (layer) {
      assert.ok(summary.layers[layer] && typeof summary.layers[layer].count === 'number',
        '缺少第 ' + layer + ' 层结果');
    });
    assert.strictEqual(summary.balance.live, true, '可提现余额必须实时计算（live=true）');
    assert.ok(summary.balance.formulaText.indexOf('累计收款') > -1, '余额公式文案应可读');
    assert.strictEqual(
      summary.balance.formulaBalanceFen,
      summary.balance.orderInFen - summary.balance.refundOutFen -
        summary.balance.merchantPaidFen - summary.balance.otherCashOutFen +
        summary.balance.otherCashInFen,
      '平台可提现余额 = 累计收款 − 累计退款 − 累计结算打款 − 其他现金出账 + 账目更正（平台服务费不扣减）'
    );
    assert.ok(summary.balance.formulaText.indexOf('平台服务费') > -1,
      '公式文案必须说明平台服务费为平台留存收入、不扣减');
    assert.ok(summary.balance.formulaText.indexOf('平台手续费') === -1,
      '公式不应再把平台手续费当现金流出扣减');
    const seedIssues = await store.runInScope(function (d) {
      return fundAudit.scan(d).issues.length;
    });
    assert.strictEqual(summary.issueCount, seedIssues, '接口汇总必须与实时扫描一致');
    ok('实时对账汇总：三层结构 / 实时余额 / 扫描口径一致（当前异常 ' + summary.issueCount + ' 笔）');

    /* ------------------------------------------------------------------ *
     * 2. 分账差额核查：实付 −（供货 + 平台 + 推广）≠ 0 → 严重告警
     * ------------------------------------------------------------------ */
    const mismatchNo = '20260928002';
    const mismatchOrder = await store.runInScope(function (d) {
      const order = orderOf(d, mismatchNo);
      assert.ok(order, '种子订单 ' + mismatchNo + ' 应存在');
      const goodsFen = Number(order.payAmount) - Number(order.freightAmount);
      const supplierFen = goodsFen - 200;
      const platformFen = 100;
      d.settlementSnapshots = d.settlementSnapshots || [];
      d.settlementSnapshots = d.settlementSnapshots.filter(function (s) {
        return String(s.orderNo) !== mismatchNo;
      });
      d.settlementSnapshots.push({
        orderNo: mismatchNo,
        amountFen: goodsFen,
        supplierFen: supplierFen,
        platformFen: platformFen,
        promoterFen: 0,
        freightFen: Number(order.freightAmount),
        status: 1,
        amountMismatchFen: 0,
        createTime: require(path.join(__dirname, '..', 'src', 'util')).formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
      });
      return order;
    });
    const mismatchSummary = await call('GET', '/api/admin/fund-audit/summary', null, superToken);
    const mismatchIssue = mismatchSummary.issues.filter(function (x) {
      return x.code === 'split_sum_mismatch' && x.orderNo === mismatchNo;
    })[0];
    assert.ok(mismatchIssue, '应发现「实付金额与各项分账合计不等」');
    assert.strictEqual(mismatchIssue.severity, 'critical', '分账差额必须为严重告警');
    assert.strictEqual(mismatchIssue.balanceDiffFen, 100, '差额应为 ¥1.00（100 分）');
    assert.ok(mismatchIssue.message.indexOf('分账差额核查不平') > -1, '告警文案应点明差额核查');
    ok('分账差额核查：快照差额 ¥1.00 → 严重告警（balanceDiffFen=100）');

    /* ------------------------------------------------------------------ *
     * 3. 对账单导出（CSV）
     * ------------------------------------------------------------------ */
    await store.runInScope(function (d) {
      d.paymentTransactions = d.paymentTransactions || [];
      d.seq.payment = d.seq.payment || 0;
      d.seq.payment += 1;
      d.paymentTransactions.push({
        id: d.seq.payment,
        orderNo: mismatchNo,
        outTradeNo: 'XZSMOKE' + Date.now(),
        transactionId: '420000SMOKE' + Date.now(),
        amountFen: Number(mismatchOrder.payAmount),
        status: 'pending',
        provider: 'wechat',
        createTime: Date.now() - 11 * 60 * 1000,
      });
    });
    const statement = await call('GET', '/api/admin/payment/statement', null, superToken, {
      startDate: '2000-01-01',
      endDate: '2999-12-31',
      keyword: mismatchNo,
    });
    assert.strictEqual(statement.columns[0], '系统订单号');
    assert.strictEqual(statement.columns[1], '微信交易号');
    assert.strictEqual(statement.columns[2], '支付金额(元)');
    assert.strictEqual(statement.columns[3], '支付状态');
    assert.strictEqual(statement.count, 1, '按订单号筛选应只导出 1 行');
    assert.ok(statement.csv.charCodeAt(0) === 0xFEFF, 'CSV 应带 BOM，Excel 打开中文不乱码');
    assert.ok(statement.csv.indexOf(mismatchNo) > -1, 'CSV 应包含系统订单号');
    assert.ok(statement.csv.indexOf('420000SMOKE') > -1, 'CSV 应包含微信交易号');
    assert.ok(statement.csv.indexOf('待付款') > -1, 'CSV 应包含支付状态中文');
    assert.ok(statement.csv.indexOf((Number(mismatchOrder.payAmount) / 100).toFixed(2)) > -1,
      'CSV 应包含支付金额');
    ok('对账单导出：系统订单号 / 微信交易号 / 支付金额 / 支付状态 四列齐全，BOM 正常');

    /* ------------------------------------------------------------------ *
     * 4. 每日对账跑批：operation_logs + 超管站内信
     * ------------------------------------------------------------------ */
    const runResult = await call('POST', '/api/admin/fund-audit/run', {}, superToken);
    assert.ok(runResult.logged > 0, '每日对账应写入审计日志');
    assert.ok(runResult.issueCount > 0, '当前种子数据应能发现异常');
    // MySQL 下 auditLogs / materialLogs / trackEvents 不进快照（mysqlStore.js 明确注释：
    // 「审计类表不进快照，数据量会持续增长，读接口直接查库分页」），读快照永远是空数组，
    // 写入成功也断言不到。必须走 listOperationLogs 分页查询。JSON 下仍读快照。
    let daily;
    if (USE_MYSQL) {
      const logPage = await store.listOperationLogs({ module: '资金对账', pageNum: 1, pageSize: 500 });
      const logs = (logPage && logPage.list) || [];
      const superMessages = await store.runInScope(function (d) {
        return (d.adminMessages || []).filter(function (m) { return m.targetRole === 'SUPER_ADMIN'; });
      });
      daily = {
        summaryLogs: logs.filter(function (x) { return x.action === '每日对账'; }),
        issueLogs: logs.filter(function (x) { return x.action === '对账异常'; }),
        superMessages: superMessages,
      };
    } else {
      daily = await store.runInScope(function (d) {
        return {
          summaryLogs: (d.auditLogs || []).filter(function (x) {
            return x.module === '资金对账' && x.action === '每日对账';
          }),
          issueLogs: (d.auditLogs || []).filter(function (x) {
            return x.module === '资金对账' && x.action === '对账异常';
          }),
          superMessages: (d.adminMessages || []).filter(function (m) {
            return m.targetRole === 'SUPER_ADMIN';
          }),
        };
      });
    }
    assert.ok(daily.summaryLogs.length >= 1, '每日对账应写一条汇总日志');
    assert.ok(daily.issueLogs.length >= 1, '对账异常应逐笔落审计（alert 供筛选）');
    assert.ok(daily.superMessages.length >= 1, '对账告警应推超管站内信');
    assert.ok(daily.issueLogs.every(function (x) { return x.targetId || x.targetDesc; }),
      '异常日志应能定位到订单或规则');
    // 同一天非强制再跑必须跳过（重启/多实例不重复写审计、不重复推消息）
    const secondDaily = await store.runInScope(function (d) {
      return fundAudit.runDaily(d, Date.now(), false);
    });
    assert.strictEqual(secondDaily.skipped, true, '同一天重复跑批应跳过');
    ok('每日对账跑批：写入 ' + daily.issueLogs.length + ' 条异常日志 + ' +
      daily.superMessages.length + ' 条超管站内信；同日重复执行幂等跳过');

    /* ------------------------------------------------------------------ *
     * 5. 定向可见：资金告警普通运营不可见
     * ------------------------------------------------------------------ */
    const superMsgs = await call('GET', '/api/admin/message/list', null, superToken, {
      pageNum: 1, pageSize: 100,
    });
    const operatorMsgs = await call('GET', '/api/admin/message/list', null, operatorToken, {
      pageNum: 1, pageSize: 100,
    });
    assert.ok(superMsgs.list.some(function (m) { return m.targetRole === 'SUPER_ADMIN'; }),
      '超管应能看到定向资金告警');
    assert.ok(operatorMsgs.list.every(function (m) { return m.targetRole !== 'SUPER_ADMIN'; }),
      '普通运营不应看到超管定向资金告警');
    const deniedRun = await api('POST', '/api/admin/fund-audit/run', {}, operatorToken);
    assert.ok(deniedRun.code !== 0, '非超管不能手动跑每日对账');
    ok('资金告警仅超管可见；普通运营手动跑批被拒绝（' + deniedRun.code + '）');

    /* ------------------------------------------------------------------ *
     * 6. 既退款又结算：退款流水存在时禁止推进结算
     * ------------------------------------------------------------------ */
    const guardNo = '20260925004';
    const guardOrder = await store.runInScope(function (d) {
      const order = orderOf(d, guardNo);
      assert.ok(order && Number(order.status) === 3, '订单 ' + guardNo + ' 应为已完成，作为结算前提');
      d.merchantSettlements = d.merchantSettlements || [];
      d.seq.settlement = d.seq.settlement || 100;
      d.seq.settlement += 1;
      d.merchantSettlements.push({
        id: d.seq.settlement,
        settlementNo: 'SMOKE-FUND-GUARD-' + Date.now(),
        orderNo: guardNo,
        shopId: Number(order.shopId) || 9,
        sourceType: 'income',
        supplierFen: Math.max(0, Number(order.payAmount) - 100),
        freightFen: Number(order.freightAmount) || 0,
        deductDebtFen: 0,
        actualFen: Number(order.payAmount),
        status: 0,
        createTime: require(path.join(__dirname, '..', 'src', 'util')).formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
      });
      d.refundTransactions = d.refundTransactions || [];
      d.seq.refund = d.seq.refund || 0;
      d.seq.refund += 1;
      d.refundTransactions.push({
        id: d.seq.refund,
        refundNo: 'SMOKE-FUND-REFUND-' + Date.now(),
        // MySQL 的退款表对 out_refund_no 有非空约束（JSON 下没有）。
        // 按业务真实口径补上：payment.js 用 'RC' + orderNo 生成退款项下商户退款单号。
        outRefundNo: ('RC' + guardNo).slice(0, 32),
        orderNo: guardNo,
        amountFen: Number(order.payAmount),
        status: 0,
        createTime: Date.now(),
      });
      return {
        settlementNo: d.merchantSettlements[d.merchantSettlements.length - 1].settlementNo,
        status: Number(order.status),
      };
    });
    const blocked = await api('POST', '/api/admin/settlement/confirm', {
      settlementNo: guardOrder.settlementNo,
      status: 1,
      remark: '对账冒烟：退款中禁止确认',
    }, superToken);
    assert.strictEqual(blocked.code, 40906, '退款中的订单禁止确认结算');
    assert.ok(String(blocked.message).indexOf('退款') > -1, '拦截文案必须说明退款原因');
    const stillPending = await store.runInScope(function (d) {
      return (d.merchantSettlements || []).filter(function (r) {
        return r.settlementNo === guardOrder.settlementNo;
      })[0].status;
    });
    assert.strictEqual(Number(stillPending), 0, '拦截后结算单状态不得变化');
    ok('既退款又结算：退款流水存在 → 确认结算被 40906 拦截，状态保持待确认');

    /* ------------------------------------------------------------------ *
     * 7. 爱心值透支：负余额进入对账告警，并推超管
     * ------------------------------------------------------------------ */
    const overdraftUser = await store.runInScope(function (d) {
      d.loveAccounts = d.loveAccounts || [];
      d.loveAccounts.push({
        userId: 99001,
        balance: -50,
        totalEarned: 0,
        totalUsed: 50,
        overdraft: true,
        createTime: Date.now(),
      });
      return 99001;
    });
    const runOverdraft = await call('POST', '/api/admin/fund-audit/run', {}, superToken);
    assert.ok(runOverdraft.issueCount > 0, '透支后对账仍应发现异常');
    const overdraft = await store.runInScope(function (d) {
      return {
        issue: fundAudit.scan(d).issues.filter(function (x) {
          return x.code === 'love_overdraft' && x.userId === overdraftUser;
        })[0],
        message: (d.adminMessages || []).filter(function (m) {
          return m.targetRole === 'SUPER_ADMIN' && m.title.indexOf('爱心值') > -1;
        })[0],
      };
    });
    assert.ok(overdraft.issue, '负余额应产生 love_overdraft 严重告警');
    assert.strictEqual(overdraft.issue.severity, 'critical', '爱心值透支必须为严重告警');
    assert.ok(overdraft.message, '爱心值透支应推超管站内信');
    ok('爱心值透支：负余额 → critical 告警 + 超管站内信');

    /* ------------------------------------------------------------------ *
     * 8. 主动查单补偿：mock 支付跳过，候选单选择正确
     * ------------------------------------------------------------------ */
    const skipped = await paymentWatch.runOnce();
    assert.strictEqual(skipped.skipped, true, 'mock 支付模式不应发起微信查单');
    assert.strictEqual(skipped.reason, 'mock_payment_mode');
    const candidateCount = await store.runInScope(function (d) {
      const order = orderOf(d, '20260929001');
      assert.ok(order && Number(order.status) === 0, '待付款订单应存在');
      d.paymentTransactions.push({
        id: d.seq.payment + 1,
        orderNo: order.orderNo,
        outTradeNo: 'XZSMOKE-WATCH-' + Date.now(),
        transactionId: '',
        amountFen: Number(order.payAmount),
        status: 'pending',
        provider: 'wechat',
        createTime: Date.now() - 11 * 60 * 1000,
      });
      return paymentWatch.candidates(d, Date.now()).length;
    });
    assert.ok(candidateCount >= 1, '10 分钟以上的待付款微信流水应进入主动查单候选');
    ok('主动查单补偿：mock 模式安全跳过；超过 10 分钟的待付款流水进入候选队列');

    /* ------------------------------------------------------------------ *
     * 9. 退款回冲语义：已回冲（status=4）不算已打款；爱心值按 refNo 关联
     * ------------------------------------------------------------------ */
    const revNo = await store.runInScope(function (d) {
      // ref_no 是 varchar(32)，而回收流水按业务规则要用 no + ':commission'（+11 字符），
      // 所以订单号必须控制在 21 字符内，否则 MySQL 报 Data too long（JSON 下无限长）。
      const no = 'SMOKE-REV-' + String(Date.now()).slice(-8);
      const ts = new Date().toISOString();
      const tsMs = Date.now(); // orders.create_time 在 MySQL 是 bigint，传 ISO 字符串会 Data truncated
      d.orders.push({
        orderNo: no, status: 6, paymentStatus: 'refunded',
        payAmount: 1000, freightAmount: 0, totalAmount: 1000, shopId: 9,
        // orders 表 user_id 为非空列（JSON 下没有这个约束），用种子买家 userId=1
        userId: 1,
        createTime: tsMs,
      });
      d.settlementSnapshots.push({
        orderNo: no, amountFen: 1000, supplierFen: 900, platformFen: 100, promoterFen: 0,
        freightFen: 0, status: 3, amountMismatchFen: 0, shopId: 9, createTime: ts,
      });
      // 原单从未打款，退款后直接作废：负向回冲行状态 4，不能被当成「已打款」追偿
      d.merchantSettlements.push({
        settlementNo: 'MSR-SMOKE-' + Date.now(), orderNo: no, sourceType: 'refund_reverse',
        supplierFen: -900, freightFen: 0, deductDebtFen: 0, actualFen: -900, status: 4, shopId: 9,
        createTime: ts,
      });
      // 爱心值流水只有 refNo，没有 orderNo；退款回收前必须能被对账发现
      d.loveTransactions.push({
        id: (d.seq.loveTx = (d.seq.loveTx || 0) + 1),
        userId: 99002, type: 'commission', typeText: '推广佣金',
        direction: 1, amount: 10, refNo: no, createTime: ts,
      });
      d.platformLedger.push({ bizType: 'refund_out', orderNo: no, amountFen: 1000, createTime: ts });
      return no;
    });
    let revIssues = await store.runInScope(function (d) {
      return fundAudit.scan(d).issues.filter(function (x) { return x.orderNo === revNo; });
    });
    assert.ok(!revIssues.some(function (x) { return x.code === 'settled_order_refunded'; }),
      'status=4 已回冲不能被判定为已打款/已结清');
    assert.ok(revIssues.some(function (x) { return x.code === 'refund_love_not_reversed'; }),
      '爱心值流水应按 refNo 关联订单并检出未回收');

    await store.runInScope(function (d) {
      d.loveTransactions.push({
        id: (d.seq.loveTx = (d.seq.loveTx || 0) + 1),
        userId: 99002, type: 'refund_reverse', typeText: '退款回收',
        direction: -1, amount: 10, refNo: revNo + ':commission', createTime: new Date().toISOString(),
      });
    });
    revIssues = await store.runInScope(function (d) {
      return fundAudit.scan(d).issues.filter(function (x) { return x.orderNo === revNo; });
    });
    assert.ok(!revIssues.some(function (x) { return x.code === 'refund_love_not_reversed'; }),
      '存在 refund_reverse 回收流水后不应再告警');
    ok('退款回冲语义：已回冲不误报已打款；爱心值按 refNo 关联并可检出未回收');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
  } finally {
    server.close();
    try { await store.close(); } catch (e) { /* ignore */ }
  }
  if (failed) process.exit(1);
})();

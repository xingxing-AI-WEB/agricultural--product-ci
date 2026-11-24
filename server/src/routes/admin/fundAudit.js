/**
 * 资金三层对账（运营端接口）
 *
 *   GET  /api/admin/fund-audit/summary   实时对账汇总（页面顶部红字告警）
 *   POST /api/admin/fund-audit/run       手动跑一次每日对账（仅超管，落审计）
 *   GET  /api/admin/payment/statement    对账单导出（系统订单号/微信交易号/金额/状态）
 *
 * 「每日 2 点自动跑批」由 sweep.js 触发 fundAudit.sweep()，不依赖运营点按钮；
 * 这里的手动接口用于排障后立即复跑。
 */

const fundAudit = require('../../fundAudit');
const util = require('../../util');
const { bizError } = require('../../http');
const { str } = require('./_shared');

function isSuper(ctx) {
  const roles = (ctx.admin && ctx.admin.roleCodes) || [];
  return roles.indexOf('SUPER_ADMIN') > -1;
}

function csvCell(value) {
  let text = String(value === undefined || value === null ? '' : value);
  // 防 CSV 公式注入：以 = + - @ 或制表/回车开头的值会被 Excel/WPS 当公式执行
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

module.exports = {
  /** 实时对账汇总：每次请求都重新计算，不读缓存（可提现余额必须实时） */
  'GET /api/admin/fund-audit/summary': {
    auth: 'admin',
    perm: 'finance:ledger:view',
    handle: function (ctx) {
      const result = fundAudit.scan(ctx.d);
      return {
        checkedAt: result.checkedAt,
        checkedAtText: result.checkedAtText,
        ok: result.ok,
        severity: result.severity,
        issueCount: result.issueCount,
        criticalCount: result.criticalCount,
        highCount: result.highCount,
        layers: result.layers,
        // 首页横幅只展示前 100 条，完整明细走每日审计日志
        issues: result.issues.slice(0, 100),
        balance: result.balance,
        watch: result.watch,
      };
    },
  },

  /** 手动复跑每日对账：写 operation_logs + 推超管站内信（按天幂等，force 可复跑） */
  'POST /api/admin/fund-audit/run': {
    auth: 'admin',
    perm: 'finance:ledger:adjust',
    handle: async function (ctx) {
      if (!isSuper(ctx)) throw bizError(40308, '资金对账跑批仅限超级管理员操作');
      const r = await fundAudit.runDaily(ctx.d, Date.now(), true);
      ctx.save();
      return {
        day: r.day,
        issueCount: r.issueCount,
        criticalCount: r.criticalCount,
        highCount: r.highCount,
        logged: r.logged,
        notified: r.notified,
      };
    },
  },

  /**
   * 对账单导出（CSV）：
   *   必含字段：系统订单号 / 微信交易号 / 支付金额 / 支付状态。
   * 以支付流水为主表，能直接看出「微信已扣款、订单仍待付款」的漏单。
   */
  'GET /api/admin/payment/statement': {
    auth: 'admin',
    perm: 'finance:ledger:export',
    handle: function (ctx) {
      const q = ctx.q;
      const data = fundAudit.statementRows(ctx.d, {
        startDate: str(q.startDate).trim(),
        endDate: str(q.endDate).trim(),
        status: str(q.status).trim(),
        keyword: str(q.keyword).trim(),
      });
      const header = [
        '系统订单号', '微信交易号', '支付金额(元)', '支付状态',
        '商户单号', '支付渠道', '流水创建时间', '支付成功时间',
      ];
      const rows = data.list.map(function (r) {
        return [
          r.orderNo,
          r.transactionId || '（未取得）',
          (r.amountFen / 100).toFixed(2),
          r.payStatusText,
          r.outTradeNo,
          r.provider,
          r.createTime,
          r.successTime || '',
        ].map(csvCell).join(',');
      });
      const csv = String.fromCharCode(0xFEFF) + header.join(',') + String.fromCharCode(10) +
        rows.join(String.fromCharCode(10));
      const stamp = util.formatTime(Date.now(), 'YYYYMMDD_HHmm');
      return {
        csv: csv,
        filename: 'payment_statement_' + stamp + '.csv',
        count: data.count,
        totalAmountFen: data.totalAmountFen,
        columns: header,
      };
    },
  },
};

/**
 * 平台可提现余额计算（纯函数，无 IO、无依赖）
 *
 * 为什么单独成模块（2026-11-24，M4）
 * ----------------------------------
 * 这段计算原本只在 `fundAudit.balanceMetrics(d)` 里，靠遍历内存快照算。
 * 台账是全量进快照的（tier=live，spec §6.3 明确本期不窗口化），
 * 所以它在三个地方被用：
 *   - 资金审计 scan()：**必须**和快照里的订单/退款同源，否则交叉校验失真
 *   - 财务页展示：可以直接查库，不必把整本台账读进内存
 *   - 单元测试：直接在构造的内存数据上调
 *
 * 抽出来是为了让「内存版」只有一份实现：
 *   fundAudit.balanceMetrics(d)  → fromRows(d.platformLedger, d.merchantSettlements)
 *   jsonStore.ledgerMetrics()    → fromRows(内存集合)
 *   mysqlStore.ledgerMetrics()   → SQL 聚合（另一份实现，用对拍测试锁死一致）
 *
 * 口径（不要随意改，改了要同步 sql 版并跑对拍）
 * ----------------------------------------------
 *   可提现余额 = 累计收款 − 累计退款 − 已打款 − 其他现金出账 + 账目更正入账
 *   **平台服务费不扣减**：它属于平台留存收入，钱没离开平台账户。
 *   台账里的 platform_fee 分录（direction=-1）是「商家结算池」的备查分录，
 *   不是真实现金流出（2026-11-13 客户反馈）。
 */

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function fenText(fen) {
  return (num(fen) / 100).toFixed(2);
}

/**
 * @param {Array} ledgerRows       platform_ledger 全量行（需含 direction / amountFen / bizType / id / balanceFen）
 * @param {Array} settlementRows   merchant_settlements 行（只取 sourceType=income 且 status∈{2,3} 的 actualFen）
 * @returns {object} 与改造前 balanceMetrics 完全相同的字段集
 */
function fromRows(ledgerRows, settlementRows) {
  const ledger = ledgerRows || [];

  let totalInFen = 0;
  let totalOutFen = 0;
  let orderInFen = 0;
  let refundOutFen = 0;
  let platformFeeOutFen = 0;
  let platformFeeReverseFen = 0;
  let otherCashOutFen = 0;
  let otherCashInFen = 0;
  let lastBalanceFen = 0;
  let lastId = -1;
  let chainSumFen = 0;

  ledger.forEach(function (r) {
    const direction = Number(r.direction) === -1 ? -1 : 1;
    const amount = num(r.amountFen);
    chainSumFen += direction * amount;
    if (direction === 1) totalInFen += amount;
    else totalOutFen += amount;
    if (amount > 0 && direction === -1 && Number(r.bizType) !== 0) {
      if (r.bizType === 'love_exchange_out' || r.bizType === 'withdraw' || r.bizType === 'dist_commission') {
        otherCashOutFen += amount;
      }
    }
    if (r.bizType === 'order_in' && direction === 1) orderInFen += amount;
    if (r.bizType === 'refund_out' && direction === -1) refundOutFen += amount;
    if (r.bizType === 'platform_fee') {
      if (direction === -1) platformFeeOutFen += amount;
      else platformFeeReverseFen += amount;
    }
    if (r.bizType === 'adjust') {
      if (direction === -1) otherCashOutFen += amount;
      else otherCashInFen += amount;
    }
    // 余额链末条：不能依赖数组顺序，按最大 id 取
    if (Number(r.id) >= lastId) {
      lastId = Number(r.id);
      lastBalanceFen = num(r.balanceFen);
    }
  });

  let merchantPaidFen = 0;
  (settlementRows || []).forEach(function (row) {
    if ((row.sourceType || 'income') !== 'income') return;
    if ([2, 3].indexOf(num(row.status)) === -1) return;
    merchantPaidFen += num(row.actualFen);
  });

  return compose({
    chainSumFen: chainSumFen,
    lastBalanceFen: lastBalanceFen,
    totalInFen: totalInFen,
    totalOutFen: totalOutFen,
    orderInFen: orderInFen,
    refundOutFen: refundOutFen,
    platformFeeOutFen: platformFeeOutFen,
    platformFeeReverseFen: platformFeeReverseFen,
    otherCashOutFen: otherCashOutFen,
    otherCashInFen: otherCashInFen,
    merchantPaidFen: merchantPaidFen,
  });
}

/**
 * 由原始分项拼出对外字段（内存版与 SQL 版共用同一段拼装，避免文案/派生字段漂移）
 */
function compose(parts) {
  const chainSumFen = num(parts.chainSumFen);
  const lastBalanceFen = num(parts.lastBalanceFen);
  const totalInFen = num(parts.totalInFen);
  const totalOutFen = num(parts.totalOutFen);
  const orderInFen = num(parts.orderInFen);
  const refundOutFen = num(parts.refundOutFen);
  const platformFeeOutFen = num(parts.platformFeeOutFen);
  const platformFeeReverseFen = num(parts.platformFeeReverseFen);
  const otherCashOutFen = num(parts.otherCashOutFen);
  const otherCashInFen = num(parts.otherCashInFen);
  const merchantPaidFen = num(parts.merchantPaidFen);

  const platformFeeNetFen = platformFeeOutFen - platformFeeReverseFen;
  const formulaBalanceFen = orderInFen - refundOutFen - merchantPaidFen - otherCashOutFen + otherCashInFen;

  return {
    ledgerBalanceFen: lastBalanceFen,
    chainSumFen: chainSumFen,
    chainBalanced: chainSumFen === lastBalanceFen,
    totalInFen: totalInFen,
    totalOutFen: totalOutFen,
    netInFen: totalInFen - totalOutFen,
    outflowExceedsInflow: totalOutFen > totalInFen,
    orderInFen: orderInFen,
    refundOutFen: refundOutFen,
    merchantPaidFen: merchantPaidFen,
    platformFeeNetFen: platformFeeNetFen,
    otherCashOutFen: otherCashOutFen,
    otherCashInFen: otherCashInFen,
    formulaBalanceFen: formulaBalanceFen,
    cashBalanceFen: formulaBalanceFen,
    formulaText:
      '累计收款 ¥' + fenText(orderInFen) +
      ' − 累计退款 ¥' + fenText(refundOutFen) +
      ' − 累计结算打款 ¥' + fenText(merchantPaidFen) +
      ' − 爱心值换零钱/提现等其他出账 ¥' + fenText(otherCashOutFen) +
      ' + 账目更正 ¥' + fenText(otherCashInFen) +
      ' = ¥' + fenText(formulaBalanceFen) +
      '（平台服务费 ¥' + fenText(platformFeeNetFen) + ' 为平台留存收入，不扣减）',
    live: true,
  };
}

module.exports = { fromRows, compose, num, fenText };

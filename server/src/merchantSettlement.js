/**
 * 商家结算主账（merchant_settlements）
 *
 * 2026-11-06 口径确认：
 *   - merchantSettlements 是新的唯一主账；
 *   - 旧 settlements 仅保留历史查询，不再生成、确认或打款；
 *   - 状态只能 0 待确认 → 1 已确认 → 2 已打款 → 3 已结清；
 *   - 退款回冲行是负数、sourceType=refund_reverse，保留原账不覆盖；
 *   - 打款前必须有凭证（负向回冲行无需打款凭证）。
 */

const adminRules = require('./adminRules');
const rules = require('./rules');
const util = require('./util');
const { bizError } = require('./http');
const { claim } = require('./claim');

function num(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function str(value, fallback) {
  if (value === undefined || value === null) return fallback === undefined ? '' : fallback;
  return String(value);
}

const STATUS_TEXT = {
  0: '等待平台确认',
  1: '等待打款',
  2: '已打款',
  3: '已结清',
};

const NEXT_ACTION = {
  0: { target: 1, text: '确认应付' },
  1: { target: 2, text: '登记打款' },
  2: { target: 3, text: '结清' },
};

function rowsOf(d) {
  if (!d.merchantSettlements) d.merchantSettlements = [];
  return d.merchantSettlements;
}

function find(d, settlementNo) {
  const no = String(settlementNo || '').trim();
  if (!no) return null;
  return rowsOf(d).filter(function (r) {
    return String(r.settlementNo) === no;
  })[0] || null;
}

function orderOf(d, orderNo) {
  return (d.orders || []).filter(function (o) {
    return String(o.orderNo) === String(orderNo);
  })[0] || null;
}

function farmerIdsOf(d, row) {
  const ids = [];
  const order = orderOf(d, row.orderNo);
  (order && order.items || []).forEach(function (it) {
    const id = Number(it.farmerId || 0);
    if (id && ids.indexOf(id) === -1) ids.push(id);
  });
  if (!ids.length) {
    const shop = (d.shops || []).filter(function (s) {
      return Number(s.shopId) === Number(row.shopId);
    })[0];
    const id = Number(shop && shop.farmerId || 0);
    if (id) ids.push(id);
  }
  return ids;
}

/** 确认应付时抵扣该单农户的待抵扣退款欠款（只抵整笔，避免伪部分状态）。 */
function deductDebts(d, row) {
  if (!(Number(row.actualFen || 0) > 0)) return 0;
  const farmerIds = farmerIdsOf(d, row);
  if (!farmerIds.length) return 0;
  let available = Number(row.actualFen || 0);
  let deducted = 0;
  (d.debts || [])
    .filter(function (debt) {
      return Number(debt.status) === 0 &&
        farmerIds.indexOf(Number(debt.farmerId)) > -1 &&
        Number(debt.amountFen || 0) > 0;
    })
    .sort(function (a, b) {
      return String(a.createTime || '').localeCompare(String(b.createTime || ''));
    })
    .forEach(function (debt) {
      const amount = Number(debt.amountFen || 0);
      if (amount > available) return;
      debt.status = 1;
      debt.deductSettlementNo = row.settlementNo;
      debt.deductedAt = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      available -= amount;
      deducted += amount;
    });
  if (deducted) {
    row.deductDebtFen = Number(row.deductDebtFen || 0) + deducted;
    row.actualFen = Number(row.actualFen || 0) - deducted;
  }
  return deducted;
}

function stateHistoryOf(row) {
  if (!Array.isArray(row.stateHistory)) row.stateHistory = [];
  return row.stateHistory;
}

async function transition(ctx, settlementNo, targetStatus, input) {
  const row = find(ctx.d, settlementNo);
  if (!row) throw bizError(40012, '商家结算单不存在');
  const from = Number(row.status || 0);
  const target = Number(targetStatus);
  if (!NEXT_ACTION[from] || NEXT_ACTION[from].target !== target) {
    throw bizError(40906, '结算状态只能按“确认 → 打款 → 结清”顺序推进');
  }
  const incomeRow = (row.sourceType || 'income') === 'income';
  const order = orderOf(ctx.d, row.orderNo);
  if (incomeRow && target === 1) {
    const snap = (ctx.d.settlementSnapshots || []).filter(function (s) {
      return String(s.orderNo) === String(row.orderNo);
    })[0];
    if (order && Number(order.status) !== 3) {
      throw bizError(40906, '关联订单已取消、售后中或退款，不能确认应付');
    }
    if (snap && Number(snap.status) === 3) {
      throw bizError(40906, '该订单结算快照已回冲，不能确认应付');
    }
  }
  const opts = input || {};
  const voucherUrl = str(opts.voucherUrl).trim();
  if (target === 2 && Number(row.actualFen || 0) > 0 && !voucherUrl) {
    throw bizError(40011, '登记打款时必须上传打款凭证');
  }

  /*
   * MySQL 下由条件 UPDATE 抢占；同一结算单两个并发请求只有第一个成功。
   * JSON 驱动没有条件 SQL，最终仍由请求快照提交时的主键写回串行化。
   */
  await claim({
    table: 'merchant_settlements',
    pk: 'settlement_no',
    id: row.settlementNo,
    expect: 'status = ' + from,
    set: { status: target },
    conflictCode: 40906,
    conflictMessage: '结算单已被其他操作变更，请刷新',
  });

  const before = {
    status: from,
    actualFen: Number(row.actualFen || 0),
    deductDebtFen: Number(row.deductDebtFen || 0),
  };
  const nowText = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  const operatorId = Number(ctx.admin && (ctx.admin.adminId || ctx.admin.id) || 0);
  const operatorName = String(ctx.admin && (ctx.admin.adminName || ctx.admin.name) || '');

  row.status = target;
  row.operatorId = operatorId;
  row.remark = str(opts.remark, row.remark || '').slice(0, 255);
  if (target === 1) {
    row.confirmOperatorId = operatorId;
    row.confirmTime = nowText;
    deductDebts(ctx.d, row);
  } else if (target === 2) {
    row.payOperatorId = operatorId;
    row.paidTime = nowText;
    row.voucherUrl = voucherUrl || row.voucherUrl || '';
  } else if (target === 3) {
    row.settleTime = nowText;
  }
  stateHistoryOf(row).push({
    status: target,
    time: nowText,
    operatorId: operatorId,
    operatorName: operatorName,
    note: opts.remark || STATUS_TEXT[target],
  });

  adminRules.writeOperationLog(
    ctx.d,
    ctx.admin,
    '结算管理',
    STATUS_TEXT[target],
    row.settlementNo,
    row.shopName || '',
    before,
    {
      status: row.status,
      actualFen: row.actualFen,
      deductDebtFen: row.deductDebtFen,
      voucherUrl: row.voucherUrl || '',
    }
  );
  return row;
}

function viewOf(row) {
  if (!row) return null;
  const status = Number(row.status || 0);
  const sourceType = row.sourceType || (String(row.settlementNo || '').indexOf('MSR') === 0
    ? 'refund_reverse'
    : 'income');
  const next = NEXT_ACTION[status];
  return Object.assign({}, row, {
    status: status,
    statusText: sourceType === 'refund_reverse' && status === 3 ? '已回冲' : (STATUS_TEXT[status] || '未知'),
    sourceType: sourceType,
    sourceTypeText: sourceType === 'refund_reverse' ? '退款回冲' : '订单结算',
    freightFen: Number(row.freightFen || 0),
    freightFenText: (Number(row.freightFen || 0) / 100).toFixed(2),
    feeFen: Number(row.platformFeeFen || 0) + Number(row.distFeeFen || 0) + Number(row.agentFeeFen || 0),
    canHandle: !!next,
    nextStatus: next ? next.target : null,
    nextActionText: next ? next.text : '',
  });
}

function filtered(d, query) {
  const q = query || {};
  let list = rowsOf(d).slice();
  if (q.status !== undefined && q.status !== '' && q.status !== null && q.status !== 'all') {
    list = list.filter(function (r) { return Number(r.status) === num(q.status); });
  }
  if (q.shopId !== undefined && q.shopId !== '' && q.shopId !== null) {
    list = list.filter(function (r) { return Number(r.shopId) === num(q.shopId); });
  }
  const keyword = str(q.keyword).trim();
  if (keyword) {
    list = list.filter(function (r) {
      return String(r.settlementNo || '').indexOf(keyword) > -1 ||
        String(r.shopName || '').indexOf(keyword) > -1 ||
        String(r.orderNo || '').indexOf(keyword) > -1;
    });
  }
  list.sort(function (a, b) {
    return String(b.createTime || '').localeCompare(String(a.createTime || ''));
  });
  return list;
}

function list(d, query) {
  const rows = filtered(d, query);
  const q = query || {};
  const page = rules.paginate(rows.map(viewOf), q.pageNum, num(q.pageSize, adminRules.BIZ.PAGE_SIZE));
  const income = rows.filter(function (r) {
    return (r.sourceType || 'income') === 'income';
  });
  page.summary = {
    pendingCount: income.filter(function (r) { return Number(r.status) < 2; }).length,
    pendingFen: income.filter(function (r) { return Number(r.status) < 2; })
      .reduce(function (sum, r) { return sum + Number(r.actualFen || 0); }, 0),
    paidCount: income.filter(function (r) { return Number(r.status) >= 2; }).length,
    paidFen: income.filter(function (r) { return Number(r.status) >= 2; })
      .reduce(function (sum, r) { return sum + Number(r.actualFen || 0); }, 0),
    reversalFen: rows.filter(function (r) { return r.sourceType === 'refund_reverse'; })
      .reduce(function (sum, r) { return sum + Number(r.actualFen || 0); }, 0),
  };
  return page;
}

function detail(d, settlementNo) {
  const row = find(d, settlementNo);
  if (!row) throw bizError(40012, '商家结算单不存在');
  const order = orderOf(d, row.orderNo);
  const farmerIds = farmerIdsOf(d, row);
  return Object.assign(viewOf(row), {
    order: order ? {
      orderNo: order.orderNo,
      status: order.status,
      payAmountFen: Number(order.payAmount || 0),
      completeTime: order.receiveTime || order.finishTime || 0,
      items: (order.items || []).map(function (it) {
        return {
          goodsName: it.goodsName,
          spec: it.spec,
          qty: Number(it.qty || 0),
          priceFen: Number(it.price || 0),
          farmerId: Number(it.farmerId || 0),
          farmerName: it.farmerName || '',
        };
      }),
    } : null,
    debts: (d.debts || []).filter(function (debt) {
      return String(debt.deductSettlementNo) === String(row.settlementNo) ||
        (farmerIds.indexOf(Number(debt.farmerId)) > -1 &&
          String(debt.orderNo) === String(row.orderNo));
    }),
  });
}

function legacyFiltered(d, query) {
  const q = query || {};
  let list = (d.settlements || []).slice();
  if (q.status !== undefined && q.status !== '' && q.status !== null && q.status !== 'all') {
    list = list.filter(function (r) { return Number(r.status) === num(q.status); });
  }
  list.sort(function (a, b) {
    return String(b.createTime || b.settleTime || '').localeCompare(String(a.createTime || a.settleTime || ''));
  });
  return list;
}

function legacyList(d, query) {
  const q = query || {};
  const list = legacyFiltered(d, q);
  const page = rules.paginate(list, q.pageNum, num(q.pageSize, adminRules.BIZ.PAGE_SIZE));
  page.readOnly = true;
  page.notice = '历史农户结算台账，仅用于查询和导出，不再参与确认、打款或欠款抵扣。';
  return page;
}

function legacyExportPayload(d, query) {
  const rows = legacyFiltered(d, query);
  return {
    filename: '历史农户结算单',
    header: ['结算单号', '农户', '周期', '订单数', '应结(元)', '抵扣欠款(元)', '实结(元)', '状态'],
    rows: rows.map(function (s) {
      return [
        s.settlementNo,
        s.farmerName,
        (s.periodStart || '') + ' ~ ' + (s.periodEnd || ''),
        Number(s.orderCount || 0),
        (Number(s.incomeFen || 0) / 100).toFixed(2),
        (Number(s.deductDebtFen || 0) / 100).toFixed(2),
        (Number(s.actualFen || 0) / 100).toFixed(2),
        ['即将到账', '平台已确认', '已到账', '账目已结清'][Number(s.status)] || '-',
      ];
    }),
  };
}

function exportPayload(d, query) {
  const rows = filtered(d, query);
  return {
    filename: '商家结算单',
    header: ['结算单号', '门店', '订单号', '周期', '订单数', '销售额(元)', '平台费(元)',
      '推广费(元)', '代理费(元)', '抵扣欠款(元)', '应付(元)', '状态', '打款时间', '凭证'],
    rows: rows.map(function (r) {
      return [
        r.settlementNo,
        r.shopName || '',
        r.orderNo || '',
        (r.periodStart || '') + ' ~ ' + (r.periodEnd || ''),
        Number(r.orderCount || 0),
        (Number(r.gmvFen || 0) / 100).toFixed(2),
        (Number(r.platformFeeFen || 0) / 100).toFixed(2),
        (Number(r.distFeeFen || 0) / 100).toFixed(2),
        (Number(r.agentFeeFen || 0) / 100).toFixed(2),
        (Number(r.deductDebtFen || 0) / 100).toFixed(2),
        (Number(r.actualFen || 0) / 100).toFixed(2),
        viewOf(r).statusText,
        r.paidTime || '',
        r.voucherUrl || '',
      ];
    }),
  };
}

module.exports = {
  STATUS_TEXT,
  NEXT_ACTION,
  find,
  transition,
  viewOf,
  list,
  detail,
  legacyList,
  legacyExportPayload,
  exportPayload,
  deductDebts,
};

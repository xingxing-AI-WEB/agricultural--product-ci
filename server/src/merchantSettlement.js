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
  // 退款后未打款的原单作废；不是「已结清」，也不能再被确认/打款
  4: '已回冲',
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

/**
 * 「既退款又结算」的第二道闸：除订单状态外，再直接检查退款申请与退款流水。
 *
 * 订单状态是聚合结果，历史数据/人工改状态都可能与 refundTransactions 不一致；
 * 打款是资金动作，必须以退款流水本身为准：
 *   待审核(0) / 审核通过(1) / 已退款(3) / 渠道退款中(4) → 一律拦截确认、打款、结清。
 */
function blockingRefundOf(d, order) {
  if (!order) return null;
  const row = (d.refundTransactions || []).filter(function (r) {
    if (String(r.orderNo) !== String(order.orderNo)) return false;
    const s = typeof r.status === 'number' ? r.status : String(r.status || '');
    return s === 0 || s === 1 || s === 3 || s === 4 ||
      s === 'pending_audit' || s === 'approved' || s === 'refunded' || s === 'channel_pending';
  })[0];
  if (row) return row;
  if (order.refund && [0, 1, 3, 4].indexOf(Number(order.refund.status)) > -1) {
    return order.refund;
  }
  return null;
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
  /*
   * Mock 隔离硬拦截（2026-11-13 资金对账审查 P0-2）：
   * 演示支付（payChannel=mock）的结算单此前只有「演示支付」标识，没有拦截，
   * 补一张凭证即可登记真实打款。真实支付模式下（config.payment.mode=wechat）
   * 一律禁止推进；mock 演示模式下不拦，保留演示全流程能力。
   */
  if (incomeRow &&
    String(row.payChannel || '') === 'mock' &&
    String(require('./config').payment.mode) === 'wechat') {
    throw bizError(40907, '演示支付（mock）订单的结算单禁止真实打款：请先清理或隔离历史 Mock 流水');
  }
  /*
   * 任何资金状态推进（确认应付 / 登记打款 / 结清）前都要重新校验订单与快照。
   *
   * 只校验 target=1 不够：运营确认应付后、打款前用户发起仅退款，
   * 原单仍是 status=1，还能继续「登记打款」，造成退款后又付一次。
   */
  if (incomeRow && target >= 1) {
    const snap = (ctx.d.settlementSnapshots || []).filter(function (s) {
      return String(s.orderNo) === String(row.orderNo);
    })[0];
    const blockingRefund = blockingRefundOf(ctx.d, order);
    if (blockingRefund) {
      throw bizError(40906, '该订单存在进行中或已完成的退款，禁止确认/打款结算；请先完成退款回冲');
    }
    if (order && Number(order.status) !== 3) {
      throw bizError(40906, '关联订单已取消、售后中或退款，不能继续推进结算');
    }
    if (snap && Number(snap.status) === 3) {
      throw bizError(40906, '该订单结算快照已回冲，不能继续推进结算');
    }
  }
  const opts = input || {};
  const voucherUrl = str(opts.voucherUrl).trim();
  if (target === 2 && Number(row.actualFen || 0) > 0 && !voucherUrl) {
    throw bizError(40011, '登记打款时必须上传打款凭证');
  }
  if (target === 3 && Number(row.actualFen || 0) > 0 && !String(row.voucherUrl || '').trim()) {
    throw bizError(40011, '历史已打款单缺少凭证，请先补录凭证再结清');
  }

  /*
   * 并发锁：结算单本身用 version CAS（见 mysqlStore merchantSettlements.cas）；
   * 订单再抢一次 version，确保退款不能从“检查通过”到“提交”之间插进来。
   */
  if (incomeRow && order) {
    await claim({
      table: 'orders',
      pk: 'order_no',
      id: row.orderNo,
      expect: 'status = 3 AND version = ' + Number(order.version || 0),
      set: { version: Number(order.version || 0) + 1 },
      conflictCode: 40906,
      conflictMessage: '订单状态已变更，请刷新后重试',
    });
  }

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
    /*
     * 运费在支付时已随 order_in 全额入平台台账，但商家结算的 actualFen 又含运费。
     * 打款时必须补一条运费出账，否则平台台账余额会一直虚高一块“应付商家运费”。
     */
    const freightFen = Number(row.freightFen || 0);
    if (incomeRow && freightFen > 0) {
      const hasFreightOut = (ctx.d.platformLedger || []).some(function (r) {
        return String(r.orderNo) === String(row.orderNo) && r.bizType === 'freight_settle';
      });
      if (!hasFreightOut) {
        require('./settlementEngine').appendLedger(ctx.d, {
          bizType: 'freight_settle',
          orderNo: row.orderNo,
          shopId: row.shopId,
          direction: -1,
          amountFen: freightFen,
          remark: '运费结算给商家「' + (row.shopName || row.shopId) + '」¥' + (freightFen / 100).toFixed(2),
          createTime: nowText,
        });
      }
    }
  } else if (target === 3) {
    row.settleTime = nowText;
  }
  row.version = Number(row.version || 0) + 1;
  stateHistoryOf(row).push({
    status: target,
    time: nowText,
    operatorId: operatorId,
    operatorName: operatorName,
    note: opts.remark || STATUS_TEXT[target],
  });

  /*
   * 结算状态是商家最关心的资金节点：确认应付 / 已打款 / 已结清。
   * 只写运营审计日志不够，商家工作台的未读数读的是 d.messages。
   */
  const settleTitle = target === 1 ? '结算单已确认' : (target === 2 ? '结算款已打款' : '结算单已结清');
  require('./merchantNotify').pushToShop(
    ctx.d, row.shopId, 'fund', settleTitle,
    '结算单 ' + row.settlementNo + '（' + (row.shopName || '店铺') + '）已' +
      (target === 1 ? '确认应付' : (target === 2 ? '登记打款' : '结清')) +
      '，应付 ¥' + (Number(row.actualFen || 0) / 100).toFixed(2) + '。',
    'settle:' + row.settlementNo + ':' + target
  );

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
    // 代理概念已下线：新账只有平台费 + 推广员科目，历史 agent_fee_fen 不再计入
    charityFeeFen: Number(row.charityFeeFen || 0),
    feeFen: Number(row.platformFeeFen || 0) + Number(row.distFeeFen || 0) +
      Number(row.charityFeeFen || 0),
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
  const activeIncome = income.filter(function (r) { return Number(r.status) !== 4; });
  page.summary = {
    pendingCount: activeIncome.filter(function (r) { return Number(r.status) < 2; }).length,
    pendingFen: activeIncome.filter(function (r) { return Number(r.status) < 2; })
      .reduce(function (sum, r) { return sum + Number(r.actualFen || 0); }, 0),
    paidCount: activeIncome.filter(function (r) { return Number(r.status) >= 2; }).length,
    paidFen: activeIncome.filter(function (r) { return Number(r.status) >= 2; })
      .reduce(function (sum, r) { return sum + Number(r.actualFen || 0); }, 0),
    reversalFen: rows.filter(function (r) { return r.sourceType === 'refund_reverse'; })
      .reduce(function (sum, r) { return sum + Number(r.actualFen || 0); }, 0),
    reversalCount: rows.filter(function (r) { return r.sourceType === 'refund_reverse'; }).length,
    reversedCount: income.filter(function (r) { return Number(r.status) === 4; }).length,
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
  // QA 严重项：状态文案此前在服务端（导出）与前端（列表）各写一套，同一批数据两页看到不同文字。
  // 统一由服务端下发，列表与导出同源。
  const LEGACY_STATUS_TEXT = ['即将到账', '平台已确认', '已到账', '账目已结清'];
  const rows = list.map(function (s) {
    return Object.assign({}, s, { statusText: LEGACY_STATUS_TEXT[Number(s.status)] || '—' });
  });
  const page = rules.paginate(rows, q.pageNum, num(q.pageSize, adminRules.BIZ.PAGE_SIZE));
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
    header: ['结算单号', '店铺', '订单号', '周期', '订单数', '销售额(元)', '平台费(元)',
      '爱心推广员科目(元)', '公益池(元)', '抵扣欠款(元)', '应付(元)', '状态', '打款时间', '凭证'],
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
        (Number(r.charityFeeFen || 0) / 100).toFixed(2),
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

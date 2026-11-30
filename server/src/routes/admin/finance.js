/**
 * v0.4 D6/D7 · 运营端资金台账（platform_ledger）
 *
 * 接口清单（与 docx/修改设计文档.md §8.3 一一对应）：
 *   GET  /api/admin/finance/ledger         台账列表（biz_type / 期间 / 店铺 / 代理 / 订单号筛选）
 *   GET  /api/admin/finance/ledger/export  导出（CSV，按当前筛选条件全量）
 *   POST /api/admin/finance/ledger/adjust  人工冲正（仅 SUPER_ADMIN，强审计）
 *
 * 设计原则（§7.6）：
 *   1. platform_ledger 是**只增表**（只 INSERT，不 UPDATE / DELETE）
 *   2. 每条记录含 direction（1 入账 / -1 出账）与 balance_fen（变动后累计余额）
 *   3. 借贷平衡不变量（INV-5）：Σ(direction × amount_fen) 恒等于末条 balance_fen
 *   4. 人工冲正（adjust）通过写入一条**反向分录**实现，不修改原分录
 *      - reverse_of 指向被冲正的原分录 id
 *      - direction 与原分录相反，amount_fen 相同
 *   5. 人工冲正仅授予 SUPER_ADMIN（高危操作，强审计）
 */

const adminRules = require('../../adminRules');
const fundAudit = require('../../fundAudit');
const store = require('../../store');
const logger = require('../../logger');
const rules = require('../../rules');
const util = require('../../util');
const config = require('../../config');
const { bizError } = require('../../http');
const { claim } = require('../../claim');
const { num, str } = require('./_shared');

const BIZ = config.BIZ;
const E = BIZ.enums;

/** biz_type 文案（与 admin/src/config/constants.ts LEDGER_BIZ_TYPE 同源） */
const BIZ_TYPE_TEXT = {
  order_in: '买家付款',
  refund_out: '退款',
  platform_fee: '平台服务费',
  dist_commission: '分享成交奖励',
  shop_settle: '店铺结算',
  charity_pool: '公益池',
  freight_settle: '运费结算',
  love_exchange_out: '爱心值换零钱',
  withdraw: '历史提现',
  adjust: '账目更正',
  /*
   * 已下线类型：仍保留文案，因为历史分录要能被导出/审计看懂
   * （见下方 LEGACY_BIZ_TYPES，视图层硬过滤，不进入新台账列表）。
   */
  agent_bonus: '代理返点',
};

/**
 * 已下线的历史业务类型：只在库中存在，不再进入新台账视图。
 * 不物理删除，保留审计；查询时硬过滤，避免旧代理流水干扰新账。
 */
const LEGACY_BIZ_TYPES = ['agent_bonus'];

function isVisibleLedgerRow(row) {
  return LEGACY_BIZ_TYPES.indexOf(String(row.bizType || '')) === -1;
}

/** 台账行视图（运营视角，补充文案） */
function ledgerView(d, row) {
  const shop = row.shopId ? (d.shops || []).filter(function (s) {
    return Number(s.shopId) === Number(row.shopId);
  })[0] : null;
  const direction = Number(row.direction || 1);
  /*
   * 平台服务费不是平台账户的现金流出，而是「从商家结算池转到平台收入」。
   * 分录方向仍记 −1 用于闭合结算池余额链，但文案要说清钱去了哪里，
   * 否则运营会以为平台收的服务费又被当成支出扣掉了（2026-11-13 客户反馈）。
   */
  let directionText = direction === 1 ? '钱增加' : '钱减少';
  if (row.bizType === 'platform_fee') {
    directionText = direction === 1 ? '平台收入冲回' : '转平台收入';
  }
  return {
    id: Number(row.id),
    bizType: row.bizType || '',
    bizTypeText: BIZ_TYPE_TEXT[row.bizType] || row.bizType || '',
    orderNo: row.orderNo || '',
    shopId: Number(row.shopId || 0),
    shopName: shop ? shop.name : '',
    userId: Number(row.userId || 0),
    direction: direction,
    directionText: directionText,
    amountFen: Number(row.amountFen || 0),
    balanceFen: Number(row.balanceFen || 0),
    reverseOf: Number(row.reverseOf || 0),
    // 0 = 未被冲正；非 0 = 已冲正（指向反向分录 id），前端据此隐藏按钮
    adjustedBy: Number(row.adjustedBy || 0),
    remark: row.remark || '',
    createTime: row.createTime || '',
  };
}

/** 期间筛选：支持 startDate / endDate（YYYY-MM-DD），按 createTime 字符串前缀匹配 */
function filterByPeriod(list, startDate, endDate) {
  if (!startDate && !endDate) return list;
  return list.filter(function (r) {
    var t = String(r.createTime || '').slice(0, 10);
    if (startDate && t < startDate) return false;
    if (endDate && t > endDate) return false;
    return true;
  });
}

/** 台账汇总：按 biz_type 聚合，校验借贷平衡 */
/**
 * @param {object} d       请求快照
 * @param {Array}  list    当前筛选区间的台账明细（来自快照）
 * @param {object} [metrics] 可提现余额聚合结果；缺省时用内存版 balanceMetrics(d)。
 *   MySQL 驱动下由 handler 传入 DB 聚合结果（台账全量在快照里，遍历成本随台账增长）。
 */
function buildSummary(d, list, metricsIn) {
  var full = d.platformLedger || [];
  // 新视图只统计未下线的业务类型；余额链仍按全量算，否则会报借贷不平
  var all = full.filter(isVisibleLedgerRow);
  var excluded = full.filter(function (r) { return !isVisibleLedgerRow(r); });
  // 按业务类型聚合
  var byBiz = {};
  all.forEach(function (r) {
    var k = r.bizType || 'unknown';
    if (!byBiz[k]) byBiz[k] = { bizType: k, bizTypeText: BIZ_TYPE_TEXT[k] || k, count: 0, inFen: 0, outFen: 0 };
    byBiz[k].count += 1;
    if (Number(r.direction) === 1) byBiz[k].inFen += Number(r.amountFen);
    else byBiz[k].outFen += Number(r.amountFen);
  });
  var bizBreakdown = Object.keys(byBiz).map(function (k) { return byBiz[k]; })
    .sort(function (a, b) { return (b.inFen + b.outFen) - (a.inFen + a.outFen); });

  // 借贷平衡校验（INV-5）：必须用全量，过滤掉的历史流水也参与过余额链
  var sumDirection = full.reduce(function (s, r) { return s + Number(r.direction) * Number(r.amountFen); }, 0);
  // 不能依赖数组顺序：MySQL SELECT * 没有 ORDER BY，必须按最大 id 取末条余额
  var lastRow = full.reduce(function (acc, r) {
    return Number(r.id) >= Number(acc.id) ? r : acc;
  }, { id: 0, balanceFen: 0 });
  var lastBalance = Number(lastRow.balanceFen || 0);
  var balanced = sumDirection === lastBalance;

  // 当前筛选区间的金额合计
  var filteredIn = list.filter(function (r) { return Number(r.direction) === 1; })
    .reduce(function (s, r) { return s + Number(r.amountFen); }, 0);
  var filteredOut = list.filter(function (r) { return Number(r.direction) === -1; })
    .reduce(function (s, r) { return s + Number(r.amountFen); }, 0);
  var shopMap = {};
  all.forEach(function (row) {
    var shopId = Number(row.shopId || 0);
    if (!shopId || shopMap[shopId]) return;
    var shop = (d.shops || []).filter(function (item) {
      return Number(item.shopId) === shopId;
    })[0];
    shopMap[shopId] = {
      shopId: shopId,
      shopName: (shop && shop.name) || '店铺 #' + shopId,
    };
  });

  /*
   * 平台可提现余额（实时财务口径）：
   *   累计收款 − 累计退款 − 累计结算打款 − 爱心值换零钱/提现等其他出账 + 账目更正
   * 不读缓存、不看台账末条余额；台账末条只用于校验借贷链是否闭合。
   * 平台服务费是平台留存收入，**不扣减**（2026-11-13 客户反馈）。
   */
  const metrics = metricsIn || fundAudit.balanceMetrics(d);

  return {
    totalCount: all.length,
    // 已下线的历史代理流水：不参与统计，但明确告知运营被隐藏了多少
    excludedCount: excluded.length,
    excludedFen: excluded.reduce(function (s, r) { return s + Math.abs(Number(r.amountFen || 0)); }, 0),
    totalInFen: all.filter(function (r) { return Number(r.direction) === 1; })
      .reduce(function (s, r) { return s + Number(r.amountFen); }, 0),
    totalOutFen: all.filter(function (r) { return Number(r.direction) === -1; })
      .reduce(function (s, r) { return s + Number(r.amountFen); }, 0),
    lastBalanceFen: lastBalance,
    /** 图1「可提现余额」：实时公式值，不是台账缓存余额 */
    withdrawableFen: metrics.formulaBalanceFen,
    cashBalanceFen: metrics.cashBalanceFen,
    ledgerBalanceFen: metrics.ledgerBalanceFen,
    orderInFen: metrics.orderInFen,
    refundOutFen: metrics.refundOutFen,
    merchantPaidFen: metrics.merchantPaidFen,
    platformFeeNetFen: metrics.platformFeeNetFen,
    otherCashOutFen: metrics.otherCashOutFen,
    formulaText: metrics.formulaText,
    outflowExceedsInflow: metrics.outflowExceedsInflow,
    balanced: balanced,
    balanceCheckText: balanced
      ? '台账借贷已闭合；平台可提现余额 ' + (metrics.formulaBalanceFen / 100).toFixed(2) +
        ' 元（累计收款 − 累计退款 − 累计结算打款 − 爱心值换零钱/提现等其他出账 + 账目更正；' +
        '平台服务费 ' + (metrics.platformFeeNetFen / 100).toFixed(2) + ' 元属于平台留存收入，不扣减）'
      : '账目待核对：台账计算余额 ' + (sumDirection / 100).toFixed(2) +
        ' 元，记录余额 ' + (lastBalance / 100).toFixed(2) + ' 元',
    bizBreakdown: bizBreakdown,
    filteredCount: list.length,
    filteredInFen: filteredIn,
    filteredOutFen: filteredOut,
    filteredNetFen: filteredIn - filteredOut,
    shopOptions: Object.keys(shopMap).map(function (key) { return shopMap[key]; })
      .sort(function (a, b) { return a.shopId - b.shopId; }),
  };
}

module.exports = {
  /**
   * 台账列表
   * 筛选：bizType / startDate / endDate / shopId / orderNo / direction
   */
  'GET /api/admin/finance/ledger': {
    auth: 'admin',
    perm: 'finance:ledger:view',
    handle: async function (ctx) {
      var q = ctx.q;
      var list = (ctx.d.platformLedger || []).filter(isVisibleLedgerRow);

      var bizType = str(q.bizType).trim();
      if (bizType && bizType !== 'all') {
        list = list.filter(function (r) { return r.bizType === bizType; });
      }
      var direction = q.direction;
      if (direction !== undefined && direction !== '' && direction !== 'all') {
        var d = num(direction);
        list = list.filter(function (r) { return Number(r.direction) === d; });
      }
      var shopId = num(q.shopId);
      if (shopId) list = list.filter(function (r) { return Number(r.shopId) === shopId; });
      var orderNo = str(q.orderNo).trim();
      if (orderNo) list = list.filter(function (r) { return String(r.orderNo).indexOf(orderNo) > -1; });

      list = filterByPeriod(list, str(q.startDate).trim(), str(q.endDate).trim());

      list.sort(function (a, b) { return Number(b.id) - Number(a.id); });
      var balanceTrend = list.slice().sort(function (a, b) { return Number(a.id) - Number(b.id); })
        .slice(-20)
        .map(function (r) {
          return {
            id: Number(r.id),
            balanceFen: Number(r.balanceFen || 0),
            bizType: r.bizType || '',
            bizTypeText: BIZ_TYPE_TEXT[r.bizType] || r.bizType || '',
            createTime: r.createTime || '',
          };
        });
      var page = rules.paginate(list, q.pageNum, num(q.pageSize, adminRules.BIZ.PAGE_SIZE));
      page.list = page.list.map(function (r) { return ledgerView(ctx.d, r); });
      /*
       * 可提现余额聚合走驱动层：MySQL 用 SQL SUM（台账只增不减速增长，
       * 全量遍历内存数组的成本会随行数线性上升）；JSON 驱动走内存等价实现。
       * 失败时降级回内存版 —— 财务页宁可慢一点，也不能整页 500。
       *
       * P2-1（2026-11-25）：必须按**快照的 id 上界**截断。
       * 同一响应里 totalInFen / lastBalanceFen / balanced 都来自快照（GET 最多缓存 1s），
       * 而这里查的是实时库。台账只增不删，所以 `id <= 快照最大 id` 得到的就是同一行集；
       * 不截断的话，写入后的 1 秒内会出现「余额含了这笔、明细不含」的差额，
       * 而且平衡结论用快照口径、展示数字用 DB 口径，运营看到的是一页自相矛盾的数。
       */
      var metrics = null;
      var snapshotMaxId = (ctx.d.platformLedger || []).reduce(function (m, r) {
        return Math.max(m, Number(r.id) || 0);
      }, 0);
      try {
        metrics = await store.ledgerMetrics(snapshotMaxId);
      } catch (e) {
        logger.warn('台账聚合改查库失败，降级为内存计算', {
          error: (e && e.message) || String(e),
        });
      }
      page.summary = buildSummary(ctx.d, list, metrics);
      page.balanceTrend = balanceTrend;
      return page;
    },
  },

  /**
   * 导出 CSV（按当前筛选条件全量，不分页）
   * 返回 { csv: '...', filename: '...' }，前端用 Blob 下载
   */
  'GET /api/admin/finance/ledger/export': {
    auth: 'admin',
    perm: 'finance:ledger:export',
    handle: function (ctx) {
      var q = ctx.q;
      var list = (ctx.d.platformLedger || []).filter(isVisibleLedgerRow);

      var bizType = str(q.bizType).trim();
      if (bizType && bizType !== 'all') {
        list = list.filter(function (r) { return r.bizType === bizType; });
      }
      var direction = q.direction;
      if (direction !== undefined && direction !== '' && direction !== 'all') {
        var d = num(direction);
        list = list.filter(function (r) { return Number(r.direction) === d; });
      }
      var shopId = num(q.shopId);
      if (shopId) list = list.filter(function (r) { return Number(r.shopId) === shopId; });
      var orderNo = str(q.orderNo).trim();
      if (orderNo) list = list.filter(function (r) { return String(r.orderNo).indexOf(orderNo) > -1; });

      list = filterByPeriod(list, str(q.startDate).trim(), str(q.endDate).trim());
      list.sort(function (a, b) { return Number(a.id) - Number(b.id); });

      // CSV 表头
      var header = ['ID', '业务类型', '订单号', '店铺', '方向', '金额(元)', '累计余额(元)', '冲正原分录', '备注', '时间'];
      // 统一单元格转义：双引号包裹 + 防 CSV 公式注入（= + - @ / 制表 / 回车 开头）
      var csvCell = function (value) {
        var text = String(value === undefined || value === null ? '' : value);
        if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
        return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
      };
      /*
       * 金额列专用（P2-10，2026-11-25）：不走公式注入防护。
       * 值由 Number(...)/100 再 toFixed(2) 生成，格式恒为 `-?\d+\.\d{2}`，不可能承载公式；
       * 套用 csvCell 会把负数金额加上 `'` 前缀变成文本，Excel 求和直接失效。
       */
      var csvAmount = function (fen) {
        return (Number(fen || 0) / 100).toFixed(2);
      };
      var rows = list.map(function (r) {
        var v = ledgerView(ctx.d, r);
        return [
          csvCell(v.id),
          csvCell(v.bizTypeText),
          csvCell(v.orderNo),
          csvCell(v.shopName || v.shopId),
          csvCell(v.directionText),
          csvAmount(v.amountFen),
          csvAmount(v.balanceFen),
          csvCell(v.reverseOf || ''),
          csvCell(v.remark),
          csvCell(v.createTime),
        ].join(',');
      });
      var csv = '\uFEFF' + header.join(',') + '\n' + rows.join('\n');
      var dateStr = util.formatTime(Date.now(), 'YYYYMMDD_HHmm');
      return {
        csv: csv,
        filename: 'platform_ledger_' + dateStr + '.csv',
        count: list.length,
      };
    },
  },

  /**
   * 人工冲正（仅 SUPER_ADMIN，强审计）
   *
   * 实现方式：写入一条反向分录
   *   - reverse_of 指向原分录 id
   *   - direction 与原分录相反（原 +1 → 冲正 -1；原 -1 → 冲正 +1）
   *   - amount_fen 与原分录相同
   *   - balance_fen = 上一条 balance + direction × amount
   *
   * 校验：
   *   - 原分录必须存在
   *   - 原分录不能已被冲正（避免重复冲正）
   *   - reason 必填（≥ 4 个字）
   *   - 仅 SUPER_ADMIN 角色可操作
   */
  'POST /api/admin/finance/ledger/adjust': {
    auth: 'admin',
    perm: 'finance:ledger:adjust',
    handle: async function (ctx) {
      // 角色二次校验：仅 SUPER_ADMIN
      var roleCodes = (ctx.admin && ctx.admin.roleCodes) || [];
      var isSuper = roleCodes.indexOf('SUPER_ADMIN') > -1;
      if (!isSuper) {
        throw bizError(40308, '人工冲正仅限超级管理员操作');
      }

      var q = ctx.q;
      var originalId = num(q.originalId);
      if (!originalId) throw bizError(40002, 'originalId 必填（被冲正的原分录 ID）');
      var reason = str(q.reason).trim();
      if (reason.length < 4) throw bizError(40008, '冲正原因至少 4 个字');

      var ledger = ctx.d.platformLedger || [];
      var original = ledger.filter(function (r) { return Number(r.id) === originalId; })[0];
      if (!original) throw bizError(40020, '原分录不存在');
      if (original.bizType === E.ledgerBizType.ADJUST || Number(original.reverseOf || 0)) {
        throw bizError(40930, '冲正分录不能再被冲正；如需追加调整，请基于原始业务分录处理');
      }

      // 避免重复冲正：检查是否已有 reverse_of = originalId 的记录
      var alreadyReversed = ledger.filter(function (r) {
        return Number(r.reverseOf) === originalId && r.bizType === E.ledgerBizType.ADJUST;
      })[0];
      if (alreadyReversed) {
        throw bizError(40930, '该分录已被冲正（adjust id=' + alreadyReversed.id + '），不可重复冲正');
      }

      // 计算新分录
      // 余额链末条：不能依赖数组顺序，按最大 id 取（与 fundAudit.balanceMetrics 同口径）；
      // MySQL SELECT 无 ORDER BY 时数组顺序不可靠，取错会把新分录余额接在旧值上、借贷链断裂。
      var lastRow = ledger.reduce(function (last, r) {
        return !last || Number(r.id) > Number(last.id) ? r : last;
      }, null);
      var lastBalance = lastRow ? Number(lastRow.balanceFen) : 0;
      var newDirection = Number(original.direction) === 1 ? E.ledgerDirection.OUT : E.ledgerDirection.IN;
      var amountFen = Number(original.amountFen);
      var newBalance = lastBalance + newDirection * amountFen;
      var newId = ledger.reduce(function (m, r) { return Math.max(m, Number(r.id) || 0); }, 0) + 1;

      /*
       * 并发抢占：两个运营同时点「冲正」时，内存里的 alreadyReversed 检查不是原子的。
       * 用条件 UPDATE 把原分录的 adjusted_by 从 0 改成反向分录 id，只有改到行的那个请求
       * 才能继续插入；另一个拿 40930。JSON 驱动没有 SQL 抢占，claim 会 no-op，
       * 仍由上面的内存查重兜底。
       */
      await claim({
        table: 'platform_ledger',
        pk: 'id',
        id: originalId,
        expect: "adjusted_by = 0 AND biz_type <> 'adjust'",
        set: { adjusted_by: newId },
        conflictCode: 40930,
        conflictMessage: '该分录已被冲正，请刷新后重试',
      });
      original.adjustedBy = newId;

      var newRow = {
        id: newId,
        bizType: E.ledgerBizType.ADJUST,
        orderNo: original.orderNo || '',
        shopId: Number(original.shopId || 0),
        userId: Number(original.userId || 0),
        direction: newDirection,
        amountFen: amountFen,
        balanceFen: newBalance,
        reverseOf: originalId,
        remark: '人工冲正（原分录 id=' + originalId + '）：' + reason,
        createTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
      };
      ledger.push(newRow);

      adminRules.writeOperationLog(ctx.d, ctx.admin, '资金台账', '人工冲正',
        String(newId), '原分录 #' + originalId, { originalBalance: lastBalance }, {
          newBalance: newBalance,
          direction: newDirection,
          amountFen: amountFen,
          reason: reason,
        });
      adminRules.pushAdminMessage(ctx.d, 'order', '台账人工冲正',
        'superadmin 已冲正分录 #' + originalId + '，金额 ¥' + (amountFen / 100).toFixed(2) +
        '，原因：' + reason, '/finance', 'adjust:' + newId);

      ctx.save();
      return ledgerView(ctx.d, newRow);
    },
  },
};

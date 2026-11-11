/**
 * v0.4 D6/D7 · 运营端资金台账（platform_ledger）
 *
 * 接口清单（与 docx/修改设计文档.md §8.3 一一对应）：
 *   GET  /api/admin/finance/ledger         台账列表（biz_type / 期间 / 门店 / 代理 / 订单号筛选）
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
const rules = require('../../rules');
const util = require('../../util');
const config = require('../../config');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

const BIZ = config.BIZ;
const E = BIZ.enums;

/** biz_type 文案（与 admin/src/config/constants.ts LEDGER_BIZ_TYPE 同源） */
const BIZ_TYPE_TEXT = {
  order_in: '买家付款',
  refund_out: '退款',
  platform_fee: '平台服务费',
  dist_commission: '分享成交奖励',
  agent_bonus: '区域推广奖励',
  shop_settle: '店铺结算',
  withdraw: '历史提现',
  adjust: '账目更正',
};

/** 台账行视图（运营视角，补充文案） */
function ledgerView(d, row) {
  const shop = row.shopId ? (d.shops || []).filter(function (s) {
    return Number(s.shopId) === Number(row.shopId);
  })[0] : null;
  const agent = row.agentId ? (d.agents || []).filter(function (a) {
    return Number(a.agentId) === Number(row.agentId);
  })[0] : null;
  return {
    id: Number(row.id),
    bizType: row.bizType || '',
    bizTypeText: BIZ_TYPE_TEXT[row.bizType] || row.bizType || '',
    orderNo: row.orderNo || '',
    shopId: Number(row.shopId || 0),
    shopName: shop ? shop.name : '',
    agentId: Number(row.agentId || 0),
    agentName: agent ? agent.name : '',
    userId: Number(row.userId || 0),
    direction: Number(row.direction || 1),
    directionText: Number(row.direction) === 1 ? '钱增加' : '钱减少',
    amountFen: Number(row.amountFen || 0),
    balanceFen: Number(row.balanceFen || 0),
    reverseOf: Number(row.reverseOf || 0),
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
function buildSummary(d, list) {
  var all = d.platformLedger || [];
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

  // 借贷平衡校验（INV-5）
  var sumDirection = all.reduce(function (s, r) { return s + Number(r.direction) * Number(r.amountFen); }, 0);
  var lastBalance = all.length ? Number(all[all.length - 1].balanceFen) : 0;
  var balanced = sumDirection === lastBalance;

  // 当前筛选区间的金额合计
  var filteredIn = list.filter(function (r) { return Number(r.direction) === 1; })
    .reduce(function (s, r) { return s + Number(r.amountFen); }, 0);
  var filteredOut = list.filter(function (r) { return Number(r.direction) === -1; })
    .reduce(function (s, r) { return s + Number(r.amountFen); }, 0);

  return {
    totalCount: all.length,
    totalInFen: all.filter(function (r) { return Number(r.direction) === 1; })
      .reduce(function (s, r) { return s + Number(r.amountFen); }, 0),
    totalOutFen: all.filter(function (r) { return Number(r.direction) === -1; })
      .reduce(function (s, r) { return s + Number(r.amountFen); }, 0),
    lastBalanceFen: lastBalance,
    balanced: balanced,
    balanceCheckText: balanced
      ? '账目已核对，当前可用余额 ' + (lastBalance / 100).toFixed(2) + ' 元'
      : '账目待核对：计算余额 ' + (sumDirection / 100).toFixed(2) + ' 元，记录余额 ' + (lastBalance / 100).toFixed(2) + ' 元',
    bizBreakdown: bizBreakdown,
    filteredCount: list.length,
    filteredInFen: filteredIn,
    filteredOutFen: filteredOut,
    filteredNetFen: filteredIn - filteredOut,
  };
}

module.exports = {
  /**
   * 台账列表
   * 筛选：bizType / startDate / endDate / shopId / agentId / orderNo / direction
   */
  'GET /api/admin/finance/ledger': {
    auth: 'admin',
    perm: 'finance:ledger:view',
    handle: function (ctx) {
      var q = ctx.q;
      var list = (ctx.d.platformLedger || []).slice();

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
      var agentId = num(q.agentId);
      if (agentId) list = list.filter(function (r) { return Number(r.agentId) === agentId; });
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
      page.summary = buildSummary(ctx.d, list);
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
      var list = (ctx.d.platformLedger || []).slice();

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
      var agentId = num(q.agentId);
      if (agentId) list = list.filter(function (r) { return Number(r.agentId) === agentId; });
      var orderNo = str(q.orderNo).trim();
      if (orderNo) list = list.filter(function (r) { return String(r.orderNo).indexOf(orderNo) > -1; });

      list = filterByPeriod(list, str(q.startDate).trim(), str(q.endDate).trim());
      list.sort(function (a, b) { return Number(a.id) - Number(b.id); });

      // CSV 表头
      var header = ['ID', '业务类型', '订单号', '门店', '代理', '方向', '金额(元)', '累计余额(元)', '冲正原分录', '备注', '时间'];
      var rows = list.map(function (r) {
        var v = ledgerView(ctx.d, r);
        return [
          v.id,
          v.bizTypeText,
          v.orderNo,
          v.shopName || v.shopId,
          v.agentName || v.agentId,
          v.directionText,
          (v.amountFen / 100).toFixed(2),
          (v.balanceFen / 100).toFixed(2),
          v.reverseOf || '',
          v.remark.replace(/[\r\n,]/g, ' '),
          v.createTime,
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
    handle: function (ctx) {
      // 角色二次校验：仅 SUPER_ADMIN
      var roleCodes = (ctx.admin && ctx.admin.roleCodes) || [];
      var isSuper = roleCodes.indexOf('SUPER_ADMIN') > -1;
      if (!isSuper) {
        throw bizError(40310, '人工冲正仅限超级管理员操作');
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
      var lastRow = ledger[ledger.length - 1];
      var lastBalance = lastRow ? Number(lastRow.balanceFen) : 0;
      var newDirection = Number(original.direction) === 1 ? E.ledgerDirection.OUT : E.ledgerDirection.IN;
      var amountFen = Number(original.amountFen);
      var newBalance = lastBalance + newDirection * amountFen;
      var newId = ledger.reduce(function (m, r) { return Math.max(m, Number(r.id) || 0); }, 0) + 1;

      var newRow = {
        id: newId,
        bizType: E.ledgerBizType.ADJUST,
        orderNo: original.orderNo || '',
        shopId: Number(original.shopId || 0),
        agentId: Number(original.agentId || 0),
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
        '，原因：' + reason, '/finance');

      ctx.save();
      return ledgerView(ctx.d, newRow);
    },
  },
};

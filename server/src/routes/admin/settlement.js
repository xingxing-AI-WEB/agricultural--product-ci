/**
 * 结算管理（/admin/settlement/*）
 *
 * 2026-11-06 口径：
 *   - merchantSettlements 是唯一新主账，承接确认、打款、凭证、结清与回冲；
 *   - 旧 settlements 只提供历史查询/导出，不再允许确认或打款；
 *   - 所有资金状态推进都必须经过 merchantSettlement.transition。
 */

const adminRules = require('../../adminRules');
const rules = require('../../rules');
const merchantSettlement = require('../../merchantSettlement');
const { bizError } = require('../../http');
const { num } = require('./_shared');

/*
 * 关于并发保护（D 的 claimSettlement）：不再需要。
 * C 已把「确认/打款/结清」全部收敛到 merchantSettlement.transition：
 *   - 结算单本身用 version CAS（mysqlStore merchantSettlements.cas）；
 *   - 推进前再对关联订单 claim 一次 version，防止「检查通过 → 提交」之间插入退款。
 * 旧 settlements 台账已只读（legacyList / legacyDetail），没有可推进的状态，
 * 所以在路由层再对 settlements 表 claim 一次既无收益，也会掩盖真正的 CAS 语义。
 */

/**
 * 问题6（并入自 d-wip）：老系统迁移数据隔离。
 *
 * 迁移过来的历史行带 `dataVersion: 0`（或 `migrationFlag: 1`），新数据一律是 1。
 * 默认**不返回**历史行，避免老账混进当前结算口径；运营要看再显式带 `includeLegacy=1`，
 * 返回时打 `legacy: true`，前端据此标「历史迁移」。
 *
 * 兼容：老记录既没有 dataVersion 也没有 migrationFlag → 视为正常数据（宁可多展示也不误伤）。
 *
 * 注意适用范围：只作用于**旧台账**（d.settlements / d.debts 的历史行）。
 * 新主账 d.merchantSettlements 由 merchantSettlement 负责，不套这一层。
 */
function isLegacyRow(r) {
  if (!r) return false;
  if (r.migrationFlag !== undefined && r.migrationFlag !== null) return Number(r.migrationFlag) === 1;
  if (r.dataVersion !== undefined && r.dataVersion !== null) return Number(r.dataVersion) !== 1;
  return false;
}

/** 只留当前口径的数据；要历史数据时传 includeLegacy=1 */
function filterLegacy(list, q) {
  const include = q && (q.includeLegacy === '1' || q.includeLegacy === 1 || q.includeLegacy === true);
  return include ? list : list.filter(function (r) { return !isLegacyRow(r); });
}

/** 给行打 legacy 标记（前端打「历史迁移」标签用） */
function markLegacy(list) {
  return list.map(function (r) {
    if (!isLegacyRow(r)) return r;
    return Object.assign({}, r, { legacy: true });
  });
}

module.exports = {
  'GET /api/admin/settlement/list': {
    auth: 'admin',
    perm: 'settlement:settlement:view',
    handle: function (ctx) {
      /*
       * 主账（merchantSettlements）由 merchantSettlement.list 负责分页/汇总/状态口径，
       * 这是 C 的架构主线，必须保留。
       * D 的 filterLegacy/markLegacy 针对的是**旧 settlements 台账**的迁移行，
       * 那批数据已由 /settlement/legacy/list 承接（见下方只读接口），
       * 在这里对主账再套一层 dataVersion 过滤会误伤新数据，故不合并到本路由。
       */
      return merchantSettlement.list(ctx.d, ctx.q);
    },
  },

  'GET /api/admin/settlement/detail': {
    auth: 'admin',
    perm: 'settlement:settlement:view',
    handle: function (ctx) {
      // 同上：主账明细走 merchantSettlement.detail（含订单、欠款、回冲关联）。
      return merchantSettlement.detail(ctx.d, ctx.q.settlementNo);
    },
  },

  /**
   * 状态只能逐级推进：
   *   status=1 确认应付，status=2 登记打款（必须凭证），status=3 结清。
   */
  'POST /api/admin/settlement/confirm': {
    auth: 'admin',
    perm: 'settlement:settlement:confirm',
    handle: async function (ctx) {
      const target = num(ctx.q.status, -1);
      if ([1, 2, 3].indexOf(target) === -1) {
        throw bizError(40011, '结算状态只能是 1 已确认 / 2 已打款 / 3 已结清');
      }
      const row = await merchantSettlement.transition(ctx, ctx.q.settlementNo, target, {
        voucherUrl: ctx.q.voucherUrl,
        remark: ctx.q.remark,
      });
      ctx.save();
      return merchantSettlement.viewOf(row);
    },
  },

  /** 旧生成接口随旧账下线，避免再次造成第二套结算口径。 */
  'POST /api/admin/settlement/generate': {
    auth: 'admin',
    perm: 'settlement:settlement:confirm',
    handle: function () {
      throw bizError(40011, '旧农户结算生成已停用，请在商家结算主账中逐单确认与登记打款');
    },
  },

  'GET /api/admin/settlement/debt/list': {
    auth: 'admin',
    perm: 'settlement:debt:view',
    handle: function (ctx) {
      // 欠款也来自旧台账，同样默认隔离迁移行；includeLegacy=1 才连历史一起看
      let list = filterLegacy((ctx.d.debts || []).slice(), ctx.q);
      const status = ctx.q.status;
      if (status !== undefined && status !== '' && status !== null && status !== 'all') {
        list = list.filter(function (x) { return Number(x.status) === num(status); });
      }
      const page = rules.paginate(list, ctx.q.pageNum, num(ctx.q.pageSize, adminRules.BIZ.PAGE_SIZE));
      page.list = markLegacy(page.list);
      return page;
    },
  },

  /** 历史农户结算：只读，不提供确认/打款/生成动作。 */
  'GET /api/admin/settlement/legacy/list': {
    auth: 'admin',
    perm: 'settlement:settlement:view',
    handle: function (ctx) {
      return merchantSettlement.legacyList(ctx.d, ctx.q);
    },
  },

  'GET /api/admin/settlement/legacy/detail': {
    auth: 'admin',
    perm: 'settlement:settlement:view',
    handle: function (ctx) {
      const settlementNo = String(ctx.q.settlementNo || '');
      const s = (ctx.d.settlements || []).filter(function (x) {
        return String(x.settlementNo) === settlementNo;
      })[0];
      if (!s) throw bizError(40012, '历史结算单不存在');
      return Object.assign({ readOnly: true }, s, {
        items: (ctx.d.orders || [])
          .filter(function (o) {
            return Number(o.status) === 3 && (o.items || []).some(function (it) {
              return Number(it.farmerId) === Number(s.farmerId);
            });
          })
          .slice(0, 50)
          .map(function (o) {
            return {
              orderNo: o.orderNo,
              date: adminRules.dayKey(o.createTime),
              incomeFen: (o.items || []).filter(function (it) {
                return Number(it.farmerId) === Number(s.farmerId);
              }).reduce(function (sum, it) {
                return sum + Number(it.farmerIncome || 0);
              }, 0),
            };
          }),
      });
    },
  },

  'GET /api/admin/settlement/export': {
    auth: 'admin',
    perm: 'settlement:settlement:export',
    handle: function (ctx) {
      // 主账导出（C）：含平台费/推广员科目/公益池/凭证等完整列，统计口径与列表一致
      const payload = merchantSettlement.exportPayload(ctx.d, ctx.q);
      adminRules.writeOperationLog(
        ctx.d, ctx.admin, '结算管理', '导出商家结算单', '',
        '导出 ' + payload.rows.length + ' 行', {}, {}
      );
      ctx.save();
      return payload;
    },
  },

  'GET /api/admin/settlement/legacy/export': {
    auth: 'admin',
    perm: 'settlement:settlement:export',
    handle: function (ctx) {
      /*
       * 历史台账导出（C 已有独立端点 legacy/export，内部走 merchantSettlement.legacyExportPayload，
       * 已按 periodStart/periodEnd 与状态文案对齐）。
       * D 在这里手写的 CSV 与 legacy/export 完全重复，且 STATUS_TEXT 的口径和主账不同步 ——
       * 取 C 的单一出口，避免两份「历史结算导出」导出不同内容。
       */
      const payload = merchantSettlement.legacyExportPayload(ctx.d, ctx.q);
      adminRules.writeOperationLog(
        ctx.d, ctx.admin, '结算管理', '导出历史农户结算', '',
        '导出 ' + payload.rows.length + ' 行', {}, {}
      );
      ctx.save();
      return payload;
    },
  },
};

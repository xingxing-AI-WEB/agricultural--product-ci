/**
 * 风控事件复核（P1 T3.2，B 端审计模块）
 *
 * 事件落库在 P0 的 riskEvents.record()（loveValue 拦截时调用），本文件只做两件事：
 *   ① 视图补全：把「裸 ID」翻译成运营能读的昵称/农户名/项目名 + 复核状态归一；
 *   ② 复核写路径：给事件定性（确认违规 / 误报放行）。
 *
 * 为什么 review 字段写在路由层而不改 riskEvents.js：
 * riskEvents.js 是 P0 的「只增不改」模块（本轮归 C1 最小维护），record/listOf 的
 * 语义已由 smoke_love_guard 锁死；复核是 P1 新增的 B 端语义，收口在路由层可以
 * 不动 P0 文件。持久化列 status/review_note/review_admin_id/review_admin_name/
 * review_time 由 C1 在 risk_events 建表时一并登记（计划 T1.3 补充），JSON 驱动
 * 直接整份落盘、MySQL 驱动按 mapper 映射，两边都无需本文件关心。
 */

const adminRules = require('../../adminRules');
const riskEvents = require('../../riskEvents');
const charityProject = require('../../charityProject');
const util = require('../../util');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

/** 复核状态：0 待复核 / 1 确认违规 / 2 误报放行（与 risk_events.status 列同口径） */
const REVIEW_STATUS = { PENDING: 0, CONFIRMED: 1, DISMISSED: 2 };
const STATUS_TEXT = { 0: '待复核', 1: '确认违规', 2: '误报放行' };

/** 用户昵称（运营端台账惯例：取不到回空串，前端显示 ID） */
function nicknameOf(d, userId) {
  const u = (d.users || []).filter(function (x) {
    return Number(x.userId) === Number(userId);
  })[0];
  return u ? String(u.nickname || '') : '';
}

function farmerNameOf(d, farmerId) {
  const id = Number(farmerId || 0);
  if (!id) return '';
  const f = (d.farmers || []).filter(function (x) {
    return Number(x.farmerId) === id;
  })[0];
  return f ? String(f.name || '') : '';
}

function projectTitleOf(d, projectId) {
  const id = Number(projectId || 0);
  if (!id) return '';
  const p = charityProject.allOf(d).filter(function (x) {
    return Number(x.projectId || 1) === id;
  })[0];
  return p ? String(p.title || '') : '';
}

/**
 * 事件行视图：status 缺失（存量行/P0 记录）按 0 待复核处理 ——
 * 与 charityProject.viewOf 对存量项目 auditStatus 的兜底同一条纪律，
 * 老数据不能因为新字段上线就显示成 undefined/NaN。
 */
function eventView(d, row) {
  const status = row.status === undefined || row.status === null ? REVIEW_STATUS.PENDING : Number(row.status);
  return {
    id: Number(row.id || 0),
    type: String(row.type || ''),
    rule: String(row.rule || ''),
    userId: Number(row.userId || 0),
    userNickname: nicknameOf(d, row.userId),
    targetFarmerId: Number(row.targetFarmerId || 0),
    targetFarmerName: farmerNameOf(d, row.targetFarmerId),
    targetProjectId: Number(row.targetProjectId || 0),
    targetProjectTitle: projectTitleOf(d, row.targetProjectId),
    amount: Number(row.amount || 0) || 0,
    blocked: !!row.blocked,
    status: status,
    statusText: STATUS_TEXT[status] || STATUS_TEXT[0],
    reviewNote: String(row.reviewNote || ''),
    reviewAdminId: Number(row.reviewAdminId || 0),
    reviewAdminName: String(row.reviewAdminName || ''),
    reviewTime: String(row.reviewTime || ''),
    createTime: String(row.createTime || ''),
  };
}

module.exports = {
  /*
   * 风控大盘（P2 T3.1，2026-12-04 接入）。
   *
   * riskBoard.js 早就写好了聚合逻辑，但一直没有路由挂载 ——
   * 前端也没有页面，等于「文件在、功能为零」。这里补上只读接口：
   * 全平台汇总 + 商户专项明细，供运营看自捐拦截 / 回捐闭环 / 集中度 / 出金率。
   *
   * 只读：不写库、不改状态；复核动作仍走 /risk/event/review（单条）与
   * /fund/donation 台账页，大盘只负责「发现问题」。
   */
  'GET /api/admin/risk/board': {
    auth: 'admin',
    perm: 'fund:risk:view',
    handle: function (ctx) {
      const riskBoard = require('../../riskBoard');
      const d = ctx.d;
      const summary = riskBoard.boardSummary(d);

      /*
       * 单商户专项：传 merchantFarmerId 时只返回该商户一行 + 明细。
       * 不传则返回全平台汇总（summary.merchants 已按「有风险信号」过滤）。
       */
      const merchantId = Number((ctx.q || {}).merchantFarmerId || 0);
      if (merchantId > 0) {
        return { summary: summary, merchant: riskBoard.merchantBoardOf(d, merchantId) };
      }
      return { summary: summary };
    },
  },

  /**
   * 风控事件列表（复核页主数据）
   * 筛选：userId（精确）/ rule（精确）/ status / 分页。
   * rule/userId 过滤与「新的在前」由 riskEvents.listOf（P0 既有语义）承担；
   * status 是 P1 新增维度，listOf（只增不改的 P0 文件）不支持，见下方分支。
   */
  'GET /api/admin/risk/events': {
    auth: 'admin',
    perm: 'fund:risk:view',
    handle: function (ctx) {
      const q = ctx.q;
      const rawStatus = q.status;
      const hasStatus = rawStatus !== undefined && rawStatus !== null && rawStatus !== '' &&
        String(rawStatus) !== 'all';
      if (!hasStatus) {
        const page = riskEvents.listOf(ctx.d, {
          userId: q.userId,
          rule: str(q.rule).trim(),
          pageNum: q.pageNum,
          pageSize: q.pageSize,
        });
        page.list = page.list.map(function (x) { return eventView(ctx.d, x); });
        return page;
      }
      /*
       * status 筛选分支：riskEvents.listOf 的 pageSize 上限是 100，装不下「先全量
       * 过滤再分页」—— 而过滤后又分页必然要求 total 与列表同口径，否则分页器会
       * 出现「有页无行」。谓词与 riskEvents.listOf 逐条对齐（userId 精确 / rule 精确），
       * 只多了 status 维度；P0 文件保持只增不改。
       */
      const want = num(rawStatus, -1);
      const rule = str(q.rule).trim();
      const rows = riskEvents.ensureList(ctx.d).filter(function (x) {
        if (q.userId !== undefined && q.userId !== null && q.userId !== '' &&
            Number(x.userId) !== Number(q.userId)) return false;
        if (rule && String(x.rule || '') !== rule) return false;
        const st = x.status === undefined || x.status === null ? REVIEW_STATUS.PENDING : Number(x.status);
        return st === want;
      });
      const pageNum = Math.max(1, parseInt(q.pageNum, 10) || 1);
      const pageSize = Math.min(100, Math.max(1, parseInt(q.pageSize, 10) || 20));
      const start = (pageNum - 1) * pageSize;
      return {
        list: rows.slice(start, start + pageSize).map(function (x) { return eventView(ctx.d, x); }),
        total: rows.length,
        pageNum: pageNum,
        pageSize: pageSize,
        hasMore: start + pageSize < rows.length,
      };
    },
  },

  /**
   * 复核风控事件：action=confirmed（确认违规）/ dismissed（误报放行）。
   *
   * 幂等语义（自定并注释）：
   *   - 同一事件重复提交同方向复核 → 视为重试成功，返回现有行（duplicated=true），
   *     不覆盖复核时间/意见，也不重复写操作日志 —— 网络超时重试不该留下双份审计；
   *   - 重复提交反方向复核 → 40908 拒绝。定性是审计结论，随意翻案会让
   *     「确认违规」的处置（封禁/追偿）失去依据；确需改判请走线下流程并留书面记录。
   */
  'POST /api/admin/risk/event/review': {
    auth: 'admin',
    perm: 'fund:risk:dispose',
    handle: function (ctx) {
      const id = num(ctx.q.id, 0);
      if (!id) throw bizError(40002, '缺少风控事件 id');
      const action = str(ctx.q.action).trim();
      if (action !== 'confirmed' && action !== 'dismissed') {
        throw bizError(40002, '复核动作只能是 confirmed（确认违规）/ dismissed（误报放行）');
      }
      const row = riskEvents.ensureList(ctx.d).filter(function (x) {
        return Number(x.id) === id;
      })[0];
      if (!row) throw bizError(40408, '风控事件不存在');
      const current = row.status === undefined || row.status === null ? REVIEW_STATUS.PENDING : Number(row.status);
      const next = action === 'confirmed' ? REVIEW_STATUS.CONFIRMED : REVIEW_STATUS.DISMISSED;
      if (current !== REVIEW_STATUS.PENDING) {
        if (current === next) {
          return Object.assign(eventView(ctx.d, row), { duplicated: true });
        }
        throw bizError(40908, '该事件已复核（' + (STATUS_TEXT[current] || '已处理') + '），不能变更复核结论');
      }
      const note = str(ctx.q.note).trim().slice(0, 200);
      row.status = next;
      row.reviewNote = note;
      row.reviewAdminId = ctx.admin ? Number(ctx.admin.adminId || 0) : 0;
      row.reviewAdminName = ctx.admin ? String(ctx.admin.name || '') : '';
      // 全库时间字符串口径一致（riskEvents.record 的 nowText 同款格式）
      row.reviewTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      adminRules.writeOperationLog(ctx.d, ctx.admin, '风控复核',
        next === REVIEW_STATUS.CONFIRMED ? '自捐拦截确认违规' : '自捐拦截误报放行',
        String(id), '用户 #' + row.userId + ' → ' +
          (row.targetFarmerId ? '农户 #' + row.targetFarmerId : '项目 #' + row.targetProjectId) +
          '，规则 ' + (row.rule || '未知'),
        { status: current },
        { status: next, note: note });
      ctx.save();
      return eventView(ctx.d, row);
    },
  },
};

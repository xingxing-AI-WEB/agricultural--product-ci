/**
 * 爱心公益项目：多项目配置 + 捐赠台账实时汇总。
 *
 * 项目内容由运营维护；已筹金额、支持人数只从 donations 计算。
 * 历史公共池捐赠（targetProjectId=0 且 targetFarmerId=0）归入 projectId=1。
 */

const rules = require('./rules');

const DEFAULT_PROJECT = {
  projectId: 1,
  title: '助残帮扶计划',
  subTitle: '你捐的每一笔，都变成看得见的帮扶动作',
  cover: '/assets/images/charity-1.jpg',
  intro: '残疾人农户最缺的不是订单，而是生产工具和安全防护。本计划把爱心捐赠折算成一项项具体帮扶：采摘手套、滴灌设备、工坊防割垫……每落实一项都在这里公示。',
  goalFen: 30000,
  outcomes: [
    { id: 1, text: '为赵大叔果园添置防滑采摘手套 50 副、腰挂果剪袋 10 个', costFen: 6000, time: '2026-10-28' },
    { id: 2, text: '为王阿姨蔬菜基地更换老化滴灌软管 120 米', costFen: 9000, time: '2026-11-01' },
    { id: 3, text: '为张大姐竹编工坊采购防割垫 6 张与分拣台 1 张', costFen: 12000, time: '2026-11-02' },
  ],
  updates: [
    { date: '2026-11-02', title: '竹编工坊防割垫已到位', text: '6 张防割垫与分拣台已安装使用。' },
    { date: '2026-11-01', title: '蔬菜基地滴灌改造完成', text: '120 米老化滴灌软管已更换。' },
  ],
  status: 1,
  recommended: true,
  sort: 0,
  startTime: '',
  endTime: '',
  updateTime: '',
  /*
   * 审核字段契约（P1 T3.4，列由 C1 落库：audit_status/audit_note/audit_time/audit_admin_name）：
   * 默认项目是种子存量内容，显式 1 = 已通过（与「存量 undefined → 按 1 通过」同口径，
   * 但直接写死可以让虚拟行不依赖 viewOf 的 undefined 兜底）。
   */
  auditStatus: 1,
  auditNote: '',
  auditTime: '',
  auditAdminName: '',
  /*
   * 受益农户（L4，2026-12-15）：这笔钱帮到哪些农户。
   * 存逗号分隔的 farmerId 串（JSON 驱动与 MySQL 列同一形态，避免两种驱动字段类型不一致）。
   * 除了对捐赠人透明，它还是**自捐拦截**的判定输入（见 loveValue.projectBeneficiaryFarmerIds）：
   * 店主若把自己登记进受益方，捐项目就等于捐给自己店里，必须拦。
   */
  beneficiaryFarmerIds: '',
};

function yuanText(fen) {
  const n = Number(fen) || 0;
  return (n / 100).toFixed(1).replace(/\.0$/, '');
}

/**
 * 受益农户 id 串 → 去重正整数数组。
 * 允许数组（JSON 快照被别处写成数组时）与逗号串（MySQL 列）两种形态，
 * 保证上行下行的都是同一个口径。
 */
function beneficiaryIdsOf(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
  const out = [];
  list.forEach(function (x) {
    const id = Number(String(x).trim());
    if (id > 0 && out.indexOf(id) === -1) out.push(id);
  });
  return out;
}

/** 受益农户视图：id + 名称（名称取农户档案，取不到就退回 id，不隐藏这一行） */
function beneficiaryViewOf(d, raw) {
  const ids = beneficiaryIdsOf(raw);
  const byId = {};
  (d.farmers || []).forEach(function (f) { byId[Number(f.farmerId)] = f; });
  return ids.map(function (id) {
    const f = byId[id] || {};
    return {
      farmerId: id,
      name: String(f.name || ('农户 ' + id)),
      // 只下发展示字段：地区是公示内容，联系方式/证件一律不出
      regionText: String(f.regionText || ''),
      disabilityType: String(f.disabilityType || ''),
    };
  });
}

/**
 * 取项目数组，并把「默认项目」实体化。
 *
 * 历史库的 charityProjects 是空数组，默认项目由 allOf 临时补出来（虚拟行）。
 * 虚拟行没有落到 d.charityProjects 里，导致：
 *   - 第一个新建项目拿到的 projectId 也是 1，和默认项目撞号，保存后默认项目消失；
 *   - 对默认项目点「设推荐 / 停用」时按 id 查库查不到 → 404「公益项目不存在」。
 * 所以任何写操作前都先把默认项目补进数组，让「看到的」和「能操作的」是同一行。
 * 读接口也会调用这里，未保存的虚拟行随请求结束丢弃，不影响只读语义。
 */
function ensureProjects(d) {
  if (!Array.isArray(d.charityProjects)) d.charityProjects = [];
  if (!d.charityProjects.length) {
    d.charityProjects.push(JSON.parse(JSON.stringify(DEFAULT_PROJECT)));
  }
  return d.charityProjects;
}

function allOf(d) {
  return ensureProjects(d).filter(Boolean);
}

function activeOf(project, now) {
  if (Number(project.status === undefined ? 1 : project.status) !== 1) return false;
  const n = Number(now || Date.now());
  const start = Date.parse(String(project.startTime || '').replace(/-/g, '/'));
  const end = Date.parse(String(project.endTime || '').replace(/-/g, '/'));
  if (Number.isFinite(start) && start && n < start) return false;
  if (Number.isFinite(end) && end && n > end + 86399999) return false;
  return true;
}

function donationBelongsTo(x, projectId) {
  const pid = Number(x.targetProjectId || 0);
  if (pid) return pid === Number(projectId);
  return Number(projectId) === 1 && !Number(x.targetFarmerId || 0);
}

function statsOf(d, projectId) {
  let raisedFen = 0;
  const userIds = {};
  (d.donations || []).forEach(function (x) {
    if (!donationBelongsTo(x, projectId)) return;
    raisedFen += Number(x.amountFen) || 0;
    if (Number(x.userId || 0)) userIds[Number(x.userId)] = 1;
  });
  return { raisedFen: raisedFen, supporters: Object.keys(userIds).length };
}

function viewOf(d, project, now) {
  const p = Object.assign({}, DEFAULT_PROJECT, project || {});
  const stats = statsOf(d, p.projectId);
  const goalFen = Number(p.goalFen) || 0;
  return Object.assign({}, p, {
    projectId: Number(p.projectId || 1),
    status: Number(p.status === undefined ? 1 : p.status),
    recommended: !!p.recommended,
    sort: Number(p.sort || 0),
    /*
     * 审核状态契约（P1 T3.4）：0 待审 / 1 通过 / 2 驳回。
     * 只对 undefined（存量行/老快照）默认 1 —— 存量项目都已在 C 端展示多时，
     * 不能因为加了审核字段就集体消失；新建行由路由层显式写 0，绝不走这个兜底。
     */
    auditStatus: p.auditStatus === undefined ? 1 : Number(p.auditStatus),
    auditNote: String(p.auditNote || ''),
    auditTime: String(p.auditTime || ''),
    auditAdminName: String(p.auditAdminName || ''),
    active: activeOf(p, now),
    raisedFen: stats.raisedFen,
    raisedText: yuanText(stats.raisedFen),
    goalText: yuanText(goalFen),
    progress: goalFen > 0 ? Math.min(100, Math.round(stats.raisedFen / goalFen * 100)) : 0,
    supporters: stats.supporters,
    outcomes: (p.outcomes || []).map(function (x) {
      return Object.assign({}, x, { costText: yuanText(x.costFen) });
    }),
    updates: p.updates || [],
    // L4 受益农户：C 端公示「这笔钱帮到谁」，同时是自捐拦截的判定输入（见 loveValue）
    beneficiaryFarmerIds: beneficiaryIdsOf(p.beneficiaryFarmerIds).join(','),
    beneficiaries: beneficiaryViewOf(d, p.beneficiaryFarmerIds),
  });
}

function listOf(d, options) {
  const q = options || {};
  const now = q.now || Date.now();
  let rows = allOf(d).map(function (p) { return viewOf(d, p, now); });
  if (q.activeOnly !== false) rows = rows.filter(function (p) { return p.active; });
  /*
   * 审核过滤（P1 T3.4）：C 端口径只展示审核通过（auditStatus===1）的项目；
   * 运营端路由传 includeUnaudited 拿全量视图（审核列/审核操作要看到待审与驳回行）。
   * 过滤必须发生在排序与分页之前：先分页再过滤会出现「每页条数忽多忽少」、
   * total 与列表内容互相矛盾；先排序再过滤则会打乱推荐位在前、sort 升序的既定顺序。
   */
  if (!q.includeUnaudited) rows = rows.filter(function (p) { return p.auditStatus === 1; });
  rows.sort(function (a, b) {
    if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
    return Number(a.sort) - Number(b.sort) || Number(a.projectId) - Number(b.projectId);
  });
  return q.pageNum || q.pageSize
    ? rules.paginate(rows, q.pageNum, q.pageSize)
    : { list: rows, total: rows.length };
}

/**
 * 全量汇总（不受分页影响）。
 *
 * 为什么必须由后端算：运营端头部三个 KPI 原来是「拉 200 条在前端求和」，
 * 项目数一旦超过 200 就静默偏小 —— 数字看起来正常，但已经是错的，比报错更难发现。
 * supporters 是「人次」，各项目相加口径正确（不是去重人数）。
 */
function summaryOf(d) {
  const rows = allOf(d);
  let raisedFen = 0;
  let supporters = 0;
  let activeCount = 0;
  rows.forEach(function (p) {
    const st = statsOf(d, Number(p.projectId || 1));
    raisedFen += Number(st.raisedFen) || 0;
    supporters += Number(st.supporters) || 0;
    if (Number(p.status === undefined ? 1 : p.status) === 1) activeCount += 1;
  });
  return { total: rows.length, activeCount: activeCount, raisedFen: raisedFen, supporters: supporters };
}

function detailOf(d, id) {
  const pid = Number(id || 0);
  const raw = allOf(d).filter(function (p) { return Number(p.projectId || 1) === pid; })[0];
  if (!raw) return null;
  const view = viewOf(d, raw);
  /*
   * C 端详情只认审核通过的（P1 T3.4）：待审/驳回项目对 C 端「不存在」。
   * donateApply 也走这里取目标项目，被驳回的项目自然拿不到 → 40084，
   * 与 C1 在 loveValue 侧的 auditStatus 守卫互为双保险（那边容忍 undefined）。
   */
  if (view.auditStatus !== 1) return null;
  return view;
}

function recommendedOf(d) {
  // listOf 默认只回「审核通过 + 活动中」的项目（P1 T3.4），推荐位不可能漏出待审项目
  const page = listOf(d, { activeOnly: true });
  return page.list.filter(function (p) { return p.recommended; })[0] || page.list[0] || null;
}

function projectOf(d) {
  return recommendedOf(d) || viewOf(d, DEFAULT_PROJECT);
}

function recentSupportersOf(d, projectId, limit) {
  const lim = Math.max(1, Math.min(10, Number(limit) || 3));
  const usersById = {};
  (d.users || []).forEach(function (u) { usersById[Number(u.userId)] = u; });
  const seen = {};
  const out = [];
  (d.donations || []).some(function (x) {
    if (projectId !== undefined && projectId !== null && !donationBelongsTo(x, projectId)) return false;
    const uid = Number(x.userId) || 0;
    if (!uid || seen[uid]) return false;
    seen[uid] = 1;
    const u = usersById[uid] || {};
    out.push({
      nickname: rules.maskNickname(u.nickname || ''),
      amountText: yuanText(x.amountFen),
      timeText: String(x.createTime || '').slice(5, 16),
    });
    return out.length >= lim;
  });
  return out;
}

module.exports = {
  PROJECT: DEFAULT_PROJECT,
  DEFAULT_PROJECT: DEFAULT_PROJECT,
  yuanText: yuanText,
  beneficiaryIdsOf: beneficiaryIdsOf,
  beneficiaryViewOf: beneficiaryViewOf,
  activeOf: activeOf,
  ensureProjects: ensureProjects,
  allOf: allOf,
  viewOf: viewOf,
  listOf: listOf,
  summaryOf: summaryOf,
  detailOf: detailOf,
  recommendedOf: recommendedOf,
  projectOf: projectOf,
  statsOf: statsOf,
  recentSupportersOf: recentSupportersOf,
  // 勾稽接口（P1 T3.3）复用同一份「捐赠归属哪个项目」口径，不写第二份
  donationBelongsTo: donationBelongsTo,
};

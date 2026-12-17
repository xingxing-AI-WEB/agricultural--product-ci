/**
 * 风控事件（P0 批次 2026-11-30：商家自捐拦截）
 *
 * 为什么单独成模块
 * ----------------
 * 拦截动作本身在 loveValue.donateApply 里，但「拦截了什么」必须留下来：
 * 捐赠是资金出口，被拦的尝试同样是审计对象 —— 运营要能回答「谁在什么时候试图
 * 给自家店捐钱、命中了哪条规则」，P1 的 B 端复核页也直接吃这份台账。
 * 拦截写在 loveValue 内部的话，落库、推消息、查询三件事都会把 donateApply 撑爆，
 * 所以收敛成一个只增不改的小模块。
 *
 * 落库纪律（与 donations 同一条教训）
 * ----------------------------------
 * risk_events 表的 event_id **不是自增列**，必须在这里显式分配主键：
 * MySQL 驱动只写「有主键的脏实体」，缺 id 的行会被 tracker 静默忽略 ——
 * 表现为「接口返回 40312、运营端却查不到拦截记录」，且没有任何报错。
 */

const util = require('./util');

/** 与 loveValue.nowText 同一格式：全库时间字符串口径必须一致，运营端才能按天筛选 */
function nowText(ts) {
  return util.formatTime(ts, 'YYYY-MM-DD HH:mm:ss');
}

/**
 * 兜底集合。老库/老快照没有这个集合时不能让读取方拿到 undefined，
 * 否则 filter/some 直接抛错把无关接口打成 500。
 */
function ensureList(d) {
  if (!d.riskEvents) d.riskEvents = [];
  return d.riskEvents;
}

/**
 * 风控事件主键：d.seq.riskEvent 显式分配（模式同 loveValue.nextDonationId）。
 * 先兜「集合里已有的最大 id」再取号：老数据没有 seq 记录时也不会发出重复主键。
 */
function nextId(d) {
  const list = ensureList(d);
  let maxId = 0;
  list.forEach(function (x) { maxId = Math.max(maxId, Number(x.id) || 0); });
  if (!d.seq) d.seq = {};
  d.seq.riskEvent = Math.max(Number(d.seq.riskEvent || 0), maxId) + 1;
  return d.seq.riskEvent;
}

/**
 * 落一行拦截事件 + 给运营端推一条实时消息。
 *
 * 为什么消息在这里推而不在 donateApply 里推：拦截是运营必须当天知道的事
 * （涉及资金出口被绕过的尝试），loveValue 只负责「拦」，通知口径统一收口在本模块，
 * 以后新增风控规则复用同一个入口，不会再出现「有的规则推消息、有的不推」。
 *
 * @param {object} d 数据快照
 * @param {object} payload { type, rule, userId, targetFarmerId, targetProjectId, amount,
 *                           targetFarmerName?, targetProjectTitle? }（名字仅用于消息文案）
 * @returns {object} 落库的风险事件行
 */
function record(d, payload) {
  const src = payload || {};
  const id = nextId(d);
  const row = {
    id: id,
    type: String(src.type || 'self_donation'),
    rule: String(src.rule || ''),
    userId: Number(src.userId || 0),
    targetFarmerId: Number(src.targetFarmerId || 0),
    targetProjectId: Number(src.targetProjectId || 0),
    // 调用点在金额数字校验之前，传进来的可能是未解析的原始输入，这里统一归一成数值
    amount: Number(src.amount || 0) || 0,
    /*
     * 是否「已拦截」：P0 的自捐拦截全部是已拦截（未扣值），
     * 但 P2 的回捐闭环是**放行但记一次**（捐赠已入账，事后再复核），
     * 所以由调用方显式传 blocked，默认仍为 true 保持既有语义不变。
     */
    blocked: src.blocked === undefined ? true : !!src.blocked,
    // P1（2026-11-30）复核状态默认 0 待复核：与 risk_events.status 列对齐，
    // 复核写路径（status 1/2 + review_*）在 B 端路由层完成，这里只保证新行有显式默认值
    status: 0,
    createTime: nowText(Date.now()),
  };
  ensureList(d).unshift(row);

  // 运营端站内信：正文必须能不查库就回答「谁 → 想捐给谁 → 命中什么规则」。
  // 拦截点在金额数字校验之前，attempt 的 amount 多数情况下还没解析出来（0 = 未知），
  // 文案不写死金额，避免「尝试捐赠 0 爱心值」这种让运营误读的句子。
  const targetText = row.targetFarmerId
    ? '农户 #' + row.targetFarmerId + (src.targetFarmerName ? '「' + src.targetFarmerName + '」' : '')
    : (row.targetProjectId
      ? '公益项目 #' + row.targetProjectId + (src.targetProjectTitle ? '「' + src.targetProjectTitle + '」' : '')
      : '助残公益池');
  require('./adminRules').pushAdminMessage(
    d,
    'fund',
    /*
     * 标题按 blocked 区分（2026-12-04）：
     * 回捐闭环是「放行但记一次」，标题写「拦截」会和事实相反 ——
     * 运营看到「已拦截」会以为钱没出去，实际捐赠已入账。
     */
    row.blocked ? '商家自捐拦截' : '回捐闭环预警',
    '用户 #' + row.userId + ' 向 ' + targetText + ' 定向捐赠，命中规则 ' + (row.rule || '未知') +
      (row.blocked
        ? '，已被平台拦截（未扣值，具体金额以复核页为准）。'
        : '，平台已放行该笔捐赠，请复核是否存在对敲刷量。'),
    '/fund/donation',
    (row.blocked ? 'risk-self-donate:' : 'risk-donate-loop:') + id
  );
  return row;
}

/**
 * 最小查询辅助：供 P1 B 端复核页复用。
 * 风控台账只增不改、行数可控，先做内存过滤 + 分页；将来量级上来再换驱动级查询。
 * @param {object} query { userId, targetFarmerId, targetProjectId, rule, type,
 *                         pageNum, pageSize }，全部可选
 */
function listOf(d, query) {
  const q = query || {};
  const rows = ensureList(d).filter(function (x) {
    if (q.userId !== undefined && q.userId !== null && q.userId !== '' &&
        Number(x.userId) !== Number(q.userId)) return false;
    if (q.targetFarmerId !== undefined && q.targetFarmerId !== null && q.targetFarmerId !== '' &&
        Number(x.targetFarmerId) !== Number(q.targetFarmerId)) return false;
    if (q.targetProjectId !== undefined && q.targetProjectId !== null && q.targetProjectId !== '' &&
        Number(x.targetProjectId) !== Number(q.targetProjectId)) return false;
    if (q.rule && String(x.rule || '') !== String(q.rule)) return false;
    if (q.type && String(x.type || '') !== String(q.type)) return false;
    return true;
  });
  // unshift 写入天然「新的在前」，复核页默认看最新拦截，这里不再排序
  const pageNum = Math.max(1, parseInt(q.pageNum, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(q.pageSize, 10) || 20));
  const start = (pageNum - 1) * pageSize;
  return {
    list: rows.slice(start, start + pageSize),
    total: rows.length,
    pageNum: pageNum,
    pageSize: pageSize,
    hasMore: start + pageSize < rows.length,
  };
}

module.exports = {
  ensureList: ensureList,
  nextId: nextId,
  record: record,
  listOf: listOf,
};

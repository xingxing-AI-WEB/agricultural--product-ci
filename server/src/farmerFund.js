/**
 * 农户资金口径统一（问题5 · 核心财务 Bug）
 *
 * 现象：运营端农户管理页显示「累计带动增收 ¥0.7」，但后台资金/结算/商家钱款明细
 * 都查不到这笔待结算金额，**只有小程序农户中心有** —— 典型的数据孤岛。
 *
 * 根因（已核实）：
 *   - 运营端农户页读的是 `farmers.incomeTotal` —— 农户档案上的**静态字段**，
 *     种子里直接写死（如 3865000 分），跟订单、结算完全不挂钩；
 *   - 小程序农户中心与结算模块读的是 `farmer_income` 台账（`incomeFen` + `settleStatus`），
 *     一单一行，能对到具体订单；
 *   两边根本不是同一份钱，所以「后台查不到」。
 *
 * 修复：把口径收敛到 **`farmer_income` 台账这一份资金事实**，
 * 运营端 / 商家版 / 小程序 / 结算模块四处都调本模块，谁也不许自己再算一遍。
 *
 * 口径定义（三端一致）：
 *   incomeTotalFen  = 累计带动增收 = 已结算 + 待结算（全量台账求和）
 *   settledFen      = 已结算（settleStatus !== 0）
 *   pendingFen      = 待结算 / 待到账（settleStatus === 0）= incomeTotalFen - settledFen
 */

/** 本月 key（YYYY-MM） */
function monthKey() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

/** 取某个农户的台账行；farmerId 为 0 / 空 = 汇总全部农户 */
function rowsOf(d, farmerId) {
  const all = d.farmerIncome || [];
  const fid = Number(farmerId || 0);
  if (!fid) return all.slice();
  return all.filter(function (r) { return Number(r.farmerId) === fid; });
}

/**
 * 单个农户的资金概览（三端同源）。
 *
 * @param {object} d 全量数据
 * @param {number} farmerId 农户 id；传 0 = 全平台汇总
 * @returns {{farmerId:number, incomeTotalFen:number, settledFen:number, pendingFen:number, monthFen:number, orderCount:number}}
 */
function overview(d, farmerId) {
  const rows = rowsOf(d, farmerId);
  const mk = monthKey();
  let incomeTotalFen = 0;
  let settledFen = 0;
  let pendingFen = 0;
  let monthFen = 0;

  rows.forEach(function (r) {
    const v = Number(r.incomeFen || 0);
    incomeTotalFen += v;
    if (String(r.date || '').slice(0, 7) === mk) monthFen += v;
    // settleStatus === 0 待结算；其余视为已结算（含历史迁移的非 0 值）
    if (Number(r.settleStatus) === 0) pendingFen += v;
    else settledFen += v;
  });

  return {
    farmerId: Number(farmerId || 0),
    incomeTotalFen: incomeTotalFen,
    settledFen: settledFen,
    pendingFen: pendingFen,
    monthFen: monthFen,
    orderCount: rows.length,
  };
}

/**
 * 待结算明细（问题5：后台要能查到农户页那笔钱，不能只有小程序能查）。
 * 只返回 settleStatus === 0 的行，供「资金/结算/商家钱款明细」三处对账。
 */
function pendingItems(d, farmerId) {
  return rowsOf(d, farmerId)
    .filter(function (r) { return Number(r.settleStatus) === 0; })
    .map(function (r) {
      return {
        farmerId: Number(r.farmerId || 0),
        orderNo: r.orderNo || '',
        date: r.date || '',
        incomeFen: Number(r.incomeFen || 0),
        settleStatus: 0,
      };
    })
    .sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
}

/**
 * 全平台汇总（运营端农户管理页顶部 KPI）。
 *
 * 注意：这里**不再**累加 `farmers[].incomeTotal` 那个静态字段 ——
 * 它与台账不是同一份钱，混加必然对不上账。
 */
function platformSummary(d) {
  const ov = overview(d, 0);
  const farmers = d.farmers || [];
  return {
    incomeTotalFen: ov.incomeTotalFen,
    settledFen: ov.settledFen,
    pendingFen: ov.pendingFen,
    monthFen: ov.monthFen,
    farmerCount: farmers.length,
    orderCount: ov.orderCount,
  };
}

module.exports = {
  monthKey: monthKey,
  rowsOf: rowsOf,
  overview: overview,
  pendingItems: pendingItems,
  platformSummary: platformSummary,
};

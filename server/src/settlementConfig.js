/**
 * 分账配置层（settlement_config）
 *
 * 语义（对齐《对齐共识-后端先行范围-v1.0》）：
 * - 三层就近生效：L1 全局 / L2 品类 / L3 单品，**字段级回退**（上层没填的字段回退上一级）
 * - 记录**只增不删**：每次保存产生一条新版本记录；回滚 = 把历史版本的值写成一条新记录
 * - 校验（整层原子）：三科目比例要么全空、要么全填且合计 100%；佣金池 ≤40%；
 *   技术服务费口径二选一不许悬空；层级与适用范围必须匹配
 * - 比例一律「万分比」整数（7000 = 70%），与金额「分」的整数口径一致，禁止浮点
 *
 * 读取不做进程级缓存：每次请求本就持有独立数据快照（store.readScope），
 * 从快照里算最新版本即可，天然随保存失效。
 */

const util = require('./util');
const adminRules = require('./adminRules');
const { bizError } = require('./http');

const LEVEL_NAME = { 1: '全局', 2: '品类', 3: '单品' };
const RATE_FULL = 10000;   // 100%
const POOL_MAX = 4000;     // 佣金池上限 40%（PPT 第 14 页）
const MAX_SETTLE_DAYS = 365;
const MAX_LOVE_RATE = 1000;
/** 兑换金额上限天花板（分）：20 万元，纯粹防手抖输入，正常业务永远碰不到 */
const MAX_EXCHANGE_FEN = 20000000;
const TECH_FEE_MODES = ['inside', 'separate'];  // 含在平台服务费内 / 单独收取
/*
 * 无推荐人时佣金池归属。
 *
 * 问题7（2026-11-27）：`charity`（归公益池）口径已下线 —— 它与爱心值台账的捐赠账
 * （loveValue.donateApply 拆 platformFen/merchantFen 20%/80%）不是同一本账，
 * 混在一起会同时产生「佣金池归属」与「慈善支出」两笔事实，是脏数据来源。
 * 因此：**新写入一律拒绝**；历史配置里的 `charity` 仍可读出（只读展示，不改写历史）。
 */
const NO_REFERRER_OWNERS = ['', 'platform', 'supplier'];
/** 历史值（只读兼容，不接受新写入） */
const NO_REFERRER_OWNERS_LEGACY = ['charity'];

/** 参与「字段级回退」的配置字段（undefined/'' 视为未填） */
const CONFIG_FIELDS = [
  'supplierRateBp', 'platformRateBp', 'promoterRateBp',
  'commissionPoolRateBp', 'selfShareRateBp', 'referrerRateBp',
  'techFeeMode', 'taxRateBp', 'settleDays',
  'loveRate', 'exchangeEnabled', 'exchangeMinFen', 'exchangeMaxFen', 'noReferrerOwner',
  // 1105 会议：签到/捐赠/提现/售后时效都进后台配置
  'dailyStayLove', 'stayStreak7Love',
  'donateEnabled', 'donateMinLove', 'donatePlatformBp',
  'autoConfirmDays', 'afterSaleDays', 'loveDeductMaxBp',
  'allowProcessedFood',
  'boostDayFen', 'boostWeekFen', 'boostMonthFen',
  // L8：爱心值有效期（天，0 = 永久有效）与到期前提醒窗口（天）
  'loveExpireDays', 'loveExpireRemindDays',
];

const DEFAULTS = {
  /**
   * 本人份额 / 推荐奖励比：**同一个佣金池的两半，合计恒为 100%**（2026-10-27 客户拍板）。
   *
   * 曾经默认 10000 + 2000 = 120%，两个数加起来超过池子，等于把「语义没定」写进了默认值；
   * 而且实际计算只读 referrerRateBp、本人份额靠「池 − 上级」倒算，selfShareRateBp 填什么都无效。
   * 现在两个字段都真正参与计算，保存时校验互补。
   */
  selfShareRateBp: 8000,
  referrerRateBp: 2000,
  taxRateBp: 0,
  settleDays: 7,
  loveRate: 10,
  /**
   * 兑换开关：批次 3 接口已落地，默认打开（2026-10-27）。
   * 开关的语义始终是「这个能力现在真的可用」—— 曾经默认 0 是因为接口不存在，
   * 默认成 1 会让用户点了什么也打不开；现在接口在了，默认就该是 1。
   * 需要临时停兑（比如通道对账中）把这里或运营端配置改成 0 即可，C 端会回到「即将开放」。
   */
  exchangeEnabled: 1,
  /** 起兑额（分）：客户 2026-10-27 拍板「最低 1 元」，对应 10 爱心值 */
  exchangeMinFen: 100,
  /**
   * 单笔兑换上限（分），0 = 不限。
   * 留 0 而不是拍一个数：上限取决于出金通道限额与风控，客户还没给数，
   * 写死一个「好看的值」等于替客户做决定。要限制时在运营端填具体金额即可。
   */
  exchangeMaxFen: 0,
  noReferrerOwner: '',
  // 1105 会议：签到 2–3 毛，按 10 爱心=1 元取 2；连签奖励同步下调
  dailyStayLove: 2,
  stayStreak7Love: 10,
  donateEnabled: 1,
  /*
   * P0 批次（2026-11-30）：最小捐赠个数 10 → 1。
   * 依据：1 爱心值 = 0.1 元（loveRate=10），持有少量签到积分的用户也能参与捐赠，
   * 消解原「满 10 个（1 元）才能捐」的硬门槛（总方案图 5 卡点）。
   * 注意：这是**代码默认值**，只对「配置未显式写 donateMinLove」的环境生效；
   * 已部署库的 L1 配置行若显式存了 10，需运营端配置页或 tools/apply_settlement_config.js 更新为 1。
   */
  donateMinLove: 1,
  donatePlatformBp: 2000,
  autoConfirmDays: 15,
  afterSaleDays: 7,
  loveDeductMaxBp: 1000,
  // 1105 会议：前期先做工艺品/手作，加工食品开关默认关
  allowProcessedFood: 0,
  boostDayFen: 1990,
  boostWeekFen: 9900,
  boostMonthFen: 29900,
  /*
   * L8 爱心值有效期：0 = 永久有效（默认，保持现状）。
   * 运营可按年设置（如 365 天），只对「设置之后」新入账的可兑爱心值生效；
   * 到期后由 sweep 按 FIFO 批次扣减（见 loveValue.expireDue）。
   */
  loveExpireDays: 0,
  /** 到期前多少天提醒（0 = 不提醒）；仅在 loveExpireDays > 0 时有意义 */
  loveExpireRemindDays: 7,
};

function intOf(v, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(n);
}

function normalizeScope(level, scopeId) {
  if (level === 1) return '0';
  return String(scopeId === undefined || scopeId === null ? '' : scopeId).trim();
}

/** 校验并归一化一次保存输入；不通过抛业务错误 */
function validate(input) {
  const src = input || {};
  const level = intOf(src.level, 0);
  if ([1, 2, 3].indexOf(level) === -1) throw bizError(40065, '层级非法：只能是 1（全局）/2（品类）/3（单品）');
  const scopeId = normalizeScope(level, src.scopeId);
  if (level !== 1 && !scopeId) {
    throw bizError(40065, LEVEL_NAME[level] + '层必须指定适用范围（' + (level === 2 ? '品类 key' : '单品 SKU') + '）');
  }

  const rates = {
    supplierRateBp: intOf(src.supplierRateBp, null),
    platformRateBp: intOf(src.platformRateBp, null),
    promoterRateBp: intOf(src.promoterRateBp, null),
  };
  const filled = Object.keys(rates).filter(function (k) { return rates[k] !== null; });
  if (filled.length > 0 && filled.length < 3) {
    throw bizError(40062, '三科目比例必须整层填写：要么全空，要么全填');
  }
  if (filled.length === 3) {
    const sum = rates.supplierRateBp + rates.platformRateBp + rates.promoterRateBp;
    if (sum !== RATE_FULL) {
      throw bizError(40061, '三科目比例合计必须为 100%，当前 ' + (sum / 100).toFixed(2) + '%');
    }
    filled.forEach(function (k) {
      if (rates[k] < 0 || rates[k] > RATE_FULL) throw bizError(40065, '三科目比例应在 0–100% 之间');
    });
  }

  const pool = intOf(src.commissionPoolRateBp, null);
  if (pool !== null && (pool < 0 || pool > POOL_MAX)) {
    throw bizError(40063, '佣金池比例不得超过 40%');
  }
  /*
   * 佣金池必须装得进推广员科目（池 ≤ 推广员科目）。
   *
   * 佣金池本身就是推广员科目的子集，不能超过总科目；跨层组合也要在运行时兜底。
   */
  if (pool !== null && filled.length === 3 && pool > rates.promoterRateBp) {
    throw bizError(40069, '佣金池比例不得超过爱心推广员科目比例，当前佣金池 ' +
      (pool / 100).toFixed(2) + '% > 爱心推广员科目 ' + (rates.promoterRateBp / 100).toFixed(2) + '%');
  }

  const techMode = src.techFeeMode === undefined || src.techFeeMode === null ? '' : String(src.techFeeMode);
  if (filled.length === 3 && TECH_FEE_MODES.indexOf(techMode) === -1) {
    throw bizError(40064, '技术服务费口径必须二选一：含在平台服务费内（inside）或单独收取（separate）');
  }
  if (techMode && TECH_FEE_MODES.indexOf(techMode) === -1) {
    throw bizError(40064, '技术服务费口径非法：只能是 inside / separate');
  }

  const settleDays = intOf(src.settleDays, null);
  if (settleDays !== null && (settleDays < 0 || settleDays > MAX_SETTLE_DAYS)) {
    throw bizError(40065, '结算周期 T+N 应在 0–' + MAX_SETTLE_DAYS + ' 天之间');
  }
  const loveRate = intOf(src.loveRate, null);
  if (loveRate !== null && (loveRate < 0 || loveRate > MAX_LOVE_RATE)) {
    throw bizError(40065, '爱心值汇率应在 0–' + MAX_LOVE_RATE + ' 之间');
  }
  /*
   * 兑换金额门槛：起兑额与单笔上限。
   * 上限低于起兑额的话，用户永远无法满足「既 ≥ 起兑额 又 ≤ 上限」——存进去就是死配置，
   * 保存时直接拒（0 表示不限，不与起兑额比较）。
   */
  const exchangeMinFen = intOf(src.exchangeMinFen, null);
  if (exchangeMinFen !== null && (exchangeMinFen < 0 || exchangeMinFen > MAX_EXCHANGE_FEN)) {
    throw bizError(40065, '起兑额应在 0–' + (MAX_EXCHANGE_FEN / 100) + ' 元之间');
  }
  const exchangeMaxFen = intOf(src.exchangeMaxFen, null);
  if (exchangeMaxFen !== null && (exchangeMaxFen < 0 || exchangeMaxFen > MAX_EXCHANGE_FEN)) {
    throw bizError(40065, '单笔兑换上限应在 0–' + (MAX_EXCHANGE_FEN / 100) + ' 元之间（0 = 不限）');
  }
  if (exchangeMaxFen !== null && exchangeMaxFen > 0 && exchangeMinFen !== null && exchangeMaxFen < exchangeMinFen) {
    throw bizError(40070, '单笔兑换上限不得低于起兑额，当前上限 ' +
      (exchangeMaxFen / 100).toFixed(2) + ' 元 < 起兑额 ' + (exchangeMinFen / 100).toFixed(2) + ' 元');
  }

  const taxRateBp = intOf(src.taxRateBp, null);
  if (taxRateBp !== null && (taxRateBp < 0 || taxRateBp > RATE_FULL)) {
    throw bizError(40065, '比例字段应在 0–100% 之间');
  }

  /* ---- 1105 会议：签到 / 捐赠 / 售后时效 ---- */
  const dailyStayLove = intOf(src.dailyStayLove, null);
  if (dailyStayLove !== null && (dailyStayLove < 0 || dailyStayLove > 1000)) {
    throw bizError(40065, '每日暖心爱心值应在 0–1000 之间');
  }
  const stayStreak7Love = intOf(src.stayStreak7Love, null);
  if (stayStreak7Love !== null && (stayStreak7Love < 0 || stayStreak7Love > 10000)) {
    throw bizError(40065, '连签奖励应在 0–10000 爱心值之间');
  }
  const donateEnabled = intOf(src.donateEnabled, null);
  if (donateEnabled !== null && [0, 1].indexOf(donateEnabled) === -1) {
    throw bizError(40065, '捐赠开关只能是 0 或 1');
  }
  const donateMinLove = intOf(src.donateMinLove, null);
  if (donateMinLove !== null && (donateMinLove < 0 || donateMinLove > 100000)) {
    throw bizError(40065, '最小捐赠个数应在 0–100000 之间');
  }
  const donatePlatformBp = intOf(src.donatePlatformBp, null);
  if (donatePlatformBp !== null && (donatePlatformBp < 0 || donatePlatformBp > RATE_FULL)) {
    throw bizError(40065, '捐赠平台分成应在 0–100% 之间');
  }
  const autoConfirmDays = intOf(src.autoConfirmDays, null);
  if (autoConfirmDays !== null && (autoConfirmDays < 0 || autoConfirmDays > MAX_SETTLE_DAYS)) {
    throw bizError(40065, '自动确认天数应在 0–' + MAX_SETTLE_DAYS + ' 之间');
  }
  const afterSaleDays = intOf(src.afterSaleDays, null);
  if (afterSaleDays !== null && (afterSaleDays < 0 || afterSaleDays > MAX_SETTLE_DAYS)) {
    throw bizError(40065, '售后窗口应在 0–' + MAX_SETTLE_DAYS + ' 天之间');
  }
  const loveDeductMaxBp = intOf(src.loveDeductMaxBp, null);
  if (loveDeductMaxBp !== null && (loveDeductMaxBp < 0 || loveDeductMaxBp > RATE_FULL)) {
    throw bizError(40065, '爱心值抵扣上限应在 0–100% 之间');
  }
  const allowProcessedFood = intOf(src.allowProcessedFood, null);
  if (allowProcessedFood !== null && [0, 1].indexOf(allowProcessedFood) === -1) {
    throw bizError(40065, '加工食品开关只能是 0 或 1');
  }
  const boostDayFen = intOf(src.boostDayFen, null);
  const boostWeekFen = intOf(src.boostWeekFen, null);
  const boostMonthFen = intOf(src.boostMonthFen, null);
  [boostDayFen, boostWeekFen, boostMonthFen].forEach(function (v) {
    if (v !== null && (v < 0 || v > 100000000)) {
      throw bizError(40065, '视频加热价格应在 0–100 万元之间');
    }
  });
  /*
   * L8：爱心值有效期。上限 3650 天（10 年）——有效期是「负债治理」工具，
   * 填 100 年等于没开；同时防手抖多打几个 0 把负债一刀切。提醒窗口必须 ≤ 有效期，
   * 否则到期了才提醒（提醒永远发不出来）。
   */
  const loveExpireDays = intOf(src.loveExpireDays, null);
  if (loveExpireDays !== null && (loveExpireDays < 0 || loveExpireDays > 3650)) {
    throw bizError(40065, '爱心值有效期应在 0–3650 天之间（0 = 永久有效）');
  }
  const loveExpireRemindDays = intOf(src.loveExpireRemindDays, null);
  if (loveExpireRemindDays !== null && (loveExpireRemindDays < 0 || loveExpireRemindDays > 365)) {
    throw bizError(40065, '到期前提醒天数应在 0–365 天之间（0 = 不提醒）');
  }
  if (loveExpireDays !== null && loveExpireDays > 0 && loveExpireRemindDays !== null &&
      loveExpireRemindDays > loveExpireDays) {
    throw bizError(40065, '到期前提醒天数不能超过有效期本身（当前 ' + loveExpireRemindDays +
      ' 天 > 有效期 ' + loveExpireDays + ' 天）');
  }

  /*
   * 本人份额 ↔ 推荐奖励比：互补，合计必须 100%。
   *
   * 这两项是同一个佣金池的两半，不是两个独立开关：
   *   - 只填一个 → 另一个按 100% 补出来（运营想改「推荐奖励给多少」，没必要让他手算另一边）；
   *   - 两个都填但合计 ≠ 100% → 直接拒绝。
   * 放过去就会同时存在「70%+30% 能存」和「90%+5% 也能存」，后者的 5% 归谁没人能回答 ——
   * 分账口径最怕这种「差一点点」的配置，对账时查不出来，只能靠人肉翻流水。
   */
  let selfShareRateBp = intOf(src.selfShareRateBp, null);
  let referrerRateBp = intOf(src.referrerRateBp, null);
  [selfShareRateBp, referrerRateBp].forEach(function (v) {
    if (v !== null && (v < 0 || v > RATE_FULL)) throw bizError(40065, '比例字段应在 0–100% 之间');
  });
  if (selfShareRateBp === null && referrerRateBp !== null) selfShareRateBp = RATE_FULL - referrerRateBp;
  if (referrerRateBp === null && selfShareRateBp !== null) referrerRateBp = RATE_FULL - selfShareRateBp;
  if (selfShareRateBp !== null && selfShareRateBp + referrerRateBp !== RATE_FULL) {
    throw bizError(40068, '本人份额与推荐奖励比必须合计 100%，当前 ' +
      (selfShareRateBp / 100).toFixed(2) + '% + ' + (referrerRateBp / 100).toFixed(2) + '% = ' +
      ((selfShareRateBp + referrerRateBp) / 100).toFixed(2) + '%');
  }

  const owner = src.noReferrerOwner === undefined || src.noReferrerOwner === null ? '' : String(src.noReferrerOwner);
  if (NO_REFERRER_OWNERS.indexOf(owner) === -1) {
    // 问题7：`charity` 单独给一句人话，别让运营对着「取值非法」猜
    if (NO_REFERRER_OWNERS_LEGACY.indexOf(owner) > -1) {
      throw bizError(40065, '「归公益池」归属已停用，请选择归平台 / 归供货方，或留空挂起');
    }
    throw bizError(40065, '无推荐人佣金归属只能是 platform / supplier，或留空挂起');
  }

  const exchangeRaw = src.exchangeEnabled;
  const exchangeEnabled = exchangeRaw === undefined || exchangeRaw === null || exchangeRaw === ''
    ? null : (intOf(exchangeRaw, 0) ? 1 : 0);

  // 未填字段一律落 null：字段级回退（effective）只认非 null，默认值只在最终合并时兜底。
  // 曾经把 DEFAULTS 写进记录里，导致 L2 只改三科目时把 L1 的 T+N / 汇率覆盖回默认值。
  const config = {
    supplierRateBp: rates.supplierRateBp,
    platformRateBp: rates.platformRateBp,
    promoterRateBp: rates.promoterRateBp,
    commissionPoolRateBp: pool,
    selfShareRateBp: selfShareRateBp,
    referrerRateBp: referrerRateBp,
    techFeeMode: techMode,
    taxRateBp: taxRateBp,
    settleDays: settleDays,
    loveRate: loveRate,
    exchangeEnabled: exchangeEnabled,
    exchangeMinFen: exchangeMinFen,
    exchangeMaxFen: exchangeMaxFen,
    noReferrerOwner: owner,
    dailyStayLove: dailyStayLove,
    stayStreak7Love: stayStreak7Love,
    donateEnabled: donateEnabled,
    donateMinLove: donateMinLove,
    donatePlatformBp: donatePlatformBp,
    autoConfirmDays: autoConfirmDays,
    afterSaleDays: afterSaleDays,
    loveDeductMaxBp: loveDeductMaxBp,
    allowProcessedFood: allowProcessedFood,
    boostDayFen: boostDayFen,
    boostWeekFen: boostWeekFen,
    boostMonthFen: boostMonthFen,
    loveExpireDays: loveExpireDays,
    loveExpireRemindDays: loveExpireRemindDays,
  };
  return { level: level, scopeId: scopeId, config: config };
}

function recordsOf(d, level, scopeId) {
  return (d.settlementConfigs || []).filter(function (r) {
    return r.level === level && String(r.scopeId) === String(scopeId);
  });
}

/** 某层最新版本记录（无则 null） */
function latestOf(d, level, scopeId) {
  const list = recordsOf(d, level, scopeId);
  if (!list.length) return null;
  return list.reduce(function (a, b) { return b.version > a.version ? b : a; });
}

function nextVersion(d, level, scopeId) {
  const list = recordsOf(d, level, scopeId);
  if (!list.length) return 1;
  return list.reduce(function (m, r) { return r.version > m ? r.version : m; }, 0) + 1;
}

function nextId(d) {
  if (!d.seq.settlementConfig) {
    const max = (d.settlementConfigs || []).reduce(function (m, r) { return r.id > m ? r.id : m; }, 100);
    d.seq.settlementConfig = max;
  }
  d.seq.settlementConfig += 1;
  return d.seq.settlementConfig;
}

/** 追加一条版本记录（save 与 rollback 共用，避免记录结构两处维护） */
function makeRecord(d, admin, level, scopeId, config) {
  const rec = {
    id: nextId(d),
    level: level,
    scopeId: scopeId,
    config: config,
    version: nextVersion(d, level, scopeId),
    operatorId: admin ? admin.adminId : 0,
    operatorName: admin ? admin.name : '匿名',
    createTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
  };
  d.settlementConfigs.push(rec);
  return rec;
}

/** 保存前按“当前生效父配置 + 本次非空字段”检查跨字段约束。 */
function assertEffectiveTiming(d, validated) {
  const scope = {};
  if (validated.level === 2) {
    scope.categoryKey = validated.scopeId;
  } else if (validated.level === 3) {
    scope.skuId = validated.scopeId;
    const sku = (d.skus || []).filter(function (row) {
      return String(row.skuId) === String(validated.scopeId);
    })[0];
    const goods = sku ? (d.goods || []).filter(function (row) {
      return Number(row.goodsId) === Number(sku.goodsId);
    })[0] : null;
    if (goods) scope.categoryKey = String(goods.categoryKey || '');
  }
  const effectiveConfig = Object.assign({}, effective(d, scope).config);
  Object.keys(validated.config || {}).forEach(function (key) {
    if (validated.config[key] !== null && validated.config[key] !== undefined) {
      effectiveConfig[key] = validated.config[key];
    }
  });
  const settleDays = Number(effectiveConfig.settleDays);
  const afterSaleDays = Number(effectiveConfig.afterSaleDays);
  if (Number.isFinite(settleDays) && Number.isFinite(afterSaleDays) &&
      settleDays < afterSaleDays) {
    throw bizError(40065, '结算天数不能小于售后窗口天数：请先调整售后窗口或结算周期');
  }
}

/** 保存一层配置：追加新版本记录 + 审计（改前/改后并排） */
function save(d, admin, input) {
  const v = validate(input);
  assertEffectiveTiming(d, v);
  const prev = latestOf(d, v.level, v.scopeId);
  const rec = makeRecord(d, admin, v.level, v.scopeId, v.config);
  adminRules.writeOperationLog(
    d, admin, '分账配置', '保存配置',
    'L' + rec.level + ':' + rec.scopeId,
    LEVEL_NAME[rec.level] + '层（v' + rec.version + '）',
    prev ? prev.config : {},
    rec.config
  );
  return rec;
}

function viewOf(rec) {
  if (!rec) return null;
  return {
    id: rec.id, level: rec.level, scopeId: rec.scopeId, version: rec.version,
    config: rec.config, operatorId: rec.operatorId, operatorName: rec.operatorName,
    createTime: rec.createTime,
  };
}

/**
 * 「当前生效」口径的配置视图
 *
 * 与 `viewOf` 的差别：本人份额按推荐奖励比归一到互补。
 * 老记录可能存着「本人 100% + 推荐奖励 20%」（互补约束之前没有校验），
 * 生效时已被 effective() 拉回 80% —— 如果面板还显示 100%，
 * 运营就会拿一个不会生效的数去对账。历史留痕走 history()，那里保留原值。
 */
function normView(rec) {
  const v = viewOf(rec);
  if (!v) return v;
  const cfg = Object.assign({}, v.config);
  const ref = cfg.referrerRateBp;
  if (ref !== null && ref !== undefined) {
    cfg.selfShareRateBp = Math.max(0, RATE_FULL - Number(ref));
  }
  v.config = cfg;
  return v;
}

/** 三层清单：全局最新 + 各品类/单品最新 */
function listLayers(d) {
  const byScope = function (level) {
    const map = {};
    (d.settlementConfigs || []).filter(function (r) { return r.level === level; })
      .forEach(function (r) {
        const k = String(r.scopeId);
        if (!map[k] || r.version > map[k].version) map[k] = r;
      });
    return Object.keys(map).sort().map(function (k) { return normView(map[k]); });
  };
  return { global: normView(latestOf(d, 1, '0')), category: byScope(2), sku: byScope(3) };
}

/**
 * 单品比例覆盖入口（运营端「单品比例设置」页的数据源）
 *
 * 运营端不应该自己拼「三层就近生效」，界面上也不该让人选层级（选项本身就容易点错）。
 * 这里一次性给出：该商品每个 SKU「当前生效什么」+「它自己覆盖了什么」，
 * 未覆盖的字段一律 null（不预置默认值），前端只做只读回显 + 覆盖项输入。
 *
 * 售罄标记一并下发：售罄商品在 C 端已停止推广分发，配置页也要能看出来。
 */
function goodsDetail(d, goodsId) {
  const rules = require('./rules');
  const g = (d.goods || []).filter(function (x) {
    return String(x.goodsId) === String(goodsId);
  })[0];
  if (!g) throw bizError(40401, '商品不存在或已删除');

  const categoryKey = String(g.categoryKey || '');
  const skus = (d.skus || []).filter(function (s) { return String(s.goodsId) === String(g.goodsId); });

  return {
    goodsId: g.goodsId,
    name: g.name,
    categoryKey: categoryKey,
    soldOut: rules.isSoldOut(d, g.goodsId),
    // 商品级只读回显：上层（L1 全局 / L2 品类）现在生效的值
    global: normView(latestOf(d, 1, '0')),
    category: categoryKey ? normView(latestOf(d, 2, categoryKey)) : null,
    skus: skus.map(function (s) {
      const eff = effective(d, { categoryKey: categoryKey, skuId: s.skuId });
      const own = latestOf(d, 3, String(s.skuId));
      return {
        skuId: s.skuId,
        spec: s.specName,
        price: s.price,
        stock: Number(s.stock || 0),
        soldOut: Number(s.stock || 0) <= 0,
        // 当前生效（三层合并后的结果，前端只读）
        effective: {
          sourceLevel: eff.sourceLevel,
          chain: eff.chain,
          config: eff.config,
          configured: isConfigured(eff.config),
        },
        // 单品自身覆盖：没设置过就是 null（不预置默认值）
        override: normView(own),
      };
    }),
  };
}

/** 变更记录（含改前配置，只增不删） */
function history(d, level, scopeId) {  const list = recordsOf(d, level, scopeId).slice().sort(function (a, b) { return a.version - b.version; });
  return list.map(function (r, i) {
    return {
      id: r.id, version: r.version, scopeId: r.scopeId,
      operatorName: r.operatorName, createTime: r.createTime,
      config: r.config,
      beforeConfig: i > 0 ? list[i - 1].config : {},
    };
  }).reverse();
}

/** 回滚：把目标版本的值写成一条新记录（不删除任何历史） */
function rollback(d, admin, id) {
  const target = (d.settlementConfigs || []).filter(function (r) { return String(r.id) === String(id); })[0];
  if (!target) throw bizError(40066, '配置版本不存在');
  /*
   * QA 严重项：回滚此前直接 Object.assign 写新记录，不走 validate() ——
   * 历史里若存在「三科目合计≠100%」的脏版本，回滚会把整层配置污染。
   * 回滚前先校验目标版本自身合法。
   */
  validate(Object.assign({}, target.config, { level: target.level, scopeId: target.scopeId }));
  const prev = latestOf(d, target.level, target.scopeId);
  const rec = makeRecord(d, admin, target.level, target.scopeId, Object.assign({}, target.config));
  adminRules.writeOperationLog(
    d, admin, '分账配置', '回滚配置',
    'L' + rec.level + ':' + rec.scopeId,
    '回滚到 v' + target.version + ' → 新版本 v' + rec.version,
    prev ? prev.config : {},
    rec.config
  );
  return rec;
}

function hasValue(v) {
  return v !== undefined && v !== null && v !== '';
}

/**
 * 就近生效：L1 → L2 → L3 字段级合并
 * @returns {{sourceLevel:number, chain:Array, config:object}}
 */
function effective(d, opts) {
  const o = opts || {};
  const chain = [];
  const merged = Object.assign({}, DEFAULTS, {
    supplierRateBp: null, platformRateBp: null, promoterRateBp: null,
    commissionPoolRateBp: null, techFeeMode: '',
  });
  const layers = [
    { level: 1, scopeId: '0' },
    { level: 2, scopeId: o.categoryKey === undefined || o.categoryKey === null ? '' : String(o.categoryKey) },
    { level: 3, scopeId: o.skuId === undefined || o.skuId === null ? '' : String(o.skuId) },
  ];
  layers.forEach(function (l) {
    if (l.level !== 1 && !l.scopeId) return;
    const rec = latestOf(d, l.level, l.scopeId);
    if (!rec) return;
    const applied = [];
    CONFIG_FIELDS.forEach(function (f) {
      if (hasValue(rec.config[f])) {
        merged[f] = rec.config[f];
        applied.push(f);
      }
    });
    if (applied.length) {
      chain.push({ level: l.level, scopeId: rec.scopeId, recordId: rec.id, version: rec.version, fields: applied });
    }
  });
  const sourceLevel = chain.length ? chain[chain.length - 1].level : 0;

  /*
   * 互补归一（兜老数据）：互补约束是 2026-10-27 才定的。
   * 之前存过的记录可能是「本人 100% + 推荐奖励 20% = 120%」——三层各自回退拼起来也可能凑出
   * 一个不互补的组合（L2 只改过 referrer、L1 的 self 还是 100%）。
   * 合并完在这里按「推荐奖励比」重算本人份额，保证运行时交给 splitOf 的两个比例一定互补，
   * 否则正算会凭空多出 20% 的池 —— 那是真金白银的差错，不是显示问题。
   * 新数据在 validate 里已强制互补，这一步等于空转。
   */
  const refBp = merged.referrerRateBp;
  if (refBp !== null && refBp !== undefined) {
    // max(0, …) 是防御：脏数据里若出现 referrer > 100%，本人份额会变负数，
    // 那会让 splitOf 算出负佣金、账目倒挂 —— 宁可本人份额为 0，也不能给出负数
    merged.selfShareRateBp = Math.max(0, RATE_FULL - Number(refBp));
  }

  // 历史脏配置也不能让结算早于售后窗口结束。
  const afterSaleDays = Math.max(0, Number(merged.afterSaleDays || 0));
  if (Number(merged.settleDays || 0) < afterSaleDays) merged.settleDays = afterSaleDays;

  return { sourceLevel: sourceLevel, chain: chain, config: merged };
}

/**
 * 三方比例取整（金额分，整数）
 *
 * 不能各自 Math.round：33.33% / 33.33% / 33.34% × 99.99 元会得到
 * 3333 + 3333 + 3334 = 10000，比实付多 1 分，分账引擎会把这单永久挂起。
 *
 * 规则：三科目齐全且合计 100% 时，按「最大余额法」把取整残差分给
 * 小数部分最大的科目；并列时按 供货方 → 平台 → 推广员 的固定顺序。
 * 每方最多差 1 分，且三方合计恒等于实付。比例未填齐（历史/挂起配置）
 * 仍按各自 round，保持原来的 null 语义。
 *
 * @returns {{parts:Array<number|null>, roundingFen:number}}
 */
function splitThreeFen(amount, bps) {
  /*
   * JS Number 安全整数上限：amount × bp 不能超过 2^53，否则尾差会失真。
   * 正常订单远低于这个值；这里是防异常大额单的硬闸。
   */
  const maxSafeFen = Math.floor(Number.MAX_SAFE_INTEGER / RATE_FULL);
  if (Number(amount) > maxSafeFen) {
    throw bizError(40030, '订单金额超出安全分账计算范围');
  }
  const anyMissing = bps.some(function (bp) { return bp === null || bp === undefined; });
  if (anyMissing) {
    return {
      parts: bps.map(function (bp) {
        return bp === null || bp === undefined ? null : Math.round(amount * Number(bp) / RATE_FULL);
      }),
      roundingFen: 0,
      roundingOwner: -1,
      roundingDetail: [],
    };
  }
  const sumBp = bps.reduce(function (s, bp) { return s + Number(bp); }, 0);
  const naive = bps.map(function (bp) { return Math.round(amount * Number(bp) / RATE_FULL); });
  if (sumBp !== RATE_FULL) {
    // 历史脏配置合计不是 100%：不做残差分配，交给挂起校验暴露问题
    return { parts: naive, roundingFen: 0, roundingOwner: -1, roundingDetail: [] };
  }
  const raw = bps.map(function (bp) { return amount * Number(bp) / RATE_FULL; });
  const floors = raw.map(function (v) { return Math.floor(v); });
  let residual = amount - floors.reduce(function (s, v) { return s + v; }, 0);
  if (residual > 0) {
    const order = raw.map(function (v, i) { return { i: i, frac: v - floors[i] }; })
      .sort(function (a, b) { return (b.frac - a.frac) || (a.i - b.i); });
    for (let k = 0; k < residual; k++) floors[order[k % floors.length].i] += 1;
  }
  const delta = floors.map(function (v, i) { return Number(v) - Number(naive[i]); });
  const ownerIndex = delta.reduce(function (found, v, i) {
    return found === -1 && v !== 0 ? i : found;
  }, -1);
  return {
    parts: floors,
    // 与「各自四舍五入」相比的差额：负数表示这次从总额里减掉了尾差
    roundingFen: amount - naive.reduce(function (s, v) { return s + v; }, 0),
    // 谁承担/获得了尾差：0 供货方 / 1 平台 / 2 推广员；-1 = 无
    roundingOwner: ownerIndex,
    roundingDetail: delta,
  };
}

/** 按配置把金额拆到三科目（分，整数） */
function breakdown(amountFen, config) {
  const c = Object.assign({}, DEFAULTS, config || {});
  const amount = Math.max(0, intOf(amountFen, 0));
  const split = splitThreeFen(amount, [c.supplierRateBp, c.platformRateBp, c.promoterRateBp]);
  const supplierFen = split.parts[0];
  const platformFen = split.parts[1];
  const promoterFen = split.parts[2];
  const poolBp = c.commissionPoolRateBp;
  let poolFen = poolBp === null || poolBp === undefined ? null : Math.round(amount * poolBp / RATE_FULL);
  /*
   * 佣金池是推广员科目的子集：极端配置（池比 = 推广员比）下，
   * 尾差重分配可能让推广员科目少 1 分，池不能大于科目。
   * 正常配置（池 20% / 推广员 26%）不会触发。
   */
  if (poolFen !== null && promoterFen !== null && poolFen > promoterFen) {
    poolFen = promoterFen;
  }
  return {
    amountFen: amount,
    supplierFen: supplierFen,
    platformFen: platformFen,
    promoterFen: promoterFen,
    poolFen: poolFen,
    // 尾差调整额（分）：0 = 各自四舍五入刚好；±1/±2 = 已按最大余额法重分配
    roundingFen: split.roundingFen,
    // 谁承担/获得尾差：0 供货方 / 1 平台 / 2 推广员；-1 = 无
    roundingOwner: split.roundingOwner,
    roundingDetail: split.roundingDetail,
    settleDays: c.settleDays,
    loveRate: c.loveRate,
    exchangeEnabled: c.exchangeEnabled,
    techFeeMode: c.techFeeMode || '',
    selfShareRateBp: c.selfShareRateBp,
    referrerRateBp: c.referrerRateBp,
  };
}

/**
 * 试算：改前（当前生效）vs 改后（叠加草稿字段）
 * 草稿不落库、不做整层校验，只用于面板预览。
 */
function trial(d, input) {
  const src = input || {};
  const opts = { categoryKey: src.categoryKey, skuId: src.skuId };
  const before = effective(d, opts);
  const beforeOut = breakdown(src.amountFen, before.config);
  let afterOut = beforeOut;
  let afterConfig = before.config;
  if (src.draft && typeof src.draft === 'object') {
    afterConfig = Object.assign({}, before.config);
    CONFIG_FIELDS.forEach(function (f) {
      if (hasValue(src.draft[f])) afterConfig[f] = src.draft[f];
    });
    afterOut = breakdown(src.amountFen, afterConfig);
  }
  return {
    sourceLevel: before.sourceLevel,
    chain: before.chain,
    before: Object.assign({ sourceLevel: before.sourceLevel }, beforeOut),
    after: Object.assign({ sourceLevel: before.sourceLevel }, afterOut),
  };
}

/** 配置是否可用（三科目齐全才算已配置） */
function isConfigured(config) {
  return !!(config && hasValue(config.supplierRateBp) && hasValue(config.platformRateBp) && hasValue(config.promoterRateBp));
}

/**
 * 天数取值：0 是合法值（关闭售后 / 立即确认），不能被 `|| 默认值` 吞掉。
 * 只有 undefined / null / 空串 / NaN / 负数才回落到 fallback。
 *
 * 背景（2026-11-20 审计 003）：校验层一直允许 0，但所有消费点写的是
 * `Number(x) || 7`，于是「关闭售后」被悄悄变成「7 天售后」——后台显示 0、
 * 行为是 7，是典型的配置口径事故。
 */
function daysOf(value, fallback) {
  const n = Number(value);
  if (value === null || value === undefined || value === '' ||
      !Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

/**
 * 把运营配的「自动确认 / 售后窗口」同步进全局 config.BIZ.order。
 *
 * 为什么要同步，而不是让 rules.js / fulfill.js 直接读运营配置：
 * 这两个模块是纯函数（只拿到 order，没有 d），改签名会波及几十个调用点。
 * 在「进程启动」与「保存配置」两个时点把值写进 config.BIZ.order，
 * 前端入口（refund 按钮、售后剩余天数）就和服务端判定同源了。
 *
 * 注意：这是进程内快照，多实例部署时保存只影响处理该请求的进程，
 * 其余实例需重启或等下次 sweep。上多实例前应改为按请求上下文下发。
 */
function syncBizDays(d) {
  const cfg = effective(d || {}, {}).config;
  const biz = require('./config').BIZ;
  biz.order.autoConfirmDays = daysOf(cfg.autoConfirmDays, 15);
  biz.order.afterSaleDays = daysOf(cfg.afterSaleDays, 7);
  return {
    autoConfirmDays: biz.order.autoConfirmDays,
    afterSaleDays: biz.order.afterSaleDays,
  };
}

module.exports = {
  LEVEL_NAME, CONFIG_FIELDS, DEFAULTS, POOL_MAX, TECH_FEE_MODES,
  validate, save, rollback, history, listLayers, effective, breakdown, trial,
  isConfigured, viewOf, goodsDetail,
  daysOf, syncBizDays,
};

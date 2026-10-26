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
const TECH_FEE_MODES = ['inside', 'separate'];  // 含在平台服务费内 / 单独收取
const NO_REFERRER_OWNERS = ['', 'platform', 'supplier', 'charity'];

/** 参与「字段级回退」的配置字段（undefined/'' 视为未填） */
const CONFIG_FIELDS = [
  'supplierRateBp', 'platformRateBp', 'promoterRateBp',
  'commissionPoolRateBp', 'selfShareRateBp', 'referrerRateBp',
  'techFeeMode', 'taxRateBp', 'settleDays',
  'loveRate', 'exchangeEnabled', 'buyLoveRateBp', 'noReferrerOwner',
];

const DEFAULTS = {
  selfShareRateBp: 10000,
  referrerRateBp: 2000,
  taxRateBp: 0,
  settleDays: 7,
  loveRate: 10,
  /**
   * 兑换开关默认关闭：兑换接口属批次 3，本期不存在。
   * 默认成 1 会让运营端配置页显示「兑换已开启」、让 C 端拿到 exchangeEnabled=true，
   * 而用户点下去什么也打不开 —— 开关只能表示「这个能力真的可用」，不能表示「规划里有」。
   * 批次 3 接口落地后再把默认值改回 1。
   */
  exchangeEnabled: 0,
  buyLoveRateBp: 0,
  noReferrerOwner: '',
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
  const buyLoveRateBp = intOf(src.buyLoveRateBp, null);
  if (buyLoveRateBp !== null && (buyLoveRateBp < 0 || buyLoveRateBp > RATE_FULL)) {
    throw bizError(40065, '买货赠送系数应在 0–100% 之间');
  }
  const taxRateBp = intOf(src.taxRateBp, null);
  const selfShareRateBp = intOf(src.selfShareRateBp, null);
  const referrerRateBp = intOf(src.referrerRateBp, null);
  [selfShareRateBp, referrerRateBp, taxRateBp].forEach(function (v) {
    if (v !== null && (v < 0 || v > RATE_FULL)) throw bizError(40065, '比例字段应在 0–100% 之间');
  });

  const owner = src.noReferrerOwner === undefined || src.noReferrerOwner === null ? '' : String(src.noReferrerOwner);
  if (NO_REFERRER_OWNERS.indexOf(owner) === -1) {
    throw bizError(40065, '无推荐人佣金归属只能是 platform / supplier / charity，或留空挂起');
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
    buyLoveRateBp: buyLoveRateBp,
    noReferrerOwner: owner,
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

/** 保存一层配置：追加新版本记录 + 审计（改前/改后并排） */
function save(d, admin, input) {
  const v = validate(input);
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

/** 三层清单：全局最新 + 各品类/单品最新 */
function listLayers(d) {
  const byScope = function (level) {
    const map = {};
    (d.settlementConfigs || []).filter(function (r) { return r.level === level; })
      .forEach(function (r) {
        const k = String(r.scopeId);
        if (!map[k] || r.version > map[k].version) map[k] = r;
      });
    return Object.keys(map).sort().map(function (k) { return viewOf(map[k]); });
  };
  return { global: viewOf(latestOf(d, 1, '0')), category: byScope(2), sku: byScope(3) };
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
    global: viewOf(latestOf(d, 1, '0')),
    category: categoryKey ? viewOf(latestOf(d, 2, categoryKey)) : null,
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
        override: viewOf(own),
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
  return { sourceLevel: sourceLevel, chain: chain, config: merged };
}

/** 按配置把金额拆到三科目（分，整数） */
function breakdown(amountFen, config) {
  const c = Object.assign({}, DEFAULTS, config || {});
  const amount = Math.max(0, intOf(amountFen, 0));
  const part = function (bp) {
    return bp === null || bp === undefined ? null : Math.round(amount * bp / RATE_FULL);
  };
  const poolBp = c.commissionPoolRateBp;
  return {
    amountFen: amount,
    supplierFen: part(c.supplierRateBp),
    platformFen: part(c.platformRateBp),
    promoterFen: part(c.promoterRateBp),
    poolFen: poolBp === null || poolBp === undefined ? null : Math.round(amount * poolBp / RATE_FULL),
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

module.exports = {
  LEVEL_NAME, CONFIG_FIELDS, DEFAULTS, POOL_MAX, TECH_FEE_MODES,
  validate, save, rollback, history, listLayers, effective, breakdown, trial,
  isConfigured, viewOf, goodsDetail,
};

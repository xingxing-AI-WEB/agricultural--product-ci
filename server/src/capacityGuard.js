/**
 * 数据量守卫（P0-3）
 *
 * 背景：mysqlStore.readScope() 每次请求都会对 SPECS 里的每张表执行
 * `SELECT * FROM <table>` 全表载入内存（订单、明细、商品、SKU、台账…）。
 * 30 商品 / 几百订单时毫无感觉，数据量一上来接口延迟与 RSS 会线性上涨，
 * 且**没有任何提示** —— 运维只看到"接口变慢了"，不知道根因是架构天花板。
 *
 * 本模块做两件事（不改造架构，改造方案见 docs/数据量压测与架构守卫报告.md）：
 *   ① 启动时统计核心表行数，超阈值大声告警（不拦截，避免本地联调被挡）
 *   ② /api/health 暴露 capacity 字段，让监控能提前发现容量逼近红线
 *
 * 只统计「会随业务持续增长」的核心表，配置/字典类小表不纳入。
 * 统计走驱动级 SQL（仅 MySQL 有效）；JSON 驱动直接返回 supported:false。
 */
const CORE_TABLES = [
  { key: 'goods', table: 'goods', label: '商品', warn: 1000, critical: 3000 },
  { key: 'skus', table: 'skus', label: 'SKU', warn: 3000, critical: 10000 },
  { key: 'orders', table: 'orders', label: '订单', warn: 10000, critical: 50000 },
  { key: 'orderItems', table: 'order_items', label: '订单明细', warn: 20000, critical: 100000 },
  { key: 'users', table: 'mp_users', label: '小程序用户', warn: 20000, critical: 100000 },
  { key: 'platformLedger', table: 'platform_ledger', label: '资金台账', warn: 50000, critical: 200000 },
  { key: 'orderStatusLog', table: 'order_status_log', label: '状态流水', warn: 100000, critical: 500000 },
];

/** 阈值导出给压测脚本/文档引用，避免两处各写一份魔法数字 */
const THRESHOLDS = {};
CORE_TABLES.forEach(function (t) { THRESHOLDS[t.key] = { warn: t.warn, critical: t.critical }; });

function unsupported(driver) {
  return { supported: false, driver: driver, level: 'ok', tables: {}, snapshotRows: 0, warnings: [] };
}

/** 实际查库统计（每次调用 7 次 COUNT，健康检查请用 cached） */
async function inspect(store) {
  if (!store || store.driverName !== 'mysql' || typeof store.query !== 'function') {
    return unsupported(store ? store.driverName : 'unknown');
  }
  const tables = {};
  for (let i = 0; i < CORE_TABLES.length; i++) {
    const t = CORE_TABLES[i];
    try {
      const rows = await store.query('SELECT COUNT(*) AS n FROM `' + t.table + '`');
      tables[t.key] = Number((rows && rows[0] && rows[0].n) || 0);
    } catch (e) {
      // 老库可能还没建这张表（自动迁移前）：记为 null，不误报
      tables[t.key] = null;
    }
  }

  const warnings = [];
  let level = 'ok';
  CORE_TABLES.forEach(function (t) {
    const n = tables[t.key];
    if (n === null || n === undefined) return;
    if (n >= t.critical) {
      level = 'critical';
      warnings.push(t.label + ' ' + n + ' 行已达严重红线（' + t.critical +
        '）→ 请求级快照随时可能 OOM / 慢查询，必须改造为按需查询');
    } else if (n >= t.warn) {
      if (level === 'ok') level = 'warn';
      warnings.push(t.label + ' ' + n + ' 行已越过预警线（' + t.warn +
        '）→ 接口延迟将随数据量线性上涨，请排期改造');
    }
  });

  const snapshotRows = CORE_TABLES.reduce(function (s, t) {
    return s + (Number(tables[t.key]) || 0);
  }, 0);

  return {
    supported: true, driver: 'mysql', tables: tables,
    snapshotRows: snapshotRows, level: level, warnings: warnings,
    thresholds: THRESHOLDS,
    note: 'snapshotRows 是每次 HTTP 请求至少全表载入的行数下限（核心表之和），不含其余字典表',
  };
}

/* 健康检查会被 keepalive / 负载均衡高频调用，缓存 60s 避免自己变成压测 */
let cache = null;
let cacheAt = 0;
function cached(store, ttlMs) {
  const ttl = Number(ttlMs) || 60000;
  if (cache && Date.now() - cacheAt < ttl) return Promise.resolve(cache);
  return inspect(store).then(function (r) {
    cache = r;
    cacheAt = Date.now();
    return r;
  });
}

function formatWarnings(report) {
  if (!report || !report.supported || !report.warnings.length) return [];
  return report.warnings.map(function (w) { return '   · ' + w; });
}

module.exports = {
  CORE_TABLES: CORE_TABLES,
  THRESHOLDS: THRESHOLDS,
  inspect: inspect,
  cached: cached,
  formatWarnings: formatWarnings,
};

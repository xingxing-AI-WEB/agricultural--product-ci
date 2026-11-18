/**
 * 生产上线前业务数据净化（JSON / MySQL 双驱动）
 *
 * 为什么需要这个脚本，而不能直接删 db.json：
 *   jsonStore 的 loadFile() 在文件缺失时调用 buildSeed() 落盘 ——
 *   删掉 server/data/db.json 之后重启服务，**演示商品、演示订单、演示结算会全部回来**。
 *   本脚本只清业务集合，保留基础配置，写回后再启动就是干净的。
 *
 * 用法：
 *   node tools/purge_business_data.js            # 预演（默认，不写任何东西）
 *   node tools/purge_business_data.js --apply    # 真的清
 *   node tools/purge_business_data.js --apply --keep-audit   # 保留操作/材料访问日志
 *
 * ⚠️ JSON 驱动执行前必须先停服务：
 *   jsonStore 有进程内快照，服务在跑时清完会被下一次 commit 覆盖回去。
 *
 * 保留什么（删了系统会坏）：
 *   角色 / 权限 / 管理员账号 / 账号角色 / 分账参数 / 商品类目树 / 违禁词库
 *
 * 清什么：
 *   商品、SKU、订单、支付流水、退款、结算、资金台账、农户、收益、爱心值、
 *   公益、短视频、消息、曝光、埋点、审计日志、号段
 */

const fs = require('fs');
const path = require('path');

const APPLY = process.argv.indexOf('--apply') > -1;
const KEEP_AUDIT = process.argv.indexOf('--keep-audit') > -1;

const config = require('../src/config');
const DRIVER = config.driver;
const DATA_DIR = config.json.dataDir;
const DB_FILE = path.join(DATA_DIR, 'db.json');

/* ---------------------------------------------------------------------------
 * 保留清单：结构与数据都留
 * ------------------------------------------------------------------------- */
const KEEP_JSON = [
  'meta',
  'categories',       // 三级类目树，重建成本极高
  'bannedWords',      // 违禁词库
  'hotKeywords',      // 搜索热词（运营配置）
  'roles',            // 角色
  'adminUsers',       // 管理员账号（密码另由 reset_admin_password 重置）
  'settlementConfigs', // 分账参数（任务书明确要求保留）
  'freightTemplates', // 运费模板（运营配置）
  'banners',          // 轮播（运营内容）
  'contents',         // 内容位（运营内容）
];

/** 保留审计日志时的额外白名单 */
const KEEP_AUDIT_JSON = ['auditLogs', 'materialLogs', 'auditLogRedactions'];

/* ---------------------------------------------------------------------------
 * 清零清单：保留键（避免代码读到 undefined），数据置空
 *
 * 键必须保留 —— 很多模块直接 d.xxx.forEach / d.xxx.length，
 * 删掉键会从「空列表」变成「崩溃」。
 * ------------------------------------------------------------------------- */
const PURGE_JSON = [
  // 商品
  'goods', 'skus', 'goodsMedia', 'goodsQualificationBindings', 'reviews',
  // 交易
  'orders', 'orderStatusLogs', 'stockRollbackLogs', 'carts', 'addresses',
  // 支付
  'paymentTransactions', 'paymentNotifyEvents', 'refundTransactions', 'idempotents',
  // 农户
  'farmers', 'farmerQualifications', 'farmerStores', 'farmerIncome',
  'farmerMaterials', 'charityZone',
  // 店铺 / 分销
  'shops', 'pickupPoints', 'distributors', 'commissionRecords',
  // 结算 / 资金
  'settlements', 'debts', 'merchantSettlements', 'platformLedger', 'settlementSnapshots',
  // 用户 / 爱心 / 公益
  'users', 'follows', 'loveAccounts', 'loveTransactions', 'loveExchanges',
  'donations', 'durationOrders', 'certificates', 'careLogs', 'charityProjects', 'medals',
  // 内容 / 投放
  'storyVideos', 'storyVideoGoods', 'exposures', 'leads', 'shootTasks',
  // 消息
  'messages', 'adminMessages',
  // 埋点
  'trackEvents',
  // 审计（可用 --keep-audit 保留）
  'auditLogs', 'materialLogs', 'auditLogRedactions',
  // 代理商（P1-14 已下线）
  'agents',
];

/** 单对象类集合：重置为空档案，不是清空整个键 */
const RESET_JSON = ['farmerSelf', 'seq'];

/* ---------------------------------------------------------------------------
 * MySQL 表清单（与上面语义一一对应）
 * ------------------------------------------------------------------------- */
const PURGE_TABLES = [
  'order_items', 'order_status_log', 'stock_rollback_log', 'orders',
  'payment_transactions', 'payment_notify_events', 'refund_transactions', 'idempotents',
  'carts', 'addresses',
  'skus', 'goods_media', 'goods_qualification_bindings', 'reviews', 'goods',
  'story_video_goods', 'story_videos',
  'exposures', 'leads', 'shoot_tasks',
  'farmer_cert_records', 'farmer_qualifications', 'farmer_income', 'farmer_profiles',
  'farmer_stores', 'farmers',
  'pickup_points', 'shops', 'distributors', 'commission_records',
  'settlement_snapshots', 'settlements', 'merchant_settlements', 'platform_ledger', 'debts',
  'follows', 'mp_users',
  'love_transactions', 'love_exchanges', 'love_accounts',
  'donations', 'duration_orders', 'certificates', 'care_log', 'charity_projects', 'medals',
  'messages', 'admin_messages',
  'track_events',
  'operation_log_redactions', 'operation_logs', 'material_logs',
];

const KEEP_AUDIT_TABLES = ['operation_logs', 'material_logs', 'operation_log_redactions'];

/* ------------------------------------------------------------------------- */

function len(v) {
  if (Array.isArray(v)) return v.length;
  if (v && typeof v === 'object') return Object.keys(v).length;
  return v === undefined ? -1 : 0;
}

function pad(s, n) {
  s = String(s);
  while (s.length < n) s += ' ';
  return s;
}

/* ---------------------------- JSON 驱动 ---------------------------- */

function purgeJson() {
  if (!fs.existsSync(DB_FILE)) {
    console.log('[purge] JSON 库不存在，无需清理：' + DB_FILE);
    return;
  }
  const raw = fs.readFileSync(DB_FILE, 'utf8');
  const d = JSON.parse(raw);
  const keys = Object.keys(d);

  const purgeList = KEEP_AUDIT
    ? PURGE_JSON.filter(function (k) { return KEEP_AUDIT_JSON.indexOf(k) < 0; })
    : PURGE_JSON.slice();

  console.log('[purge] JSON 库：' + DB_FILE);
  console.log('[purge] 模式：' + (APPLY ? 'APPLY（真实写入）' : 'DRY-RUN（预演，不写）'));
  console.log('');
  console.log(pad('集合', 30) + pad('清理前', 10) + '清理后');
  console.log('-'.repeat(52));

  let touched = 0;
  purgeList.forEach(function (k) {
    if (keys.indexOf(k) < 0) {
      console.log(pad(k, 30) + pad('(不存在)', 10) + '-');
      return;
    }
    const before = len(d[k]);
    // 保留键、只清数据：数组置空，对象置空，标量不动
    if (Array.isArray(d[k])) d[k] = [];
    else if (d[k] && typeof d[k] === 'object') d[k] = {};
    else return;
    touched += 1;
    console.log(pad(k, 30) + pad(before, 10) + 0);
  });

  console.log('-'.repeat(52));
  console.log(pad('保留（不动）', 30) + KEEP_JSON.join(', '));

  // 农户自述档案：重置为空档案
  const farmerProfile = require('../src/farmerProfile');
  if (d.farmerSelf) {
    const before = d.farmerSelf.name || '(空)';
    d.farmerSelf = farmerProfile.empty ? farmerProfile.empty() : {
      farmerId: 0, userId: 0, name: '', contactName: '', phone: '',
      region: [], regionText: '', disabilityType: '', disabilityLevel: 0,
      manageType: '', certStatus: -1, submitTime: 0, certTime: 0,
      rejectReason: '', materialDeleted: false, materials: [],
    };
    console.log(pad('farmerSelf 重置', 30) + pad(before, 10) + '(空档案)');
  }

  // 号段：清空对象即可，应用侧全部有 `|| 100` 兜底（见 adminRules / certificate 等）
  if (d.seq) {
    const before = len(d.seq);
    d.seq = {};
    console.log(pad('seq 号段重置', 30) + pad(before + ' 项', 10) + '0（应用自动从 100 起号）');
  }

  /**
   * 孤儿归属清理。
   *
   * shops / farmers 被清空后，商家账号的 shopId / farmerId 仍指向已删除记录。
   * merchantScope 会把仍带 farmerId 的账号判成农户商家，却找不到 farmer 档案；
   * SQL 清理路径也必须在删表后执行同样的 UPDATE，避免清理后才出现的幽灵归属。
   */
  let shopOrphanFixed = 0;
  let farmerOrphanFixed = 0;
  (d.adminUsers || []).forEach(function (a) {
    if (Number(a.shopId) > 0) {
      const alive = (d.shops || []).some(function (s) {
        return String(s.shopId) === String(a.shopId);
      });
      if (!alive) {
        a.shopId = 0;
        shopOrphanFixed += 1;
      }
    }
    if (Number(a.farmerId) > 0) {
      const alive = (d.farmers || []).some(function (f) {
        return String(f.farmerId) === String(a.farmerId);
      });
      if (!alive) {
        a.farmerId = 0;
        farmerOrphanFixed += 1;
      }
    }
  });
  if (shopOrphanFixed + farmerOrphanFixed > 0) {
    console.log(
      pad('账号归属清零', 30) +
      pad('shop ' + shopOrphanFixed + ' / farmer ' + farmerOrphanFixed, 10) +
      '0（待重新绑定主体）'
    );
  }

  if (!APPLY) {
    console.log('');
    console.log('[purge] DRY-RUN 结束，未写入。确认无误后加 --apply 执行。');
    return;
  }

  // 写入前留一份原始副本（不在 data/ 下，避免被当成库读）
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(DATA_DIR, '..', 'backups', 'purge');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupFile = path.join(backupDir, 'db.before-purge.' + stamp + '.json');
  fs.writeFileSync(backupFile, raw);
  console.log('');
  console.log('[purge] 原始库已另存：' + backupFile);

  fs.writeFileSync(DB_FILE, JSON.stringify(d, null, 2));
  console.log('[purge] 已写入 ' + touched + ' 个集合的重置结果。');
}

/* ---------------------------- MySQL 驱动 ---------------------------- */

async function purgeMysql() {
  const store = require('../src/store');
  await store.init();

  const purgeList = KEEP_AUDIT
    ? PURGE_TABLES.filter(function (t) { return KEEP_AUDIT_TABLES.indexOf(t) < 0; })
    : PURGE_TABLES.slice();

  console.log('[purge] MySQL：' + store.describe().target);
  console.log('[purge] 模式：' + (APPLY ? 'APPLY（真实删除）' : 'DRY-RUN（只统计，不删）'));
  console.log('');
  console.log(pad('表', 34) + '现有行数');
  console.log('-'.repeat(50));

  let total = 0;
  for (let i = 0; i < purgeList.length; i++) {
    const t = purgeList[i];
    let n = 0;
    try {
      const rows = await store.query('SELECT COUNT(*) AS n FROM `' + t + '`');
      n = Number((rows[0] || {}).n || 0);
    } catch (e) {
      console.log(pad(t, 34) + '读取失败：' + e.message);
      continue;
    }
    total += n;
    console.log(pad(t, 34) + n);
  }

  // 号段
  let seqN = 0;
  try {
    const rows = await store.query('SELECT COUNT(*) AS n FROM `sequences`');
    seqN = Number((rows[0] || {}).n || 0);
  } catch (e) { /* 表不存在则忽略 */ }
  console.log('-'.repeat(50));
  console.log(pad('合计待清行数', 34) + total);
  console.log(pad('sequences 号段', 34) + seqN + '（清空后应用从 100 起号）');

  if (!APPLY) {
    console.log('');
    console.log('[purge] DRY-RUN 结束，未删除。确认无误后加 --apply 执行。');
    await store.close();
    return;
  }

  // 逐表删除并报告实际影响行数
  console.log('');
  console.log('开始删除...');
  let deleted = 0;
  for (let i = 0; i < purgeList.length; i++) {
    const t = purgeList[i];
    try {
      const r = await store.query('DELETE FROM `' + t + '`');
      const n = Number((r && r.affectedRows) || 0);
      deleted += n;
      if (n > 0) console.log('  ' + pad(t, 34) + '-' + n);
    } catch (e) {
      console.error('  ' + pad(t, 34) + '失败：' + e.message);
      throw e;
    }
  }

  try {
    await store.query('DELETE FROM `sequences`');
    console.log('  ' + pad('sequences', 34) + '-重置');
  } catch (e) {
    console.warn('  sequences 重置失败（可忽略）：' + e.message);
  }

  /**
   * 孤儿归属清理：shops / farmers 已被清空，
   * 管理员账号上的 shop_id / farmer_id 就成了指向不存在记录的悬空外键。
   * 置 0 后账号变回「平台账号」，运营重新建店铺时再显式绑定，
   * 避免「能登录但商户域 40304 / 农户域取不到数据」这种清理后才暴露的故障。
   */
  try {
    const r1 = await store.query('UPDATE `admin_users` SET `shop_id` = 0 WHERE `shop_id` > 0');
    const r2 = await store.query('UPDATE `admin_users` SET `farmer_id` = 0 WHERE `farmer_id` > 0');
    const n1 = Number((r1 && r1.affectedRows) || 0);
    const n2 = Number((r2 && r2.affectedRows) || 0);
    if (n1 + n2 > 0) {
      console.log('  ' + pad('admin_users 归属清零', 34) + '-shop_id ' + n1 + ' / farmer_id ' + n2);
    }
  } catch (e) {
    console.warn('  admin_users 归属清零失败：' + e.message);
  }

  console.log('[purge] 已删除 ' + deleted + ' 行。');
  await store.close();
}

/* ---------------------------- 主流程 ---------------------------- */

(async function main() {
  if (DRIVER === 'mysql') {
    await purgeMysql();
  } else {
    purgeJson();
  }
  process.exit(0);
})().catch(function (e) {
  console.error('[purge] 失败：' + e.message);
  process.exit(1);
});

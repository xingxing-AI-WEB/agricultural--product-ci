// 单文件 JSON 驱动（离线演示 / 自动化测试 / 零依赖启动）
//
// 与 MySQL 驱动保持**完全相同的作用域语义**：
//   readScope() 深拷贝出一份请求级快照（互不干扰），commit() 时整体落盘。
// 差别只在：JSON 驱动按「整份文件」写，MySQL 驱动按「脏实体」写。

const fs = require('fs');
const path = require('path');
const config = require('../config');
const scope = require('../scope');
const { buildSeed } = require('../seed');
const { relinkSkus } = require('../hydrate');
const { trackSnapshot, wrapSnapshot } = require('../track');
const farmerStore = require('../farmerStore');
const farmerQualifications = require('../farmerQualifications');

const DATA_DIR = config.json.dataDir;
const DB_FILE = path.join(DATA_DIR, 'db.json');

let db = null;
let writeQueue = Promise.resolve();

function migrate(d) {
  const seed = buildSeed();
  if (!d.farmerSelf) d.farmerSelf = seed.farmerSelf;
  if (!d.farmerIncome) d.farmerIncome = seed.farmerIncome;
  if (!d.materialLogs) d.materialLogs = [];
  if (!d.farmerMaterials) d.farmerMaterials = seed.farmerMaterials;
  if (!d.carts) d.carts = [];
  if (!d.auditLogs) d.auditLogs = [];
  if (!d.auditLogRedactions) d.auditLogRedactions = [];
  if (!d.idempotents) d.idempotents = {};
  if (!d.trackEvents) d.trackEvents = [];
  // 勋章点亮记录（批次 G）：老库补空集合，medal.js 自带兜底，这里保证集合存在
  if (!d.medals) d.medals = [];
  if (!d.roles) d.roles = seed.roles;
  // 角色权限码与 seed 对齐：新批次给角色加权限码后，老库自动跟上（只增不删）。
  // 否则旧 db.json 的角色表会缺 farmer:story:edit 之类的新码，运营端被 403 拦住。
  (d.roles || []).forEach(function (r) {
    const sr = (seed.roles || []).filter(function (x) { return x.roleCode === r.roleCode; })[0];
    if (!sr) return;
    const have = r.permissions || [];
    (sr.permissions || []).forEach(function (p) {
      if (p !== '*' && have.indexOf(p) < 0) have.push(p);
    });
    r.permissions = have;
    // 2026-11-16 文案统一：门店 → 店铺（只改展示备注）
    if (r.roleCode === 'AU' && /^门店/.test(String(r.remark || ''))) {
      r.remark = sr.remark || '店铺商家 / 助残农户：只看自己这家店，负责上货、发货、售后、看经营与结算';
    }
  });
  if (!d.contents) d.contents = seed.contents;
  // 商品评价（2026-11-16）：老库补空集合，商品详情/列表的评价口径不能因缺集合变成 undefined
  if (!d.reviews) d.reviews = seed.reviews || [];
  // 违禁词库（2026-11-16）：老库补默认词库
  if (!d.bannedWords) d.bannedWords = seed.bannedWords || [];
  // 平台设置（设计稿 A45）：单行集合，id 恒为 1；老库补空数组即「未配置」，读取时回落默认值
  if (!d.platformSettings) d.platformSettings = [];
  if (!d.settlements) d.settlements = seed.settlements;
  if (!d.debts) d.debts = seed.debts;
  if (!d.adminMessages) d.adminMessages = seed.adminMessages;
  if (!d.adminUsers) d.adminUsers = seed.adminUsers;
  // ---- v0.4 社区电商转型 ----
  if (!d.shops) d.shops = seed.shops || [];
  if (!d.agents) d.agents = seed.agents || [];
  if (!d.distributors) d.distributors = [];
  if (!d.commissionRecords) d.commissionRecords = [];
  if (!d.merchantSettlements) d.merchantSettlements = [];
  if (!d.platformLedger) d.platformLedger = [];
  // pickupRecords 已随自提下线删除（批次 4，2026-10-27）
  if (!d.settlementConfigs) d.settlementConfigs = [];
  if (!d.settlementSnapshots) d.settlementSnapshots = [];
  if (!d.loveAccounts) d.loveAccounts = [];
  if (!d.careLogs) d.careLogs = [];
  if (!d.follows) d.follows = [];
  if (!d.loveTransactions) d.loveTransactions = [];
  if (!d.loveExchanges) d.loveExchanges = [];
  if (!d.storyVideos) d.storyVideos = [];
  if (!d.storyVideoGoods) d.storyVideoGoods = [];
  if (!d.farmerQualifications) d.farmerQualifications = [];
  if (!d.goodsQualificationBindings) d.goodsQualificationBindings = [];
  // 商家代管人（plans/009）：老库补空集合，merchantContext / identityOf 才能安全遍历
  if (!d.merchantMembers) d.merchantMembers = [];
  // 协议同意记录（2026-12-10）：老库补空集合，statusOf/record 才能安全遍历
  if (!d.agreementConsents) d.agreementConsents = [];
  // 爱心捐赠协议签署留档（L4，2026-12-15）：与平台条款同意分开记
  if (!d.donationAgreementConsents) d.donationAgreementConsents = [];
  if (!d.merchantInvites) d.merchantInvites = [];
  // 商品多媒体（《商品详情处理方案》第二阶段）：图片/视频统一轮播
  if (!d.goodsMedia) d.goodsMedia = [];
  if (!d.farmerStores) d.farmerStores = [];
  if (!d.pickupPoints) d.pickupPoints = [];
  // ---- 内容与荣誉（E 批次，2026-10-28）----
  if (!d.exposures) d.exposures = seed.exposures || [];
  if (!d.leads) d.leads = [];
  // ---- 内容与荣誉（F 批次，2026-10-28）：拍摄任务流 ----
  if (!d.shootTasks) d.shootTasks = [];
  if (!d.donations) d.donations = [];
  if (!d.durationOrders) d.durationOrders = [];
  if (!d.certificates) d.certificates = [];
  // user 单实体 → users 集合（多用户改造 A3，2026-10-28）：旧库把 d.user 挪进 d.users
  if (!d.users) {
    d.users = d.user ? [d.user] : JSON.parse(JSON.stringify(seed.users));
  }
  delete d.user;
  d.users.forEach(function (u) {
    if (u.inviteCode === undefined) u.inviteCode = '';
    if (u.inviterUserId === undefined) u.inviterUserId = 0;
    if (u.inviterBindTime === undefined) u.inviterBindTime = 0;
  });
  // goods 新字段
  (d.goods || []).forEach(function (g) {
    if (g.shopId === undefined) g.shopId = 0;
    if (g.lng === undefined) g.lng = 0;
    if (g.lat === undefined) g.lat = 0;
    if (g.geoHash === undefined) g.geoHash = '';
    if (g.offlineReason === undefined) g.offlineReason = '';
    if (g.offlineSuggestion === undefined) g.offlineSuggestion = '';
    if (g.offlineByAdminId === undefined) g.offlineByAdminId = 0;
    if (g.offlineByName === undefined) g.offlineByName = '';
    if (g.offlineTime === undefined) g.offlineTime = '';
    if (g.reviewStatus === undefined) g.reviewStatus = '';
    if (g.reviewSubmitTime === undefined) g.reviewSubmitTime = '';
    // 批次 4：履约只剩快递，旧数据里的 pickup 值清掉（pickup 单不再被业务认）
    if (!g.fulfillTypes || !g.fulfillTypes.length) g.fulfillTypes = ['delivery'];
    else g.fulfillTypes = g.fulfillTypes.filter(function (t) { return t === 'delivery'; });
  });
  // orders 新字段
  (d.orders || []).forEach(function (o) {
    if (o.shopId === undefined) o.shopId = 0;
    if (o.fulfillType === undefined) o.fulfillType = 0;
    if (o.deliveryFee === undefined) o.deliveryFee = 0;
    if (o.inviterUserId === undefined) o.inviterUserId = 0;
    // 自提（ft=1）是已下线履约的残留：不改值、不下发，交给 legacyCleanup 识别清理
    //（启动自检只报警，node tools/purge_legacy_path.js --apply 才删）
    if (o.pickupCode !== undefined) delete o.pickupCode;
    if (o.pickupTime !== undefined) delete o.pickupTime;
    if (o.distanceM !== undefined) delete o.distanceM;
  });
  // addresses 新字段
  (d.addresses || []).forEach(function (a) {
    if (a.addrType === undefined) a.addrType = 1;
  });
  // shops 履约字段（老库补齐；自提/距离字段已随批次 4 删除）
  // 注意：这里必须用已导入的 ../config —— 写成 ../../config 会 MODULE_NOT_FOUND，
  // 而 loadFile() 的 catch 会把异常当成「文件不可用」，于是每次启动都静默
  // 用 buildSeed() 覆盖落盘（表现为「JSON 驱动重启后数据被重置」）。
  const BIZ_F = config.BIZ.fulfill;
  (d.shops || []).forEach(function (s) {
    if (s.deliveryEnabled === undefined) s.deliveryEnabled = 1;
    if (s.deliveryFeeFen === undefined) s.deliveryFeeFen = BIZ_F.deliveryFeeFen;
    if (s.freeDeliveryFen === undefined) s.freeDeliveryFen = BIZ_F.freeDeliveryFen;
    if (s.minOrderFen === undefined) s.minOrderFen = BIZ_F.minOrderFen;
    if (s.agentId === undefined) s.agentId = 0;
    // 商家后台归属账号（与 MySQL 的 owner_admin_id 同步；0 = 还没开通商家账号）
    if (s.ownerAdminId === undefined) s.ownerAdminId = 0;
    /*
     * 主体证照（2026-11-20）：老 JSON 库没有这组字段。
     * 显式补空串而不是留着 undefined —— 前端读 undefined 会渲染成 "undefined"，
     * 审核门禁的 `String(x || '')` 虽然兜得住，但运营端列表会显示成空对象缺键，
     * 让「未登记」看起来像「字段不存在」。补成 '' 语义才是「未登记」。
     */
    if (s.entityType === undefined) s.entityType = '';
    if (s.licenseNo === undefined) s.licenseNo = '';
    if (s.licenseName === undefined) s.licenseName = '';
    if (s.licenseImg === undefined) s.licenseImg = '';
    if (s.licenseExpire === undefined) s.licenseExpire = '';
    if (s.licenseVerifiedAt === undefined) s.licenseVerifiedAt = 0;
    if (s.licenseSubmitAt === undefined) s.licenseSubmitAt = 0;
    if (s.licenseRejectReason === undefined) s.licenseRejectReason = '';
    // 旧库残留的自提/距离字段清掉，防止误用
    if (s.pickupEnabled !== undefined) delete s.pickupEnabled;
    if (s.deliveryRangeM !== undefined) delete s.deliveryRangeM;
  });
  // agents 新字段（老库补齐）
  (d.agents || []).forEach(function (a) {
    if (a.referralCode === undefined) a.referralCode = '';
    if (a.settleCycle === undefined) a.settleCycle = 'T+1';
    if (a.parentAgentId === undefined) a.parentAgentId = 0;
    if (a.referralBonusFen === undefined) a.referralBonusFen = 0;
    if (a.boundary === undefined) a.boundary = '';
  });
  d.adminUsers.forEach(function (a) {
    if (!a.roleCodes) {
      a.roleCodes = a.account === 'superadmin' ? ['SUPER_ADMIN']
        : a.account === 'auditor' ? ['AUDITOR'] : ['OPERATOR'];
    }
    if (a.orgName === undefined) a.orgName = '乡村振兴项目组';
    if (a.status === undefined) a.status = 1;
    /*
     * MFA 已下线（2026-11-17 产品决策）：运营端改为「强密码 + 失败锁定 + 操作审计」。
     * 这里强制归一化为 false，是为了兜住存量库里 mfaEnabled=true / 遗留 TOTP 密钥的账号——
     * 升级后不需要任何人手工改库，登录也不会再被要求输入动态码。
     */
    a.mfaEnabled = false;
    if (a.lastLoginTime === undefined) a.lastLoginTime = '';
    if (a.mfaSecret === undefined) a.mfaSecret = '';
    if (a.failCount === undefined) a.failCount = 0;
    if (a.lockedUntil === undefined) a.lockedUntil = 0;
    if (a.passwordUpdatedAt === undefined) a.passwordUpdatedAt = '';
    if (a.activateCode === undefined) a.activateCode = '';
    if (a.activateExpireAt === undefined) a.activateExpireAt = 0;
  });
  (d.banners || []).forEach(function (b) {
    if (b.status === undefined) b.status = 1;
    if (b.position === undefined) b.position = 'home_main';
    if (b.impressions === undefined) b.impressions = 0;
    if (b.clickCount === undefined) b.clickCount = 0;
    if (b.startTime === undefined) b.startTime = '';
    if (b.endTime === undefined) b.endTime = '';
  });
  if (!d.seq) d.seq = {};
  ['address', 'order', 'message', 'materialLog', 'cart', 'auditLog', 'goods', 'banner', 'content',
   'role', 'admin', 'settlement', 'debt', 'adminMessage',
   'shop', 'agent'].forEach(function (k) {
    if (d.seq[k] === undefined) d.seq[k] = 100;
  });
  // 台账类号段从 1 开始
  ['commission', 'platformLedger'].forEach(function (k) {
    if (d.seq[k] === undefined) d.seq[k] = 0;
  });
  farmerStore.syncLegacyStores(d);
  (d.farmers || []).forEach(function (farmer) {
    farmerQualifications.syncFromFarmerMaterials(d, farmer);
  });
  return d;
}

function loadFile() {
  if (db) return db;
  try {
    db = migrate(JSON.parse(fs.readFileSync(DB_FILE, 'utf8')));
  } catch (e) {
    db = buildSeed();
    writeFile();
  }
  return db;
}

function writeFile() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

async function init() {
  loadFile();
  return true;
}

function load() {
  const data = scope.current();
  if (!data) {
    throw new Error('不在数据作用域内：请通过 store.readScope() 获取快照后再访问（HTTP 请求由 app.js 自动建立作用域）');
  }
  return data;
}

/** 请求级快照：深拷贝 + 落盘提交 */
async function readScope() {
  // 克隆后重新挂链：保证 d.skus 与 goods[].skus 指向同一批对象
  const snapshot = relinkSkus(clone(loadFile()));
  const tracker = trackSnapshot(snapshot);
  // 与 MySQL 驱动同语义：根对象包一层，`d.carts = d.carts.filter(...)` 也能被追踪
  const root = wrapSnapshot(snapshot, tracker);
  /*
   * 事务内钩子（与 mysqlStore 同语义，2026-11-24 spec §6.1）。
   * JSON 驱动没有数据库事务，等价语义是「钩子全部成功才落盘」：
   * 任一钩子抛错 → 整份快照不写入，等价于 MySQL 的整事务回滚。
   *
   * 注意：集合分级（snapshotTiers 的 live/window/none）**只在 MySQL 驱动生效**。
   * JSON 快照始终全量载入，因为本地联调与自动化测试需要能直接读这些集合；
   * 对应地，这里也不会给 wrapSnapshot 传 absent 集合，读取不会抛 50011。
   *
   * 钩子两条硬约束，与 mysqlStore 一致：
   *   1) 必须幂等（失败重试会重跑钩子）
   *   2) 不得在钩子内再登记钩子（本驱动用定长 reduce，新登记的会被忽略并清掉）
   */
  let hooks = [];
  let committed = false;
  let committing = null;
  return {
    data: root,
    tracker: tracker,
    inTransaction: function (fn) {
      if (typeof fn !== 'function') throw new Error('inTransaction 需要函数');
      hooks.push(fn);
    },
    commit: function () {
      if (committed) return Promise.resolve();
      // 并发重入共用同一次提交，避免钩子被跑两遍
      if (committing) return committing;
      const pending = hooks;
      /*
       * 钩子阶段失败必须回滚**内存副作用**（P2-2，2026-11-25）。
       *
       * 失败时 committed 保持 false、hooks 不清空，语义是「重试会重新跑钩子」。
       * 但钩子的副作用直接写在同一个 snapshot 上，没有数据库事务来撤销：
       *   钩子1 成功（往 paymentNotifyEvents push 了一行）→ 钩子2 抛错 → 整次提交失败
       *   → 重试 → 钩子1 再跑一次，看见自己上次写的那行 → 判重 → 永久失败。
       * 当前只有 claimEvent 一种钩子，不会触发；再多一种就是线上事故。
       * 所以钩子开跑前留一份深拷贝，失败时原地还原（hookNumber 只防「多跑一次」）。
       *
       * 注意两种失败的处理不同：
       *   - 钩子失败：快照还原、hooks 保留（重试要重跑）；
       *   - 落盘失败：快照本身是好的、hooks 已执行完并清空（重试只重写文件），
       *     这里**不还原**，否则会把已经成功的业务改动一起丢掉。
       */
      const hooksBackup = pending.length ? clone(snapshot) : null;
      committing = pending.reduce(function (p, fn) {
        return p.then(function () { return fn({ kind: 'json', data: snapshot }); });
      }, Promise.resolve()).then(function () {
        hooks = [];
        db = snapshot;
        committed = true;
        /*
         * 落盘失败必须让调用方看见：JSON 驱动被几十个回归脚本当"真库"用，
         * 静默成功就是假绿（磁盘满 / Windows 上 rename 被杀软占用都会触发）。
         * writeQueue 是全局串行链，不能让它 reject（会污染后续所有写），
         * 所以在这里捕获错误、由本次提交的返回值把它抛出去，并把状态置回未提交。
         */
        let writeError = null;
        writeQueue = writeQueue.then(function () {
          try {
            writeFile();
          } catch (e) {
            writeError = e;
          }
        });
        return writeQueue.then(function () {
          if (writeError) {
            committed = false;
            throw writeError;
          }
        });
      }).catch(function (e) {
        committing = null;
        // 只有「钩子阶段就失败」才需要还原快照；落盘失败时钩子已执行完，不能回滚业务改动
        if (hooksBackup && hooks.length) {
          Object.keys(snapshot).forEach(function (k) { delete snapshot[k]; });
          Object.keys(hooksBackup).forEach(function (k) { snapshot[k] = hooksBackup[k]; });
        }
        throw e;
      });
      return committing;
    },
  };
}

/*
 * HTTP 请求串行锁（仅 JSON 驱动；由 app.js 在 readScope 之前获取）。
 *
 * 为什么需要：JSON 提交写的是**整份文件**。两个请求若交错执行
 * 「克隆快照 → 扣库存 → 整份写回」，后提交的旧快照会覆盖先提交的扣减，
 * 并发「立即购买」就会超卖。MySQL 靠数据库原子 UPDATE，不需要这把锁。
 *
 * 只包 HTTP 请求，不包 readScope 本身：启动自检 / 运维脚本会直接 readScope
 * 且不一定 commit，把锁放进驱动会让这些调用永久占锁、服务直接卡死。
 */
let requestChain = Promise.resolve();

function acquireRequestLock() {
  const wait = requestChain;
  let release;
  requestChain = new Promise(function (resolve) { release = resolve; });
  return wait.then(function () {
    let released = false;
    return function () {
      if (released) return;
      released = true;
      release();
    };
  });
}

async function runInScope(fn) {
  const sc = await readScope();
  const result = await scope.runWith(sc.data, sc, function () { return fn(sc.data); });
  await sc.commit();
  return result;
}

async function reset() {
  db = buildSeed();
  writeFile();
  return db;
}

async function close() {
  return writeQueue;
}

function describe() {
  return { driver: 'json', target: DB_FILE, mode: '单文件 JSON（请求级快照 + 整份落盘）' };
}

function query() {
  throw new Error('JSON 驱动不支持直查 SQL（该接口仅 MySQL 驱动可用）');
}

/** 与 MySQL 驱动同名的日志查询：JSON 驱动直接在内存里过滤分页 */
function page(list, pageNum, pageSize) {
  const pn = Math.max(1, parseInt(pageNum, 10) || 1);
  const ps = Math.min(50, Math.max(1, parseInt(pageSize, 10) || 20));
  return {
    list: list.slice((pn - 1) * ps, pn * ps),
    total: list.length,
    pageNum: pn,
    pageSize: ps,
    hasMore: pn * ps < list.length,
  };
}

/** 支付/退款回调事件查询（与 mysqlStore 同签名，见该处注释） */
async function listNotifyEvents(q) {
  const opt = q || {};
  const source = scope.current() || loadFile();
  let list = (source.paymentNotifyEvents || []).slice();
  if (opt.orderNo) {
    list = list.filter(function (e) { return String(e.orderNo) === String(opt.orderNo); });
  }
  list.sort(function (a, b) { return Number(b.createTime || 0) - Number(a.createTime || 0); });
  const limit = Math.min(500, Math.max(1, Number(opt.limit) || 100));
  return list.slice(0, limit);
}

/**
 * 订单状态流水查询（2026-11-24，M3 窗口化配套）
 *
 * JSON 驱动不做分级，集合始终全量在内存里，所以这里就是内存过滤。
 * 保留这个 API 是为了让业务层不感知驱动差异：
 * 生产（mysql）走 SQL，本地/测试（json）走内存，调用方写法一致。
 */
async function listOrderStatusLogs(q) {
  const opt = q || {};
  const orderNo = String(opt.orderNo || '');
  if (!orderNo) return [];
  const source = scope.current() || loadFile();
  const limit = Math.min(500, Math.max(1, Number(opt.limit) || 200));
  return (source.orderStatusLogs || [])
    .filter(function (l) { return String(l.orderNo) === orderNo; })
    .sort(function (a, b) { return Number(a.id) - Number(b.id); })
    .slice(-limit);
}

/**
 * 平台可提现余额（内存版，2026-11-24 M4）
 *
 * JSON 驱动没有 SQL，直接复用 ledgerMetrics.fromRows —— 与 mysql 的 SQL 版
 * 是**两份独立实现**，靠 smoke_ledger_metrics.js 的对拍用例保证一致。
 *
 * 取 `scope.current()` 而不是 loadFile()：本方法可能在请求内被调用，
 * 应与该请求看到的其他数据同源。
 */
async function ledgerMetrics(maxId) {
  const source = scope.current() || loadFile();
  const rows = source.platformLedger || [];
  // 与 mysqlStore 同语义：给上界就只算「截至该 id」的行（财务页与快照对齐用）
  const cap = Number(maxId || 0);
  return require('../ledgerMetrics').fromRows(
    cap > 0 ? rows.filter(function (r) { return Number(r.id) <= cap; }) : rows,
    source.merchantSettlements || []
  );
}

async function listOperationLogs(q) {
  const source = scope.current() || loadFile();
  const latest = {};
  (source.auditLogRedactions || []).forEach(function (r) {
    const logId = String(r.logId || 0);
    if (!latest[logId] || Number(r.id || 0) > Number(latest[logId].id || 0)) latest[logId] = r;
  });
  let list = (source.auditLogs || []).map(function (log) {
    const redaction = latest[String(log.id || log.logId || 0)];
    if (!redaction) return Object.assign({}, log);
    return Object.assign({}, log, {
      targetDesc: redaction.targetDesc,
      target: redaction.targetDesc,
      beforeJson: redaction.beforeJson,
      afterJson: redaction.afterJson,
    });
  });
  if (q.module && q.module !== 'all') list = list.filter(function (l) { return l.module === q.module; });
  if (q.keyword) {
    list = list.filter(function (l) {
      return String(l.adminName).indexOf(q.keyword) > -1 ||
        String(l.targetDesc).indexOf(q.keyword) > -1 ||
        String(l.action).indexOf(q.keyword) > -1;
    });
  }
  list.sort(function (a, b) { return (b.id || 0) - (a.id || 0); });
  return page(list, q.pageNum, q.pageSize);
}

async function listMaterialLogs(q) {
  const source = scope.current() || loadFile();
  let list = (source.materialLogs || []).slice();
  if (q.farmerId !== undefined && q.farmerId !== null && q.farmerId !== '') {
    list = list.filter(function (l) { return String(l.farmerId) === String(q.farmerId); });
  }
  if (q.keyword) {
    list = list.filter(function (l) {
      return String(l.farmerName).indexOf(q.keyword) > -1 || String(l.adminName).indexOf(q.keyword) > -1;
    });
  }
  list.sort(function (a, b) { return (b.id || 0) - (a.id || 0); });
  return page(list, q.pageNum, q.pageSize);
}

async function countMerchantViewsToday(farmerId, goodsIds, startTs, endTs) {
  const d = loadFile();
  const ownGoods = {};
  (goodsIds || []).forEach(function (id) {
    ownGoods[String(id)] = true;
  });
  return (d.trackEvents || []).filter(function (e) {
    const ts = Number(e.ts || 0);
    if (ts < Number(startTs) || ts >= Number(endTs)) return false;
    const params = e.params || {};
    if (e.event === 'goods_detail_view') return !!ownGoods[String(params.goodsId || '')];
    return (e.event === 'page_view' || e.event === 'store_view') &&
      Number(params.farmerId || 0) === Number(farmerId || 0);
  }).length;
}

async function listUserTrackEvents(userId, events, startTs, limit) {
  const names = {};
  (events || []).forEach(function (name) { names[name] = true; });
  const d = loadFile();
  return (d.trackEvents || [])
    .filter(function (row) {
      return Number(row.userId || 0) === Number(userId || 0) &&
        Number(row.ts || 0) >= Number(startTs || 0) &&
        names[row.event];
    })
    .sort(function (a, b) { return Number(b.ts || 0) - Number(a.ts || 0); })
    .slice(0, Math.max(1, Math.min(1000, Number(limit) || 200)))
    .map(function (row) {
      return { event: row.event, params: row.params || {}, ts: Number(row.ts || 0) };
    });
}

module.exports = {
  init, load, readScope, runInScope, reset, describe, close, query,
  acquireRequestLock,
  cacheStats: function () { return { enabled: false, ttlMs: 0 }; },
  listOperationLogs, listMaterialLogs, listNotifyEvents, listOrderStatusLogs, ledgerMetrics, countMerchantViewsToday, listUserTrackEvents,
  DB_FILE, DATA_DIR,
  counts: async function () {
    const d = scope.current() || loadFile();
    return { goods: (d.goods || []).length, orders: (d.orders || []).length, farmers: (d.farmers || []).length };
  },
  // JSON 驱动为单进程内串行执行，直接在快照上增减库存（照常落盘）
  claimStock: async function (items) {
    const d = scope.current() || loadFile();
    items.forEach(function (it) {
      const sku = (d.skus || []).filter(function (s) { return String(s.skuId) === String(it.skuId); })[0];
      if (!sku || sku.stock < it.qty) {
        const err = new Error('「' + (it.goodsName || '商品') + '」库存不足');
        err.code = 40005;
        err.biz = true;
        throw err;
      }
    });
    items.forEach(function (it) {
      const sku = (d.skus || []).filter(function (s) { return String(s.skuId) === String(it.skuId); })[0];
      if (sku) sku.stock = Math.max(0, sku.stock - it.qty);
      const g = (d.goods || []).filter(function (x) { return String(x.goodsId) === String(it.goodsId); })[0];
      if (g) g.stock = Math.max(0, g.stock - it.qty);
    });
  },
  releaseStock: async function (items) {
    const d = scope.current() || loadFile();
    items.forEach(function (it) {
      const sku = (d.skus || []).filter(function (s) { return String(s.skuId) === String(it.skuId); })[0];
      if (sku) sku.stock += it.qty;
      const g = (d.goods || []).filter(function (x) { return String(x.goodsId) === String(it.goodsId); })[0];
      if (g) g.stock += it.qty;
    });
  },
  // 账号安全（直写文件，失败请求也要生效）
  recordLoginFailure: async function (account, maxFails, lockMs) {
    const d = loadFile();
    const a = (d.adminUsers || []).filter(function (x) { return x.account === account; })[0];
    if (!a) return { fail_count: 0, locked_until: 0 };
    a.failCount = (a.failCount || 0) + 1;
    a.lockedUntil = a.failCount >= maxFails ? Date.now() + lockMs : 0;
    writeFile();
    return { fail_count: a.failCount, locked_until: a.lockedUntil };
  },
  clearLoginFailure: async function (adminId) {
    const d = loadFile();
    (d.adminUsers || []).forEach(function (a) {
      if (String(a.adminId) === String(adminId)) { a.failCount = 0; a.lockedUntil = 0; }
    });
    writeFile();
  },
  setAdminPassword: async function (adminId, passwordHash) {
    const d = loadFile();
    (d.adminUsers || []).forEach(function (a) {
      if (String(a.adminId) === String(adminId)) {
        a.password = passwordHash;
        a.passwordUpdatedAt = require('../util').formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
        a.tokenVersion = Number(a.tokenVersion || 0) + 1;
      }
    });
    writeFile();
  },
};

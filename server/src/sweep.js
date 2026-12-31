/**
 * 定时任务（每 5 秒一次）
 *
 * 真实业务：
 *   ① 待付款 15 分钟超时 → 自动取消并**释放库存**（主文档 Q5）
 *   ② 认证材料 24 小时内删除（合规 C-1）
 *
 * 演示辅助（可用环境变量关闭，生产必须关闭）：
 *   ③ 支付满 60s 模拟门店自动接单（自提取码 / 配送发出）（XZ_DEMO_AUTO_SHIP=false 关闭）
 *   ④ 农户认证提交满 20s 模拟运营一级审核通过（XZ_DEMO_AUTO_CERT=false 关闭）
 */

const store = require('./store');
const rules = require('./rules');
const config = require('./config');
const util = require('./util');
const fulfill = require('./fulfill');
const notify = require('./notify');
const orderState = require('./orderState');
const stockRollback = require('./stockRollback');
const farmerProfile = require('./farmerProfile');
const merchantAccount = require('./merchantAccount');
const farmerQualifications = require('./farmerQualifications');
const productCatalog = require('./productCatalog');
const fundLock = require('./fundLock');
const logger = require('./logger');
const alert = require('./alert');
const writeLock = require('./writeLock');

const AUTO_SHIP_AFTER_MS = 60 * 1000;
const AUTO_CERT_APPROVE_AFTER_MS = 20 * 1000;
const INTERVAL_MS = 3000;

/*
 * 演示自动化：只有显式写 'true' 才开，且生产环境一律关。
 *
 * 原来是 `!== 'false'`（不配即开）：配了 XZ_DEMO_AUTO_CERT 的部署忘了关，
 * 残疾人认证提交 20 秒后自动过审——这是助残资质，不是普通商品；
 * AUTO_SHIP 同理，付款后自动标记发货会凭空产生履约记录。
 * 默认值一律取安全侧：不配 = 关闭。
 */
const IS_PROD = process.env.NODE_ENV === 'production';
const DEMO_AUTO_SHIP = !IS_PROD && process.env.XZ_DEMO_AUTO_SHIP === 'true';
const DEMO_AUTO_CERT = !IS_PROD && process.env.XZ_DEMO_AUTO_CERT === 'true';

/**
 * 本次进程启动时间：演示自动化只作用于「本次运行期间新产生」的数据，
 * 避免把历史种子订单（如留作演示的「待接单」单）在启动瞬间就自动推进掉。
 */
const STARTED_AT = Date.now();

/** 本轮超时取消需要释放的库存（提交前统一原子释放） */
let pendingRelease = [];
let sweepInFlight = false;
let sweepInFlightSince = 0;
let sweepStuckWarnedAt = 0;

/**
 * 演示自动接单（与 admin/fulfill.js accept 同口径）：
 *   自提：生成 6 位自提码，status 1 → 2（待取货）
 *   全国快递（fulfillType 2）：写快递公司 / 运单号 / 揽收轨迹，status 1 → 2（待收货）
 *   老「商家配送」路径已删除（批次 4 起只剩全国快递），文案不能再出现「门店骑手」
 */
function mockAccept(d, order) {
  const TYPE = fulfill.TYPE;
  const now = Date.now();
  orderState.transition({ d: d }, order, orderState.STATUS.WAIT_RECEIVE, {
    triggerEnd: 'SYSTEM', operatorId: 0, remark: '演示自动发货',
  });
  if (Number(order.fulfillType) === TYPE.PICKUP) {
    // 自提已下线（批次 4）：此处仅剩历史枚举兜底，不应再产生新单
    pushMessage(d, order.userId, 'order', '订单状态更新', '订单 ' + order.orderNo + ' 已接单。',
      { noticeKey: 'demo-accept:' + order.orderNo });
  } else {
    // 演示固定用中通：真实链路里快递公司与单号由商家发货时录入
    const courier = '中通快递';
    order.deliverTime = now;
    order.shipTime = now;
    order.express = {
      company: courier,
      no: 'ZT' + String(order.orderNo).slice(-8),
      traces: [{
        time: util.formatTime(now, 'YYYY-MM-DD HH:mm'),
        text: '【已发货】商家已交 ' + courier + ' 揽收',
      }],
    };
    pushMessage(d, order.userId, 'order', '商家已发货', '订单 ' + order.orderNo + ' 已发货（演示快递），请注意查收。',
      { noticeKey: 'demo-ship:' + order.orderNo });
  }
}

/**
 * 推给当前登录用户（订单 / 认证这类由请求上下文驱动的场景）
 * 爱心值到账不走这里：它由 loveValue 触发，收件人是受益人而不是当前用户，
 * 见 notify.push()。
 */
function pushMessage(d, userId, type, title, content, opts) {
  // sweep 是后台定时任务，没有请求上下文；多用户下必须按事件主体（订单/认证的主人）推送，
  // 原实现取「当前用户」在单用户时代凑巧等价，多用户会推错人
  notify.push(d, Number(userId) || 0, type, title, content, opts);
}

/** ① / ③ / ④ */
function sweepOrdersAndCert(d, now) {
  let changed = false;
  // 自动确认 / 售后窗口读运营配置（1105 会议配置项），不再只认环境变量
  const effCfg = require('./settlementConfig').effective(d, {}).config;
  /* 0 是合法值（关闭售后 / 立即确认），必须用 daysOf 而不是 `|| 默认值` */
  const autoConfirmDays = require('./settlementConfig').daysOf(effCfg.autoConfirmDays, 15);
  const autoConfirmMs = autoConfirmDays * 24 * 3600 * 1000;
  const afterSaleDays = require('./settlementConfig').daysOf(effCfg.afterSaleDays, 7);

  d.orders.forEach(function (o) {
    if (o.status === 0 && now - o.createTime >= rules.CONST.ORDER_TIMEOUT_MS) {
      /*
       * 先算出「本次该还多少库存」，再去释放：
       * MySQL 驱动下流水必须由 releaseStock 在独立事务里 INSERT IGNORE 写入。
       * 如果这里先随快照提交流水，releaseStock 会命中唯一键、把它当成「已回滚过」
       * 直接跳过 —— 结果是订单已取消、库存却没还（2026-11-16 回归）。
       */
      const todo = stockRollback.plan(d, o.orderNo, o.items, 'timeout', {
        persist: store.driverName !== 'mysql',
      });
      if (todo.length) {
        pendingRelease.push({ items: todo, meta: { orderNo: o.orderNo, reason: 'timeout' } });
      }
      orderState.transition({ d: d }, o, orderState.STATUS.CLOSED, {
        triggerEnd: 'SYSTEM', operatorId: 0, remark: '超过 15 分钟未支付，系统自动取消',
      });
      require('./payment').markPaymentClosed(d, o);
      require('./orderDeduction').refund(d, o);
      o.cancelTime = o.createTime + rules.CONST.ORDER_TIMEOUT_MS;
      o._cancelReason = 'timeout';
      pushMessage(d, o.userId, 'order', '订单已自动取消', '订单 ' + o.orderNo + ' 超过 15 分钟未支付，已自动取消并释放库存。',
        { noticeKey: 'order-timeout:' + o.orderNo });
      changed = true;
      return;
    }

    /*
     * 自动确认收货（1105 会议）：发货后 15 天未确认且无售后 → 视为已收货。
     * receiveTime 按“应确认时刻”（shipTime + 15 天）回填而不是扫描时刻，
     * 否则补跑会把结算 T+N 的起点整体往后推。
     */
    if (o.status === 2 && o.shipTime && now - o.shipTime >= autoConfirmMs) {
      o.receiveTime = Number(o.shipTime) + autoConfirmMs;
      o.finishTime = now;
      orderState.transition({ d: d }, o, orderState.STATUS.DONE, {
        triggerEnd: 'SYSTEM', operatorId: 0,
        remark: '超过 ' + autoConfirmDays + ' 天未确认，系统自动确认收货',
      });
      pushMessage(d, o.userId, 'order', '订单已自动确认收货',
        '订单 ' + o.orderNo + ' 发货后超过 ' + autoConfirmDays +
        ' 天未确认，系统已自动确认收货。如有质量问题请在 ' + afterSaleDays + ' 天内申请售后。',
        { noticeKey: 'order-auto-confirm:' + o.orderNo });
      changed = true;
      return;
    }

    // 只自动推进门店履约单（自提 / 商家配送）
    const ft = Number(o.fulfillType || 0);
    const isCommunity = ft === fulfill.TYPE.PICKUP || ft === fulfill.TYPE.DELIVERY;
    if (DEMO_AUTO_SHIP && isCommunity && o.status === 1 && o.payTime && o.payTime >= STARTED_AT &&
        now - o.payTime >= AUTO_SHIP_AFTER_MS) {
      mockAccept(d, o);
      changed = true;
    }
  });

  /*
   * 多租户自动审核（2026-11-06）：待审核农户在 farmers 里可能不止一条，
   * 逐条推进；farmerSelf 单例继续保留给历史演示数据。
   */
  if (DEMO_AUTO_CERT) {
    (d.farmers || []).forEach(function (f) {
      if (Number(f.certStatus) !== 0 || !f.submitTime || f.submitTime < STARTED_AT) return;
      if (now - f.submitTime < AUTO_CERT_APPROVE_AFTER_MS) return;
      approveFarmerRow(d, f, '农户审核员', now);
      changed = true;
    });
  }
  const f = d.farmerSelf;
  if (DEMO_AUTO_CERT && f && f.certStatus === 0 && f.submitTime && f.submitTime >= STARTED_AT &&
      now - f.submitTime >= AUTO_CERT_APPROVE_AFTER_MS) {
    approveFarmerCert(d, '农户审核员', now);
    changed = true;
  }
  return changed;
}

/**
 * 多租户审核通过（演示自动审核 / 运营端审核共用口径）
 * - 证件材料删除、资质/证明保留
 * - 建店 + 开通商家账号（幂等）
 */
function approveFarmerRow(d, f, auditorName, now) {
  const adminRules = require('./adminRules');
  f.certStatus = 1;
  f.certTime = now;
  f.rejectReason = '';
  f.materialDeleted = true;

  const row = farmerProfile.ensureCertRow(d, f.farmerId);
  row.certStatus = 1;
  row.auditTime = now;
  row.auditReason = '';
  const removed = farmerProfile.pruneMaterialsAfterApprove(row);
  removed.forEach(function (m, i) {
    /* 审计 005：自动过审路径同样要真删文件，不能只删记录 */
    if (m && m.url) require('./upload').removeByUrl(m.url);
    const log = adminRules.writeMaterialLog(d, { adminId: 3, name: auditorName }, f.farmerId, f.name, m.type);
    log.purpose = '助残农户认证一级审核';
    log.time = now - i * 60 * 1000;
    log.timeText = require('./util').formatTime(log.time, 'YYYY-MM-DD HH:mm');
  });

  const shop = farmerProfile.createShopForFarmer(d, f, now);
  try {
    merchantAccount.openForSubject(d, { farmerId: f.farmerId }, { adminId: 0, name: 'system' });
  } catch (e) {
    // 账号开通失败不回滚审核；运营可在账号管理补开，审核结果不能因此丢失
  }

  if (Number(f.userId || 0)) {
    pushMessage(d, f.userId, 'cert', '农户认证已通过',
      '「' + (f.name || '您的店铺') + '」的助残农户认证已通过审核，证件材料已按合规要求删除。',
      { noticeKey: 'cert-auto:' + f.farmerId, scope: 'merchant' });
  }
  adminRules.pushAdminMessage(d, 'cert', '农户认证已通过',
    (f.name || '农户') + ' · 已生成店铺' + (shop ? ' #' + shop.shopId : ''), '/farmer',
    'cert-auto:' + f.farmerId);
}

/**
 * 运营端一级审核通过（C 端与 admin 接口共用）
 * 合规动作：删除证件材料 → 写材料访问留痕 → 推送认证类站内信
 */
function approveFarmerCert(d, auditorName, now) {
  const f = d.farmerSelf;
  f.certStatus = 1;
  f.certTime = now;
  f.rejectReason = '';
  f.materialDeleted = true;

  const keep = function (m) { return farmerProfile.KEEP_AFTER_APPROVE.indexOf(m.type) > -1; };
  const removed = f.materials.filter(function (m) { return !keep(m); });
  f.materials = f.materials.filter(keep);

  removed.forEach(function (m, i) {
    /* 审计 005：删记录的同时删文件 */
    if (m && m.url) require('./upload').removeByUrl(m.url);
    const adminRules = require('./adminRules');
    const log = adminRules.writeMaterialLog(d, { adminId: 3, name: auditorName }, f.farmerId, f.name, m.type);
    log.purpose = '助残农户认证一级审核';
    log.time = now - i * 60 * 1000;
    log.timeText = require('./util').formatTime(log.time, 'YYYY-MM-DD HH:mm');
  });

  // 演示单例也补门店/账号，保证审核后能直接上货、结算有 shopId
  const shop = farmerProfile.createShopForFarmer(d, f, now);
  try {
    merchantAccount.openForSubject(d, { farmerId: f.farmerId }, { adminId: 0, name: 'system' });
  } catch (e) {}

  pushMessage(d, f.userId, 'cert', '农户认证已通过', '「' + (f.name || '您的农场') + '」的助残农户认证已通过审核，证件材料已按合规要求删除。',
    { noticeKey: 'cert-auto:' + f.farmerId, scope: 'merchant' });
  require('./adminRules').pushAdminMessage(d, 'cert', '农户认证已通过', (f.name || '农户') + ' · 已生成店铺' + (shop ? ' #' + shop.shopId : ''), '/farmer',
    'cert-auto:' + f.farmerId);
}

/** 材料文件删除失败后的进程内退避状态：key = farmerId:url */
const materialDeleteRetry = new Map();
const MATERIAL_RETRY_BASE_MS = 3000;
const MATERIAL_RETRY_MAX_MS = 60 * 60 * 1000;

/** ② 认证材料 24 小时保留期到期清理（合规 C-1） */
async function sweepMaterialRetention(d, now) {
  let changed = false;
  const upload = require('./upload');
  for (const m of d.farmerMaterials) {
    const base = m.auditTime || m.submitTime;
    if (m.materialDeleted || !base || now - base < rules.CONST.MATERIAL_RETENTION_MS) continue;

    const remaining = [];
    let removed = false;
    let failed = false;
    for (const x of (m.materials || [])) {
      if (!x) continue;
      if (farmerProfile.KEEP_AFTER_APPROVE.indexOf(x.type) > -1) {
        remaining.push(x);
        continue;
      }
      if (!x.url) {
        removed = true;
        continue;
      }
      const key = String(m.farmerId || 0) + ':' + String(x.url);
      const pending = materialDeleteRetry.get(key);
      if (pending && now < pending.nextAt) {
        failed = true;
        remaining.push(x);
        continue;
      }
      const ok = await upload.removeByUrl(x.url);
      if (ok) {
        materialDeleteRetry.delete(key);
        removed = true;
      } else {
        failed = true;
        remaining.push(x);
        const attempts = (pending && pending.attempts ? pending.attempts : 0) + 1;
        const retryInMs = Math.min(
          MATERIAL_RETRY_MAX_MS,
          MATERIAL_RETRY_BASE_MS * Math.pow(2, Math.min(attempts - 1, 10))
        );
        materialDeleteRetry.set(key, { attempts: attempts, nextAt: now + retryInMs });
        logger.warn('认证材料文件删除失败，保留待重试', {
          farmerId: Number(m.farmerId || 0),
          url: String(x.url || ''),
          attempts: attempts,
          retryInMs: retryInMs,
        });
        try {
          alert.sendAlert(
            '认证材料文件删除失败',
            '农户 ' + Number(m.farmerId || 0) + ' 的认证材料删除失败（第 ' + attempts +
              ' 次），' + Math.round(retryInMs / 1000) + ' 秒后重试',
            'warning'
          ).catch(function () {});
        } catch (e) {}
      }
    }
    if (removed) changed = true;
    if (failed) {
      // 至少一个文件没删掉：保留失败项，materialDeleted 不置 true，下一轮重试
      if (removed) m.materials = remaining;
      continue;
    }
    m.materialDeleted = true;
    m.materials = remaining;
    changed = true;
  }
  return changed;
}

/**
 * v0.4 分销：冻结到期 → 已解冻（单轨：只改状态，解冻后折算爱心值，全程不发现金）
 * 放在 sweep 里而不是请求链路，保证定时推进；金额为 0 的记录直接置失效。
 */
function sweepCommissionFreeze(d, now) {
  let changed = false;
  (d.commissionRecords || []).forEach(function (c) {
    if (c.status !== 0) return; // 0 冻结中
    // 只处理一级分销佣金；历史代理佣金不再推进
    if (Number(c.commissionType) !== config.BIZ.enums.commissionType.DIST) return;
    /*
     * 订单未完成（待付款/待发货/待收货/已取消/售后中/已退款）不得解冻。
     * 与 loveValue.runDue 同口径：解冻本身不动钱，但状态会被列表当成「可入账」，
     * 两边必须一起拦，否则运营看到「已解冻」而余额没涨，对账口径会打架。
     */
    const order = (d.orders || []).filter(function (o) {
      return String(o.orderNo) === String(c.orderNo);
    })[0];
    if (!order || Number(order.status) !== config.BIZ.enums.orderStatus.DONE) return;
    if (c.amountFen <= 0) {
      c.status = 3; // 3 已失效
      changed = true;
      return;
    }
    if (c.freezeUntil && c.freezeUntil <= now) {
      c.status = 1; // 1 已解冻（爱心值已折算入账）
      changed = true;
    }
  });
  return changed;
}

/**
 * 爱心值到点计入（T5）：佣金解冻 + 首单/每日（买货赠送已下线），幂等可重跑
 * 与佣金解冻放在同一个扫描节拍里，保证「爱心值与佣金同步解冻」（US26）
 */
function sweepLoveValue(d, now) {
  const loveValue = require('./loveValue');
  const r = loveValue.runDue(d, now);
  // L8：到期爱心值按 FIFO 批次扣除（幂等：同批次只扣一次）
  const ex = loveValue.expireDue(d, now);
  // L8：临期提醒（同一批次只提醒一次）
  loveValue.remindExpiring(d, now);
  // 批次 G：首单奖励 + 残友首单勋章（订单终态扫描，同样幂等）
  const orderGift = require('./orderGift');
  const g = orderGift.runDue(d);
  return !!(r.commission || r.referral || r.selfDeduct || r.buyBonus) || g || ex.count > 0;
}

/**
 * 自动分账（T6）：确认收货 + T+N 的订单按快照记账分账，挂起快照顺带补算
 */
function sweepSettlement(d, now) {
  const engine = require('./settlementEngine');
  const r = engine.runDue(d, now);
  return !!(r.recalc || r.settled || r.held);
}

/**
 * 清理过期的代管邀请码（P3-3 遗留，2026-11-25）。
 *
 * 邀请码是 24 小时一次性的，店主每次点「生成」都会留下一行。
 * 不清理的话 merchant_invites 会无上界增长，而它是全量进快照的集合 ——
 * 一年下来就是几万行白占内存。
 *
 * 只删**过期超过 7 天且从未使用**的行：刚过期的留着，店主还能在前端看到「已过期」；
 * 用过的行属于授权凭证历史，保留（追责时是唯一凭据）。
 */
const INVITE_KEEP_MS = 7 * 24 * 3600 * 1000;
function sweepExpiredInvites(d, now) {
  const list = d.merchantInvites || [];
  if (!list.length) return false;
  const keep = list.filter(function (i) {
    if (Number(i.usedAt || 0) > 0) return true;              // 用过的留作凭证
    const exp = Number(i.expireAt || 0);
    // 没过期、或刚过期（7 天内）都留着
    if (!exp || exp === 0 || now - exp < INVITE_KEEP_MS) return true;
    return false;
  });
  if (keep.length === list.length) return false;
  d.merchantInvites = keep;
  return true;
}

function sweepLogistics(d, now) {
  let changed = false;
  (d.orders || []).forEach(function (o) {
    if (Number(o.status) !== 2 || !o.express) return;
    const base = Number(o.express.verifiedAt || o.shipTime || o.deliverTime || 0);
    const age = base ? now - base : 0;
    if (o.express.verifyStatus === 'pending_pickup' && age >= 24 * 3600 * 1000 &&
        o.express.trackingAlert !== 'no_pickup_24h') {
      o.express.trackingAlert = 'no_pickup_24h';
      o.express.trackingAlertAt = now;
      changed = true;
      return;
    }
    const last = Number(o.express.lastTrackedAt || base || 0);
    if (last && now - last >= 72 * 3600 * 1000 &&
        o.express.trackingAlert !== 'stalled_72h') {
      o.express.trackingAlert = 'stalled_72h';
      o.express.trackingAlertAt = now;
      changed = true;
    }
  });
  return changed;
}

/**
 * 加工食品资质到期自动下架。
 *
 * 仅在商品当前在售时处理，并保留可读原因供商家补资质后重新上架。
 * 使用与上下架接口相同的 hasEffectiveForGoods，避免扫描口径与请求链路漂移。
 */
function sweepGoodsQualification(d, now) {
  let changed = false;
  (d.goods || []).forEach(function (g) {
    if (Number(g.goodsType) !== 2 || Number(g.status) !== 1) return;
    if (farmerQualifications.hasEffectiveForGoods(d, g)) return;
    const policy = productCatalog.qualificationPolicy(g.categoryKey);
    if (!policy.required) return;
    g.status = 0;
    g.reviewStatus = 'qualification_expired';
    g.offlineReason = '加工食品资质已失效';
    g.offlineSuggestion = '请补充或更新有效食品资质，审核通过后再重新上架';
    g.offlineTime = util.formatTime(now, 'YYYY-MM-DD HH:mm:ss');
    g.offlineByName = '系统自动';
    changed = true;
  });
  return changed;
}

/** 非资金任务：订单/认证、材料、物流、资质、邀请；不持有 fundLock */
async function sweepNonFund(d, now) {
  pendingRelease = [];
  const ordersChanged = sweepOrdersAndCert(d, now);
  const materialsChanged = await sweepMaterialRetention(d, now);
  const tChanged = sweepLogistics(d, now);
  const qChanged = sweepGoodsQualification(d, now);
  const iChanged = sweepExpiredInvites(d, now);
  return {
    changed: ordersChanged || materialsChanged || tChanged || qChanged || iChanged,
    release: pendingRelease,
  };
}

/** 资金任务：必须在 writeLock → fundLock 内执行 */
async function sweepFund(d, now) {
  const cChanged = sweepCommissionFreeze(d, now);
  const lChanged = sweepLoveValue(d, now);
  const sChanged = sweepSettlement(d, now);
  // 资金三层对账：每分钟扫描 + 凌晨 2 点落审计日志/推超管站内信
  const aChanged = await require('./fundAudit').sweep(d, now);
  return cChanged || lChanged || sChanged || aChanged;
}

/** 兼容旧调用：一次取快照并跑完全部阶段（测试/脚本用） */
async function sweep() {
  const d = store.load();
  const now = Date.now();
  const nonFund = await sweepNonFund(d, now);
  const fundChanged = await sweepFund(d, now);
  return {
    data: d,
    changed: nonFund.changed || fundChanged,
    release: nonFund.release,
  };
}

/**
 * 独立的定时任务：自带数据作用域 + 多实例互斥
 * - 两个驱动都通过 runInScope 取快照 → 执行 → 提交
 * - MySQL 下用命名锁（GET_LOCK）保证同一时刻只有一个实例在跑，避免多实例重复发货/重复过审
 */
async function runSweepNonFund() {
  const releaseWrite = await writeLock.acquire(writeLock.LOCK_NAME, 30);
  try {
    const result = await store.runInScope(function (d) {
      return sweepNonFund(d, Date.now());
    });
    if (result && result.release && result.release.length) {
      for (let i = 0; i < result.release.length; i++) {
        await store.releaseStock(result.release[i].items, result.release[i].meta);
      }
    }
  } finally {
    await releaseWrite();
  }
}

async function runSweepFund() {
  // 固定顺序：writeLock → fundLock；只让资金阶段占用 fundLock
  const releaseWrite = await writeLock.acquire(writeLock.LOCK_NAME, 30);
  let releaseFund = null;
  try {
    releaseFund = await fundLock.acquire(fundLock.LOCK_NAME, 15);
    await store.runInScope(function (d) {
      return sweepFund(d, Date.now());
    });
  } finally {
    if (releaseFund) await releaseFund();
    await releaseWrite();
  }
}

async function runSplitSweep() {
  await runSweepNonFund();
  await runSweepFund();
  return true;
}

/**
 * 独立的定时任务：自带数据作用域 + 多实例互斥
 * - 两个驱动都通过 runInScope 取快照 → 执行 → 提交
 * - MySQL 下用命名锁（GET_LOCK）保证同一时刻只有一个实例在跑，避免多实例重复发货/重复过审
 */
async function sweepOnce() {
  if (store.driverName === 'mysql') {
    const mysqlStore = require('./drivers/mysqlStore');
    const conn = await mysqlStore.getPool().getConnection();
    try {
      const [rows] = await conn.query('SELECT GET_LOCK(?, 0) AS got', ['xz_sweep']);
      if (!rows.length || Number(rows[0].got) !== 1) return false; // 其它实例正在执行
      try {
        return await runSplitSweep();
      } finally {
        await conn.query('SELECT RELEASE_LOCK(?)', ['xz_sweep']);
      }
    } finally {
      conn.release();
    }
  }
  return runSplitSweep();
}

function start() {
  // 定时器可以被关掉，对账函数本身不受影响（sweep() / sweepOnce() 仍可显式调用）。
  // 为什么要这个开关：
  //   1. 测试环境里每 3 秒推一次告警会制造竞态——smoke_admin 曾因「标记已读后未读数 -1」
  //      断言失败，实测根因就是 sweep 每 3 秒推 4 条资金告警（6-1+4=9），和被测逻辑毫无关系。
  //   2. 真机/联调验收时运营端会常驻一批「资金对账异常」红色告警，看着像功能坏了，
  //      实际是种子订单缺分账快照。要不要让它们出现，应该由人决定，不该由定时器决定。
  // 门禁在 run_regression.sh 顶部显式设 XZ_SWEEP_DISABLED=true。
  if (/^(1|true|yes)$/i.test(process.env.XZ_SWEEP_DISABLED || '')) return null;
  const timer = setInterval(function () {
    if (sweepInFlight) {
      const now = Date.now();
      const stuckMs = now - sweepInFlightSince;
      if (stuckMs > 60 * 1000 && now - sweepStuckWarnedAt > 5 * 60 * 1000) {
        sweepStuckWarnedAt = now;
        logger.warn('sweep 仍在执行，已跳过本轮定时触发', { stuckMs: stuckMs });
        alert.sendAlert('定时任务 sweep 长时间未结束',
          'sweep 已运行 ' + Math.round(stuckMs / 1000) + ' 秒，后续定时触发被跳过；请检查日志与锁',
          'warning').catch(function () {});
      }
      return;
    }
    sweepInFlight = true;
    sweepInFlightSince = Date.now();
    sweepOnce()
      .catch(function (e) {
        console.error('[sweep] 执行失败：', e.message);
        logger.error('sweep 执行失败', { message: String(e && e.message || e) });
      })
      .finally(function () {
        sweepInFlight = false;
        sweepInFlightSince = 0;
        sweepStuckWarnedAt = 0;
      });
  }, INTERVAL_MS);
  timer.unref && timer.unref();
  return timer;
}

module.exports = {
  sweep,
  sweepOnce,
  start,
  approveFarmerCert,
  pushMessage,
  sweepGoodsQualification,
  /* 供启动横幅与安全自检读取「实际生效」的值，避免再拿 process.env 猜 */
  DEMO_AUTO_SHIP,
  DEMO_AUTO_CERT,
};

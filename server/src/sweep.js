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
const util = require('./util');
const fulfill = require('./fulfill');
const notify = require('./notify');
const orderState = require('./orderState');
const stockRollback = require('./stockRollback');

const AUTO_SHIP_AFTER_MS = 60 * 1000;
const AUTO_CERT_APPROVE_AFTER_MS = 20 * 1000;
const INTERVAL_MS = 3000;

const DEMO_AUTO_SHIP = process.env.XZ_DEMO_AUTO_SHIP !== 'false';
const DEMO_AUTO_CERT = process.env.XZ_DEMO_AUTO_CERT !== 'false';

/**
 * 本次进程启动时间：演示自动化只作用于「本次运行期间新产生」的数据，
 * 避免把历史种子订单（如留作演示的「待接单」单）在启动瞬间就自动推进掉。
 */
const STARTED_AT = Date.now();

/** 本轮超时取消需要释放的库存（提交前统一原子释放） */
let pendingRelease = [];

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
    pushMessage(d, order.userId, 'order', '订单状态更新', '订单 ' + order.orderNo + ' 已接单。');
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
    pushMessage(d, order.userId, 'order', '商家已发货', '订单 ' + order.orderNo + ' 已发货（演示快递），请注意查收。');
  }
}

/**
 * 推给当前登录用户（订单 / 认证这类由请求上下文驱动的场景）
 * 爱心值到账不走这里：它由 loveValue 触发，收件人是受益人而不是当前用户，
 * 见 notify.push()。
 */
function pushMessage(d, userId, type, title, content) {
  // sweep 是后台定时任务，没有请求上下文；多用户下必须按事件主体（订单/认证的主人）推送，
  // 原实现取「当前用户」在单用户时代凑巧等价，多用户会推错人
  notify.push(d, Number(userId) || 0, type, title, content);
}

/** ① / ③ / ④ */
function sweepOrdersAndCert(d, now) {
  let changed = false;

  d.orders.forEach(function (o) {
    if (o.status === 0 && now - o.createTime >= rules.CONST.ORDER_TIMEOUT_MS) {
      // 先落回滚流水再去释放：多个实例同时扫到这一单时，只有先写到的那次真正加库存
      const todo = stockRollback.plan(d, o.orderNo, o.items, 'timeout');
      if (todo.length) {
        pendingRelease.push({ items: todo, meta: { orderNo: o.orderNo, reason: 'timeout' } });
      }
      orderState.transition({ d: d }, o, orderState.STATUS.CLOSED, {
        triggerEnd: 'SYSTEM', operatorId: 0, remark: '超过 15 分钟未支付，系统自动取消',
      });
      o.cancelTime = o.createTime + rules.CONST.ORDER_TIMEOUT_MS;
      o._cancelReason = 'timeout';
      pushMessage(d, o.userId, 'order', '订单已自动取消', '订单 ' + o.orderNo + ' 超过 15 分钟未支付，已自动取消并释放库存。');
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

  const f = d.farmerSelf;
  if (DEMO_AUTO_CERT && f && f.certStatus === 0 && f.submitTime && f.submitTime >= STARTED_AT &&
      now - f.submitTime >= AUTO_CERT_APPROVE_AFTER_MS) {
    approveFarmerCert(d, '农户审核员', now);
    changed = true;
  }
  return changed;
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

  const removed = f.materials.filter(function (m) { return m.type !== 'farm_photo'; });
  f.materials = f.materials.filter(function (m) { return m.type === 'farm_photo'; });

  removed.forEach(function (m, i) {
    const adminRules = require('./adminRules');
    const log = adminRules.writeMaterialLog(d, { adminId: 3, name: auditorName }, f.farmerId, f.name, m.type);
    log.purpose = '助残农户认证一级审核';
    log.time = now - i * 60 * 1000;
    log.timeText = require('./util').formatTime(log.time, 'YYYY-MM-DD HH:mm');
  });

  pushMessage(d, f.userId, 'cert', '农户认证已通过', '「' + (f.name || '您的农场') + '」的助残农户认证已通过审核，证件材料已按合规要求删除。');
  require('./adminRules').pushAdminMessage(d, 'cert', '农户认证已通过', (f.name || '农户') + ' · 已短信通知农户', '/farmer');
}

/** ② 认证材料 24 小时保留期到期清理（合规 C-1） */
function sweepMaterialRetention(d, now) {
  let changed = false;
  d.farmerMaterials.forEach(function (m) {
    const base = m.auditTime || m.submitTime;
    if (!m.materialDeleted && base && now - base >= rules.CONST.MATERIAL_RETENTION_MS) {
      m.materialDeleted = true;
      m.materials = m.materials.filter(function (x) { return x.type === 'farm_photo'; });
      changed = true;
    }
  });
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
  // 批次 G：首单奖励 + 残友首单勋章（订单终态扫描，同样幂等）
  const orderGift = require('./orderGift');
  const g = orderGift.runDue(d);
  return !!(r.commission || r.referral || r.selfDeduct || r.buyBonus) || g;
}

/**
 * 自动分账（T6）：确认收货 + T+N 的订单按快照记账分账，挂起快照顺带补算
 */
function sweepSettlement(d, now) {
  const engine = require('./settlementEngine');
  const r = engine.runDue(d, now);
  return !!(r.recalc || r.settled || r.held);
}

function sweep() {
  const d = store.load();
  const now = Date.now();
  pendingRelease = [];
  const changed = sweepOrdersAndCert(d, now) || sweepMaterialRetention(d, now);
  const cChanged = sweepCommissionFreeze(d, now);
  const lChanged = sweepLoveValue(d, now);
  const sChanged = sweepSettlement(d, now);
  return { data: d, changed: changed || cChanged || lChanged || sChanged, release: pendingRelease };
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
        const result = await store.runInScope(function () { return sweep(); });
        // 超时取消的订单：库存在事务提交后原子释放
        if (result && result.release && result.release.length) {
          for (let i = 0; i < result.release.length; i++) {
            await store.releaseStock(result.release[i].items, result.release[i].meta);
          }
        }
        return true;
      } finally {
        await conn.query('SELECT RELEASE_LOCK(?)', ['xz_sweep']);
      }
    } finally {
      conn.release();
    }
  }
  const result = await store.runInScope(function () { return sweep(); });
  if (result && result.release && result.release.length) {
    for (let i = 0; i < result.release.length; i++) {
      await store.releaseStock(result.release[i].items, result.release[i].meta);
    }
  }
  return true;
}

function start() {
  const timer = setInterval(function () {
    sweepOnce().catch(function (e) {
      console.error('[sweep] 执行失败：', e.message);
    });
  }, INTERVAL_MS);
  timer.unref && timer.unref();
  return timer;
}

module.exports = { sweep, sweepOnce, start, approveFarmerCert, pushMessage };

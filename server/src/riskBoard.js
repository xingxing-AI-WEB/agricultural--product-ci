/**
 * 风控大盘与关联身份聚类（P2 批次 2026-12-01）
 *
 * 模块纪律
 * --------
 * 1. 纯查询 + 纯聚合：不写账、不落库、不 require loveValue（loveValue 会反过来
 *    在自捐拦截与捐赠落库处 require 本模块做接入 —— require 环会直接把服务打挂，
 *    所以本文件只允许 require merchantIdentity 这类「不反向依赖」的模块）。
 * 2. 所有函数容忍缺字段 / 空集合：这是读路径，任何字段缺失都必须返回空结果，
 *    绝不抛错（抛错会把看板/列表接口打成 500，风控看板挂掉等于风控失明）。
 *
 * 三个能力
 * --------
 * ① L5 关联身份聚类（linkedUserIdsOf / linkedFarmerIdsOf）：收款账户（换零钱
 *    的收款账号）与手机号（农户档案的联系电话）两条弱信号，把"可能是同一批人"
 *    的账号聚成一组，供自捐拦截扩大拦截面。它是**弱信号**：只用于拦截放量，
 *    不做放行判定（宁可多拦一次、由运营复核，不能误放一个自捐）。
 * ② 回捐闭环检测（detectDonationLoop）：捐赠落库后实时查 7 日内是否存在
 *    「A 捐给 B 的农户、B 又捐给 A 的农户」的双向对 —— 对敲刷单的典型形态。
 *    命中由调用方（loveValue）落 riskEvents，本模块只判定、不落库。
 * ③ 商户专项看板聚合（merchantBoardOf / boardSummary）：CR3 集中度、自捐拦截数、
 *    回捐闭环数、出金率、捐赠-订单回流、新号捐赠占比，供 B 端风控大盘消费。
 */

const merchantIdentity = require('./merchantIdentity');

/* 阈值集中在本文件顶部（注释：将来要运营可调，进 settlementConfig 配置层，
 * 不要散落在聚合函数里 —— 调一个阈值要改八处的话，运营一定会改成"不调"）。 */
const BOARD_THRESHOLDS = {
  CR3_YELLOW: 60,    // CR3 ≥ 60% → 黄：关注
  CR3_RED: 85,       // CR3 ≥ 85% → 红：冻结公示 + 人工复核
  LOOP_WINDOW_DAYS: 7,      // 回捐闭环检测窗口（天）
  CASHOUT_WINDOW_DAYS: 30,  // 出金率统计窗口（天）
  NEW_ACC_HOURS: 24,        // "新号"判定：该用户最早一条爱心值流水距今 < 24h
};

/** 把全库统一的 createTime 字符串（YYYY-MM-DD HH:mm:ss）解析成毫秒；非法值返回 0 */
function tsOf(str) {
  const t = Date.parse(String(str || '').replace(/-/g, '/'));
  return Number.isFinite(t) ? t : 0;
}

/** 收款账户归一：去首尾空格 + 小写（不同用户可能填 "6222..." / " 6222..."，不归一就聚不上） */
function normAccount(v) {
  return String(v || '').trim().toLowerCase();
}

/** 手机号归一：只留数字（用户可能填 "138 0000 0000"） */
function normPhone(v) {
  return String(v || '').replace(/\D/g, '');
}

/** 当前时间往前 n 天的毫秒边界 */
function windowStart(days) {
  return Date.now() - Number(days) * 86400000;
}

/**
 * 用户的经营归属农户集合（不含 L5 关联）：
 * 店主直绑（farmers.user_id）+ farmerSelf 历史单例 + 代管链（merchantMembers）。
 * 全部复用 merchantIdentity.resolve —— 「谁是店主」只有它一个口径，这里重写一遍
 * 早晚会和它分叉（分叉的后果是自捐拦截漏人）。
 */
function ownerFarmerIdsOf(d, userId) {
  const out = new Set();
  try {
    const who = merchantIdentity.resolve(d, Number(userId || 0));
    if (who && who.farmer && Number(who.farmer.farmerId || 0)) {
      out.add(Number(who.farmer.farmerId));
    }
  } catch (e) {
    // 身份解析异常按"无归属"返回：拦截是增量防线，不能变成新故障点
  }
  return out;
}

/**
 * L5 关联用户集合（含自己）。
 *
 * 两条聚类信号：
 *  ① 收款账户：d.loveExchanges 中 payeeAccount 非空、且与该用户任一笔兑换单
 *     的收款账号（归一后）相同的所有 userId —— 同一张收款卡的账号大概率是
 *     同一主体/关联主体（自捐洗转的常见落点）；
 *  ② 手机号：该用户经营归属农户的联系电话，与 d.farmers 中其他农户联系电话
 *     相同 → 那些农户绑定的用户并入关联组（users 表本身没有手机号字段，
 *     手机号只存在于农户档案，所以走农户侧）。
 *
 * 为什么这是弱信号而不是判定：收款账户相同可能是一家人共用一张卡，误拦一次
 * 的代价是运营复核一条；漏拦一次的代价是自捐洗转得逞。两害相权取其重。
 */
function linkedUserIdsOf(d, userId) {
  const out = new Set();
  const uid = Number(userId || 0);
  if (!uid) return out;
  out.add(uid);

  /* ① 收款账户聚类 */
  const mine = (d.loveExchanges || []).filter(function (x) {
    return Number(x.userId) === uid && normAccount(x.payeeAccount);
  });
  const mineAccounts = {};
  mine.forEach(function (x) {
    const k = normAccount(x.payeeAccount);
    mineAccounts[k] = true;
  });
  if (Object.keys(mineAccounts).length) {
    (d.loveExchanges || []).forEach(function (x) {
      const k = normAccount(x.payeeAccount);
      if (k && mineAccounts[k] && Number(x.userId) !== uid) {
        out.add(Number(x.userId || 0));
      }
    });
  }

  /* ② 手机号聚类（经农户档案） */
  const myPhones = {};
  ownerFarmerIdsOf(d, uid).forEach(function (fid) {
    const f = (d.farmers || []).filter(function (x) { return Number(x.farmerId) === fid; })[0];
    const p = normPhone(f && f.phone);
    if (p) myPhones[p] = true;
  });
  if (Object.keys(myPhones).length) {
    (d.farmers || []).forEach(function (f) {
      const p = normPhone(f && f.phone);
      if (p && myPhones[p] && Number(f.farmerId || 0)) {
        const bound = Number(f.userId || 0);
        if (bound && bound !== uid) out.add(bound);
      }
    });
  }

  return out;
}

/**
 * L5 关联用户各自的经营归属农户（并入自捐拦截的 relatedFarmerIdsOf 使用）。
 *
 * 注意只做"并入"，不做放行判定：关联用户的所有者农户也纳入拦截面，
 * 覆盖「同一张收款卡的两个账号互相捐赠」这种自捐变体。
 */
function linkedFarmerIdsOf(d, userId) {
  const out = new Set();
  linkedUserIdsOf(d, userId).forEach(function (u) {
    ownerFarmerIdsOf(d, u).forEach(function (fid) { out.add(fid); });
    // 关联用户本身作为农户自绑定的档案（farmers.user_id 直接命中）
    (d.farmers || []).forEach(function (f) {
      if (Number(f.userId || 0) === u && Number(f.farmerId || 0)) out.add(Number(f.farmerId));
    });
  });
  return out;
}

/**
 * 回捐闭环检测（捐赠落库后实时调用，监控语义：命中不阻断捐赠）。
 *
 * 判定：本次捐赠是「用户 A → 农户 F」且 F.user_id = B。若近 LOOP_WINDOW_DAYS 天内
 * 存在「用户 B → 农户 F2」且 F2.user_id = A 的捐赠，则构成双向回捐对（对敲刷单
 * 的典型形态：A 给 B 的店充量、B 再给 A 的店充量，双方公示互刷）。
 *
 * 返回 { loop:true, userA, userB, farmerId } 或 null。只扫 d.donations，
 * 量级说明：捐赠是低频资金出口，全量扫描在十万行以内毫秒级，将来量级上来
 * 再加捐赠人-农户倒排索引（本函数的调用方在每次捐赠时调用，是 O(N) 全扫，
 * 注释留在这里避免后来者误以为可以无条件全扫）。
 */
function detectDonationLoop(d, donation) {
  const src = donation || {};
  const userA = Number(src.userId || 0);
  const targetFarmerId = Number(src.targetFarmerId || 0);
  if (!userA || !targetFarmerId) return null;

  const target = (d.farmers || []).filter(function (x) {
    return Number(x.farmerId) === targetFarmerId;
  })[0];
  const userB = Number(target && target.userId || 0);
  if (!userB || userB === userA) return null; // 自捐不构成"回捐对"（那是自捐拦截的事）

  // A 的归属农户（自己捐给自己农户的情况已被上面的 userB!==userA 挡住大半，
  // 这里取 A 经营归属的农户集合，B 捐给其中任一即构成回捐）
  const farmersOfA = ownerFarmerIdsOf(d, userA);
  if (!farmersOfA.size) return null;

  const start = windowStart(BOARD_THRESHOLDS.LOOP_WINDOW_DAYS);
  const donations = d.donations || [];
  for (let i = 0; i < donations.length; i++) {
    const x = donations[i];
    if (Number(x.userId) !== userB) continue;
    const ts = tsOf(x.createTime);
    if (!ts || ts < start) continue; // 只认窗口内
    const targetId = Number(x.targetFarmerId || 0);
    if (targetId && farmersOfA.has(targetId)) {
      return { loop: true, userA: userA, userB: userB, farmerId: targetFarmerId };
    }
  }
  return null;
}

/** 该用户（或关联用户）在窗口内已打款的换零钱爱心值个数合计 */
function cashoutUsedOf(d, userId, windowDays) {
  const uid = Number(userId || 0);
  if (!uid) return 0;
  const start = windowStart(windowDays);
  let total = 0;
  (d.loveExchanges || []).forEach(function (x) {
    if (Number(x.userId) !== uid) return;
    if (Number(x.status) !== 1) return; // 只有已打款的才算真实出金
    const ts = tsOf(x.createTime);
    if (!ts || ts < start) return;
    total += Number(x.loveAmount || 0);
  });
  return total;
}

/**
 * 商户专项看板行（merchantFarmerId = 商户经营归属的农户）。
 *
 * 所有指标都是"该商户相关"口径，聚合只读，缺数据返回 0/false，不抛错。
 */
function merchantBoardOf(d, merchantFarmerId) {
  const fid = Number(merchantFarmerId || 0);
  const out = {
    merchantId: fid,
    name: '',
    cr3: 0,
    cr3Text: '0%',
    selfDonateBlocks: 0,
    donateLoopCount: 0,
    cashoutRatio: 0,
    cashoutRatioText: '0%',
    donationOrderReflux: false,
    newAccDonateRatio: 0,
    newAccDonateRatioText: '0%',
    level: 'green',
  };
  if (!fid) return out;

  const farmer = (d.farmers || []).filter(function (x) { return Number(x.farmerId) === fid; })[0];
  out.name = (farmer && farmer.name) || '';

  /* ① CR3：定向该农户的捐赠，按捐赠人聚合爱心值个数，前 3 名之和 / 总数。
   *    公共池捐赠（targetProjectId>0 且无农户）不计入本商户 —— 那是平台公益池，
   *    不属于任何商户的受赠面。 */
  const donorLove = {};
  let totalLove = 0;
  (d.donations || []).forEach(function (x) {
    if (Number(x.targetFarmerId || 0) !== fid) return;
    const u = Number(x.userId || 0);
    if (!u) return;
    donorLove[u] = (donorLove[u] || 0) + Number(x.loveAmount || 0);
    totalLove += Number(x.loveAmount || 0);
  });
  if (totalLove > 0) {
    const ranked = Object.keys(donorLove).map(function (k) {
      return { userId: Number(k), love: donorLove[k] };
    }).sort(function (a, b) { return b.love - a.love; });
    const top3 = ranked.slice(0, 3).reduce(function (s, x) { return s + x.love; }, 0);
    out.cr3 = Math.round(top3 / totalLove * 100);
    out.cr3Text = out.cr3 + '%';
  }

  /* ② 自捐拦截数：riskEvents 中定向该农户的拦截行 */
  out.selfDonateBlocks = (d.riskEvents || []).filter(function (x) {
    return Number(x.targetFarmerId || 0) === fid;
  }).length;

  /* ③ 回捐闭环数：riskEvents 中 DONATE_LOOP 且落库时指向该农户的行 */
  out.donateLoopCount = (d.riskEvents || []).filter(function (x) {
    if (String(x.rule || '') !== 'DONATE_LOOP') return false;
    return Number(x.targetFarmerId || 0) === fid;
  }).length;

  /* ④ 出金率：该商户相关用户（经营归属 + L5 关联）近 CASHOUT_WINDOW_DAYS
   *    已打款的换零钱折算金额 / 同期爱心值入账折算金额。除零为 0。 */
  const users = new Set();  (d.farmers || []).forEach(function (f) {
    if (Number(f.farmerId) === fid && Number(f.userId || 0)) users.add(Number(f.userId));
  });
  users.forEach(function (u) {
    linkedUserIdsOf(d, u).forEach(function (v) { users.add(v); });
  });
  let paidFen = 0;
  let inFen = 0;
  const start = windowStart(BOARD_THRESHOLDS.CASHOUT_WINDOW_DAYS);
  users.forEach(function (u) {
    (d.loveExchanges || []).forEach(function (x) {
      if (Number(x.userId) !== u || Number(x.status) !== 1) return;
      const ts = tsOf(x.createTime);
      if (!ts || ts < start) return;
      paidFen += Number(x.amountFen || 0);
    });
    (d.loveTransactions || []).forEach(function (t) {
      if (Number(t.userId) !== u || Number(t.direction) !== 1) return;
      const ts = tsOf(t.createTime);
      if (!ts || ts < start) return;
      inFen += Number(t.baseFen || 0);
    });
  });
  if (inFen > 0) {
    const ratio = Math.round(paidFen / inFen * 100);
    out.cashoutRatio = ratio;
    out.cashoutRatioText = ratio + '%';
  }

  /* ⑤ 捐赠-订单回流：近 7 日定向该商户的捐赠中，是否存在捐赠人同期下单
   *    且订单行含该农户的商品 —— "买-捐"组合是刷单的常见组合形态。 */
  const start7 = windowStart(7);
  (d.donations || []).forEach(function (x) {
    if (Number(x.targetFarmerId || 0) !== fid) return;
    const donor = Number(x.userId || 0);
    if (!donor) return;
    const ts = tsOf(x.createTime);
    if (!ts || ts < start7) return;
    const hit = (d.orders || []).some(function (o) {
      if (Number(o.userId || 0) !== donor) return false;
      const ot = tsOf(o.createTime);
      if (!ot || ot < start7) return false;
      return (o.items || []).some(function (it) {
        return Number(it.farmerId || 0) === fid;
      });
    });
    if (hit) out.donationOrderReflux = true;
  });

  /* ⑥ 新号捐赠占比：定向该商户的捐赠中，捐赠人"注册 < 24h"的占比。
   *    用户表没有注册时间字段，用该用户最早一条爱心值流水时间代理（流水是
   *    账号产生资产的最早可观测事件，口径注释留在这里：真要精确需给
   *    mp_users 加注册时间列，P2 先用代理口径并在看板标注）。 */
  const start24 = Date.now() - BOARD_THRESHOLDS.NEW_ACC_HOURS * 3600000;
  let newCount = 0;
  let countAll = 0;
  (d.donations || []).forEach(function (x) {
    if (Number(x.targetFarmerId || 0) !== fid) return;
    const donor = Number(x.userId || 0);
    if (!donor) return;
    countAll += 1;
    const firstTx = (d.loveTransactions || []).filter(function (t) {
      return Number(t.userId) === donor;
    }).map(function (t) { return tsOf(t.createTime); })
      .sort(function (a, b) { return a - b; })[0];
    if (firstTx && firstTx > start24) newCount += 1;
  });
  if (countAll > 0) {
    out.newAccDonateRatio = Math.round(newCount / countAll * 100);
    out.newAccDonateRatioText = out.newAccDonateRatio + '%';
  }

  /* 分级：CR3 是主信号；有回捐闭环记录直接升红（对敲是已发生的实质风险，
   * 不是"偏高"的观察项）。 */
  if (out.donateLoopCount > 0 || out.cr3 >= BOARD_THRESHOLDS.CR3_RED) out.level = 'red';
  else if (out.cr3 >= BOARD_THRESHOLDS.CR3_YELLOW) out.level = 'yellow';
  return out;
}

/**
 * 全平台汇总（B 端风控大盘头部 KPI）。
 * 为什么必须后端算：前端拉全量在本地求和，数据量上来后数字会静默偏小，
 * 看起来正常但已经是错的 —— 比报错更难发现（P1 勾稽接口同款教训）。
 */
function boardSummary(d) {
  const merchants = [];
  (d.farmers || []).forEach(function (f) {
    if (!Number(f.farmerId || 0)) return;
    const row = merchantBoardOf(d, f.farmerId);
    if (row.selfDonateBlocks > 0 || row.donateLoopCount > 0 || row.cr3 > 0 ||
        row.donationOrderReflux || row.newAccDonateRatio > 0) {
      merchants.push(row);
    }
  });
  const rows = merchants.length ? merchants : (d.farmers || []).map(function (f) {
    return merchantBoardOf(d, Number(f.farmerId || 0));
  }).filter(function (r) { return r.merchantId > 0; });

  let totalDonationFen = 0;
  (d.donations || []).forEach(function (x) {
    totalDonationFen += Number(x.amountFen || 0);
  });
  const totalLoops = (d.riskEvents || []).filter(function (x) {
    return String(x.rule || '') === 'DONATE_LOOP';
  }).length;
  const totalSelfBlocks = (d.riskEvents || []).filter(function (x) {
    return String(x.type || '') === 'self_donation';
  }).length;
  const redCount = rows.filter(function (r) { return r.level === 'red'; }).length;
  const yellowCount = rows.filter(function (r) { return r.level === 'yellow'; }).length;

  return {
    merchantCount: rows.length,
    redCount: redCount,
    yellowCount: yellowCount,
    totalDonationFen: totalDonationFen,
    totalDonationYuan: Math.round(totalDonationFen / 100),
    totalSelfBlocks: totalSelfBlocks,
    totalLoops: totalLoops,
    merchants: rows,
  };
}

module.exports = {
  BOARD_THRESHOLDS: BOARD_THRESHOLDS,
  linkedUserIdsOf: linkedUserIdsOf,
  linkedFarmerIdsOf: linkedFarmerIdsOf,
  detectDonationLoop: detectDonationLoop,
  merchantBoardOf: merchantBoardOf,
  boardSummary: boardSummary,
  // 供测试与看板下钻复用
  tsOf: tsOf,
};

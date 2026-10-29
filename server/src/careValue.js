/**
 * 关爱他一下（完整版，2026-10-29 构思拍板 docs/specs/关爱他一下-交互构思-v1.md）
 *
 * 口径：
 *  - 关爱 = 轻量关怀动作，**不与**分销佣金、爱心值发放挂钩（防刷量套利红线）
 *  - 同一用户对同一农户每天限关爱 1 次（自然日按 Asia/Shanghai 计算，防刷）
 *  - 关爱即静默关注（follows 集合），对齐拍板「保留关注、持续关爱」
 *  - 展示口径「累计关爱人数」= 去重用户数；myTotal = 我给 TA 的累计关爱次数
 *  - 用户**首次关爱**（跨任何农户）自动发「爱心关爱证书」（幂等 refNo = 关爱编号）
 */

const certificate = require('./certificate');
const util = require('./util');

/** 集合兜底（与 loveValue 同款写法） */
function logsOf(d) {
  if (!d.careLogs) d.careLogs = [];
  return d.careLogs;
}

function followsOf(d) {
  if (!d.follows) d.follows = [];
  return d.follows;
}

/** 自然日（UTC+8）：跨天的防刷以北京时间为准，不受服务器时区影响 */
function shanghaiDate(ts) {
  return new Date(ts + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function farmerNameOf(d, farmerId) {
  const f = (d.farmers || []).filter(function (x) { return Number(x.farmerId) === Number(farmerId); })[0];
  return f ? (f.name || '') : '';
}

/** 某农户的关爱统计：careTotal=去重关爱人数，careCount=累计关爱次数 */
function statsOf(d, farmerId) {
  const logs = logsOf(d).filter(function (x) { return Number(x.farmerId) === Number(farmerId); });
  const users = {};
  logs.forEach(function (x) { users[x.userId] = 1; });
  return { careTotal: Object.keys(users).length, careCount: logs.length };
}

/** 关爱汇总（C 端故事页用） */
function summaryOf(d, farmerId, userId) {
  if (!farmerId) {
    return { farmerId: 0, careTotal: 0, careCount: 0, myTotal: 0, caredToday: false, followed: false };
  }
  const uid = Number(userId || 0);
  const now = Date.now();
  const today = shanghaiDate(now);
  const logs = logsOf(d).filter(function (x) {
    return Number(x.farmerId) === Number(farmerId) && Number(x.userId) === uid;
  });
  const followed = followsOf(d).some(function (x) {
    return Number(x.userId) === uid && Number(x.farmerId) === Number(farmerId);
  });
  const stat = statsOf(d, farmerId);
  return {
    farmerId: Number(farmerId),
    careTotal: stat.careTotal,
    careCount: stat.careCount,
    myTotal: logs.length,
    caredToday: logs.some(function (x) { return x.careDate === today; }),
    followed: followed,
    serverTime: now,
  };
}

/**
 * 关爱（写操作）：每日一次 + 静默关注 + 首次关爱发证书。
 * @returns {object} careNo / first / careTotal / myTotal / certNo(首次时)
 */
function care(d, userId, farmerId, now) {
  const uid = Number(userId || 0);
  const fid = Number(farmerId || 0);
  if (!fid) throw bizError40001('缺少农户参数');
  const farmerName = farmerNameOf(d, fid) ||
    (d.farmerSelf && Number(d.farmerSelf.farmerId) === fid ? d.farmerSelf.name : '');
  if (!farmerName) throw bizError40001('农户不存在或已下架');

  const ts = Number(now || Date.now());
  const today = shanghaiDate(ts);
  const logs = logsOf(d);

  // 防刷：同一用户同一农户每天 1 次
  const dup = logs.some(function (x) {
    return Number(x.userId) === uid && Number(x.farmerId) === fid && x.careDate === today;
  });
  if (dup) {
    const stat = statsOf(d, fid);
    const mine = logs.filter(function (x) {
      return Number(x.userId) === uid && Number(x.farmerId) === fid;
    });
    return {
      ok: false, reason: 'daily_done', farmerName: farmerName,
      careTotal: stat.careTotal, myTotal: mine.length,
      caredToday: true, followed: true,
    };
  }

  const maxId = logs.reduce(function (m, x) { return Math.max(m, Number(x.id) || 0); }, 0);
  const id = maxId + 1;
  const careNo = 'CARE-' + String(id).padStart(6, '0');
  const rec = {
    id: id,
    userId: uid,
    farmerId: fid,
    careDate: today,
    careNo: careNo,
    createTime: util.formatTime(ts, 'YYYY-MM-DD HH:mm:ss'),
  };
  logs.push(rec);

  // 静默关注：关爱即关注（已关注不重复插入）
  const follows = followsOf(d);
  const alreadyFollowed = follows.some(function (x) {
    return Number(x.userId) === uid && Number(x.farmerId) === fid;
  });
  if (!alreadyFollowed) {
    follows.push({
      id: follows.reduce(function (m, x) { return Math.max(m, Number(x.id) || 0); }, 0) + 1,
      userId: uid,
      farmerId: fid,
      followTime: ts,
    });
  }

  // 首次关爱（跨任何农户）：发「爱心关爱证书」，发证失败不阻断关爱
  const first = !logs.some(function (x) { return Number(x.userId) === uid && Number(x.id) !== id; });
  let certNo = null;
  if (first) {
    const cert = certificate.issueCertificate(d, {
      userId: uid,
      type: 4,
      refNo: careNo,
      title: '关爱「' + farmerName + '」· 爱心关爱',
    });
    if (cert) certNo = cert.certNo;
  }

  const stat = statsOf(d, fid);
  return {
    ok: true,
    careNo: careNo,
    first: first,
    farmerName: farmerName,
    careTotal: stat.careTotal,
    careCount: stat.careCount,
    myTotal: logs.filter(function (x) {
      return Number(x.userId) === uid && Number(x.farmerId) === fid;
    }).length,
    caredToday: true,
    followed: true,
    certNo: certNo,
  };
}

/** 农户收到的关爱人数（农户中心 / 她的店用） */
function receivedOf(d, farmerId) {
  return statsOf(d, farmerId).careTotal;
}

function bizError40001(msg) {
  const e = new Error(msg);
  e.code = 40001;
  e.status = 400;
  return e;
}

module.exports = {
  summaryOf: summaryOf,
  care: care,
  statsOf: statsOf,
  receivedOf: receivedOf,
};

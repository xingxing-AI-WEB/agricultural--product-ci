/**
 * 关爱他一下（完整版，2026-10-29 构思拍板 docs/specs/关爱他一下-交互构思-v1.md）
 *
 * 口径：
 *  - 关爱 = 轻量关怀动作，**不与**分销佣金、爱心值发放挂钩（防刷量套利红线）
 *  - 同一用户对同一农户每天限关爱 1 次（自然日按 Asia/Shanghai 计算，防刷）
 *  - 关爱即静默关注（follows 集合），对齐拍板「保留关注、持续关爱」
 *  - 展示口径「累计关爱人数」= 去重用户数；myTotal = 我给 TA 的累计关爱次数
 *  - 2026-11-02 起：关爱**不再发证**，证书体系只保留捐赠证书
 */

const util = require('./util');
const medal = require('./medal');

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

/** 农户是否允许把「关爱者头像」展示给别人（缺省可见，显式 false 才隐藏） */
function careListVisibleOf(d, farmerId) {
  const f = (d.farmers || []).filter(function (x) { return Number(x.farmerId) === Number(farmerId); })[0];
  if (f) return f.careListVisible !== false && f.careListVisible !== 0;
  const self = d.farmerSelf;
  if (self && Number(self.farmerId) === Number(farmerId)) {
    return self.careListVisible !== false && self.careListVisible !== 0;
  }
  return true;
}

/**
 * 昵称脱敏：只留首字与末字，中间打码。
 *
 * 口径必须与 rules.maskNickname（「谁支持了我」定向捐赠公示）一致 ——
 * 同一页面上两种脱敏格式会让人以为其中一个是 bug。
 * 这里不 require('./rules')：rules 为了避开依赖环已经内联了关爱统计，
 * 反向再引一次会把环补上。两处算法改动必须同步。
 */
function maskNickname(name) {
  const n = String(name == null ? '' : name).trim() || '爱心用户';
  const chars = Array.from(n);
  if (chars.length <= 2) return chars[0] + '**';
  return chars[0] + '**' + chars[chars.length - 1];
}

/** careLogs.createTime 是 'YYYY-MM-DD HH:mm:ss' 字符串，按本地时区解析；失败给 0 */
function tsOf(rec) {
  if (!rec) return 0;
  if (Number(rec.createTime)) return Number(rec.createTime); // 兼容直接存时间戳的旧数据
  const s = String(rec.createTime || '').replace(/-/g, '/');
  const t = s ? Date.parse(s) : NaN;
  return Number.isFinite(t) ? t : 0;
}

/** 关爱时间文案：今天给 HH:mm，昨天给「昨天」，更早给 MM-DD */
function timeTextOf(ts, now) {
  if (!ts) return '';
  const n = now || Date.now();
  const d = new Date(ts);
  const today = new Date(n);
  const pad = function (x) { return x < 10 ? '0' + x : String(x); };
  const sameDay = d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  if (sameDay) return pad(d.getHours()) + ':' + pad(d.getMinutes());
  const y = new Date(n);
  y.setDate(y.getDate() - 1);
  const isYesterday = d.getFullYear() === y.getFullYear() &&
    d.getMonth() === y.getMonth() && d.getDate() === y.getDate();
  if (isYesterday) return '昨天';
  return pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

/**
 * 最近关爱者（按人合并、时间倒序）
 *
 * 去重按 userId：同一用户重复关爱只留最近一次，避免列表被一个人刷满。
 * 排序用记录自增 id 而不是 createTime —— 同一天多条时字符串时间戳精度不够，
 * id 单调递增才是真正可靠的时序。
 */
function recentCarersOf(d, farmerId, limit, now) {
  const fid = Number(farmerId) || 0;
  const lim = Math.max(1, Math.min(50, Number(limit) || 5));
  if (!fid) return [];
  const usersById = {};
  (d.users || []).forEach(function (u) { usersById[Number(u.userId)] = u; });

  const latestByUser = {};
  logsOf(d).forEach(function (x) {
    if (Number(x.farmerId) !== fid) return;
    const uid = Number(x.userId) || 0;
    const prev = latestByUser[uid];
    if (!prev || Number(x.id) > Number(prev.id)) latestByUser[uid] = x;
  });

  return Object.keys(latestByUser)
    .map(function (k) { return latestByUser[k]; })
    .sort(function (a, b) { return Number(b.id) - Number(a.id); })
    .slice(0, lim)
    .map(function (x) {
      const u = usersById[Number(x.userId)] || {};
      return {
        userId: Number(x.userId),
        // 昵称与头像只下发脱敏结果，前端拿不到原始昵称
        nickname: maskNickname(u.nickname || ''),
        avatar: u.avatar || '',
        // 头像勋章角标：荣誉是公开信息，和抖音一样挂在头像上
        medal: medal.summaryOf(d, 'user', Number(x.userId)),
        timeText: timeTextOf(tsOf(x), now),
        // 前端用来自查「这条是不是我自己」，我的关爱不必再展示给我看
        mine: false,
      };
    });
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
  const visible = careListVisibleOf(d, farmerId);
  const carers = recentCarersOf(d, farmerId, 5, now);
  return {
    farmerId: Number(farmerId),
    careTotal: stat.careTotal,
    careCount: stat.careCount,
    myTotal: logs.length,
    caredToday: logs.some(function (x) { return x.careDate === today; }),
    followed: followed,
    /**
     * 「谁关爱了他」：给故事页 / 农户主页的头像列表用。
     * 被关爱者关掉展示时，list 置空但 total 仍保留 ——
     * 「已有 N 人关爱」这个数字对公益透明性有意义，头像才涉及隐私。
     */
    carers: {
      list: visible ? carers : [],
      total: stat.careTotal,
      hidden: !visible,
    },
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

  // 2026-11-02：关爱不再发「爱心关爱证书」（产品口径只保留捐赠证书），
  // 首次关爱只回 first 标记，供前端提示「你是第一个关心 TA 的人」。
  const first = !logs.some(function (x) { return Number(x.userId) === uid && Number(x.id) !== id; });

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
  recentCarersOf: recentCarersOf,
  careListVisibleOf: careListVisibleOf,
  maskNickname: maskNickname,
};

/**
 * 协议同意记录（agreement_consents 集合的读写封装）
 *
 * 设计要点：
 *  1) **只增不改**：每次重新同意写一条新行，不做 UPDATE 覆盖 ——
 *     合规场景要能回答「他在 11 月同意的是哪一版」，覆盖就答不了。
 *  2) 撤回 ≠ 删除：`revoked=1` + `revoke_time` 标记，记录本身保留。
 *  3) 「当前生效的同意」= 该用户 create_time 最大的那条（且未撤回）。
 *  4) 版本指纹由服务端 agreementDocs 定义，不信任前端上报。
 */
const agreementDocs = require('./agreementDocs');

/** 取某用户最新一条同意记录（不管是否撤回） */
function latestOf(d, userId) {
  const uid = Number(userId || 0);
  if (!uid) return null;
  const rows = (d.agreementConsents || []).filter(function (r) {
    return Number(r.userId) === uid;
  });
  if (!rows.length) return null;
  return rows.reduce(function (a, b) {
    return Number(b.createTime || 0) >= Number(a.createTime || 0) ? b : a;
  });
}

/** 该用户当前是否已同意最新版（撤回的不算） */
function isConsented(d, userId) {
  const latest = latestOf(d, userId);
  if (!latest) return false;
  if (Number(latest.revoked) === 1) return false;
  return !agreementDocs.needsReconsent(latest.bundleVersion);
}

/**
 * 记录一次同意。
 * @param {object} d 数据库
 * @param {object} opts { userId, source, scene, ip, ua }
 * @returns {object} 新建的记录
 */
function record(d, opts) {
  const o = opts || {};
  if (!d.agreementConsents) d.agreementConsents = [];
  const now = Date.now();
  const id = (d.agreementConsents.reduce(function (max, r) {
    return Math.max(max, Number(r.consentId || 0));
  }, 0)) + 1;
  const row = {
    consentId: id,
    userId: Number(o.userId || 0),
    // 版本一律取服务端当前值（不信任前端上报）
    bundleVersion: agreementDocs.currentBundleVersion(),
    versionsJson: JSON.stringify(agreementDocs.currentSnapshot()),
    source: String(o.source || 'mp').slice(0, 24),
    scene: String(o.scene || '').slice(0, 32),
    ip: String(o.ip || '').slice(0, 64),
    ua: String(o.ua || '').slice(0, 255),
    revoked: 0,
    revokeTime: 0,
    createTime: now,
  };
  d.agreementConsents.push(row);
  return row;
}

/**
 * 撤回同意（用户在小程序里点「撤回授权」时调用）。
 * 只标记最新一条未撤回的记录，不删任何行。
 * @returns {object|null} 被撤回的记录；没有可撤回的记录时返回 null
 */
function revoke(d, userId) {
  const uid = Number(userId || 0);
  if (!uid) return null;
  const rows = (d.agreementConsents || [])
    .filter(function (r) { return Number(r.userId) === uid && Number(r.revoked) !== 1; })
    .sort(function (a, b) { return Number(b.createTime || 0) - Number(a.createTime || 0); });
  if (!rows.length) return null;
  const row = rows[0];
  row.revoked = 1;
  row.revokeTime = Date.now();
  return row;
}

/**
 * 下发给前端的同意状态。
 * @returns {{consented:boolean, bundleVersion:string, consentedVersion:string,
 *            needsReconsent:boolean, consentTime:number, revoked:boolean}}
 */
function statusOf(d, userId) {
  const latest = latestOf(d, userId);
  const cur = agreementDocs.currentBundleVersion();
  if (!latest) {
    return {
      consented: false,
      bundleVersion: cur,
      consentedVersion: '',
      needsReconsent: true,
      consentTime: 0,
      revoked: false,
    };
  }
  const revoked = Number(latest.revoked) === 1;
  return {
    consented: !revoked && !agreementDocs.needsReconsent(latest.bundleVersion),
    bundleVersion: cur,
    consentedVersion: latest.bundleVersion || '',
    // 撤回后也算「需要重新同意」，否则撤回没有实际效果
    needsReconsent: revoked || agreementDocs.needsReconsent(latest.bundleVersion),
    consentTime: Number(latest.createTime || 0),
    revoked: revoked,
  };
}

/** 运营端列表：按用户/版本/时间过滤，时间倒序 */
function list(d, query) {
  const q = query || {};
  let rows = (d.agreementConsents || []).slice();
  if (q.userId !== undefined && q.userId !== '' && q.userId !== null) {
    rows = rows.filter(function (r) { return Number(r.userId) === Number(q.userId); });
  }
  if (q.bundleVersion) {
    rows = rows.filter(function (r) { return String(r.bundleVersion || '') === String(q.bundleVersion); });
  }
  if (Number(q.onlyRevoked) === 1) {
    rows = rows.filter(function (r) { return Number(r.revoked) === 1; });
  }
  if (q.startTime) {
    const s = Number(q.startTime);
    rows = rows.filter(function (r) { return Number(r.createTime || 0) >= s; });
  }
  if (q.endTime) {
    const e = Number(q.endTime);
    rows = rows.filter(function (r) { return Number(r.createTime || 0) <= e; });
  }
  rows.sort(function (a, b) { return Number(b.createTime || 0) - Number(a.createTime || 0); });
  return rows;
}

/** 统计（运营端看板用）：总同意数 / 当前版本同意数 / 已撤回数 */
function summary(d) {
  const rows = d.agreementConsents || [];
  const cur = agreementDocs.currentBundleVersion();
  let current = 0;
  let revoked = 0;
  const byUser = {};
  rows.forEach(function (r) {
    if (Number(r.revoked) === 1) revoked += 1;
    else if (String(r.bundleVersion || '') === cur) current += 1;
    const uid = Number(r.userId || 0);
    if (uid) byUser[uid] = true;
  });
  return {
    total: rows.length,
    currentVersion: current,
    revoked: revoked,
    users: Object.keys(byUser).length,
    bundleVersion: cur,
  };
}

module.exports = {
  latestOf: latestOf,
  isConsented: isConsented,
  record: record,
  revoke: revoke,
  statusOf: statusOf,
  list: list,
  summary: summary,
};

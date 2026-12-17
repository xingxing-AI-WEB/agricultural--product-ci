/**
 * 爱心捐赠协议（L4）：版本定义 + 签署留档
 *
 * 为什么要单独一份，而不是复用 agreementConsents（平台条款 bundle）：
 *   平台条款同意的是「使用这个平台」；捐赠协议同意的是「把这笔资产无偿捐出去、不可撤回」。
 *   监管问询 / 用户纠纷时问的是「他捐这笔之前，有没有单独同意过捐赠协议、同意的是哪一版」，
 *   混在整套 bundle 里答不了这个问题。
 *
 * 三条硬约束：
 *   ① **只增不改**：每次签署写一条新行，撤回只置 revoked=1，记录本身不删
 *      —— 与 agreementConsents 同一个合规原则：能回答「当时的版本是什么」。
 *   ② 版本号由服务端定义（VERSION 常量），**不信任前端上报**：前端只展示正文，
 *      版本永远取当前服务端值写入，否则客户端改一行代码就能伪造「我已同意 v9」。
 *   ③ 签署是捐赠的**前置条件**，但只拦「没有有效签署」的情况；老用户历史捐赠不回填，
 *      也不因协议升级而拒捐（升级时不强制重签，避免伤到捐赠主流程）——
 *      这一点与平台条款不同：条款升级会拦登录，捐赠协议升级不拦捐赠。
 */

const util = require('./util');

/** 当前生效版本。改正文且改变义务/权利时必须升版号（与小程序 pages/love-agreement 同步） */
const VERSION = 'v1.0';

/** 协议正文（服务端唯一定义，C 端渲染；运营端留档展示同一份） */
const TITLE = '爱心捐赠协议';

const SECTIONS = [
  {
    key: 'nature',
    title: '一、捐赠性质',
    body: '你在此确认：本次捐出的爱心值是你在平台内通过卖货回馈、推荐奖励等途径合法获得的虚拟权益，' +
      '捐赠系**无偿、自愿**行为，不构成任何形式的购买、投资或对价交换。捐赠完成后爱心值即从你的账户扣除，' +
      '并转入平台公益池或定向农户账户。',
  },
  {
    key: 'irrevocable',
    title: '二、不可撤回',
    body: '捐赠一经提交即时生效、**不可撤回、不可撤销**。这与「换零钱」（先扣减、经运营审核打款、可拒绝退回）' +
      '有本质区别：捐赠是即时进入公益用途的支出，不存在审核缓冲期。请在提交前确认捐赠对象与数量。',
  },
  {
    key: 'usage',
    title: '三、资金用途与公示',
    body: '捐赠折算金额按平台规则拆分为平台公益池与农户/商家两部分，用于助残帮扶（如农具、防护用品、' +
      '生产设施等具体支出）。平台在公益项目页公示已筹金额、支持人数、帮扶成果与项目动态；' +
      '帮扶成果由运营核实后录入，可能因实际情况调整形式但不会改变公益用途。',
  },
  {
    key: 'tax',
    title: '四、票据与税收',
    body: '本捐赠为平台内的虚拟权益捐赠，**不开具公益事业捐赠票据**，也不作为个人所得税税前扣除凭证。' +
      '如需可留存的纪念凭证，平台会为你生成电子感谢卡（证书），可在「我的证书」查看。',
  },
  {
    key: 'privacy',
    title: '五、信息展示',
    body: '你的昵称会在项目支持墙以脱敏形式展示（如「爱**户」），捐赠金额以折算后的元展示；' +
      '祝福语仅随捐赠留档，不公开展示。我们不会公开你的手机号、地址或认证材料。',
  },
  {
    key: 'minor',
    title: '六、行为能力',
    body: '你确认已年满 18 周岁且具备完全民事行为能力。若你不具备，请在监护人陪同下阅读并由监护人代为同意。',
  },
];

/** 协议快照（存进签署记录，便于日后精确复原当时正文版本） */
function snapshot() {
  return { version: VERSION, title: TITLE, sections: SECTIONS };
}

function rowsOf(d) {
  if (!Array.isArray(d.donationAgreementConsents)) d.donationAgreementConsents = [];
  return d.donationAgreementConsents;
}

/** 某用户最新一条签署记录（含已撤回，用于「你上次同意的是哪一版」） */
function latestOf(d, userId) {
  const uid = Number(userId || 0);
  if (!uid) return null;
  const rows = rowsOf(d).filter(function (r) { return Number(r.userId) === uid; });
  if (!rows.length) return null;
  return rows.reduce(function (a, b) {
    const ta = Number(a.createTime || 0);
    const tb = Number(b.createTime || 0);
    if (tb !== ta) return tb > ta ? b : a;
    return Number(b.id || 0) > Number(a.id || 0) ? b : a;
  });
}

/**
 * 是否已有**有效**签署（未撤回）。
 *
 * 注意：这里刻意**不校验版本是否等于当前版本** —— 捐赠协议升级不强制重签
 * （见文件头约束 ③）。若将来产品要求「升版必须重签」，把 needsReconsent 的判断加回来即可，
 * 但必须先想清楚：那会让所有老用户在下次捐赠时被拦一次，属于产品决策不是技术决策。
 */
function isSigned(d, userId) {
  const latest = latestOf(d, userId);
  if (!latest) return false;
  return Number(latest.revoked) !== 1;
}

/**
 * 记录一次签署。
 * @param {object} d
 * @param {object} opts { userId, scene, ip, ua }
 * @returns {object|null} 新建记录；无 userId 返回 null
 */
function sign(d, opts) {
  const o = opts || {};
  const uid = Number(o.userId || 0);
  if (!uid) return null;
  const rows = rowsOf(d);
  const id = rows.reduce(function (max, r) { return Math.max(max, Number(r.id || 0)); }, 0) + 1;
  const row = {
    id: id,
    userId: uid,
    // 版本永远取服务端当前值：不接前端上报，否则客户端能伪造「已同意 v9」
    version: VERSION,
    scene: String(o.scene || 'donate').slice(0, 32),
    ip: String(o.ip || '').slice(0, 64),
    ua: String(o.ua || '').slice(0, 255),
    revoked: 0,
    revokeTime: 0,
    createTime: Date.now(),
  };
  rows.push(row);
  return row;
}

/** 撤回签署（只标记最新一条未撤回的记录，不删行） */
function revoke(d, userId) {
  const latest = latestOf(d, userId);
  if (!latest || Number(latest.revoked) === 1) return null;
  latest.revoked = 1;
  latest.revokeTime = Date.now();
  return latest;
}

/** 下发给 C 端的协议正文与签署状态 */
function statusOf(d, userId) {
  const latest = latestOf(d, userId);
  const signed = !!latest && Number(latest.revoked) !== 1;
  return {
    version: VERSION,
    title: TITLE,
    sections: SECTIONS,
    signed: signed,
    signedVersion: latest ? String(latest.version || '') : '',
    signTime: latest && signed ? Number(latest.createTime || 0) : 0,
    // 当前版本与已签版本不同：C 端可以提示「协议已更新」，但**不阻断**捐赠
    versionChanged: signed && String(latest.version || '') !== VERSION,
    revoked: !!latest && Number(latest.revoked) === 1,
  };
}

/**
 * 运营端留档列表：按用户 / 时间过滤，时间倒序。
 * 只读 —— 签署记录是合规材料，运营不能改也不能删（撤回只能由用户自己触发）。
 */
function list(d, query) {
  const q = query || {};
  let rows = rowsOf(d).slice();
  if (q.userId !== undefined && q.userId !== '' && q.userId !== null) {
    rows = rows.filter(function (r) { return Number(r.userId) === Number(q.userId); });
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
  rows.sort(function (a, b) {
    const diff = Number(b.createTime || 0) - Number(a.createTime || 0);
    return diff !== 0 ? diff : Number(b.id || 0) - Number(a.id || 0);
  });
  return rows;
}

/** 统计：总签署数 / 有效签署 / 已撤回 / 覆盖用户数 / 当前版本签署数 */
function summary(d) {
  const rows = rowsOf(d);
  let valid = 0;
  let revoked = 0;
  let currentVersion = 0;
  const users = {};
  rows.forEach(function (r) {
    if (Number(r.revoked) === 1) revoked += 1;
    else {
      valid += 1;
      if (String(r.version || '') === VERSION) currentVersion += 1;
    }
    const uid = Number(r.userId || 0);
    if (uid) users[uid] = true;
  });
  return {
    total: rows.length,
    valid: valid,
    revoked: revoked,
    users: Object.keys(users).length,
    currentVersion: currentVersion,
    version: VERSION,
  };
}

/** 视图（运营端列表用）：补昵称与时间文本，不泄露 openid 等身份凭据 */
function viewOf(d, row) {
  const u = (d.users || []).filter(function (x) {
    return Number(x.userId) === Number(row.userId);
  })[0];
  return {
    id: Number(row.id),
    userId: Number(row.userId),
    nickname: (u && u.nickname) || ('爱心用户 ' + Number(row.userId)),
    version: String(row.version || ''),
    scene: String(row.scene || ''),
    ip: String(row.ip || ''),
    ua: String(row.ua || ''),
    revoked: Number(row.revoked) === 1,
    revokeTime: Number(row.revokeTime || 0),
    createTime: Number(row.createTime || 0),
    createTimeText: row.createTime ? util.formatTime(row.createTime) : '',
    revokeTimeText: row.revokeTime ? util.formatTime(row.revokeTime) : '',
    isCurrent: String(row.version || '') === VERSION,
  };
}

module.exports = {
  VERSION: VERSION,
  TITLE: TITLE,
  SECTIONS: SECTIONS,
  snapshot: snapshot,
  latestOf: latestOf,
  isSigned: isSigned,
  sign: sign,
  revoke: revoke,
  statusOf: statusOf,
  list: list,
  summary: summary,
  viewOf: viewOf,
};
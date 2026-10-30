/**
 * 荣誉证书（F 批次）：证书编号体系 + 发放/作废 + 捐赠自动发证联动
 *
 * 口径（2026-10-28 拍板，规格 docs/specs/spec-content-honor-f-v1.md F-5）：
 *   - 编号全局唯一：CERT-YYYY-XXXX（年份 + 全局递增序号），作废不回收编号，
 *     重新发证用新编号 —— 编号印在证书上，回收等于允许两张同号证书存在；
 *   - 三类：1 捐赠荣誉 / 2 推广荣誉 / 3 农户荣誉；
 *   - **幂等键 (type, refNo)**：同一业务事实（如一笔捐赠）只发一张，
 *     重复触发（如将来补跑历史捐赠）不会刷出一叠证书；
 *   - 模板用李总确认的整版预印底图（见 CERT_TEMPLATE 注释），动态文字由 C 端叠加；
 */

const rules = require('./rules');
const util = require('./util');

const CERT_STATUS = { ACTIVE: 1, REVOKED: 0 };
const CERT_STATUS_TEXT = { 1: '有效', 0: '已作废' };

/** 证书类型：编号印在证书上，类型文案必须正式 */
const CERT_TYPE = { 1: '捐赠荣誉', 2: '推广荣誉', 3: '农户荣誉', 4: '爱心关爱' };

/**
 * 证书模板（李总确认版 2026-10-28）：
 *   整版预印底图（标题/正文/落款/签章框都已印好），C 端按比例叠加动态文字：
 *   持有人 → 「兹证明」空位；编号 → 签章框上方空白区；日期在卡片数据条展示。
 *   bgImage 指向小程序本地静态资源（/assets/images/cert-template.jpg），
 *   将来换正式素材只改此路径 + 换图，数据结构不动。
 */
const CERT_TEMPLATE = {
  title: '助残志愿服务证书',
  issuer: '北京市房山区残疾人通达需求服务中心',
  header: '助残志愿服务证书',
  footer: '北京市房山区残疾人通达需求服务中心  颁发',
  bgImage: '/assets/images/cert-template.jpg',
};

function certsOf(d) {
  if (!d.certificates) d.certificates = [];
  return d.certificates;
}

function findCert(d, id) {
  const n = Number(id || 0);
  if (!n) return null;
  return certsOf(d).filter(function (x) { return Number(x.id) === n; })[0] || null;
}

function nextCertId(d) {
  let maxId = 0;
  certsOf(d).forEach(function (x) { maxId = Math.max(maxId, Number(x.id) || 0); });
  if (!d.seq) d.seq = {};
  d.seq.cert = Math.max(Number(d.seq.cert || 0), maxId) + 1;
  return d.seq.cert;
}

/**
 * 编号：CERT-YYYY-XXXX（全局递增，4 位补零，超过 9999 自然进位）。
 * 作废不回收：同一序号永不复用，防止两张同号证书。
 */
function genCertNo(d, now) {
  const year = util.formatTime(now, 'YYYY');
  if (!d.seq) d.seq = {};
  d.seq.certNo = Number(d.seq.certNo || 0) + 1;
  return 'CERT-' + year + '-' + String(d.seq.certNo).padStart(4, '0');
}

function certView(x, forMp) {
  if (!x) return null;
  const v = {
    id: Number(x.id),
    certNo: x.certNo,
    userId: Number(x.userId || 0),
    holderName: x.holderName || '',
    type: x.type,
    typeText: CERT_TYPE[x.type] || '',
    refNo: x.refNo || '',
    title: x.title || '',
    issueTime: x.issueTime,
    status: x.status,
    statusText: CERT_STATUS_TEXT[x.status] || '',
    template: {
      title: CERT_TEMPLATE.title,
      issuer: CERT_TEMPLATE.issuer,
      header: CERT_TEMPLATE.header,
      footer: CERT_TEMPLATE.footer,
      bgImage: CERT_TEMPLATE.bgImage,
    },
  };
  if (!forMp) v.revokeNote = x.revokeNote || '';
  return v;
}

function holderNameOf(d, userId) {
  const n = Number(userId || 0);
  const u = (d.users || []).filter(function (x) { return Number(x.userId) === n; })[0];
  return u && u.nickname ? u.nickname : ('爱心用户 ' + n);
}

/**
 * 发证（幂等：type + refNo 相同即返回已有证书）。
 * userId 可为 0（发给无账号的农户/合作方，holderName 必填）。
 * @returns {object} 证书视图
 */
function issueCertificate(d, input) {
  const src = input || {};
  const type = Number(src.type || 0);
  if (!CERT_TYPE[type]) throw bizError40001('证书类型非法（1 捐赠荣誉 / 2 推广荣誉 / 3 农户荣誉 / 4 爱心关爱）');

  const refNo = String(src.refNo || '');
  if (!refNo) throw bizError40001('证书业务单号（refNo）不能为空');

  const userId = Number(src.userId || 0) || 0;
  const holderName = String(src.holderName || '').trim() ||
    (userId ? holderNameOf(d, userId) : '');
  if (!holderName) throw bizError40001('请填写证书持有人名称');

  // 幂等：同一业务事实只发一张
  const exist = certsOf(d).filter(function (x) {
    return Number(x.type) === type && x.refNo === refNo;
  })[0];
  if (exist) return certView(exist, false);

  const now = Date.now();
  const rec = {
    id: nextCertId(d),
    certNo: genCertNo(d, now),
    userId: userId,
    holderName: holderName.slice(0, 32),
    type: type,
    refNo: refNo,
    title: String(src.title || '').trim().slice(0, 64) ||
      '感谢您对助残公益事业的善意与支持',
    issueTime: util.formatTime(now, 'YYYY-MM-DD HH:mm:ss'),
    status: CERT_STATUS.ACTIVE,
    revokeNote: '',
    revokeAdminName: '',
  };
  certsOf(d).unshift(rec);
  return certView(rec, false);
}

/** 捐赠成功自动发证（幂等 refNo = 捐赠编号；失败不阻断捐赠主流程） */
function issueForDonate(d, userId, donationNo, amountText) {
  try {
    return issueCertificate(d, {
      userId: userId,
      type: 1,
      refNo: donationNo,
      title: '爱心捐赠 ' + amountText + ' 元 · 捐赠荣誉',
    });
  } catch (e) {
    // 发证失败不回滚捐赠（捐赠是资金动作，证书是荣誉动作，权重不同）
    return null;
  }
}

/** 我的证书（C 端）：作废的也展示但带状态 —— 编号印在证书上，藏着反而可疑 */
function myCertificates(d, userId, q) {
  const id = Number(userId || 0);
  let list = certsOf(d).filter(function (x) { return Number(x.userId) === id; });
  list = list.slice().sort(function (a, b) {
    return String(b.issueTime).localeCompare(String(a.issueTime));
  });
  const page = rules.paginate(list, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(function (x) {
    const v = certView(x, true);
    const seq = donateSeqOf(d, x);
    if (seq) v.friendSeq = seq; // 第 N 位帮助「残友」的爱心伙伴（批次 G）
    return v;
  });
  return page;
}

/** 运营端证书列表 */
function listCertificates(d, q) {
  let list = certsOf(d).slice();
  const src = q || {};
  if (src.type !== undefined && src.type !== '' && src.type !== null && src.type !== 'all') {
    list = list.filter(function (x) { return Number(x.type) === Number(src.type); });
  }
  if (src.status !== undefined && src.status !== '' && src.status !== null && src.status !== 'all') {
    list = list.filter(function (x) { return Number(x.status) === Number(src.status); });
  }
  const kw = src.keyword ? String(src.keyword).trim() : '';
  if (kw) {
    list = list.filter(function (x) {
      return x.certNo.indexOf(kw) > -1 || (x.holderName || '').indexOf(kw) > -1;
    });
  }
  list.sort(function (a, b) { return String(b.issueTime).localeCompare(String(a.issueTime)); });
  const page = rules.paginate(list, src.pageNum, src.pageSize);
  page.list = page.list.map(function (x) { return certView(x, false); });
  return page;
}

/**
 * 作废证书：只改状态不删记录、不回收编号（台账完整性）。
 * 只有「有效」可作废，重复作废报错。
 */
function revokeCertificate(d, admin, input) {
  const src = input || {};
  const rec = findCert(d, src.id);
  if (!rec) {
    const err = new Error('证书不存在');
    err.code = 40400;
    throw err;
  }
  if (rec.status !== CERT_STATUS.ACTIVE) {
    const err = new Error('证书已作废，不能重复操作');
    err.code = 40089;
    throw err;
  }
  rec.status = CERT_STATUS.REVOKED;
  rec.revokeNote = String(src.revokeNote || '').trim().slice(0, 128) || '信息有误，重新颁发';
  rec.revokeAdminName = admin ? String(admin.name || '') : '';
  return certView(rec, false);
}

function bizError40001(message) {
  const err = new Error(message);
  err.code = 40001;
  return err;
}

/**
 * 捐赠证书的「第 N 位」序号（批次 G 评审拍板：借鉴抖音公益「第 N 位爱心伙伴」，
 * 配合残友照片强化情感）。
 *
 * 口径：按**受捐农户**维度计位 —— 只统计定向捐（targetFarmerId > 0）的捐赠单，
 * 按时间正序该农户第 N 位捐赠人；公共池捐赠（targetFarmerId=0）不参与计位。
 * 在视图层联查，不落库：历史上若有捐赠作废/回撤（当前口径不可撤回）也不需要回改证书。
 */
function donateSeqOf(d, rec) {
  if (Number(rec.type) !== 1 || !rec.refNo) return null;
  const dn = (d.donations || []).filter(function (x) { return x.donationNo === rec.refNo; })[0];
  if (!dn || !Number(dn.targetFarmerId)) return null;
  const fid = Number(dn.targetFarmerId);
  const sameTarget = (d.donations || []).filter(function (x) {
    return Number(x.targetFarmerId) === fid;
  }).slice().sort(function (a, b) { return String(a.createTime).localeCompare(String(b.createTime)); });
  const idx = sameTarget.findIndex(function (x) { return x.donationNo === rec.refNo; });
  if (idx < 0) return null;
  const f = (d.farmers || []).filter(function (x) { return Number(x.farmerId) === fid; })[0] ||
    (d.farmerSelf && Number(d.farmerSelf.farmerId) === fid ? d.farmerSelf : null);
  return {
    seq: idx + 1,
    farmerName: f ? (f.name || '') : '',
    text: '第 ' + (idx + 1) + ' 位帮助「' + (f ? f.name : '残友') + '」的爱心伙伴',
  };
}

module.exports = {
  CERT_STATUS: CERT_STATUS,
  CERT_TYPE: CERT_TYPE,
  certsOf: certsOf,
  findCert: findCert,
  certView: certView,
  issueCertificate: issueCertificate,
  issueForDonate: issueForDonate,
  myCertificates: myCertificates,
  listCertificates: listCertificates,
  revokeCertificate: revokeCertificate,
  donateSeqOf: donateSeqOf,
};

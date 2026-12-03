/**
 * 捐赠证书（原「荣誉证书」F 批次，2026-11-02 收口为捐赠场景）
 *
 * 产品口径（2026-11-02 拍板）：
 *   - **只保留捐赠证书**：爱心关爱 / 推广荣誉 / 农户荣誉三类证书下线，
 *     「关爱他一下」不再发证，运营端也不再手动发非捐赠证书；
 *   - 编号全局唯一：CERT-YYYY-XXXX（年份 + 全局递增序号），作废不回收编号，
 *     重新发证用新编号 —— 编号印在证书上，回收等于允许两张同号证书存在；
 *   - **幂等键 (type, refNo)**：一笔捐赠只发一张，补跑历史捐赠不会刷出一叠证书；
 *   - 样式对齐抖音公益：照片 + 「你是第 N 位爱心伙伴」+ 品牌落款 + 编号/日期，
 *     由 C 端排版（小程序 canvas 导出），服务端只下发证书数据，不下发底图。
 */

const rules = require('./rules');
const util = require('./util');

const CERT_STATUS = { ACTIVE: 1, REVOKED: 0 };
const CERT_STATUS_TEXT = { 1: '有效', 0: '已作废' };

/** 证书类型：只保留捐赠证书（编号印在证书上，类型文案必须正式） */
const CERT_TYPE = { 1: '捐赠感谢卡' };

/** 品牌落款：证书上「字节跳动公益」的位置换成自己的品牌，logo 用小程序启动页那枚 */
const CERT_BRAND = {
  name: '乡善集',
  logo: '/assets/images/launch-logo.png',
  slogan: '助残公益 · 乡村振兴',
};

/**
 * 运营可配的品牌落款（设计稿 M47 / A45 内容运营）。
 * platform_settings 里配过就用配的，没配过 / 读失败回落到 CERT_BRAND 常量。
 * 这样运营在后台改 slogan 不用发版，同时删掉配置也不会让证书变空。
 */
function brandOf(d) {
  const out = {
    name: CERT_BRAND.name,
    logo: CERT_BRAND.logo,
    slogan: CERT_BRAND.slogan,
  };
  try {
    const content = require('./routes/admin/platformSettings').contentOf(d);
    if (content && content.certSlogan) out.slogan = String(content.certSlogan);
  } catch (e) {
    // 配置读取失败不阻断出证
  }
  return out;
}

/**
 * 证书封面照片上的手写大字（设计稿 M47 的「善意让生活更有力」）。
 * 与 brand.slogan（落在朱红圆章里的小字）是两回事：
 *   - heroSlogan 是封面视觉大字，字号大、占位少，运营可改；
 *   - brand.slogan 是印章里的落款标语。
 * 之前 WXML 绑的是 item.slogan，服务端从没返回过这个字段，
 * 线上那一行其实是空的 —— 预览里看得见是因为 fixture 补了数据。
 */
function heroSloganOf(d) {
  try {
    const content = require('./routes/admin/platformSettings').contentOf(d);
    if (content && content.certHeroSlogan) return String(content.certHeroSlogan);
  } catch (e) {
    // 读不到用默认
  }
  return '善意让生活更有力';
}

/** 没有指向具体农户时（公共池捐赠）的配图：助残专区现成的公益图 */
const CERT_PHOTO_FALLBACK = '/assets/images/charity-1.jpg';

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

function donationOf(d, refNo) {
  const no = String(refNo || '');
  if (!no) return null;
  return (d.donations || []).filter(function (x) { return String(x.donationNo) === no; })[0] || null;
}

/**
 * 「第 N 位爱心伙伴」：全平台捐赠人的序号（按捐赠时间正序，1 起）。
 * 抖音公益是平台累计人数口径，这里同样按全平台算，而不是按单农户算 ——
 * 按农户算会把「第 1 位」重复印在每张证书上，失去稀缺感。
 */
function partnerSeqOf(d, donationNo) {
  const no = String(donationNo || '');
  if (!no) return null;
  const list = (d.donations || []).slice().sort(function (a, b) {
    const ta = String(a.createTime || '');
    const tb = String(b.createTime || '');
    if (ta !== tb) return ta < tb ? -1 : 1;
    return String(a.donationNo).localeCompare(String(b.donationNo));
  });
  let idx = -1;
  for (let i = 0; i < list.length; i++) {
    if (String(list[i].donationNo) === no) { idx = i; break; }
  }
  return idx < 0 ? null : idx + 1;
}

function farmerNameOf(d, farmerId) {
  const n = Number(farmerId || 0);
  if (!n) return '';
  const f = (d.farmers || []).filter(function (x) { return Number(x.farmerId) === n; })[0] ||
    (d.farmerSelf && Number(d.farmerSelf.farmerId) === n ? d.farmerSelf : null);
  return f ? (f.name || '') : '';
}

/**
 * 证书配图：优先农户故事视频封面 → 该农户在售商品主图 → 公益图。
 * 证书是「帮到了谁」的凭证，配图必须是被支持的人/她的货，不能是平台 Banner。
 * 与 wx-app/mock/love.js 的 photoOf 同口径，改一端记得同步另一端。
 */
function photoOf(d, farmerId) {
  const fid = Number(farmerId || 0);
  if (!fid) return CERT_PHOTO_FALLBACK;
  const f = (d.farmers || []).filter(function (x) { return Number(x.farmerId) === fid; })[0];
  if (f && f.videoPoster) return f.videoPoster;
  const mine = (d.goods || []).filter(function (x) {
    return Number(x.farmerId) === fid && x.mainImage;
  });
  const onSale = mine.filter(function (x) { return x.status === 1; })[0];
  return (onSale || mine[0] || {}).mainImage || CERT_PHOTO_FALLBACK;
}

function avatarOf(d, userId) {
  const n = Number(userId || 0);
  if (!n) return '';
  const u = (d.users || []).filter(function (x) { return Number(x.userId) === n; })[0];
  return (u && u.avatar) || '';
}

/**
 * 占位符统一替换。
 *
 * 两个必须注意的点：
 *   1. {seq} 在没有序号时必须替换成空串，否则运营在模板里写了 {seq}
 *      但该笔捐赠算不出序号时，证书上会直接印出「{seq}」这五个字符。
 *   2. 替换串必须走函数形式。用字符串替换时，JS 会把替换串里的
 *      $& / $` / $' / $1 当模式展开 —— 农户名或项目名含「$&」时
 *      证书上会印出「{name}」这样的字面量。证书是盖章对外的凭据，错字即事故。
 */
function renderTpl(tpl, name, action, partnerSeq) {
  return String(tpl)
    .replace(/\{name\}/g, function () { return name; })
    .replace(/\{action\}/g, function () { return action; })
    .replace(/\{seq\}/g, function () { return partnerSeq ? String(partnerSeq) : ''; });
}

/** 证书文案（C 端 WXML 与 canvas 共用同一句，避免两处措辞漂移） */
function copyOf(partnerSeq, targetName, amountText, d) {
  const name = targetName || '助残公益项目';
  const action = amountText ? ('捐赠 ' + amountText + ' 元') : '捐出一份爱心';
  // 运营可在 A45「内容运营」改模板，占位符 {name} / {action} / {seq}
  let tpl = '感谢你与乡善集携手，为「{name}」{action}';
  try {
    const content = d ? require('./routes/admin/platformSettings').contentOf(d) : null;
    if (content && content.certCopyTpl) tpl = String(content.certCopyTpl);
  } catch (e) {
    // 读配置失败用内置模板
  }
  if (partnerSeq) {
    // 模板自带 {seq} 时序号按模板位置落；没写就前置一句「你是第 N 位爱心伙伴」
    if (tpl.indexOf('{seq}') >= 0) return renderTpl(tpl, name, action, partnerSeq);
    return '你是第 ' + partnerSeq + ' 位爱心伙伴，' + renderTpl(tpl, name, action, null);
  }
  return renderTpl(tpl, name, action, null);
}

/**
 * 证书视图
 * @param {object} d 数据快照（要联查捐赠单 / 农户 / 用户头像）
 * @param {object} x 证书行
 * @param {boolean} forMp C 端视图（不内部下发作废备注）
 */
function certView(d, x, forMp) {
  if (!x) return null;
  const donation = donationOf(d, x.refNo);
  const targetFarmerId = donation ? Number(donation.targetFarmerId || 0) : 0;
  const targetProjectId = donation ? Number(donation.targetProjectId || 0) :
    (targetFarmerId ? 0 : 1);
  const targetProject = targetProjectId
    ? require('./charityProject').detailOf(d, targetProjectId)
    : null;
  const targetName = targetProject ? targetProject.title : farmerNameOf(d, targetFarmerId);
  const amountText = donation && donation.amountFen !== undefined
    ? (Number(donation.amountFen) / 100).toFixed(2)
    : '';
  const partnerSeq = donation ? partnerSeqOf(d, donation.donationNo) : null;
  const issueDate = String(x.issueTime || '').slice(0, 10);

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
    issueDate: issueDate,
    status: x.status,
    statusText: CERT_STATUS_TEXT[x.status] || '',
    // 证书内容（C 端排版直接用，避免前端自己拼文案）
    donationNo: donation ? donation.donationNo : '',
    loveAmount: donation ? Number(donation.loveAmount || 0) : 0,
    amountText: amountText,
    partnerSeq: partnerSeq,
    targetFarmerId: targetFarmerId,
    targetProjectId: targetProjectId,
    targetName: targetName,
    photo: targetProject && targetProject.cover ? targetProject.cover : photoOf(d, targetFarmerId),
    avatar: avatarOf(d, x.userId),
    copy: copyOf(partnerSeq, targetName, amountText, d),
    // 封面手写大字（WXML 绑 item.slogan）；与 brand.slogan（印章小字）分开
    slogan: heroSloganOf(d),
    brand: brandOf(d),
    // 兼容字段：老页面按 template 取文案的地方不报错（底图已不再使用）
    template: {
      header: CERT_BRAND.name + ' · 捐赠感谢卡',
      footer: CERT_BRAND.name + '  颁发',
      issuer: '乡善集公益',
      bgImage: '',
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
 * 仅支持捐赠证书；userId 可为 0（无账号持有人，holderName 必填）。
 * @returns {object} 证书视图
 */
function issueCertificate(d, input) {
  const src = input || {};
  // 缺省即捐赠证书；显式传了别的类型直接拒绝，避免「传 2 也悄悄发成 1」
  const type = (src.type === undefined || src.type === null || src.type === '') ? 1 : Number(src.type);
  if (type !== 1) throw bizError40001('证书类型非法（只支持 1 捐赠感谢卡）');

  const refNo = String(src.refNo || '');
  if (!refNo) throw bizError40001('证书业务单号（refNo）不能为空');

  const userId = Number(src.userId || 0) || 0;
  /*
   * 传了 userId 就必须是真实存在的用户。
   *
   * 此前查不到昵称时会走到「请填写证书持有人名称」—— 运营照着改，手填一个名字，
   * 证书就挂在一个不存在的 userId 上：颁发成功、用户永远收不到站内信，
   * 而且因为幂等键已占用，后面想改都没法重发。错因必须如实报出来。
   */
  if (userId && !(d.users || []).some(function (u) { return Number(u.userId) === userId; })) {
    throw bizError40001('用户不存在：请核对小程序用户 ID（或留空只填持有人名称）');
  }
  const holderName = String(src.holderName || '').trim() ||
    (userId ? holderNameOf(d, userId) : '');
  if (!holderName) throw bizError40001('请填写证书持有人名称');

  // 幂等：同一业务事实只发一张
  const exist = certsOf(d).filter(function (x) {
    return Number(x.type) === type && x.refNo === refNo && Number(x.status) === CERT_STATUS.ACTIVE;
  })[0];
  if (exist) {
    // created=false：幂等重放，调用方据此决定要不要再推一条站内信
    return Object.assign(certView(d, exist, false), { created: false });
  }

  const now = Date.now();
  const donation = donationOf(d, refNo);
  const rec = {
    id: nextCertId(d),
    certNo: genCertNo(d, now),
    userId: userId,
    holderName: holderName.slice(0, 32),
    type: 1,
    refNo: refNo,
    title: String(src.title || '').trim().slice(0, 64) ||
      (donation ? '爱心捐赠 · 捐赠证书' : '感谢您对助残公益事业的善意与支持'),
    issueTime: util.formatTime(now, 'YYYY-MM-DD HH:mm:ss'),
    status: CERT_STATUS.ACTIVE,
    revokeNote: '',
    revokeAdminName: '',
  };
  certsOf(d).unshift(rec);
  return Object.assign(certView(d, rec, false), { created: true });
}

/** 捐赠成功自动发证（幂等 refNo = 捐赠编号；失败不阻断捐赠主流程） */
function issueForDonate(d, userId, donationNo, amountText) {
  try {
    return issueCertificate(d, {
      userId: userId,
      type: 1,
      refNo: donationNo,
      title: '爱心捐赠 ' + amountText + ' 元 · 捐赠证书',
    });
  } catch (e) {
    // 发证失败不回滚捐赠（捐赠是资金动作，证书是荣誉动作，权重不同）
    return null;
  }
}

/** 我的证书（C 端）：只展示捐赠证书；作废的也展示但带状态 —— 编号印在证书上，藏着反而可疑 */
function myCertificates(d, userId, q) {
  const id = Number(userId || 0);
  let list = certsOf(d).filter(function (x) {
    return Number(x.userId) === id && Number(x.type) === 1;
  });
  list = list.slice().sort(function (a, b) {
    return String(b.issueTime).localeCompare(String(a.issueTime));
  });
  const page = rules.paginate(list, q && q.pageNum, q && q.pageSize);
  page.list = page.list.map(function (x) { return certView(d, x, true); });
  return page;
}

/** 运营端证书列表（只含捐赠证书） */
function listCertificates(d, q) {
  let list = certsOf(d).filter(function (x) { return Number(x.type) === 1; });
  const src = q || {};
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
  page.list = page.list.map(function (x) { return certView(d, x, false); });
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
  return certView(d, rec, false);
}

function bizError40001(message) {
  const err = new Error(message);
  err.code = 40001;
  return err;
}

module.exports = {
  CERT_STATUS: CERT_STATUS,
  CERT_TYPE: CERT_TYPE,
  CERT_BRAND: CERT_BRAND,
  certsOf: certsOf,
  findCert: findCert,
  certView: certView,
  issueCertificate: issueCertificate,
  issueForDonate: issueForDonate,
  myCertificates: myCertificates,
  listCertificates: listCertificates,
  revokeCertificate: revokeCertificate,
  partnerSeqOf: partnerSeqOf,
};

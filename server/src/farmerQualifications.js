/** 农户级资质库：入驻材料审核通过后可被加工食品商品复用。 */

const util = require('./util');
const productCatalog = require('./productCatalog');

const STATUS = {
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  EXPIRED: 'expired',
};

function rowsOf(d) {
  if (!d.farmerQualifications) d.farmerQualifications = [];
  return d.farmerQualifications;
}

function nextId(d) {
  const max = rowsOf(d).reduce(function (m, row) {
    return Math.max(m, Number(row.qualificationId) || 0);
  }, 0);
  if (!d.seq) d.seq = {};
  d.seq.farmerQualification = Math.max(Number(d.seq.farmerQualification || 0), max) + 1;
  return d.seq.farmerQualification;
}

function find(d, id) {
  return rowsOf(d).filter(function (row) {
    return Number(row.qualificationId) === Number(id);
  })[0] || null;
}

function today() {
  return util.formatTime(Date.now(), 'YYYY-MM-DD');
}

function isEffective(row, nowDate) {
  if (!row || row.status !== STATUS.APPROVED) return false;
  const day = nowDate || today();
  return !row.validTo || String(row.validTo) >= day;
}

function listValid(d, farmerId, acceptedTypes) {
  const accepted = acceptedTypes || [];
  return rowsOf(d).filter(function (row) {
    if (Number(row.farmerId) !== Number(farmerId)) return false;
    if (!isEffective(row)) return false;
    return !accepted.length || accepted.indexOf(row.typeCode) > -1;
  });
}

/**
 * 商品是否有可用于上架的加工食品资质。
 *
 * 新商品都必须通过 goodsQualificationBindings 关联到资质记录；一旦存在绑定，
 * 就以绑定记录的有效期和类型为准，不能再被商品自身复制过来的 licenseUrl 兜底，
 * 否则资质过期后仍会被旧商品兼容逻辑误判为有效。
 *
 * 只有完全没有绑定记录的历史商品，才允许继续使用商品级资质字段。
 */
function hasEffectiveForGoods(d, goods) {
  const policy = productCatalog.qualificationPolicy(goods && goods.categoryKey);
  if (!policy.required) return true;
  const goodsId = Number(goods && goods.goodsId || 0);
  const boundIds = (d.goodsQualificationBindings || [])
    .filter(function (row) { return Number(row.goodsId) === goodsId; })
    .map(function (row) { return Number(row.qualificationId); });
  if (boundIds.length) {
    return (d.farmerQualifications || []).some(function (row) {
      return boundIds.indexOf(Number(row.qualificationId)) > -1 &&
        isEffective(row) &&
        policy.acceptedTypes.indexOf(row.typeCode) > -1;
    });
  }
  return !!(goods.licenseUrl && productCatalog.isAcceptedQualificationType(goods.licenseType));
}

function maskNo(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.length <= 4) return '****';
  return raw.slice(0, 2) + '****' + raw.slice(-4);
}

function view(row) {
  return {
    qualificationId: Number(row.qualificationId),
    farmerId: Number(row.farmerId),
    typeCode: row.typeCode || '',
    typeLabel: (productCatalog.PROCESSED_FOOD_QUALIFICATIONS.filter(function (x) {
      return x.key === row.typeCode;
    })[0] || {}).name || row.typeCode || '',
    certificateNo: maskNo(row.certificateNo),
    issuer: row.issuer || '',
    validFrom: row.validFrom || '',
    validTo: row.validTo || '',
    status: row.status || STATUS.PENDING,
    statusText: {
      pending: '审核中',
      approved: '有效',
      rejected: '已驳回',
      expired: '已过期',
    }[row.status] || row.status,
    fileName: row.fileName || '',
    fileUrl: row.fileUrl || '',
    source: row.source || 'goods',
    createTime: row.createTime || '',
    updateTime: row.updateTime || '',
  };
}

function create(d, input, options) {
  const q = input || {};
  const opts = options || {};
  const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  const row = {
    qualificationId: nextId(d),
    farmerId: Number(q.farmerId || 0),
    typeCode: String(q.typeCode || '').trim(),
    certificateNo: String(q.certificateNo || '').trim().slice(0, 64),
    issuer: String(q.issuer || '').trim().slice(0, 128),
    validFrom: String(q.validFrom || '').slice(0, 10),
    validTo: String(q.validTo || '').slice(0, 10),
    fileName: String(q.fileName || '').slice(0, 128),
    fileUrl: String(q.fileUrl || '').slice(0, 512),
    status: opts.status || STATUS.PENDING,
    source: q.source || 'goods',
    reviewedBy: Number(opts.reviewedBy || 0),
    reviewTime: opts.status === STATUS.APPROVED ? now : '',
    createTime: now,
    updateTime: now,
  };
  rowsOf(d).push(row);
  return row;
}

/**
 * 商品页上传的资质落档。
 *
 * 同一农户用同一张原图反复保存商品时，复用已有的「审核中」记录并刷新填写内容，
 * 否则每次保存都会新增一条待审资质，运营存档里全是重复条目。
 * 有审核权限的运营保存时（opts.status=approved）直接转为通过。
 */
function saveUploaded(d, input, options) {
  const q = input || {};
  const opts = options || {};
  const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  const pending = rowsOf(d).filter(function (row) {
    return Number(row.farmerId) === Number(q.farmerId || 0) &&
      row.source === 'goods' &&
      row.status === STATUS.PENDING &&
      row.fileUrl === String(q.fileUrl || '');
  })[0];
  if (!pending) return create(d, q, opts);
  pending.typeCode = String(q.typeCode || pending.typeCode || '').trim();
  pending.certificateNo = String(q.certificateNo || '').trim().slice(0, 64);
  pending.issuer = String(q.issuer || '').trim().slice(0, 128);
  pending.validFrom = String(q.validFrom || '').slice(0, 10);
  pending.validTo = String(q.validTo || '').slice(0, 10);
  pending.fileName = String(q.fileName || pending.fileName || '').slice(0, 128);
  pending.updateTime = now;
  if (opts.status === STATUS.APPROVED) {
    pending.status = STATUS.APPROVED;
    pending.reviewedBy = Number(opts.reviewedBy || 0);
    pending.reviewTime = now;
  }
  return pending;
}

/**
 * 旧入驻材料是 [{type:'food_license',url,...}]，审核通过后转成结构化资质。
 * 只转一次；没有证件类型/有效期的旧数据以 legacy_food_license 保留，交运营复核。
 */
function syncFromFarmerMaterials(d, farmer) {
  const fid = Number(farmer && farmer.farmerId || 0);
  if (!fid) return [];
  /*
   * 认证材料有两处落点：
   *  - 多农户入驻：d.farmerMaterials（审核时写 certStatus/materials）
   *  - 历史单例农户：d.farmerSelf（审核通过时只更新单例，不写 farmerMaterials）
   * 两边都要读，否则单例农户的食品资质永远转不进资质库。
   */
  const candidates = (d.farmerMaterials || []).filter(function (row) {
    return Number(row.farmerId) === fid;
  });
  if (d.farmerSelf && Number(d.farmerSelf.farmerId) === fid) candidates.push(d.farmerSelf);
  const cert = candidates.filter(function (row) {
    return Number(row.certStatus) === 1;
  })[0];
  if (!cert) return [];

  const created = [];
  (cert.materials || []).forEach(function (material) {
    if (material.type !== 'food_license' || !material.url) return;
    const existed = rowsOf(d).filter(function (row) {
      return Number(row.farmerId) === fid &&
        row.fileUrl === material.url &&
        row.source === 'onboarding';
    })[0];
    if (existed) return;
    created.push(create(d, {
      farmerId: fid,
      typeCode: 'legacy_food_license',
      fileName: material.name || '入驻食品资质',
      fileUrl: material.url,
      source: 'onboarding',
    }, { status: STATUS.APPROVED, reviewedBy: 0 }));
  });
  return created;
}

function resolve(d, farmerId, categoryKey) {
  const policy = productCatalog.qualificationPolicy(categoryKey);
  if (!policy.required) {
    return { required: false, reusable: false, uploadAllowed: false, qualifications: [] };
  }
  const valid = listValid(d, farmerId, policy.acceptedTypes);
  /*
   * 待审核资质不是「可复用资质」，但商家再次编辑同一商品时不能被迫重填有效期。
   * 这里只回显最近一条 pending 记录，供表单预填；reusable 仍为 false，
   * 商品也不能在审核通过前上架。
   */
  const pending = rowsOf(d).filter(function (row) {
    return Number(row.farmerId) === Number(farmerId) &&
      row.status === STATUS.PENDING &&
      policy.acceptedTypes.indexOf(row.typeCode) > -1;
  }).sort(function (a, b) {
    return String(b.createTime || '').localeCompare(String(a.createTime || ''));
  })[0] || null;
  return {
    required: true,
    reusable: valid.length > 0,
    uploadAllowed: valid.length === 0,
    uploadRequired: valid.length === 0,
    qualifications: valid.map(view),
    acceptedTypes: policy.acceptedTypes,
    pending: pending ? view(pending) : null,
  };
}

module.exports = {
  STATUS,
  rowsOf,
  nextId,
  find,
  isEffective,
  listValid,
  hasEffectiveForGoods,
  view,
  create,
  saveUploaded,
  syncFromFarmerMaterials,
  resolve,
};

/** 运营端路由共用工具 */

const adminRules = require('../../adminRules');
const rules = require('../../rules');
const regionUtil = require('../../regionText');
// 问题5：农户资金口径统一（累计带动增收走 farmer_income 台账，不再是档案静态字段）
const farmerFund = require('../../farmerFund');
const { bizError } = require('../../http');

/** 取第 n 个参数（保留 mock 的 num/str 语义） */
function num(v, def) {
  const n = Number(v);
  return Number.isFinite(n) ? n : (def === undefined ? 0 : def);
}

function str(v, def) {
  return v === undefined || v === null ? (def === undefined ? '' : def) : String(v);
}

/** 已认证农户行（C 端提交的认证会覆盖同 id 的种子状态，实现跨端联动） */
function effectiveCert(d, farmerId) {
  const self = d.farmerSelf;
  if (self && String(self.farmerId) === String(farmerId) && self.certStatus > -1) {
    return {
      row: Object.assign({}, d.farmers.filter(function (f) {
        return String(f.farmerId) === String(farmerId);
      })[0], {
        name: self.name || '',
        phone: self.phone || '',
        regionFull: regionUtil.dedupeRegionText(self.regionText || ''),
      }),
      isSelf: true,
      certStatus: self.certStatus,
      submitTime: self.submitTime,
      auditTime: self.certTime,
      auditReason: self.rejectReason,
      materialDeleted: self.materialDeleted,
      materials: self.materials || [],
    };
  }
  const row = d.farmers.filter(function (f) { return String(f.farmerId) === String(farmerId); })[0];
  if (!row) throw bizError(40007, '农户不存在');
  const meta = d.farmerMaterials.filter(function (m) { return String(m.farmerId) === String(farmerId); })[0] || {};
  return {
    row: row,
    isSelf: false,
    certStatus: row.certStatus,
    submitTime: meta.submitTime || 0,
    auditTime: meta.auditTime || 0,
    auditReason: meta.auditReason || '',
    materialDeleted: !!meta.materialDeleted,
    materials: meta.materials || [],
    meta: meta,
  };
}

/** 农户列表行（脱敏） */
function farmerRow(d, f) {
  const cert = effectiveCert(d, f.farmerId);
  return {
    id: f.farmerId,
    name: cert.isSelf && cert.row.name ? cert.row.name : f.name,
    region: regionUtil.dedupeRegionText(f.regionFull || ''),
    disabilityType: f.disabilityType,
    manageType: f.businessType,
    goodsCount: d.goods.filter(function (g) { return g.farmerId === f.farmerId; }).length,
    // 问题5：累计带动增收走 farmer_income 台账（farmerFund），与结算模块同源；
    // 不再读 farmers.incomeTotal 那个种子里写死的静态字段，否则后台查不到这笔钱
    incomeFen: farmerFund.overview(d, f.farmerId).incomeTotalFen,
    certStatus: cert.certStatus,
    submitTime: cert.submitTime ? require('../../util').formatTime(cert.submitTime, 'YYYY-MM-DD HH:mm:ss') : '',
    auditTime: cert.auditTime ? require('../../util').formatTime(cert.auditTime, 'YYYY-MM-DD HH:mm:ss') : '',
    auditReason: cert.auditReason || '',
  };
}

/** 写入审核结果（同时落 C 端 farmerSelf 与运营端 farmerMaterials） */
function applyCertResult(d, cert, result, reason, admin) {
  const now = Date.now();
  if (cert.isSelf) {
    const f = d.farmerSelf;
    f.certStatus = result === 1 ? 1 : 2;
    f.certTime = now;
    f.rejectReason = result === 2 ? reason : '';
    if (result === 1) {
      // 身份证/残疾证属敏感证件，审核后删除；食品/生鲜资质是类目合规凭证，保留存档
      const keep = function (m) { return m.type === 'farm_photo' || m.type === 'food_license'; };
      const removed = (f.materials || []).filter(function (m) { return !keep(m); });
      f.materials = (f.materials || []).filter(keep);
      f.materialDeleted = true;
      removed.forEach(function (m, i) {
        const log = adminRules.writeMaterialLog(d, admin, f.farmerId, f.name, m.type);
        log.time = now - i * 60 * 1000;
      });
      require('../../sweep').pushMessage(d, 'cert', '农户认证已通过', '「' + f.name + '」的助残农户认证已通过审核，身份证/残疾证材料已按合规要求删除，食品/生鲜资质已存档。');
    } else {
      require('../../sweep').pushMessage(d, 'cert', '农户认证被驳回', '「' + f.name + '」的认证未通过：' + reason + '。请补充材料后重新提交。');
    }
    return;
  }
  const row = cert.row;
  const meta = cert.meta;
  row.certStatus = result === 1 ? 1 : 2;
  if (meta) {
    meta.certStatus = row.certStatus;
    meta.auditTime = now;
    meta.auditReason = result === 2 ? reason : '';
    if (result === 1) {
      const keep = function (m) { return m.type === 'farm_photo' || m.type === 'food_license'; };
      (meta.materials || []).forEach(function (m) {
        if (!keep(m)) adminRules.writeMaterialLog(d, admin, row.farmerId, row.name, m.type);
      });
      meta.materials = (meta.materials || []).filter(keep);
      meta.materialDeleted = true;
    }
  }
}

module.exports = { num, str, effectiveCert, farmerRow, applyCertResult, adminRules, rules };

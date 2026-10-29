/**
 * 运费模板（运营端可配）
 *
 * 门店通过 freightTemplateId 选用模板；模板不存在/停用时回退到门店自身的
 * deliveryFeeFen / freeDeliveryFen / minOrderFen，兼容旧数据。
 *
 * 规则：基础运费 + 满额包邮 + 偏远地区附加（偏远不参与包邮）。
 */

const util = require('./util');
const adminRules = require('./adminRules');
const { bizError } = require('./http');

const REMOTE_DEFAULT = ['新疆', '西藏', '内蒙古', '青海', '宁夏', '海南'];

function textOf(t) {
  return {
    id: t.id,
    name: t.name,
    baseFeeFen: Number(t.baseFeeFen || 0),
    baseFeeText: (Number(t.baseFeeFen || 0) / 100).toFixed(2),
    freeThresholdFen: Number(t.freeThresholdFen || 0),
    freeThresholdText: (Number(t.freeThresholdFen || 0) / 100).toFixed(2),
    minOrderFen: Number(t.minOrderFen || 0),
    weightBilling: !!t.weightBilling,
    firstWeightG: Number(t.firstWeightG || 1000),
    extraWeightFeeFen: Number(t.extraWeightFeeFen || 0),
    extraWeightFeeText: (Number(t.extraWeightFeeFen || 0) / 100).toFixed(2),
    remoteProvinces: t.remoteProvinces || [],
    remoteSurchargeFen: Number(t.remoteSurchargeFen || 0),
    remoteSurchargeText: (Number(t.remoteSurchargeFen || 0) / 100).toFixed(2),
    enabled: t.enabled !== false,
    updateTime: t.updateTime || '',
  };
}

function list(d) {
  const rows = (d.freightTemplates || []).slice().sort(function (a, b) { return Number(a.id) - Number(b.id); });
  return { list: rows.map(textOf), total: rows.length };
}

/** 门店当前生效的运费策略（无模板返回 null，调用方回退门店字段） */
function ofShop(d, shop) {
  const id = Number((shop && shop.freightTemplateId) || 0);
  if (!id) return null;
  const t = (d.freightTemplates || []).filter(function (x) { return Number(x.id) === id && x.enabled !== false; })[0];
  return t ? textOf(t) : null;
}

function validate(q) {
  const name = String(q.name || '').trim();
  if (!name) throw bizError(40080, '请填写模板名称');
  const base = Number(q.baseFeeFen);
  const free = Number(q.freeThresholdFen);
  const min = Number(q.minOrderFen || 0);
  const surcharge = Number(q.remoteSurchargeFen || 0);
  if (!Number.isInteger(base) || base < 0) throw bizError(40080, '基础运费必须是非负整数（分）');
  if (!Number.isInteger(free) || free < 0) throw bizError(40080, '包邮门槛必须是非负整数（分）');
  if (!Number.isInteger(min) || min < 0) throw bizError(40080, '起送门槛必须是非负整数（分）');
  if (!Number.isInteger(surcharge) || surcharge < 0) throw bizError(40080, '偏远附加费必须是非负整数（分）');
  if (free > 0 && free < base) throw bizError(40080, '包邮门槛应不低于基础运费');
  const provinces = String(q.remoteProvinces || '').split(/[,，\s]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  return {
    name: name,
    baseFeeFen: base,
    freeThresholdFen: free,
    minOrderFen: min,
    weightBilling: !!q.weightBilling,
    firstWeightG: Math.max(100, Number(q.firstWeightG || 1000)),
    extraWeightFeeFen: Math.max(0, Number(q.extraWeightFeeFen || 0)),
    remoteProvinces: provinces,
    remoteSurchargeFen: surcharge,
    enabled: q.enabled === undefined ? true : !!q.enabled,
  };
}

function save(d, admin, q) {
  const v = validate(q);
  let row = (d.freightTemplates || []).filter(function (x) { return Number(x.id) === Number(q.id); })[0];
  const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  const before = row ? Object.assign({}, row) : {};
  if (!row) {
    const maxId = (d.freightTemplates || []).reduce(function (m, x) { return Math.max(m, Number(x.id) || 0); }, 0);
    row = Object.assign({ id: maxId + 1, createTime: now }, v);
    d.freightTemplates.push(row);
  } else {
    Object.assign(row, v, { updateTime: now });
  }
  adminRules.writeOperationLog(d, admin, '运费模板', row.id ? '保存' : '新增', 'FT:' + row.id, row.name, before, row);
  return textOf(row);
}

function toggle(d, admin, id) {
  const row = (d.freightTemplates || []).filter(function (x) { return Number(x.id) === Number(id); })[0];
  if (!row) throw bizError(40406, '运费模板不存在');
  row.enabled = row.enabled === false;
  row.updateTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  adminRules.writeOperationLog(d, admin, '运费模板', row.enabled ? '启用' : '停用', 'FT:' + row.id, row.name, {}, { enabled: row.enabled });
  return textOf(row);
}

module.exports = { REMOTE_DEFAULT, list, ofShop, save, toggle, viewOf: textOf };

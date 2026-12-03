/**
 * 区域重量运费模板。
 *
 * 规则优先级：省份精确分组 > 默认组。每个区域可独立设置首重、续费、
 * 包邮门槛和是否停发。旧字段继续保留并自动转换为两条区域规则。
 */

const util = require('./util');
const adminRules = require('./adminRules');
const config = require('./config');
const { bizError } = require('./http');

const REMOTE_DEFAULT = ['新疆', '西藏', '内蒙古', '青海', '宁夏', '海南'];
const BIZ = config.BIZ;
const REGION_ALIASES = {
  '港澳台': ['香港', '澳门', '台湾'],
  '香港': ['香港特别行政区'],
  '澳门': ['澳门特别行政区'],
  '台湾': ['台湾省'],
};

function fenText(v) {
  return (Number(v || 0) / 100).toFixed(2);
}

function normalizeProvinces(list) {
  return (Array.isArray(list) ? list : String(list || '').split(/[,，\s]+/))
    .map(function (x) { return String(x || '').trim(); })
    .filter(Boolean);
}

function normalizeRule(rule, index) {
  const r = rule || {};
  return {
    id: String(r.id || ('R' + (index + 1))),
    name: String(r.name || (index === 0 ? '默认区域' : '地区' + (index + 1))).slice(0, 40),
    provinces: normalizeProvinces(r.provinces),
    /*
     * 不再「没填省份就自动当默认组」：那会在运营新增一个空区域时悄悄多出第二个默认组，
     * 保存时报「必须且只能有一个默认组」，用户完全看不出是哪一行的问题。
     * 默认组只认显式标记；缺少默认组时 rulesOf 会补一条兜底。
     */
    default: !!r.default,
    disabled: !!r.disabled || !!r.deliveryDisabled,
    firstWeightG: Math.max(100, Number(r.firstWeightG || 1000)),
    firstFeeFen: Math.max(0, Number(r.firstFeeFen === undefined ? 300 : r.firstFeeFen)),
    extraWeightUnitG: Math.max(100, Number(r.extraWeightUnitG || r.firstWeightG || 1000)),
    extraFeeFen: Math.max(0, Number(r.extraFeeFen === undefined
      ? (r.extraWeightFeeFen || 0) : r.extraFeeFen)),
    freeThresholdFen: Math.max(0, Number(r.freeThresholdFen || 0)),
  };
}

function legacyRules(t) {
  const firstWeightG = Number(t.firstWeightG || 1000);
  const extraFee = Number(t.extraWeightFeeFen || 0);
  return [
    normalizeRule({
      id: 'default',
      name: '普通地区',
      provinces: [],
      default: true,
      firstWeightG: firstWeightG,
      firstFeeFen: Number(t.baseFeeFen || 0),
      extraWeightUnitG: firstWeightG,
      extraFeeFen: extraFee,
      freeThresholdFen: Number(t.freeThresholdFen || 0),
    }, 0),
    normalizeRule({
      id: 'remote',
      name: '偏远地区',
      provinces: t.remoteProvinces || REMOTE_DEFAULT,
      firstWeightG: firstWeightG,
      firstFeeFen: Number(t.baseFeeFen || 0) + Number(t.remoteSurchargeFen || 0),
      extraWeightUnitG: firstWeightG,
      extraFeeFen: extraFee,
      freeThresholdFen: 0,
    }, 1),
  ];
}

function rulesOf(t) {
  const rows = Array.isArray(t.regionRules) && t.regionRules.length
    ? t.regionRules
    : legacyRules(t);
  const normalized = rows.map(normalizeRule);
  if (!normalized.some(function (r) { return r.default; })) {
    normalized.push(normalizeRule({
      id: 'default',
      name: '其他地区',
      provinces: [],
      default: true,
      firstFeeFen: Number(t.baseFeeFen || 0),
      freeThresholdFen: Number(t.freeThresholdFen || 0),
    }, normalized.length));
  }
  return normalized;
}

function textOf(t) {
  const rules = rulesOf(t);
  const baseFeeFen = Number(t.baseFeeFen || 0);
  /*
   * 列表里的「偏远地区 / 附加费」从区域规则反推（与 save 时同一口径），
   * 避免老模板还没有重新保存时，显示的是已经不再生效的旧 remoteProvinces 字段。
   */
  const remoteRule = rules.filter(function (r) {
    return !r.default && (r.id === 'remote' || String(r.name).indexOf('偏远') > -1);
  })[0];
  const remoteProvinces = remoteRule ? remoteRule.provinces : (t.remoteProvinces || []);
  const remoteSurchargeFen = remoteRule
    ? Math.max(0, Number(remoteRule.firstFeeFen || 0) - baseFeeFen)
    : Number(t.remoteSurchargeFen || 0);
  return {
    id: t.id,
    name: t.name,
    baseFeeFen: baseFeeFen,
    baseFeeText: fenText(t.baseFeeFen),
    freeThresholdFen: Number(t.freeThresholdFen || 0),
    freeThresholdText: fenText(t.freeThresholdFen),
    minOrderFen: Number(t.minOrderFen || 0),
    packagingWeightG: Math.max(0, Number(t.packagingWeightG || 0)),
    weightBilling: !!t.weightBilling,
    firstWeightG: Number(t.firstWeightG || 1000),
    extraWeightFeeFen: Number(t.extraWeightFeeFen || 0),
    extraWeightFeeText: fenText(t.extraWeightFeeFen),
    remoteProvinces: remoteProvinces,
    remoteSurchargeFen: remoteSurchargeFen,
    remoteSurchargeText: fenText(remoteSurchargeFen),
    regionRules: rules.map(function (r) {
      return Object.assign({}, r, {
        firstFeeText: fenText(r.firstFeeFen),
        extraFeeText: fenText(r.extraFeeFen),
        freeThresholdText: fenText(r.freeThresholdFen),
      });
    }),
    enabled: t.enabled !== false,
    /*
     * 全场免运费开关（2026-11-18，为真实支付联调与会话活动预留）。
     *
     * 打开后 calcDeliveryFee 直接返回 0 元运费，不看基础运费与偏远附加，
     * 但「起送门槛」仍然生效 —— 起送是「能不能下单」，免运费是「收不收运费」，
     * 两件事不能混。0.01 元真实支付联调时把起送也设 0 即可。
     */
    freeShipping: !!t.freeShipping,
    updateTime: t.updateTime || '',
  };
}

function list(d) {
  const rows = (d.freightTemplates || []).slice().sort(function (a, b) { return Number(a.id) - Number(b.id); });
  return { list: rows.map(textOf), total: rows.length };
}

/**
 * 新建模板默认值。
 *
 * 必须从服务端配置层返回。运营端如果自己复制一份省份、首费和包邮门槛，
 * 这些“默认值”会逐渐变成第二套业务配置。
 */
/**
 * 新建运费模板的默认值。
 * @param {object} [d] 请求快照；传了才读平台设置的偏远省份，不传回落到代码常量
 *
 * 偏远省份原先写死 REMOTE_DEFAULT，运营在「平台设置」里改了不生效。
 * 这里允许按配置覆盖；读不到配置时仍用常量，不会让新建模板变空。
 */
function defaults(d) {
  const baseFeeFen = Number(BIZ.fulfill.deliveryFeeFen || 0);
  const remoteSurchargeFen = Number(BIZ.fulfill.remoteSurchargeFen || 0);
  let remoteList = REMOTE_DEFAULT.slice();
  if (d) {
    try {
      const configured = require('./platformConfig').remoteProvinces(d);
      if (configured.length) remoteList = configured;
    } catch (e) {
      // 配置读取失败用常量兜底
    }
  }
  return {
    baseFeeFen: baseFeeFen,
    freeThresholdFen: Number(BIZ.fulfill.freeDeliveryFen || 0),
    minOrderFen: Number(BIZ.fulfill.minOrderFen || 0),
    packagingWeightG: 0,
    weightBilling: false,
    firstWeightG: 1000,
    extraWeightFeeFen: 0,
    remoteProvinces: remoteList.slice(),
    remoteSurchargeFen: remoteSurchargeFen,
    // 新建模板默认照常收运费；需要免运费时由运营显式打开
    freeShipping: false,
    regionRules: [
      normalizeRule({
        id: 'default',
        name: '普通地区',
        provinces: [],
        default: true,
        firstWeightG: 1000,
        firstFeeFen: baseFeeFen,
        extraWeightUnitG: 1000,
        extraFeeFen: 0,
        freeThresholdFen: Number(BIZ.fulfill.freeDeliveryFen || 0),
      }, 0),
      normalizeRule({
        id: 'remote',
        name: '偏远地区',
        provinces: REMOTE_DEFAULT,
        firstWeightG: 1000,
        firstFeeFen: baseFeeFen + remoteSurchargeFen,
        extraWeightUnitG: 1000,
        extraFeeFen: 0,
        freeThresholdFen: 0,
      }, 1),
    ],
  };
}

function ofShop(d, shop) {
  const id = Number((shop && shop.freightTemplateId) || 0);
  if (!id) return null;
  const row = (d.freightTemplates || []).filter(function (x) {
    return Number(x.id) === id && x.enabled !== false;
  })[0];
  return row ? textOf(row) : null;
}

/**
 * 门店实际生效的配送参数（模板优先，未挂模板回退门店字段）。
 *
 * 只用于「展示/回显」：默认区域的首重价与包邮门槛，起送价取模板级配置。
 * 真正下单仍由 calcDeliveryFee 按收货省份/重量逐单计算，不能用这里的值代替。
 */
function effectiveOfShop(d, shop) {
  const policy = ofShop(d, shop);
  const rule = policy ? resolveRule(policy, '') : null;
  const s = shop || {};
  // 免运费开关打开时，展示层也必须显示 0，否则运营在列表里看到 3 元、
  // 下单却免运费，会误判成「配置没生效」。
  const freeAll = !!(policy && policy.freeShipping);
  return {
    template: policy,
    defaultRule: rule,
    deliveryFeeFen: freeAll ? 0
      : (rule ? Number(rule.firstFeeFen || 0) : Number(s.deliveryFeeFen || 0)),
    freeDeliveryFen: freeAll ? 0
      : (rule ? Number(rule.freeThresholdFen || 0) : Number(s.freeDeliveryFen || 0)),
    minOrderFen: policy ? Number(policy.minOrderFen || 0) : Number(s.minOrderFen || 0),
    freeShipping: freeAll,
    regional: !!(policy && (
      (policy.regionRules || []).length > 1 ||
      policy.weightBilling ||
      Number(rule && rule.extraFeeFen || 0) > 0
    )),
    disabled: !!(rule && rule.disabled),
  };
}

function matchesProvince(province, names) {
  const p = String(province || '').trim();
  return !!p && (names || []).some(function (name) {
    const key = String(name || '').trim();
    const candidates = REGION_ALIASES[key] || [key];
    return candidates.some(function (candidate) {
      return p.indexOf(candidate) === 0 || candidate.indexOf(p) === 0;
    });
  });
}

function resolveRule(template, province) {
  const rules = rulesOf(template || {});
  const exact = rules.filter(function (r) {
    return !r.default && matchesProvince(province, r.provinces);
  })[0];
  if (exact) return exact;
  return rules.filter(function (r) { return r.default; })[0] || null;
}

function validate(q) {
  const name = String(q.name || '').trim();
  if (!name) throw bizError(40080, '请填写模板名称');
  const base = Number(q.baseFeeFen);
  const free = Number(q.freeThresholdFen);
  const min = Number(q.minOrderFen || 0);
  if (!Number.isInteger(base) || base < 0) throw bizError(40080, '基础运费必须是非负整数（分）');
  if (!Number.isInteger(free) || free < 0) throw bizError(40080, '包邮门槛必须是非负整数（分）');
  if (!Number.isInteger(min) || min < 0) throw bizError(40080, '起送门槛必须是非负整数（分）');
  if (free > 0 && free < base) throw bizError(40080, '包邮门槛应不低于基础运费');
  const rules = (Array.isArray(q.regionRules) ? q.regionRules : []).map(normalizeRule);
  if (rules.length) {
    const defaults = rules.filter(function (r) { return r.default; });
    if (defaults.length !== 1) {
      throw bizError(40080, defaults.length
        ? '区域规则里只能有一个默认组，请检查哪一行被重复勾选为默认'
        : '区域规则里必须有一个默认组（用于未单独配置的省份）');
    }
    const seen = {};
    rules.forEach(function (r) {
      if (r.default) return;
      if (!r.provinces.length) {
        throw bizError(40080, '区域「' + r.name + '」不是默认组，必须填写省份');
      }
      r.provinces.forEach(function (province) {
        if (seen[province]) throw bizError(40080, '省份「' + province + '」不能出现在多个区域');
        seen[province] = true;
      });
    });
  }

  /*
   * 偏远地区展示字段（列表里的「偏远地区 / 附加费」）从区域规则反推。
   *
   * 早期模板没有 regionRules，偏远配置写在 remoteProvinces / remoteSurchargeFen；
   * 一旦保存过一次，运费计算只看 regionRules，旧的偏远字段就再也不生效。
   * 这里统一以区域规则为准，避免「改了偏远附加费但运费没变」的假配置。
   */
  let remoteProvinces = normalizeProvinces(q.remoteProvinces);
  let remoteSurchargeFen = Math.max(0, Number(q.remoteSurchargeFen || 0));
  const remoteRule = rules.filter(function (r) {
    return !r.default && (r.id === 'remote' || String(r.name).indexOf('偏远') > -1);
  })[0];
  if (remoteRule) {
    remoteProvinces = remoteRule.provinces.slice();
    remoteSurchargeFen = Math.max(0, Number(remoteRule.firstFeeFen || 0) - base);
  }

  const out = {
    name: name,
    baseFeeFen: base,
    freeThresholdFen: free,
    minOrderFen: min,
    packagingWeightG: Math.max(0, Number(q.packagingWeightG || 0)),
    weightBilling: !!q.weightBilling,
    firstWeightG: Math.max(100, Number(q.firstWeightG || 1000)),
    extraWeightFeeFen: Math.max(0, Number(q.extraWeightFeeFen || 0)),
    remoteProvinces: remoteProvinces,
    remoteSurchargeFen: remoteSurchargeFen,
    regionRules: rules,
    enabled: q.enabled === undefined ? true : !!q.enabled,
  };
  /*
   * freeShipping 只在显式传入时返回。
   * 老版本运营端保存模板时不会带这个字段，如果这里给个默认 false 再被
   * Object.assign 写进已有模板，就会把运营刚打开的开关悄悄关掉 ——
   * 与上面 enabled 的保留语义保持一致：不传 = 不动。
   */
  if (q.freeShipping !== undefined) out.freeShipping = !!q.freeShipping;
  return out;
}

function save(d, admin, q) {
  const v = validate(q);
  let row = (d.freightTemplates || []).filter(function (x) { return Number(x.id) === Number(q.id); })[0];
  if (row && q.enabled === undefined) v.enabled = row.enabled !== false;
  const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  const before = row ? Object.assign({}, row) : {};
  if (!row) {
    const maxId = (d.freightTemplates || []).reduce(function (m, x) { return Math.max(m, Number(x.id) || 0); }, 0);
    row = Object.assign({ id: maxId + 1, createTime: now }, v);
    d.freightTemplates.push(row);
  } else {
    Object.assign(row, v, { updateTime: now });
  }
  adminRules.writeOperationLog(d, admin, '运费模板', '保存', 'FT:' + row.id, row.name, before, row);
  return textOf(row);
}

function toggle(d, admin, id) {
  const row = (d.freightTemplates || []).filter(function (x) { return Number(x.id) === Number(id); })[0];
  if (!row) throw bizError(40406, '运费模板不存在');
  row.enabled = row.enabled === false;
  row.updateTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  adminRules.writeOperationLog(d, admin, '运费模板', row.enabled ? '启用' : '停用',
    'FT:' + row.id, row.name, {}, { enabled: row.enabled });
  return textOf(row);
}

module.exports = {
  REMOTE_DEFAULT,
  defaults,
  list,
  ofShop,
  effectiveOfShop,
  save,
  toggle,
  viewOf: textOf,
  rulesOf,
  resolveRule,
};

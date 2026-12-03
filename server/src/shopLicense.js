/**
 * 店铺主体证照（平台侧核验登记）
 *
 * 为什么必须有这组字段
 * ------------------------------------------------------------------
 * 上线前审计发现 `shops` 表只有店名、地址、电话，**没有任何主体资质字段**，
 * 也就是说平台无法回答「这家店背后是谁、有没有执照、执照什么时候到期」。
 * 这是《电子商务法》第二十七条的硬性义务：
 *
 *   电子商务平台经营者应当要求申请进入平台销售商品或者提供服务的经营者
 *   提交其身份、地址、联系方式、行政许可等真实信息，进行核验、登记，
 *   建立登记档案，并定期核验更新。
 *
 * 第二十八条还要求向市场监督管理部门报送平台内经营者的身份信息，
 * 因此证照号必须**结构化落库**（licence_no），不能只存一张照片 ——
 * 只存图片的话，报送时要靠人眼看图敲字，等于没建档案。
 *
 * 豁免边界（第十条）
 * ------------------------------------------------------------------
 * 第十条：个人销售自产农副产品、家庭手工业产品，以及依照法律、行政法规
 * 不需要办理市场主体登记的个人，不需要办理市场主体登记。
 *
 * 本项目主体是助残农户，直供点卖的就是自产农副产品 —— 这部分依法豁免。
 * 但豁免不等于「什么都不用核」：必须关联一个已通过实名认证的农户
 * （身份证与残疾证明在 farmer_cert_records / farmer_qualifications 里），
 * 否则就是一个凭空出现的店，比没执照更危险。
 *
 * 所以判定分两路：
 *   needLicense = true   企业 / 个体工商户 / 合作社 → 四要素齐全（号、名、图、有效期）
 *   needLicense = false  个人自产自销 → 必须绑定已认证农户
 *
 * 字段口径
 * ------------------------------------------------------------------
 *   entityType       主体类型（见 ENTITY_TYPES）
 *   licenseNo        统一社会信用代码 / 注册号（个人豁免时为空）
 *   licenseName      证照上的主体名称 —— 与店名分开存，两者经常不一样，
 *                    用店名代替执照名会让报送数据和实际主体对不上
 *   licenseImg       执照原件照片（核验留档，运营可复查）
 *   licenseExpire    有效期至：'长期' 或 'YYYY-MM-DD'
 *   licenseVerifiedAt 运营核验通过时间（ms），0 = 未核验
 *
 * 纪律：改了任何一个证照字段 → licenseVerifiedAt 必须清零。
 * 否则「换张执照自动变成已核验」，核验门禁就是摆设。这条在 routes/admin/shop.js
 * 的 save 与 routes/mp.merchant.js 的商家提交里都落实，并由
 * smoke_shop_license.js 的「改动即清零」断言守住。
 *
 * 商家自助上传（谁填、谁核）
 * ------------------------------------------------------------------
 * 平台没有给几十家小店配专职录入员，运营挨家催执照再手敲一遍证号，
 * 既不现实也更容易错。所以证照由**商家自己提交**，平台只做**核验**。
 *
 * 但「商家能填」不等于「商家说了算」，两侧校验刻意不对称：
 *   运营端 sanitize()        宽松：允许分步录入、允许存过期证照留档
 *   商家端 merchantSubmit()  严格：非空即须齐、过期不收、不许自己宣布豁免
 * 因为运营是可信录入者（填错自己复核时能看出），商家是利益相关方
 * （自授豁免 = 自己给自己发免死金牌，必须由平台裁定）。
 *
 * 商家提交 ≠ 核验通过：写入后 licenseVerifiedAt 一律清零、转入 pending，
 * 由运营核验后才恢复公示。rejectReason 只有运营能写，商家只能看。
 */

const { bizError } = require('./http');

/** 主体类型：key 落库，name 给运营看 */
const ENTITY_TYPES = [
  {
    key: 'enterprise',
    name: '企业',
    needLicense: true,
    desc: '有限公司等企业法人，需营业执照',
  },
  {
    key: 'individual_business',
    name: '个体工商户',
    needLicense: true,
    desc: '个体工商户营业执照',
  },
  {
    key: 'cooperative',
    name: '农民专业合作社',
    needLicense: true,
    desc: '农民专业合作社法人营业执照',
  },
  {
    key: 'individual',
    name: '个人（自产农副产品直销）',
    needLicense: false,
    desc: '依《电子商务法》第十条免于市场主体登记，但必须关联已认证农户',
  },
];

/** 有效期「长期」的固定写法（营业执照上印的就是这两个字） */
const LONG_TERM = '长期';

/** 字段 → 运营可读名称（报错文案用，不要在前端各写一份） */
const FIELD_LABEL = {
  entityType: '主体类型',
  licenseNo: '统一社会信用代码',
  licenseName: '证照主体名称',
  licenseImg: '营业执照照片',
  licenseExpire: '证照有效期',
  farmerId: '关联农户',
};

function typeOf(key) {
  const k = String(key || '').trim();
  return ENTITY_TYPES.filter(function (t) { return t.key === k; })[0] || null;
}

function labelOf(key) {
  const t = typeOf(key);
  return t ? t.name : '';
}

/** 供前端下拉用（与 server 同源，避免前端另写一份枚举） */
function options() {
  return ENTITY_TYPES.map(function (t) {
    return { key: t.key, name: t.name, desc: t.desc, needLicense: !!t.needLicense };
  });
}

/**
 * 有效期合法性：'长期' 或 YYYY-MM-DD
 * 不校验「不能早于今天」—— 过期证照要能存下来（历史留档），
 * 由审核环节拦，而不是让人填不进去。
 */
function isExpireText(v) {
  const s = String(v || '').trim();
  if (!s) return false;
  if (s === LONG_TERM) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00');
  if (isNaN(d.getTime())) return false;
  // 反查格式化结果，挡掉 2026-02-31 这种「Date 会自动进位」的假日期
  const back = d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
  return back === s;
}

/** 证照是否已过期（'长期' 恒 false；格式不合法时按「未过期」处理，交给格式校验报错） */
function isExpired(expire, nowMs) {
  const s = String(expire || '').trim();
  if (!s || s === LONG_TERM) return false;
  if (!isExpireText(s)) return false;
  const now = nowMs === undefined ? Date.now() : nowMs;
  // 到期当天仍算有效，次日 00:00 起失效
  const end = new Date(s + 'T23:59:59').getTime();
  return now > end;
}

/** 临期预警窗口（天）：到期前 30 天内提醒运营换证，对应第二十七条「定期核验更新」 */
const EXPIRING_DAYS = 30;

/**
 * 证照是否即将到期（30 天内）
 *
 * 已过期不算临期 —— 过期是「已经违规」，处理动作不同（先停业还是先换证），
 * 混在一个数里会让运营分不清轻重缓急。
 */
function isExpiring(expire, nowMs) {
  const s = String(expire || '').trim();
  if (!s || s === LONG_TERM) return false;
  if (!isExpireText(s)) return false;
  const now = nowMs === undefined ? Date.now() : nowMs;
  if (isExpired(s, now)) return false;
  const end = new Date(s + 'T23:59:59').getTime();
  return end - now <= EXPIRING_DAYS * 24 * 3600 * 1000;
}

/**
 * 清洗运营端提交的证照字段（保存时用，宽松：允许分步录入）
 *
 * 只做格式校验，不做必填校验 —— 缺什么由 auditEligibility() 在审核时拦。
 * 理由：运营录一家店常常要先要材料，不让存草稿就只能一次填完，
 * 实际会逼着人先随便填再改，反而脏数据。
 *
 * @returns {{entityType, licenseNo, licenseName, licenseImg, licenseExpire}}
 */
function sanitize(input) {
  const q = input || {};
  const entityType = String(q.entityType || '').trim();
  if (entityType && !typeOf(entityType)) {
    throw bizError(40002, '主体类型无效（' + ENTITY_TYPES.map(function (t) { return t.key; }).join(' / ') + '）');
  }
  // 统一社会信用代码只有大写字母和数字；老注册号是纯数字，一并放过
  const licenseNo = String(q.licenseNo || '').trim().toUpperCase();
  if (licenseNo && !/^[0-9A-Z]{4,32}$/.test(licenseNo)) {
    throw bizError(40002, '统一社会信用代码应为 4–32 位字母数字');
  }
  const licenseName = String(q.licenseName || '').trim().slice(0, 128);
  const licenseImg = String(q.licenseImg || '').trim().slice(0, 512);
  if (licenseImg && !/^(https?:\/\/|\/uploads\/|uploads\/)/.test(licenseImg)) {
    throw bizError(40002, '营业执照照片地址不合法，请重新上传');
  }
  const licenseExpire = String(q.licenseExpire || '').trim();
  if (licenseExpire && !isExpireText(licenseExpire)) {
    throw bizError(40002, "证照有效期格式应为 YYYY-MM-DD 或「长期」");
  }
  return {
    entityType: entityType,
    licenseNo: licenseNo,
    licenseName: licenseName,
    licenseImg: licenseImg,
    licenseExpire: licenseExpire,
  };
}

/**
 * 审核准入判定
 *
 * @param {object} shop 已落库的店铺对象（camelCase）
 * @param {number} [nowMs] 便于测试注入当前时间
 * @returns {{ok:boolean, missing:string[], missingLabels:string[], expired:boolean, exempt:boolean, reason:string}}
 */
function auditEligibility(shop, nowMs) {
  const s = shop || {};
  const entityType = String(s.entityType || '').trim();
  const t = typeOf(entityType);

  if (!t) {
    return {
      ok: false,
      missing: ['entityType'],
      missingLabels: [FIELD_LABEL.entityType],
      expired: false,
      exempt: false,
      reason: '未登记主体类型：请先确认这家店是企业、个体工商户、合作社，还是个人自产自销',
    };
  }

  if (!t.needLicense) {
    // 个人自产自销：豁免执照，但必须挂在已认证农户上
    const farmerId = Number(s.farmerId || 0);
    if (!farmerId) {
      return {
        ok: false,
        missing: ['farmerId'],
        missingLabels: [FIELD_LABEL.farmerId],
        expired: false,
        exempt: true,
        reason: '个人自产自销免于市场主体登记，但必须关联已通过实名认证的农户；当前未关联',
      };
    }
    return { ok: true, missing: [], missingLabels: [], expired: false, exempt: true, reason: '' };
  }

  const missing = [];
  if (!String(s.licenseNo || '').trim()) missing.push('licenseNo');
  if (!String(s.licenseName || '').trim()) missing.push('licenseName');
  if (!String(s.licenseImg || '').trim()) missing.push('licenseImg');
  if (!String(s.licenseExpire || '').trim()) missing.push('licenseExpire');

  if (missing.length) {
    return {
      ok: false,
      missing: missing,
      missingLabels: missing.map(function (k) { return FIELD_LABEL[k]; }),
      expired: false,
      exempt: false,
      reason: labelOf(entityType) + '必须登记营业执照，缺少：' +
        missing.map(function (k) { return FIELD_LABEL[k]; }).join('、'),
    };
  }

  if (isExpired(s.licenseExpire, nowMs)) {
    return {
      ok: false,
      missing: ['licenseExpire'],
      missingLabels: [FIELD_LABEL.licenseExpire],
      expired: true,
      exempt: false,
      reason: '营业执照已于 ' + s.licenseExpire + ' 到期，请更新证照后再审核',
    };
  }

  return { ok: true, missing: [], missingLabels: [], expired: false, exempt: false, reason: '' };
}

/**
 * 运营端列表/详情用的证照摘要
 *
 * 列表页只需要「齐不齐、核没核」两个判断，不要把证号图片全量下发 ——
 * 一个 100 家店的列表多带 512 字节图片地址没有意义，还会拖慢首屏。
 */
function summaryOf(shop, nowMs) {
  const s = shop || {};
  const el = auditEligibility(s, nowMs);
  const verifiedAt = Number(s.licenseVerifiedAt || 0);
  const submitAt = Number(s.licenseSubmitAt || 0);
  // 驳回原因只有「未核验」时才有意义：核验通过后残留的旧原因不该再展示
  const rejectReason = verifiedAt > 0 ? '' : String(s.licenseRejectReason || '').trim();
  let state = 'missing'; // missing 未登记 / incomplete 待补齐 / expired 已过期
  if (el.ok) state = verifiedAt > 0 ? 'verified' : 'pending';
  if (el.expired) state = 'expired';
  if (!el.ok && !el.expired) state = s.entityType ? 'incomplete' : 'missing';
  /*
   * 驳回优先级最高（除非已核验）。
   * 「已驳回」比「已过期」「待补齐」更有指向性 —— 前者说明平台看过材料并给了
   * 具体理由，运营和商家都该先处理这条；把过期盖在驳回之上，运营会以为
   * 只是证件旧了，看不到自己上次驳回时写的是什么。
   */
  if (!verifiedAt && rejectReason) state = 'rejected';
  return {
    entityType: s.entityType || '',
    entityTypeLabel: labelOf(s.entityType),
    licenseNo: s.licenseNo || '',
    licenseExpire: s.licenseExpire || '',
    verifiedAt: verifiedAt,
    /** 商家最近一次自助提交时间（0 = 从未自助提交过，走的是运营录入） */
    submitAt: submitAt,
    rejected: !!(!verifiedAt && rejectReason),
    /** 直接给列表用，运营不必点进详情才知道为什么被退回 */
    rejectReason: rejectReason.slice(0, 80),
    /** 已登记且四要素齐（不管核验时间），可审核通过 */
    eligible: el.ok,
    exempt: el.exempt,
    /** 客观过期事实，与 state 分开给：驳回中的店也可能是过期证 */
    expired: el.expired,
    /**
     * 30 天内到期。单独给字段而不是塞进 state：
     * state 已被前端做成配色映射（4 色 5 值），再插一个值要连带改配色和筛选，
     * 而「临期」本质是 pending/verified 之上的一个提醒标记，不该改变核验状态本身。
     */
    expiring: !el.expired && isExpiring(s.licenseExpire, nowMs),
    state: state,
    stateText: STATE_TEXT[state],
    reason: el.reason,
  };
}

const STATE_TEXT = {
  missing: '未登记',
  incomplete: '待补齐',
  expired: '已过期',
  pending: '待核验',
  rejected: '已驳回',
  verified: '已核验',
};

/** 详情页用的完整视图（含照片地址） */
function detailOf(shop, nowMs) {
  const s = shop || {};
  const verifiedAt = Number(s.licenseVerifiedAt || 0);
  return Object.assign(summaryOf(s, nowMs), {
    licenseName: s.licenseName || '',
    licenseImg: s.licenseImg || '',
    /** 列表里的 reason 截到 80 字，详情要给运营看全，否则改到一半就断了 */
    rejectReason: verifiedAt > 0 ? '' : String(s.licenseRejectReason || '').trim(),
    options: options(),
  });
}

/**
 * 商家可自助提交的字段白名单
 *
 * 只这几个。licenseVerifiedAt / licenseRejectReason / licenseSubmitAt 是平台侧
 * 状态字段，商家即使传上来也必须被丢弃 —— 否则商家能自己把店标成「已核验」。
 */
const MERCHANT_FIELDS = ['entityType', 'licenseNo', 'licenseName', 'licenseImg', 'licenseExpire'];

/**
 * 商家自助提交证照
 *
 * 与运营端 sanitize() 的三处刻意差异：
 *
 * 1. **不许自授豁免**。`individual`（个人自产农副产品直销）能免执照，是因为
 *    第十条 + 平台核实了「确实卖自家种的东西、且已实名认证」。让商家自己勾这项，
 *    等于把免死金牌发给利益相关方。所以：只有当平台已把这家店定为 individual
 *    时商家才能维持；否则一律拒绝。
 *    （反向允许：豁免户补上执照升级成个体工商户/企业，平台求之不得。）
 *
 * 2. **过期不收**。运营端允许存过期证照是为了留档追溯；商家端提交一份已经
 *    过期的执照毫无意义，只会让运营白核一次。
 *
 * 3. **一次填齐**。运营端允许分步录入（先要材料再补），商家端是表单弹窗，
 *    缺项直接退回，避免运营看到半截数据还要打电话问。
 *
 * 无变更时返回 null（no-op）：商家点一下保存不该把「已核验」冲掉 ——
 * 那会让 C 端公示凭空消失，而实际什么都没改。
 *
 * @returns {object|null} 待写入 shops 的扁平字段；null 表示没有任何变更
 */
function merchantSubmit(shop, input, nowMs) {
  const cur = shop || {};
  const now = nowMs === undefined ? Date.now() : nowMs;
  const clean = sanitize(input);

  if (!clean.entityType) throw bizError(40311, '请选择经营主体类型');

  const t = typeOf(clean.entityType);
  const isExemptNow = String(cur.entityType || '') === 'individual';
  if (!t.needLicense && !isExemptNow) {
    throw bizError(40311,
      '「个人（自产农副产品直销）」可免于办理市场主体登记，但需由平台核实后设置，不能自行选择。' +
      '如您确实销售自产农副产品，请联系平台客服提交材料。');
  }

  if (t.needLicense) {
    const missing = [];
    if (!clean.licenseNo) missing.push('licenseNo');
    if (!clean.licenseName) missing.push('licenseName');
    if (!clean.licenseImg) missing.push('licenseImg');
    if (!clean.licenseExpire) missing.push('licenseExpire');
    if (missing.length) {
      throw bizError(40311, '请补全：' +
        missing.map(function (k) { return FIELD_LABEL[k]; }).join('、'));
    }
    if (isExpired(clean.licenseExpire, now)) {
      throw bizError(40311, '证照已于 ' + clean.licenseExpire +
        ' 到期，请提交在有效期内的营业执照');
    }
  } else {
    // 豁免户：清掉证照四要素，避免留下「既是豁免又挂着别人家执照」的脏数据
    clean.licenseNo = '';
    clean.licenseName = '';
    clean.licenseImg = '';
    clean.licenseExpire = '';
  }

  const patch = {
    entityType: clean.entityType,
    licenseNo: clean.licenseNo,
    licenseName: clean.licenseName,
    licenseImg: clean.licenseImg,
    licenseExpire: clean.licenseExpire,
  };

  const contentChanged = MERCHANT_FIELDS.some(function (k) {
    return String(cur[k] || '') !== String(patch[k] || '');
  });
  /*
   * 内容没变但有驳回原因 → 仍允许提交（重新排队）。
   * 商家被驳回后可能只是重新拍了照片又改回原文案，或者干脆没改就点提交；
   * 前者 contentChanged 已为 true，后者走到这里 —— 让他重新排队看一次，
   * 比让他对着「已驳回」干瞪眼强。
   */
  const wasRejected = !Number(cur.licenseVerifiedAt || 0) &&
    !!String(cur.licenseRejectReason || '').trim();
  if (!contentChanged && !wasRejected) return null;

  patch.licenseSubmitAt = now;
  patch.licenseRejectReason = '';
  // 商家提交一律重新核验：新照片/新证号没被平台看过，不能继承旧核验
  patch.licenseVerifiedAt = 0;
  return patch;
}

/**
 * 商家端证照视图
 *
 * 商家看到的和运营看到的**不是同一份**：运营看核验状态、驳回原因、照片（判断真假）；
 * 商家看「我还差什么 / 为什么被退回 / 什么时候恢复公示」。所以不复用 detailOf，
 * 文案与可选项都按商家视角裁剪。
 */
function merchantView(shop, nowMs) {
  const s = shop || {};
  const sum = summaryOf(s, nowMs);
  const isExemptNow = String(s.entityType || '') === 'individual';
  const rejectReason = sum.rejected ? String(s.licenseRejectReason || '').trim() : '';

  let tip = '';
  if (sum.state === 'verified') {
    if (sum.expiring) {
      tip = '执照将于 ' + s.licenseExpire + ' 到期，请尽快换证并提交，'
        + '逾期未更新平台将暂停本店营业。';
    } else if (sum.exempt) {
      tip = '平台已核验：本店依法无需办理市场主体登记，不需要上传执照。';
    } else {
      tip = '平台已核验通过。如需换证请重新提交 —— 复核期间本店主体信息将暂不对外公示。';
    }
  } else if (sum.state === 'rejected') {
    // 原因可能自带句号，补一个分隔再接下句，避免「看不清请修改」糊成一句
    const reasonText = /[。！？.!?]$/.test(rejectReason)
      ? rejectReason + ' '
      : rejectReason + '。';
    tip = '平台未通过核验：' + reasonText + '请修改后重新提交。';
  } else if (sum.state === 'expired') {
    tip = '执照已于 ' + s.licenseExpire + ' 到期，请上传在有效期内的新执照。';
  } else if (sum.state === 'missing') {
    tip = '还没登记经营主体。上传营业执照后由平台核验，核验通过才能开业。';
  } else if (sum.state === 'incomplete') {
    tip = sum.reason || '证照信息不完整，请补齐后提交。';
  } else {
    tip = '已提交，等待平台核验（通常 1 个工作日内）。核验通过后主体信息将对买家公示。';
  }

  return {
    entityType: sum.entityType,
    entityTypeLabel: sum.entityTypeLabel,
    licenseNo: s.licenseNo || '',
    licenseName: s.licenseName || '',
    licenseImg: s.licenseImg || '',
    licenseExpire: s.licenseExpire || '',
    verifiedAt: sum.verifiedAt,
    submitAt: sum.submitAt,
    rejected: sum.rejected,
    rejectReason: rejectReason,
    expired: sum.expired,
    expiring: sum.expiring,
    exempt: sum.exempt,
    state: sum.state,
    stateText: sum.stateText,
    /* 豁免项对非豁免户置灰：能看见规则（知道自己可能符合），但不能自己勾 */
    options: options().map(function (o) {
      return {
        key: o.key,
        name: o.name,
        desc: o.desc,
        needLicense: o.needLicense,
        disabled: !o.needLicense && !isExemptNow,
      };
    }),
    tip: tip,
  };
}

/**
 * C 端公示视图（《电子商务法》第十五条）
 *
 * 第十五条：电子商务经营者应当在其首页显著位置，持续公示营业执照信息、
 * 与其经营业务有关的行政许可信息、属于依照本法第十条规定的不需要办理
 * 市场主体登记情形等信息，或者上述信息的链接标识。
 *
 * 平台内经营者也在「电子商务经营者」范围内 —— 商家店铺页/商品页公示
 * 主体信息是法定义务，不只是平台自身在「关于我们」页挂个执照就行。
 *
 * 三条硬口径：
 *   1. 只公示「已核验且未过期」的。未核验 = 平台还没履行核验义务，
 *      这时候把信息挂出去等于公示一份没核过的材料，比不公示更糟。
 *      注意返回 disclosed:false 而不是 "暂未公示" 文案 —— 那是把平台的
 *      失职印在顾客脸上，前端应该整块隐藏。
 *   2. 豁免户不公示执照，公示「依法无需登记」这一事实本身，
 *      这正是第十五条第二类应公示信息。写成一句能看懂的人话，
 *      而不是甩法条编号。
 *   3. **不下发照片地址**。营业执照照片是核验留档，公示的是登记信息
 *      （名称/类型/代码/有效期），原图给出去会被拿去冒用开店。
 *      因此这里刻意不含 licenseImg，前端也拿不到。
 *
 * @returns {{disclosed:false} | object}
 */
function publicView(shop, nowMs, d) {
  const s = shop || {};
  const verifiedAt = Number(s.licenseVerifiedAt || 0);
  const el = auditEligibility(s, nowMs);

  /*
   * 平台设置里的「经营主体证照公示」开关是关的 → 整块不公示。
   * 证照数据本身保留在库里，开关重新打开即恢复。
   * 注意：这里返回 disclosed:false，与「未核验」同一出口 —— 前端统一整块隐藏，
   * 不会出现「因后台关掉了所以看不到」这种不该给顾客看的信息。
   */
  if (d && !require('./platformConfig').shouldPublishLicense(d)) {
    return { disclosed: false };
  }

  // 未核验 / 已过期 / 要素不齐 → 不公示
  if (!verifiedAt || !el.ok) return { disclosed: false };

  if (el.exempt) {
    return {
      disclosed: true,
      exempt: true,
      entityType: 'individual',
      entityTypeLabel: labelOf('individual'),
      licenseName: '',
      licenseNo: '',
      licenseExpire: '',
      title: '依法无需办理市场主体登记',
      note: '本店销售农户自产的农副产品，依《电子商务法》第十条免于办理市场主体登记；' +
        '经营者身份已由平台核验，并已关联实名认证农户。',
      verifiedAt: verifiedAt,
      verifiedDate: fmtDate(verifiedAt),
    };
  }

  return {
    disclosed: true,
    exempt: false,
    entityType: s.entityType,
    entityTypeLabel: labelOf(s.entityType),
    licenseName: s.licenseName || '',
    licenseNo: s.licenseNo || '',
    licenseExpire: s.licenseExpire || '',
    title: '营业执照',
    note: '以上主体信息由平台核验登记，与营业执照登记信息一致。',
    verifiedAt: verifiedAt,
    verifiedDate: fmtDate(verifiedAt),
  };
}

/** 毫秒时间戳 → YYYY-MM-DD（公示页只显示到天，不必给到秒） */
function fmtDate(ms) {
  const n = Number(ms || 0);
  if (!n) return '';
  const d = new Date(n);
  if (isNaN(d.getTime())) return '';
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

module.exports = {
  ENTITY_TYPES: ENTITY_TYPES,
  LONG_TERM: LONG_TERM,
  EXPIRING_DAYS: EXPIRING_DAYS,
  FIELD_LABEL: FIELD_LABEL,
  options: options,
  typeOf: typeOf,
  labelOf: labelOf,
  isExpireText: isExpireText,
  isExpired: isExpired,
  isExpiring: isExpiring,
  sanitize: sanitize,
  auditEligibility: auditEligibility,
  summaryOf: summaryOf,
  detailOf: detailOf,
  MERCHANT_FIELDS: MERCHANT_FIELDS,
  merchantSubmit: merchantSubmit,
  merchantView: merchantView,
  publicView: publicView,
};

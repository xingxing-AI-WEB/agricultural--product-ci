/**
 * 售后规则（F2）—— 唯一口径：原因分类 / 举证要求 / 理赔时限。
 *
 * 改造前的问题
 * ------------
 * - 「退款原因」只是前端 `config.REFUND_REASONS` 里的五个字符串，后端
 *   `/order/refund` 只校验 `if (!q.reason)`，不校验原因是否合法；
 * - 「坏果包赔窗口」`platform_settings.damage_window_days` 只保存展示，
 *   真正判定窗口的是 `settlement_configs.afterSaleDays`（粒度是整单，不分原因）；
 * - 坏果/缺重这类必须举证的原因不传图也能提交；
 * - 微信端说「签收后 24 小时内反馈有效」、后台窗口是 7 天、商品页文案又写
 *   「按实际坏果比例退款或补发」（系统实际只能全额退款）—— 三处互相打架。
 *
 * 本模块把上述规则收成一份可执行的口径，供 `/api/mp/order/refund` 校验、
 * 订单详情下发、运营端售后弹窗展示共用。
 *
 * 关键设计
 * --------
 * 1. `resolve(input)` 兼容两种入参：新客户端传 `reasonCode`；老客户端/历史脚本
 *    只传 `reason` 文案（含「质量问题」「test」这类非标准文案）。匹配不到就按
 *    `legacy` 处理（不强制举证），保证老入口不被新规则误伤。
 * 2. 时限分两种：坏果类（damageWindow=true）走 `damageWindowDays`；其它原因走
 *    `afterSaleDays`。两个窗口都只对「已确认收货」的订单生效（待收货本来就能申请）。
 *    窗口为 0 表示该类售后关闭（与 afterSaleDays 既有含义一致）。
 * 3. 举证要求只对带 code 的标准原因生效，`requiresPhoto` 的至少要 1 张照片。
 */

const { bizError } = require('./http');

/** 原因大类：前端展示与运营分流用，不参与资金计算 */
const CATEGORY = {
  quality: '质量/破损',
  quantity: '数量/错漏发',
  logistics: '物流',
  preference: '主观原因',
  other: '其他',
};

/**
 * 标准原因目录（顺序即 C 端展示顺序）。
 *
 * requiresPhoto：提交时必须上传至少 1 张凭证照片（坏果/破损/缺重必须「坏果与面单同框」）。
 * damageWindow：是否受「坏果包赔窗口」约束（平台设置 damageWindowDays）。
 * hint：C 端选项下方的一句话说明，也用于举证提示。
 */
const REASONS = [
  {
    code: 'not_received', label: '未收到货', category: 'logistics',
    requiresPhoto: false, damageWindow: false,
    hint: '物流显示未送达，或长时间无更新',
  },
  {
    code: 'lost', label: '快递丢失', category: 'logistics',
    requiresPhoto: false, damageWindow: false,
    hint: '物流异常、丢件，可附物流截图',
  },
  {
    code: 'no_longer_wanted', label: '拍错了 / 不想要了', category: 'preference',
    requiresPhoto: false, damageWindow: false,
    hint: '商品完好可二次销售',
  },
  {
    code: 'damaged', label: '运输破损', category: 'quality',
    requiresPhoto: true, damageWindow: true,
    hint: '外箱破损、挤压变形，请拍破损处与快递面单同框',
  },
  {
    code: 'spoiled', label: '腐烂变质', category: 'quality',
    requiresPhoto: true, damageWindow: true,
    hint: '生鲜腐坏、变味，请拍坏果与快递面单同框',
  },
  {
    code: 'underweight', label: '缺斤少两', category: 'quality',
    requiresPhoto: true, damageWindow: true,
    hint: '净重不足，请拍称重照片与面单同框',
  },
  {
    code: 'wrong_item', label: '错发漏发', category: 'quantity',
    requiresPhoto: true, damageWindow: false,
    hint: '收到商品与订单不一致，请拍实物与面单',
  },
  {
    code: 'not_as_described', label: '与描述不符', category: 'quality',
    requiresPhoto: true, damageWindow: false,
    hint: '规格/产地/品级与详情页不符，请拍对比图',
  },
  {
    code: 'other', label: '其他', category: 'other',
    requiresPhoto: false, damageWindow: false,
    hint: '请补充说明，便于商家更快处理',
  },
];

const BY_CODE = {};
REASONS.forEach(function (r) { BY_CODE[r.code] = r; });

function categoryText(category) {
  return CATEGORY[category] || CATEGORY.other;
}

function reasonView(r) {
  return {
    code: r.code,
    label: r.label,
    category: r.category,
    categoryText: categoryText(r.category),
    requiresPhoto: !!r.requiresPhoto,
    damageWindow: !!r.damageWindow,
    hint: r.hint || '',
  };
}

/** 标准原因目录（给 C 端渲染选项；不含窗口，窗口看 policyOf） */
function list() {
  return REASONS.map(reasonView);
}

/**
 * 把一次售后申请的入参归一成标准原因。
 *
 * @param {object} input  { reasonCode?, reason? }（ctx.q / 订单 refund 记录都适用）
 * @returns {object|null} 标准原因视图；无任何原因时返回 null
 */
function resolve(input) {
  const src = input || {};
  const code = String(src.reasonCode || src.reason_code || '').trim();
  if (code) {
    // 传了 code 就只认 code：未知 code 是调用方传错，不能静默降级成「其他」
    if (!BY_CODE[code]) {
      throw bizError(40007, '退款原因无效，请重新选择');
    }
    return Object.assign(reasonView(BY_CODE[code]), { legacy: false });
  }
  const label = String(src.reason || '').trim();
  if (!label) return null;
  const byLabel = REASONS.filter(function (r) { return r.label === label; })[0];
  if (byLabel) return Object.assign(reasonView(byLabel), { legacy: false });
  // 历史/老客户端文案：保留原样，不强制举证，窗口按「普通售后」算
  return {
    code: '',
    label: label,
    category: 'other',
    categoryText: categoryText('other'),
    requiresPhoto: false,
    damageWindow: false,
    hint: '',
    legacy: true,
  };
}

/**
 * 该原因适用的售后窗口（天）。
 * @param {object} reason resolve() 的返回值
 * @param {object} d      请求快照（读平台设置 / 结算配置）
 */
function windowDaysOf(reason, d) {
  if (reason && reason.damageWindow) {
    return require('./platformConfig').damageWindowDays(d);
  }
  const sc = require('./settlementConfig');
  return sc.daysOf(sc.effective(d || {}, {}).config.afterSaleDays, 7);
}

/**
 * 校验售后时限。
 *
 * - 只对「已完成（3）」的订单生效：待收货（2）本身还没签收，不存在「签收后 N 天」；
 * - receiveTime/finishTime 都缺失（老数据）时不做窗口判定，与改造前一致；
 * - 超时文案保留「售后期限」字样（老前端/老测试按它判断）。
 */
function assertWithinWindow(order, reason, d, now) {
  if (!order || Number(order.status) !== 3) return;
  const base = Number(order.receiveTime || order.finishTime || 0);
  if (!base) return;
  const days = windowDaysOf(reason, d);
  const t = now === undefined ? Date.now() : Number(now);
  if (!(days > 0)) {
    throw bizError(40006, reason && reason.damageWindow
      ? '坏果包赔窗口已关闭，暂不受理此类售后申请'
      : '售后窗口已关闭（0 天），暂不受理售后申请');
  }
  if (t > base + days * 24 * 3600 * 1000) {
    throw bizError(40006, '已超过 ' + days + ' 天售后期限');
  }
}

/** 校验举证：带 requiresPhoto 的标准原因至少需要 1 张照片 */
function assertEvidence(reason, images) {
  if (!reason || !reason.requiresPhoto) return;
  const n = Array.isArray(images) ? images.length : 0;
  if (n < 1) {
    throw bizError(40007, '该退款原因需上传至少 1 张凭证照片（' + reason.hint + '）');
  }
}

/**
 * 订单详情下发的售后政策（C 端据此渲染「签收后 X 天内可申请」）。
 * 只算天数与是否开启，不替前端算截止时间戳（截止时间已由 rules.orderBrief 的
 * afterSaleDeadline 提供，注意那个字段用的是 afterSaleDays 统一口径）。
 */
function policyOf(d) {
  const sc = require('./settlementConfig');
  const generalDays = sc.daysOf(sc.effective(d || {}, {}).config.afterSaleDays, 7);
  const damageDays = require('./platformConfig').damageWindowDays(d);
  return {
    generalDays: generalDays,
    damageWindowDays: damageDays,
    damageEnabled: damageDays > 0,
  };
}

module.exports = {
  CATEGORY,
  REASONS,
  list,
  resolve,
  windowDaysOf,
  assertWithinWindow,
  assertEvidence,
  policyOf,
  categoryText,
};

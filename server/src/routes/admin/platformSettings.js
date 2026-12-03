/**
 * 平台设置（设计稿 A45）：全站级配置读写。
 *
 * 单行表设计（id 恒为 1）：
 *   - 平台级配置不需要版本链，历史留痕交给 audit_logs（writeOperationLog 带 before/after）；
 *   - 读取时若无记录，返回代码默认值（不是空对象）—— 页面不该因为「没配过」就一片空白。
 *
 * 权限：查看 system:admin:view（与系统设置同级），保存 system:admin:save（超管/运营主管）。
 */

const util = require('../../util');
const adminRules = require('../../adminRules');
const { bizError } = require('../../http');

const ROW_ID = 1;

/** 代码默认值：与 schema.sql 的 DEFAULT 保持一致 */
const DEFAULTS = {
  id: ROW_ID,
  platformName: '乡善集',
  appId: '',
  operatorSubject: '',
  icpNo: '',
  serviceFeeBp: 500,
  techFeeMode: 'order',
  taxRateBp: 150,
  damageWindowDays: 7,
  autoConfirmDays: 7,
  afterSaleDays: 15,
  deliverHours: 48,
  overtimeRemindHours: 24,
  expressWhitelist: '中通,圆通,申通,韵达,极兔,邮政',
  remoteProvinces: '新疆,西藏,青海,内蒙古',
  licensePublic: 1,
  foodQualRequired: 1,
  materialAutoDelete: 0,
  sensitiveMask: 1,
  updateTime: '',

  /* ---------- 内容运营（设计稿 M29 / M47 / M52）：运营可改，改完发版即生效 ---------- */
  launchSloganTop: '小小善意\n也能长出大大的希望',
  launchHeroTitle: '一起做公益',
  launchHeroSide: '一个人的善意很小，一群人的善意能改一块田',
  launchNote1: '看|一个真实故事',
  launchNote2: '买|一份农户好物',
  launchNote3: '享|一次顺手转发',
  launchGoText: '推开集市门',
  launchFootTip: '汇聚乡村善意 · 轻点屏幕即可进入',
  appSubtitle: '助残增收 · 产地直供 · 乡村振兴',
  certSlogan: '助残公益 · 乡村振兴',
  certHeroSlogan: '善意让生活更有力',
  certCopyTpl: '感谢你与乡善集携手，为「{name}」{action}',
  stayTipSuffix: '（仅可捐赠，不可换零钱）',
  splashCampaignUrl: '',
  splashCampaignEnabled: 0,
  // 客服与主体公示：about 页 / 帮助页直接展示，原先写死在 WXML 里
  servicePhone: '',
  serviceWechat: '',
  serviceQrUrl: '',
};

/** 内容运营字段白名单：保存时逐字段取值 + 长度校验 */
const CONTENT_KEYS = [
  'launchSloganTop',
  'launchHeroTitle',
  'launchHeroSide',
  'launchNote1',
  'launchNote2',
  'launchNote3',
  'launchGoText',
  'launchFootTip',
  'appSubtitle',
  'certSlogan',
  'certHeroSlogan',
  'certCopyTpl',
  'stayTipSuffix',
  'splashCampaignUrl',
  'splashCampaignEnabled',
  // 客服联系方式：about 页 / 帮助页直接展示
  'servicePhone',
  'serviceWechat',
  'serviceQrUrl',
];

/**
 * 下发给 C 端的公示字段 = 内容运营字段 + 主体资质。
 * 后三个本来就走 platformName/operatorSubject/icpNo 的保存逻辑，
 * 不能塞进 CONTENT_KEYS（否则保存时会被当成文案字段重复处理），
 * 这里单独合并，解决「关于我们页把公司名和备案号写死」的问题。
 */
const PUBLIC_KEYS = CONTENT_KEYS.concat(['platformName', 'operatorSubject', 'icpNo']);

/** 只取可下发给 C 端的片段（供只读接口与证书模块复用） */
function contentOf(d) {
  const all = module.exports.current(d);
  const out = {};
  for (let i = 0; i < PUBLIC_KEYS.length; i++) {
    out[PUBLIC_KEYS[i]] = all[PUBLIC_KEYS[i]];
  }
  return out;
}

function rowsOf(d) {
  if (!d.platformSettings) d.platformSettings = [];
  return d.platformSettings;
}

/** 取当前设置（无记录时返回默认值） */
function current(d) {
  const row = rowsOf(d).filter(function (r) { return Number(r.id) === ROW_ID; })[0];
  return row ? Object.assign({}, DEFAULTS, row) : Object.assign({}, DEFAULTS);
}

function intOf(v, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function strOf(v, fallback) {
  return v === undefined || v === null ? fallback : String(v);
}

module.exports = {
  current: current,
  contentOf: contentOf,
  CONTENT_KEYS: CONTENT_KEYS,

  'GET /api/admin/system/platform-config': {
    auth: 'admin',
    perm: 'system:admin:view',
    handle: function (ctx) {
      return current(ctx.d);
    },
  },

  'POST /api/admin/system/platform-config': {
    auth: 'admin',
    perm: 'system:admin:save',
    handle: function (ctx) {
      const q = ctx.q || {};
      const before = current(ctx.d);

      // 费率与时效做边界校验：写进库里的数会被资金/时效判断直接使用，错了很难发现
      const serviceFeeBp = intOf(q.serviceFeeBp, before.serviceFeeBp);
      if (serviceFeeBp < 0 || serviceFeeBp > 10000) {
        throw bizError(40011, '平台服务费应在 0–100% 之间');
      }
      const taxRateBp = intOf(q.taxRateBp, before.taxRateBp);
      if (taxRateBp < 0 || taxRateBp > 10000) {
        throw bizError(40011, '税率应在 0–100% 之间');
      }
      const techFeeMode = strOf(q.techFeeMode, before.techFeeMode);
      if (['order', 'paid'].indexOf(techFeeMode) === -1) {
        throw bizError(40011, '技术服务费口径只能是「订单金额」或「实付金额」');
      }
      const days = [
        ['damageWindowDays', '坏果包赔窗口'],
        ['autoConfirmDays', '自动确认收货'],
        ['afterSaleDays', '售后申请窗口'],
      ];
      const dayValues = {};
      for (let i = 0; i < days.length; i++) {
        const key = days[i][0];
        const label = days[i][1];
        const val = intOf(q[key], before[key]);
        if (val < 0 || val > 365) throw bizError(40011, label + '应在 0–365 天之间');
        dayValues[key] = val;
      }
      const deliverHours = intOf(q.deliverHours, before.deliverHours);
      if (deliverHours < 1 || deliverHours > 720) {
        throw bizError(40011, '发货时效应在 1–720 小时之间');
      }
      const overtimeRemindHours = intOf(q.overtimeRemindHours, before.overtimeRemindHours);
      if (overtimeRemindHours < 1 || overtimeRemindHours > 720) {
        throw bizError(40011, '超时提醒应在 1–720 小时之间');
      }

      /**
       * 基础字段长度上限，与 schema.sql 的 VARCHAR 宽度对齐。
       * 不校验的后果：MySQL 驱动写入时抛 ER_DATA_TOO_LONG → 前端只看到 500
       * 「服务繁忙」，查不出是字段超长；JSON 驱动则会把超长值存下来，
       * 再经 PUBLIC_KEYS 下发到「关于我们」页脚把版式撑破。
       */
      const BASE_LIMITS = {
        platformName: 64, appId: 64, operatorSubject: 128, icpNo: 64,
        expressWhitelist: 255, remoteProvinces: 255,
      };
      const BASE_LABELS = {
        platformName: '平台名称', appId: '小程序 AppID', operatorSubject: '运营主体',
        icpNo: 'ICP 备案号', expressWhitelist: '快递白名单', remoteProvinces: '偏远省份',
      };
      const baseValues = {};
      Object.keys(BASE_LIMITS).forEach(function (key) {
        const val = strOf(q[key], before[key]);
        if (val.length > BASE_LIMITS[key]) {
          throw bizError(40011, BASE_LABELS[key] + '不能超过 ' + BASE_LIMITS[key] + ' 个字符');
        }
        baseValues[key] = val;
      });

      const next = Object.assign({}, before, {
        platformName: baseValues.platformName,
        appId: baseValues.appId,
        operatorSubject: baseValues.operatorSubject,
        icpNo: baseValues.icpNo,
        serviceFeeBp: serviceFeeBp,
        techFeeMode: techFeeMode,
        taxRateBp: taxRateBp,
        ...dayValues,
        deliverHours: deliverHours,
        overtimeRemindHours: overtimeRemindHours,
        expressWhitelist: baseValues.expressWhitelist,
        remoteProvinces: baseValues.remoteProvinces,
        licensePublic: intOf(q.licensePublic, before.licensePublic) ? 1 : 0,
        foodQualRequired: intOf(q.foodQualRequired, before.foodQualRequired) ? 1 : 0,
        // 认证材料自动删除是法定要求（材料 24 小时内删除/匿名化），
        // 页面开关置灰不可关；这里也强制为 0（0 = 走定时任务删除），防绕过。
        materialAutoDelete: 0,
        sensitiveMask: intOf(q.sensitiveMask, before.sensitiveMask) ? 1 : 0,
        updateTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
      });

      // 内容运营字段：白名单逐个取，缺省保留旧值。
      // 文案类字段做长度上限，避免超长串把启动页版式撑破。
      const LIMITS = {
        launchSloganTop: 60, launchHeroTitle: 20, launchHeroSide: 60,
        launchNote1: 20, launchNote2: 20, launchNote3: 20,
        launchGoText: 16, launchFootTip: 40, appSubtitle: 40,
        certSlogan: 40, certHeroSlogan: 24, certCopyTpl: 120, stayTipSuffix: 40,
        splashCampaignUrl: 512,
        // 客服联系方式
        servicePhone: 24, serviceWechat: 64, serviceQrUrl: 512,
      };
      for (let i = 0; i < CONTENT_KEYS.length; i++) {
        const key = CONTENT_KEYS[i];
        if (key === 'splashCampaignEnabled') {
          next[key] = intOf(q[key], before[key]) ? 1 : 0;
          continue;
        }
        const val = strOf(q[key], before[key]);
        const limit = LIMITS[key] || 200;
        if (val.length > limit) {
          throw bizError(40011, '内容运营字段「' + key + '」超出 ' + limit + ' 字上限');
        }
        next[key] = val;
      }

      const rows = rowsOf(ctx.d);
      const idx = rows.findIndex(function (r) { return Number(r.id) === ROW_ID; });
      if (idx >= 0) rows[idx] = next;
      else rows.push(next);

      adminRules.writeOperationLog(ctx.d, ctx.admin, '系统设置', '保存平台设置',
        String(ROW_ID), '平台设置', before, next);
      ctx.save();
      return next;
    },
  },
};

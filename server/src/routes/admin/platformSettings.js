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
};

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

      const next = Object.assign({}, before, {
        platformName: strOf(q.platformName, before.platformName),
        appId: strOf(q.appId, before.appId),
        operatorSubject: strOf(q.operatorSubject, before.operatorSubject),
        icpNo: strOf(q.icpNo, before.icpNo),
        serviceFeeBp: serviceFeeBp,
        techFeeMode: techFeeMode,
        taxRateBp: taxRateBp,
        ...dayValues,
        deliverHours: deliverHours,
        overtimeRemindHours: overtimeRemindHours,
        expressWhitelist: strOf(q.expressWhitelist, before.expressWhitelist),
        remoteProvinces: strOf(q.remoteProvinces, before.remoteProvinces),
        licensePublic: intOf(q.licensePublic, before.licensePublic) ? 1 : 0,
        foodQualRequired: intOf(q.foodQualRequired, before.foodQualRequired) ? 1 : 0,
        // 认证材料自动删除是法定要求（材料 24 小时内删除/匿名化），
        // 页面开关置灰不可关；这里也强制为 0（0 = 走定时任务删除），防绕过。
        materialAutoDelete: 0,
        sensitiveMask: intOf(q.sensitiveMask, before.sensitiveMask) ? 1 : 0,
        updateTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
      });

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

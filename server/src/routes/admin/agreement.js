/**
 * 协议同意记录（运营端只读查询）
 *
 * GET /api/admin/agreement/consents   列表（按用户/版本/时间/是否撤回筛选）
 * GET /api/admin/agreement/summary    统计（总记录 / 当前版本 / 已撤回 / 覆盖用户数）
 *
 * 定位：这是「应对投诉与监管问询」的自证材料，不是营销看板。
 * 因此只读、不做删除（撤回是标记而非删行），权限用单独的 agreement:view。
 */
const agreementConsent = require('../../agreementConsent');
const agreementDocs = require('../../agreementDocs');
const donationAgreement = require('../../donationAgreement');
const rules = require('../../rules');

/** 把一行记录转成运营端可读视图 */
function viewOf(row) {
  let versions = [];
  try {
    versions = JSON.parse(row.versionsJson || '[]');
  } catch (e) {
    versions = []; // 历史脏数据不该让整个列表 500
  }
  const cur = agreementDocs.currentBundleVersion();
  return {
    consentId: Number(row.consentId),
    userId: Number(row.userId || 0),
    bundleVersion: row.bundleVersion || '',
    versions: versions,
    source: row.source || 'mp',
    scene: row.scene || '',
    ip: row.ip || '',
    ua: row.ua || '',
    revoked: Number(row.revoked) === 1,
    revokeTime: Number(row.revokeTime || 0),
    createTime: Number(row.createTime || 0),
    // 这条记录是否代表当前生效版本（运营最关心这个）
    isCurrent: Number(row.revoked) !== 1 && String(row.bundleVersion || '') === cur,
  };
}

module.exports = {
  'GET /api/admin/agreement/consents': {
    auth: 'admin',
    perm: 'agreement:view',
    handle: function (ctx) {
      const rows = agreementConsent.list(ctx.d, ctx.q);
      const page = rules.paginate(rows, ctx.q.pageNum, ctx.q.pageSize);
      page.list = page.list.map(viewOf);
      page.currentVersion = agreementDocs.currentBundleVersion();
      return page;
    },
  },

  'GET /api/admin/agreement/summary': {
    auth: 'admin',
    perm: 'agreement:view',
    handle: function (ctx) {
      return {
        summary: agreementConsent.summary(ctx.d),
        docs: agreementDocs.currentSnapshot(),
      };
    },
  },

  /**
   * 爱心捐赠协议签署留档（L4，2026-12-15）。
   *
   * 与上面平台条款同意记录分开两个接口：监管/投诉来问的是
   * 「他捐这笔之前有没有单独同意过捐赠协议、同意的是哪一版」，
   * 混在 bundle 里答不了。同样是只读、不可删（撤回只能用户自己触发）。
   */
  'GET /api/admin/agreement/donations': {
    auth: 'admin',
    perm: 'agreement:view',
    handle: function (ctx) {
      const rows = donationAgreement.list(ctx.d, ctx.q);
      const page = rules.paginate(rows, ctx.q.pageNum, ctx.q.pageSize);
      page.list = page.list.map(function (row) {
        return donationAgreement.viewOf(ctx.d, row);
      });
      page.version = donationAgreement.VERSION;
      page.title = donationAgreement.TITLE;
      return page;
    },
  },

  'GET /api/admin/agreement/donations/summary': {
    auth: 'admin',
    perm: 'agreement:view',
    handle: function (ctx) {
      return {
        summary: donationAgreement.summary(ctx.d),
        doc: { version: donationAgreement.VERSION, title: donationAgreement.TITLE },
      };
    },
  },
};

/**
 * 协议同意（小程序端）
 *
 * 三个接口：
 *   GET  /api/mp/agreement/status   → 我同意过没有、当前版本、要不要重新同意
 *   POST /api/mp/agreement/accept   → 记录一次同意（版本由服务端定，不信任前端）
 *   POST /api/mp/agreement/revoke   → 撤回同意（只标记，不删记录）
 *
 * 为什么必须有这套接口：小程序在用 wx.chooseMedia / chooseAvatar 等隐私强校验 API，
 * 微信审核要求「有同意动作 + 可查看 + 可撤回」三件事都闭环，且平台要能自证
 * 「这个用户在哪一版上点过同意」。
 */
const agreementConsent = require('../agreementConsent');
const agreementDocs = require('../agreementDocs');
const donationAgreement = require('../donationAgreement');

/** 从 ctx 里取一个尽量真实的来源 IP（合规留痕；取不到就空串，不编造） */
function ipOf(ctx) {
  const h = (ctx && ctx.headers) || {};
  const raw = h['x-forwarded-for'] || h['x-real-ip'] || (ctx && ctx.ip) || '';
  return String(raw).split(',')[0].trim().slice(0, 64);
}

function uaOf(ctx) {
  const h = (ctx && ctx.headers) || {};
  return String(h['user-agent'] || '').slice(0, 255);
}

module.exports = {
  'GET /api/mp/agreement/status': {
    auth: 'mp',
    handle: function (ctx) {
      const st = agreementConsent.statusOf(ctx.d, ctx.user.userId);
      return Object.assign({}, st, {
        // 下发给前端展示用的文档清单与版本（前端不再自己维护版本号）
        docs: agreementDocs.currentSnapshot(),
      });
    },
  },

  'POST /api/mp/agreement/accept': {
    auth: 'mp',
    handle: function (ctx) {
      const scene = String((ctx.body && ctx.body.scene) || 'first_launch').slice(0, 32);
      /*
       * 幂等：如果用户当前已经同意最新版，再点一次不该多写一行 ——
       * 否则「同意记录数」会因用户重复点而虚高，运营看板失真。
       */
      if (agreementConsent.isConsented(ctx.d, ctx.user.userId)) {
        return Object.assign({ duplicated: true }, agreementConsent.statusOf(ctx.d, ctx.user.userId), {
          docs: agreementDocs.currentSnapshot(),
        });
      }
      const row = agreementConsent.record(ctx.d, {
        userId: ctx.user.userId,
        source: 'mp',
        scene: scene,
        ip: ipOf(ctx),
        ua: uaOf(ctx),
      });
      ctx.save();
      return Object.assign({ duplicated: false, consentTime: row.createTime },
        agreementConsent.statusOf(ctx.d, ctx.user.userId),
        { docs: agreementDocs.currentSnapshot() });
    },
  },

  'POST /api/mp/agreement/revoke': {
    auth: 'mp',
    handle: function (ctx) {
      const row = agreementConsent.revoke(ctx.d, ctx.user.userId);
      /*
       * 没有任何同意记录时也返回成功（幂等）：用户点「撤回」不该看到一个报错，
       * 但那不能伪装成「撤回成功了一条记录」——用 revokedCount 明确区分。
       */
      if (row) ctx.save();
      return Object.assign({ revokedCount: row ? 1 : 0 },
        agreementConsent.statusOf(ctx.d, ctx.user.userId),
        { docs: agreementDocs.currentSnapshot() });
    },
  },

  /* ---------------- 爱心捐赠协议（L4，2026-12-15） ---------------- */

  /**
   * 捐赠协议正文 + 我的签署状态。
   * 免登录可读（协议正文本来就该给所有人看）；未登录时 signed 恒为 false。
   */
  'GET /api/mp/donation-agreement': {
    auth: 'mp-optional',
    handle: function (ctx) {
      const uid = ctx.user ? ctx.user.userId : 0;
      return donationAgreement.statusOf(ctx.d, uid);
    },
  },

  /**
   * 签署捐赠协议：版本由服务端定，不接前端上报（否则客户端能伪造「已同意 v9」）。
   *
   * 幂等：已签署且未撤回时返回 duplicated=true，不重复写行 ——
   * 否则用户在捐赠页反复勾选会把「签署记录数」刷成天文数字，合规台账失真。
   */
  'POST /api/mp/donation-agreement/sign': {
    auth: 'mp',
    handle: function (ctx) {
      if (donationAgreement.isSigned(ctx.d, ctx.user.userId)) {
        return Object.assign({ duplicated: true },
          donationAgreement.statusOf(ctx.d, ctx.user.userId));
      }
      donationAgreement.sign(ctx.d, {
        userId: ctx.user.userId,
        scene: String((ctx.body && ctx.body.scene) || 'donate').slice(0, 32),
        ip: ipOf(ctx),
        ua: uaOf(ctx),
      });
      ctx.save();
      return Object.assign({ duplicated: false },
        donationAgreement.statusOf(ctx.d, ctx.user.userId));
    },
  },

  /** 撤回捐赠协议签署（只标记，不删记录；撤回后下次捐赠需重新同意） */
  'POST /api/mp/donation-agreement/revoke': {
    auth: 'mp',
    handle: function (ctx) {
      const row = donationAgreement.revoke(ctx.d, ctx.user.userId);
      if (row) ctx.save();
      return Object.assign({ revokedCount: row ? 1 : 0 },
        donationAgreement.statusOf(ctx.d, ctx.user.userId));
    },
  },
};

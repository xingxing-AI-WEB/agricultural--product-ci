/** 爱心值账户与流水（C 端）：余额/本月累计/全量流水 + 换零钱 */
/* 文案约定：不出现「提现」，现金出口只有「换零钱」 */

const loveValue = require('../loveValue');

/** 取整数参数（前端可能传 "500" 或 500） */
function intOf(v, def) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : def;
}

/** 取字符串参数（收款账户这类文本，null/undefined 统一成空串，交给下校验层判空） */
function strOf(v) {
  return v === null || v === undefined ? '' : String(v).trim();
}

module.exports = {
  'GET /api/mp/love/summary': {
    auth: 'mp',
    handle: function (ctx) {
      return loveValue.summaryOf(ctx.d, ctx.user.userId);
    },
  },

  'GET /api/mp/love/records': {
    auth: 'mp',
    handle: function (ctx) {
      const page = loveValue.myRecords(ctx.d, ctx.user.userId, ctx.q);
      // 随页返回汇总：前端翻页时余额/累计不必再打一次 summary（与分销流水页同构）
      page.summary = loveValue.summaryOf(ctx.d, ctx.user.userId);
      return page;
    },
  },

  /**
   * 提交兑换申请（换零钱）
   * 入参 amountFen 为分；校验（整数元 / 起兑额 / 上限 / 余额）全部在服务端，
   * 前端那点校验只是让用户少点一次提交，不能当成防线。
   */
  'POST /api/mp/love/exchange': {
    auth: 'mp',
    handle: function (ctx) {
      /*
       * 请求幂等：同一 requestId 只允许生成一张兑换单。
       * 前端弱网重试 / 连点两次时，第二次直接返回第一次的兑换单，不再扣一次爱心值。
       */
      const requestId = String(ctx.q.requestId || '').trim();
      const idemKey = requestId ? 'love-exchange:' + ctx.user.userId + ':' + requestId : '';
      if (idemKey && ctx.d.idempotents && ctx.d.idempotents[idemKey]) {
        const exist = loveValue.findExchange(ctx.d, ctx.d.idempotents[idemKey]);
        if (exist) {
          const out = loveValue.exchangeView(exist, true);
          out.summary = loveValue.summaryOf(ctx.d, ctx.user.userId);
          out.idempotent = true;
          return out;
        }
      }
      /*
       * 收款账户随申请一起提交并落库（2026-11-13）：
       * 平台是人工转账，运营必须知道打给谁、打到哪 —— 缺这一段兑换单就是死单。
       * 校验全部在 loveValue.normalizePayee 里做，这里只做取值。
       */
      const out = loveValue.exchangeApply(ctx.d, ctx.user.userId, {
        amountFen: intOf(ctx.q.amountFen, 0),
        payeeType: strOf(ctx.q.payeeType),
        payeeName: strOf(ctx.q.payeeName),
        payeeAccount: strOf(ctx.q.payeeAccount),
        payeePhone: strOf(ctx.q.payeePhone),
      });
      if (idemKey) {
        if (!ctx.d.idempotents) ctx.d.idempotents = {};
        ctx.d.idempotents[idemKey] = out.exchangeNo;
      }
      // 兑换后余额变了：随结果带回最新账户，前端不必再刷一次
      out.summary = loveValue.summaryOf(ctx.d, ctx.user.userId);
      ctx.save();
      return out;
    },
  },

  /** 我的兑换记录 */
  'GET /api/mp/love/exchanges': {
    auth: 'mp',
    handle: function (ctx) {
      return loveValue.myExchanges(ctx.d, ctx.user.userId, ctx.q);
    },
  },

  /**
   * 爱心捐赠（F 批次）：入参 amount 为爱心值个数（整数）。
   * 校验（开关 / 最小额 / 余额）全部在服务端；捐赠不可撤回，提交前由前端二次确认。
   * 捐赠成功自动发捐赠证书（幂等 refNo = 捐赠编号；发证失败不阻断捐赠）。
   */
  'POST /api/mp/love/donate': {
    auth: 'mp',
    handle: function (ctx) {
      const requestId = String(ctx.q.requestId || '').trim();
      const idemKey = requestId ? 'love-donate:' + ctx.user.userId + ':' + requestId : '';
      if (idemKey && ctx.d.idempotents && ctx.d.idempotents[idemKey]) {
        const exist = (ctx.d.donations || []).filter(function (x) {
          return String(x.donationNo) === String(ctx.d.idempotents[idemKey]);
        })[0];
        if (exist) {
          const dup = loveValue.donationView(exist, true);
          dup.summary = loveValue.summaryOf(ctx.d, ctx.user.userId);
          dup.idempotent = true;
          return dup;
        }
      }
      /*
       * 自捐拦截（P0 2026-11-30）必须留痕：donateApply 抛 40312 前已经把 riskEvents 行、
       * 运营端消息和 seq 写进了快照，但请求失败路径 app.js 不做作用域提交（快照直接丢弃），
       * 不在这里显式 commit，拦截台账永远是空的、运营端也收不到消息 ——
       * 与 app.js 越权访问「先 commit 审计行再回 403」是同一套纪律。
       * 40312 时快照里只有拦截留痕的脏数据（校验先于任何资金写），整份提交不会夹带半笔捐赠。
       */
      let out;
      try {
        out = loveValue.donateApply(ctx.d, ctx.user.userId, {
          // 原样传，不要在路由层取整：否则 10.5 先被收成 11，服务端的整数校验永远看不到小数
          amount: ctx.q.amount,
          targetFarmerId: intOf(ctx.q.targetFarmerId, 0),
          targetProjectId: intOf(ctx.q.targetProjectId, 0),
          // 祝福语选填：只随捐赠留档，不进公开支持墙
          blessing: strOf(ctx.q.blessing),
          /*
           * 捐赠协议（L4）：C 端勾选后随单提交，服务端当场留档。
           * 已签署过的老用户不必再传；未签署且没传 → 40313，一笔都不会扣。
           */
          agreementAccepted: ctx.q.agreementAccepted === true ||
            String(ctx.q.agreementAccepted || '') === '1' ||
            String(ctx.q.agreementAccepted || '') === 'true',
          // 留痕用：与 agreement 接口同一套取值，取不到就是空串（不编造）
          ip: (function () {
            const h = ctx.headers || {};
            const raw = h['x-forwarded-for'] || h['x-real-ip'] || ctx.ip || '';
            return String(raw).split(',')[0].trim().slice(0, 64);
          })(),
          ua: String((ctx.headers || {})['user-agent'] || '').slice(0, 255),
        });
      } catch (e) {
        if (e && Number(e.code) === 40312 && ctx.scope && typeof ctx.scope.commit === 'function') {
          return ctx.scope.commit().then(function () { throw e; });
        }
        throw e;
      }
      if (idemKey) {
        if (!ctx.d.idempotents) ctx.d.idempotents = {};
        ctx.d.idempotents[idemKey] = out.donationNo;
      }
      // 捐赠后余额变了：随结果带回最新账户，前端不必再刷一次
      out.summary = loveValue.summaryOf(ctx.d, ctx.user.userId);
      // 同事务联动：捐赠证书（幂等，同一捐赠编号只发一张）
      const certificate = require('../certificate');
      const cert = certificate.issueForDonate(
        ctx.d, ctx.user.userId, out.donationNo, out.amountText
      );
      if (cert) {
        out.certNo = cert.certNo;
        // 整份证书视图随结果下发：客户端发放动效要当场画证书，
        // 只给 certNo 就得让页面再回查一次列表，动效会被网络往返打断
        out.cert = certificate.certView(ctx.d, cert, true);
        require('../notify').push(
          ctx.d, ctx.user.userId, 'fund', '捐赠证书已发放',
          '捐赠编号 ' + out.donationNo + ' 的感谢卡已生成，证书编号 ' + cert.certNo +
            '，可在「我的证书」查看。',
          { noticeKey: 'donate-cert:' + out.donationNo }
        );
      }
      ctx.save();
      return out;
    },
  },

  /**
   * 公益项目透明化（2026-11-03 客户反馈「不知道钱帮到了什么」）：
   * 项目目标 / 实时已筹（来自真实捐赠台账）/ 帮扶成果 / 项目动态。
   * 匿名可读：公示信息本来就是给所有人看的。
   */
  'GET /api/mp/love/project': {
    auth: 'mp-optional',
    handle: function (ctx) {
      const charity = require('../charityProject');
      const out = charity.projectOf(ctx.d);
      out.recentSupporters = charity.recentSupportersOf(ctx.d, 3);
      return out;
    },
  },

  'GET /api/mp/love/projects': {
    auth: 'mp-optional',
    handle: function (ctx) {
      const charity = require('../charityProject');
      const page = charity.listOf(ctx.d, {
        pageNum: intOf(ctx.q.pageNum, 1),
        pageSize: Math.max(1, Math.min(50, intOf(ctx.q.pageSize, 20))),
      });
      page.list = page.list.map(function (p) {
        return Object.assign({}, p, {
          recentSupporters: charity.recentSupportersOf(ctx.d, p.projectId, 3),
        });
      });
      return page;
    },
  },

  'GET /api/mp/love/projects/recommended': {
    auth: 'mp-optional',
    handle: function (ctx) {
      const charity = require('../charityProject');
      const p = charity.recommendedOf(ctx.d);
      if (!p) return null;
      return Object.assign({}, p, {
        recentSupporters: charity.recentSupportersOf(ctx.d, p.projectId, 3),
      });
    },
  },

  'GET /api/mp/love/projects/detail': {
    auth: 'mp-optional',
    handle: function (ctx) {
      const charity = require('../charityProject');
      const p = charity.detailOf(ctx.d, intOf(ctx.q.projectId, 0));
      if (!p) return null;
      return Object.assign({}, p, {
        recentSupporters: charity.recentSupportersOf(ctx.d, p.projectId, 3),
      });
    },
  },

  /** 我的捐赠记录 */
  'GET /api/mp/love/donations': {
    auth: 'mp',
    handle: function (ctx) {
      return loveValue.myDonations(ctx.d, ctx.user.userId, ctx.q);
    },
  },

  /**
   * 历史爱心值兑换公益时长的申请入口（2026-11-12 起已停用）。
   *
   * 现在公益时长由「购物确认收货自动发放 + 运营端发放」产生，
   * 本接口固定返回 40085，只为老版本小程序给出可读的升级提示；
   * 存量待审核单仍可在运营端审核。
   */
  'POST /api/mp/love/duration/apply': {
    auth: 'mp',
    handle: function (ctx) {
      // 原样传：小数档位不能靠路由层四舍五入「凑」进合法档位
      return loveValue.durationApply(ctx.d, ctx.user.userId, { amount: ctx.q.amount });
    },
  },

  /** 我的公益时长申请记录 */
  'GET /api/mp/love/durations': {
    auth: 'mp',
    handle: function (ctx) {
      return loveValue.myDurations(ctx.d, ctx.user.userId, ctx.q);
    },
  },
};

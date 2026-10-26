/**
 * M4 · C 端一级分销（只记账）
 *
 *   GET  /api/mp/distribute/me       我的分销身份 + 邀请码 + 佣金汇总
 *   GET  /api/mp/distribute/invites  我邀请的人（脱敏）
 *   GET  /api/mp/distribute/records  我的佣金流水
 *   POST /api/mp/distribute/bind     绑定邀请码（一级，永久）
 *
 * 本期只记账不打款，接口一律不下发任何现金出款入口（withdrawEnabled 由 config.BIZ.platform 控制）。
 */

const distribute = require('../distribute');
const config = require('../config');
const rules = require('../rules');
const util = require('../util');
const { bizError } = require('../http');

const BIZ = config.BIZ;
const E = BIZ.enums;

module.exports = {
  /** 我的分销身份 / 邀请码 / 佣金汇总 */
  'GET /api/mp/distribute/me': {
    auth: 'mp',
    handle: function (ctx) {
      const self = distribute.ensureDistributor(ctx);
      const summary = distribute.summaryOf(ctx.d, ctx.user.userId);
      const invites = ctx.d.distributors.filter(function (x) {
        return x.inviterUserId === ctx.user.userId && x.status === 1;
      });
      const now = Date.now();

      return {
        inviteCode: self.inviteCode,
        // 已绑定上级时给出「我的邀请人」摘要，未绑定返回 null
        inviter: (function () {
          if (!self.inviterUserId) return null;
          const row = ctx.d.distributors.filter(function (x) {
            return x.userId === self.inviterUserId;
          })[0];
          if (!row) return null;
          return {
            // 只给昵称脱敏值，不给手机号等敏感信息
            nickname: '爱心用户 ' + String(row.userId).slice(-4),
            bindTimeText: self.bindTime ? util.formatTime(self.bindTime, 'YYYY-MM-DD HH:mm') : '',
          };
        })(),
        bound: !!self.inviterUserId,
        inviteCount: invites.length,
        // 冻结中最近一笔的解冻时间，给「还有 X 天解冻」提示
        nextFreezeText: (function () {
          const frozen = ctx.d.commissionRecords.filter(function (c) {
            return c.toUserId === ctx.user.userId && c.status === E.commissionStatus.FROZEN && c.freezeUntil;
          }).sort(function (a, b) { return a.freezeUntil - b.freezeUntil; })[0];
          if (!frozen) return '';
          const days = Math.max(0, Math.ceil((frozen.freezeUntil - now) / 86400000));
          return days > 0 ? days + ' 天后解冻' : '即将解冻';
        })(),
        summary: summary,
        rules: {
          // 比例来自结算配置层（T7 起无硬编码）；未配置显示「未配置」而不是兜默认值
          rateText: distribute.promoterRateText(ctx.d),
          rateConfigured: distribute.promoterRateBpOf(ctx.d) !== null,
          level: Number(BIZ.dist.level),
          freezeDays: Number(BIZ.dist.freezeDays),
          // 计佣基数固定为商品实付（不含运费），不再作为开关下发
          baseText: '商品实付金额（不含运费）',
          note: '一级分销，佣金解冻后按汇率转为爱心值（不发现金）；爱心值可在平台内兑换零钱。',
        },
      };
    },
  },

  /** 我邀请的人（脱敏，只给统计与昵称尾号） */
  'GET /api/mp/distribute/invites': {
    auth: 'mp',
    handle: function (ctx) {
      const list = ctx.d.distributors.filter(function (x) {
        return x.inviterUserId === ctx.user.userId;
      });
      const rows = list.map(function (x) {
        // 该被邀请人已产生的佣金笔数与金额
        const comms = ctx.d.commissionRecords.filter(function (c) {
          return c.fromUserId === x.userId && c.toUserId === ctx.user.userId;
        });
        const valid = comms.filter(function (c) {
          return c.status !== E.commissionStatus.INVALID;
        });
        return {
          userId: x.userId,
          nickname: '爱心用户 ' + String(x.userId).slice(-4),
          bindTimeText: x.bindTime ? util.formatTime(x.bindTime, 'YYYY-MM-DD HH:mm') : '',
          orderCount: comms.length,
          amountFen: valid.reduce(function (s, c) { return s + c.amountFen; }, 0),
          amountText: (valid.reduce(function (s, c) { return s + c.amountFen; }, 0) / 100).toFixed(2),
          statusText: Number(x.status) === 1 ? '正常' : '已停用',
        };
      });
      return { list: rows, total: rows.length };
    },
  },

  /** 我的佣金流水（支持按状态筛选） */
  'GET /api/mp/distribute/records': {
    auth: 'mp',
    handle: function (ctx) {
      let list = ctx.d.commissionRecords.filter(function (c) {
        return c.toUserId === ctx.user.userId;
      });
      const status = ctx.q.status;
      if (status !== undefined && status !== '' && status !== 'all') {
        list = list.filter(function (c) { return c.status === Number(status); });
      }
      list.sort(function (a, b) { return b.id - a.id; });
      const page = rules.paginate(list, ctx.q.pageNum, Number(ctx.q.pageSize) || 10);
      page.list = page.list.map(distribute.commissionView);
      page.summary = distribute.summaryOf(ctx.d, ctx.user.userId);
      return page;
    },
  },

  /**
   * 绑定邀请码
   * 一级、永久绑定，绑定后不可改 —— 这是防「先绑 A 下单、再改绑 B 重复返佣」的关键。
   */
  'POST /api/mp/distribute/bind': {
    auth: 'mp',
    handle: function (ctx) {
      if (BIZ.dist.level !== 1) {
        throw bizError(40023, '当前仅支持一级分销');
      }
      const r = distribute.bindInvite(ctx, ctx.q.inviteCode);
      return {
        userId: r.userId,
        inviterUserId: r.inviterUserId,
        me: distribute.ensureDistributor(ctx),
        summary: distribute.summaryOf(ctx.d, ctx.user.userId),
      };
    },
  },
};

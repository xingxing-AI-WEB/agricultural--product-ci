/** 爱心值台账（/admin/love/*）：账户余额、全量流水、余额校验、换零钱兑换单 */

const loveValue = require('../../loveValue');
const { bizError } = require('../../http');

module.exports = {
  'GET /api/admin/love/accounts': {
    auth: 'admin',
    perm: 'fund:love:view',
    handle: function (ctx) {
      return loveValue.listAccounts(ctx.d, ctx.q);
    },
  },

  'GET /api/admin/love/transactions': {
    auth: 'admin',
    perm: 'fund:love:view',
    handle: function (ctx) {
      return loveValue.listTransactions(ctx.d, ctx.q);
    },
  },

  /** 余额校验：累计发放 − 累计消耗 = 余额，且账户与流水双向对平 */
  'GET /api/admin/love/check': {
    auth: 'admin',
    perm: 'fund:love:view',
    handle: function (ctx) {
      return loveValue.verify(ctx.d);
    },
  },

  /** 兑换单列表（换零钱）：待打款的排前面 */
  'GET /api/admin/love/exchanges': {
    auth: 'admin',
    perm: 'fund:love:view',
    handle: function (ctx) {
      return loveValue.listExchanges(ctx.d, ctx.q);
    },
  },

  /**
   * 处理兑换单：paid（已打款）/ reject（拒绝并退回爱心值）
   *
   * 单独一个权限点 fund:love:exchange，不给「查看账户」的人自动带上 ——
   * 打款是把平台的爱心值负债变成真实现金流出的动作，与「看一眼余额」不是一个级别。
   */
  'POST /api/admin/love/exchanges/handle': {
    auth: 'admin',
    perm: 'fund:love:exchange',
    handle: async function (ctx) {
      /*
       * 二次角色校验：权限点可以被自定义角色授予，但「把爱心值负债变成真实现金」
       * 这个动作只允许超级管理员。与资金台账人工冲正同口径。
       */
      const roleCodes = (ctx.admin && ctx.admin.roleCodes) || [];
      if (roleCodes.indexOf('SUPER_ADMIN') === -1) {
        throw bizError(40310, '爱心值换零钱打款仅限超级管理员操作');
      }
      const out = await loveValue.handleExchange(ctx.d, ctx.admin, {
        exchangeNo: ctx.q.exchangeNo,
        action: ctx.q.action,
        channelNo: ctx.q.channelNo,
        voucherUrl: ctx.q.voucherUrl,
        remark: ctx.q.remark,
      });
      require('../../adminRules').writeOperationLog(
        ctx.d, ctx.admin, '爱心值台账',
        out.status === loveValue.EXCHANGE_STATUS.PAID ? '兑换单已打款' : '兑换单已拒绝',
        out.exchangeNo,
        '用户 ' + out.userId + '，' + out.amountText + ' 元 / ' + out.loveAmount + ' 爱心值',
        {}, { status: out.status, remark: out.remark }
      );
      ctx.save();
      return out;
    },
  },

  /** 捐赠台账（F 批次）：平台 20% / 商家 80% 拆分独立核算；只读，捐赠不可撤回 */
  'GET /api/admin/donation/list': {
    auth: 'admin',
    perm: 'fund:donation:view',
    handle: function (ctx) {
      return loveValue.listDonations(ctx.d, ctx.q);
    },
  },

  /** 公益时长申请列表（F 批次）：待审核排前面 */
  'GET /api/admin/duration/list': {
    auth: 'admin',
    perm: 'fund:duration:view',
    handle: function (ctx) {
      return loveValue.listDurations(ctx.d, ctx.q);
    },
  },

  /**
   * 审核公益时长申请：pass（通过发放 = 扣爱心值 + 发编号）/ reject（拒绝不扣）。
   * 资金动作与打款同级：fund:duration:edit 单独权限点，不给查看者自动带上。
   */
  'POST /api/admin/duration/review': {
    auth: 'admin',
    perm: 'fund:duration:edit',
    handle: async function (ctx) {
      const out = await loveValue.reviewDuration(ctx.d, ctx.admin, {
        id: Number(ctx.q.id || 0),
        action: ctx.q.action,
        reviewNote: ctx.q.reviewNote,
      });
      require('../../adminRules').writeOperationLog(
        ctx.d, ctx.admin, '公益时长',
        out.status === loveValue.DURATION_STATUS.ISSUED ? '公益时长已发放' : '公益时长申请已拒绝',
        out.code || ('#' + out.id),
        '用户 ' + out.userId + '，' + out.amount + ' 爱心值 / ' + out.hours + ' 小时',
        {}, { status: out.status, reviewNote: out.reviewNote }
      );
      ctx.save();
      return out;
    },
  },
};

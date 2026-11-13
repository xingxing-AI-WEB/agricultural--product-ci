/** 爱心值台账（/admin/love/*）：账户余额、全量流水、余额校验、换零钱兑换单 */

const loveValue = require('../../loveValue');
const adminRules = require('../../adminRules');
const { bizError } = require('../../http');

module.exports = {
  'GET /api/admin/love/accounts': {
    auth: 'admin',
    perm: 'fund:love:view',
    handle: function (ctx) {
      return loveValue.listAccounts(ctx.d, ctx.q);
    },
  },

  /**
   * 用户检索（发放爱心值 / 发放公益时长 选人）
   * 只给 ID / 昵称 / 头像，用于把「小程序里的那个人」和运营手上的昵称对上。
   *
   * perm 允许两个业务模块之一命中：发放公益时长的运营不一定有 fund:love:view，
   * 但他们同样需要选人 —— 否则这一页又退回「裸输用户 ID」。
   */
  'GET /api/admin/love/users': {
    auth: 'admin',
    perm: ['fund:love:view', 'fund:duration:grant', 'fund:love:grant'],
    handle: function (ctx) {
      return loveValue.adminUserList(ctx.d, ctx.q);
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

  /**
   * 手动发放爱心值（测试造数 / 客服补偿）。
   *
   * 与换零钱打款同级：只允许 SUPER_ADMIN，必须填写原因，
   * 同时写爱心值流水与操作日志。只增不减 —— 扣减应走退款回收。
   */
  'POST /api/admin/love/grant': {
    auth: 'admin',
    perm: 'fund:love:grant',
    handle: function (ctx) {
      const roleCodes = (ctx.admin && ctx.admin.roleCodes) || [];
      if (roleCodes.indexOf('SUPER_ADMIN') === -1) {
        throw bizError(40310, '发放爱心值仅限超级管理员操作');
      }
      const userId = Number(ctx.q.userId || 0);
      const user = (ctx.d.users || []).filter(function (u) {
        return Number(u.userId) === userId;
      })[0];
      if (!userId || !user) throw bizError(40007, '用户不存在');
      const before = loveValue.accountOf(ctx.d, userId).balance;
      const out = loveValue.grant(ctx.d, {
        userId: userId,
        amount: ctx.q.amount,
        reason: ctx.q.reason,
        requestNo: ctx.q.requestNo,
      });
      // 同一次发放因超时重试：返回原流水，不重复入账，也不再写一条操作日志。
      if (!out.duplicated) {
        adminRules.writeOperationLog(ctx.d, ctx.admin, '爱心值台账', '发放爱心值',
          String(userId), (user.nickname || '用户 ' + userId) + ' +' + out.tx.amount,
          { balance: before }, { balance: out.balance, reason: String(ctx.q.reason || '') });
        ctx.save();
      }
      return {
        userId: userId,
        // 回传昵称：发放成功的提示必须能说出「发给了谁」，否则运营无法自证发对了人
        nickname: user.nickname || '',
        amount: out.tx.amount,
        balance: out.balance,
        txId: out.tx.id,
        createTime: out.tx.createTime,
      };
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
   * 兑换单打款详情：返回完整收款账号
   *
   * 列表脱敏、打款时才全量 —— 运营核对户名与账号是打款动作的一部分，
   * 但「能看全」比「能搜到」风险高，所以单独入口 + 打款同级权限 + 超管 + 写日志。
   * 不挂 fund:love:view：能看台账的人不必自动拥有读取用户收款账号的资格。
   */
  'GET /api/admin/love/exchanges/detail': {
    auth: 'admin',
    perm: 'fund:love:exchange',
    handle: function (ctx) {
      const roleCodes = (ctx.admin && ctx.admin.roleCodes) || [];
      if (roleCodes.indexOf('SUPER_ADMIN') === -1) {
        throw bizError(40310, '查看收款账户仅限超级管理员操作');
      }
      const out = loveValue.exchangeDetail(ctx.d, ctx.q.exchangeNo);
      adminRules.writeOperationLog(ctx.d, ctx.admin, '爱心值台账', '查看收款账户',
        out.exchangeNo, '用户 ' + out.userId + '，' + out.payeeTypeText + ' 尾号 ' + out.payeeAccountTail,
        {}, {});
      ctx.save();
      return out;
    },
  },

  /**
   * 补录收款账户（存量单专用）
   *
   * 2026-11-13 之前提交的兑换单没有收款账户，不打款也打不出去。
   * 只允许改待打款的单；已打款/已拒绝动它就是改历史账。
   */
  'POST /api/admin/love/exchanges/payee': {
    auth: 'admin',
    perm: 'fund:love:exchange',
    handle: function (ctx) {
      const roleCodes = (ctx.admin && ctx.admin.roleCodes) || [];
      if (roleCodes.indexOf('SUPER_ADMIN') === -1) {
        throw bizError(40310, '补录收款账户仅限超级管理员操作');
      }
      const out = loveValue.backfillPayee(ctx.d, ctx.q.exchangeNo, {
        payeeType: ctx.q.payeeType,
        payeeName: ctx.q.payeeName,
        payeeAccount: ctx.q.payeeAccount,
        payeePhone: ctx.q.payeePhone,
      });
      adminRules.writeOperationLog(ctx.d, ctx.admin, '爱心值台账', '补录收款账户',
        out.exchangeNo, '用户 ' + out.userId + '，' + out.payeeTypeText + ' 尾号 ' + out.payeeAccountTail,
        { payeeName: '' }, { payeeName: out.payeeName });
      ctx.save();
      return out;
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
   * 运营端直接发放公益时长（2026-11-12 新口径：购物自动发放之外的补充入口）。
   *
   * 只增不减，必须填写原因；写公益时长账本 + 操作日志 + 站内信。
   * 与爱心值发放不同，公益时长不涉及现金负债，运营专员也可操作，
   * 但仍用独立权限点 `fund:duration:grant`，不给「查看台账」的人自动带上。
   */
  'POST /api/admin/duration/grant': {
    auth: 'admin',
    perm: 'fund:duration:grant',
    handle: function (ctx) {
      const userId = Number(ctx.q.userId || 0);
      const user = (ctx.d.users || []).filter(function (u) {
        return Number(u.userId) === userId;
      })[0];
      if (!userId || !user) throw bizError(40007, '用户不存在');
      const before = loveValue.durationBalanceOf(ctx.d, userId);
      const out = loveValue.grantDuration(ctx.d, ctx.admin, {
        userId: userId,
        hours: ctx.q.hours,
        reason: ctx.q.reason,
        requestNo: ctx.q.requestNo,
      });
      if (!out.duplicated) {
        adminRules.writeOperationLog(ctx.d, ctx.admin, '公益时长', '发放公益时长',
          String(userId), (user.nickname || '用户 ' + userId) + ' +' + out.hours + ' 小时',
          { balance: before }, { balance: out.balance, reason: String(ctx.q.reason || '') });
        ctx.save();
      }
      /*
       * 回传昵称：前端必须能说出「发给了谁」。
       * 只回 hours / balance 时，运营点完确认无法自证发对了人 —— 而发错是不可撤回的。
       */
      out.nickname = user.nickname || '';
      out.userId = userId;
      return out;
    },
  },

  /**
   * 审核公益时长申请：pass（通过发放 = 扣爱心值 + 发编号）/ reject（拒绝不扣）。
   * 历史爱心值兑换单专用：2026-11-12 起不再产生新申请，存量仍可审核。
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

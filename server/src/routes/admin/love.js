/** 爱心值台账（/admin/love/*）：账户余额、全量流水、余额校验、换零钱兑换单 */

const loveValue = require('../../loveValue');
const adminRules = require('../../adminRules');
const rules = require('../../rules');
const util = require('../../util');
const { bizError } = require('../../http');

/** 运营端台账的昵称列：取不到回空串，前端显示 ID（与 loveValue.userNameOf 同口径） */
function nicknameOf(d, userId) {
  const u = (d.users || []).filter(function (x) {
    return Number(x.userId) === Number(userId);
  })[0];
  return u ? String(u.nickname || '') : '';
}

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
        throw bizError(40308, '发放爱心值仅限超级管理员操作');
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
        throw bizError(40308, '查看收款账户仅限超级管理员操作');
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
        throw bizError(40308, '补录收款账户仅限超级管理员操作');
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
        throw bizError(40308, '爱心值换零钱打款仅限超级管理员操作');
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

  /**
   * 退款回滚审计 + 透支户清单（P1 T3.5，只读）。
   *
   * 为什么单独开接口而不复用 /admin/love/transactions：
   * 退款回收（refund_reverse）是「先给后收」的纠错动作，透支户是它的资损后果 ——
   * 运营的追偿工作流是「看哪笔回收把谁扣穿了 → 登记追偿」，需要把两份
   * 数据放同一个视图里；通用流水页承载不了「透户」这个维度。
   */
  'GET /api/admin/love/refund-audit': {
    auth: 'admin',
    perm: 'fund:risk:view',
    handle: function (ctx) {
      const d = ctx.d;
      const REV = loveValue.TX_TYPE.REFUND_REVERSE;
      // 全量流水里的退款回收行；unshift 写入 + 显式倒序，不依赖 MySQL SELECT 的物理顺序
      const refunds = (d.loveTransactions || []).filter(function (t) {
        return String(t.type || '') === REV;
      }).sort(function (a, b) {
        return Number(b.id || 0) - Number(a.id || 0);
      });
      const refundTotalLove = refunds.reduce(function (s, t) {
        return s + loveValue.roundLove(t.amount);
      }, 0);
      const page = rules.paginate(refunds, ctx.q.pageNum, ctx.q.pageSize);
      page.list = page.list.map(function (t) {
        // 回收流水的 refNo = 单号:来源类型（loveValue.revokeByOrder），取冒号前段还原订单号
        const refNo = String(t.refNo || '');
        const orderNo = refNo.indexOf(':') > -1 ? refNo.slice(0, refNo.indexOf(':')) : refNo;
        return {
          id: Number(t.id || 0),
          userId: Number(t.userId || 0),
          nickname: nicknameOf(d, t.userId),
          type: REV,
          typeText: String(t.typeText || '退款回收'),
          direction: Number(t.direction || -1),
          amount: loveValue.roundLove(t.amount),
          balanceAfter: loveValue.roundLove(t.balanceAfter),
          orderNo: orderNo,
          refNo: refNo,
          remark: String(t.remark || ''),
          createTime: String(t.createTime || ''),
        };
      });

      /*
       * 透支户：balance<0 或 overdraft 旗标置位。两个条件都要查：
       * 旗标是「禁止消费」的开关（debit/exchange/donate 都拒），balance 是账面事实；
       * 旗标残留而余额回正（理论上 credit() 已自动清旗）也要列出来，方便运营发现脏状态。
       */
      const overdrafts = (d.loveAccounts || []).filter(function (a) {
        return a.overdraft === true || Number(a.balance) < 0;
      }).map(function (a) {
        // 该用户最近一笔回收流水：告诉运营「这笔钱是怎么被扣穿的」
        const last = (d.loveTransactions || []).filter(function (t) {
          return String(t.type || '') === REV && Number(t.userId) === Number(a.userId);
        }).sort(function (x, y) { return Number(y.id || 0) - Number(x.id || 0); })[0];
        const lastRef = String((last && last.refNo) || '');
        return {
          userId: Number(a.userId || 0),
          nickname: nicknameOf(d, a.userId),
          balance: loveValue.roundLove(a.balance),
          totalIn: loveValue.roundLove(a.totalIn),
          totalOut: loveValue.roundLove(a.totalOut),
          overdraft: a.overdraft === true,
          lastReverseTime: last ? String(last.createTime || '') : '',
          lastOrderNo: lastRef.indexOf(':') > -1 ? lastRef.slice(0, lastRef.indexOf(':')) : lastRef,
          updateTime: String(a.updateTime || ''),
        };
      }).sort(function (a, b) { return a.balance - b.balance; }); // 欠得最多的排最前

      return {
        refunds: {
          list: page.list,
          total: refunds.length,
          pageNum: Number(page.pageNum || 1),
          pageSize: Number(page.pageSize || page.list.length || 20),
        },
        overdrafts: overdrafts,
        summary: {
          refundCount: refunds.length,
          refundLove: loveValue.roundLove(refundTotalLove),
          overdraftCount: overdrafts.length,
        },
      };
    },
  },

  /**
   * 登记透支追偿（P1 T3.5）。
   *
   * 边界与幂等：
   *   - 仅超管（40308 惯例，与发放爱心值/打款同级 —— 这是对用户资产的处置动作）；
   *   - 只允许对透支户登记：非透支户登记会让「追偿台账」出现没有欠款的对象，
   *     运营按它催收就是骚扰（40099）；
   *   - requestId 幂等：追偿登记本身不动账，重复提交的唯一后果是站内信/日志翻倍，
   *     所以去重键以操作日志为准（auditLogs 双端落库、JSON/MySQL 驱动都持久化）；
   *   - **不在本路由解除 overdraft 旗标**：追偿登记是线下动作，钱并没有回来；
   *     旗标必须等真实入账把 balance 拉回 ≥0 才能清 —— 这件事 loveValue.credit()
   *     已在做（grant/佣金/奖励入账都会走 credit），本路由只在「余额已 ≥0 但
   *     旗标残留」的脏状态做一次防御性清旗。不写进 loveValue.js 的原因：
   *     该文件本轮归 C1 独占维护（文件所有权表），且「登记追偿 ≠ 资产回归」
   *     的语义应该留在追偿入口自己身上，不污染通用入账逻辑。
   */
  'POST /api/admin/love/overdraft/recovery': {
    auth: 'admin',
    perm: 'fund:risk:dispose',
    handle: function (ctx) {
      const roleCodes = (ctx.admin && ctx.admin.roleCodes) || [];
      if (roleCodes.indexOf('SUPER_ADMIN') === -1) {
        throw bizError(40308, '透支追偿登记仅限超级管理员操作');
      }
      const userId = Number(ctx.q.userId || 0);
      if (!userId) throw bizError(40002, '请填写要追偿的用户 ID');
      const user = (ctx.d.users || []).filter(function (u) {
        return Number(u.userId) === userId;
      })[0];
      if (!userId || !user) throw bizError(40007, '用户不存在');
      const requestId = String(ctx.q.requestId || '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);
      if (!requestId) throw bizError(40002, '缺少 requestId（幂等键），请刷新页面重试');
      const note = String(ctx.q.note || '').trim().slice(0, 200);
      if (!note) throw bizError(40002, '请填写追偿说明（联系方式 / 约定还款时间）');

      const acc = loveValue.findAccount(ctx.d, userId);
      const overdraft = !!acc && (acc.overdraft === true || Number(acc.balance) < 0);
      if (!overdraft) {
        throw bizError(40099, '该用户当前不是透支户，无需登记追偿');
      }

      // 幂等查重：同一 requestId 只登记一次。日志行的 afterJson 落了 requestId 字段，
      // 解析比对比子串匹配稳（备注里恰好出现相同串也不会误判成重复）。
      const existed = (ctx.d.auditLogs || []).filter(function (log) {
        if (log.module !== '爱心值台账' || log.action !== '登记透支追偿') return false;
        try {
          const after = JSON.parse(log.afterJson || '{}');
          return String(after.requestId || '') === requestId && Number(after.userId || 0) === userId;
        } catch (e) {
          return false;
        }
      })[0];
      if (existed) {
        let registeredAt = String(existed.createTime || '');
        try { registeredAt = String(JSON.parse(existed.afterJson || '{}').registeredAt || registeredAt); } catch (e) {}
        return {
          userId: userId,
          nickname: nicknameOf(ctx.d, userId),
          requestId: requestId,
          duplicated: true,
          registeredAt: registeredAt,
        };
      }

      const balanceBefore = acc ? loveValue.roundLove(acc.balance) : 0;
      adminRules.writeOperationLog(ctx.d, ctx.admin, '爱心值台账', '登记透支追偿',
        String(userId), (nicknameOf(ctx.d, userId) || '用户 ' + userId) + ' 欠 ' + balanceBefore + ' 爱心值',
        { balance: balanceBefore, overdraft: acc ? acc.overdraft === true : false },
        { requestId: requestId, registeredAt: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'), note: note });
      adminRules.pushAdminMessage(ctx.d, 'fund', '透支追偿已登记',
        '用户 #' + userId + '（' + nicknameOf(ctx.d, userId) + '）因退款回收欠 ' + balanceBefore +
          ' 爱心值，已登记追偿（' + requestId + '）：' + note + '。余额回正前该用户禁止兑换/捐赠/抵扣。',
        '/fund/love',
        'love-recovery:' + userId + ':' + requestId,
        { targetRole: 'SUPER_ADMIN' });

      // 防御性清旗：credit() 是正常路径（入账即清），这里兜「余额回正但旗标残留」的脏状态
      if (acc && acc.overdraft === true && Number(acc.balance) >= 0) {
        acc.overdraft = false;
        acc.updateTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
        adminRules.writeOperationLog(ctx.d, ctx.admin, '爱心值台账', '解除透支旗标',
          String(userId), '余额已回正，自动清除 overdraft 旗标', { overdraft: true }, { overdraft: false });
      }

      ctx.save();
      return {
        userId: userId,
        nickname: nicknameOf(ctx.d, userId),
        requestId: requestId,
        balance: balanceBefore,
        overdraft: acc ? acc.overdraft === true : false,
        duplicated: false,
        registeredAt: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
      };
    },
  },
};

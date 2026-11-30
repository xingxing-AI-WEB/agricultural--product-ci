/**
 * M4 · C 端一级分销（只记账）
 *
 *   GET  /api/mp/distribute/me       我的分销身份 + 邀请码 + 佣金汇总
 *   GET  /api/mp/distribute/share-goods  选品货架（分页 + 筛选，商品上千件时的唯一入口）
 *   GET  /api/mp/distribute/invites  我邀请的人（脱敏）
 *   GET  /api/mp/distribute/records  我的佣金流水
 *   POST /api/mp/distribute/bind     绑定邀请码（一级，永久）
 *
 * 本期只记账不打款，接口一律不下发任何现金出款入口（withdrawEnabled 由 config.BIZ.platform 控制）。
 */

const distribute = require('../distribute');
const loveValue = require('../loveValue');
const config = require('../config');
const rules = require('../rules');
const util = require('../util');
const { bizError } = require('../http');

const BIZ = config.BIZ;
const E = BIZ.enums;

module.exports = {
  /** 我的小摊：爱心值卡 + 三个数 + 收益构成 + 去分享选品 */
  'GET /api/mp/distribute/me': {
    auth: 'mp',
    handle: function (ctx) {
      const d = ctx.d;
      const me = ctx.user.userId;
      const self = distribute.ensureDistributor(ctx);
      const summary = distribute.summaryOf(d, me);
      const love = loveValue.summaryOf(d, me);
      // 已经赚到、还没写进余额的部分（冻结中 + 到点未跑批），与 runDue 同源判定
      const pending = loveValue.pendingOf(d, me);
      const now = Date.now();
      const E = BIZ.enums;

      const invites = d.distributors.filter(function (x) {
        return x.inviterUserId === me && x.status === 1;
      });

      /*
       * 三个数里的「本月成交」= 我这个月带出来的有效订单。
       * 只认已支付且未取消/未退款的（5=售后期中仍算成交，退款后再掉），
       * 拿 status !== 0 一概算进去会把取消的也算成战绩。
       */
      const DONE_STATUS = [E.orderStatus.TO_SHIP, E.orderStatus.TO_RECEIVE, E.orderStatus.DONE, E.orderStatus.AFTER_SALE];
      const monthKey = util.formatTime(now, 'YYYY-MM');
      const monthOrderCount = d.orders.filter(function (o) {
        // order.createTime 是毫秒时间戳（不是格式化字符串），比较前先归一到月份
        return Number(o.inviterUserId) === Number(me) &&
          DONE_STATUS.indexOf(Number(o.status)) > -1 &&
          util.formatTime(o.createTime, 'YYYY-MM') === monthKey;
      }).length;

      /*
       * 收益构成按爱心值口径（近 30 天）。
       * 只统计已入账流水，不用「预计」—— 流水里每一笔都有汇率快照，加得出来也对得上余额。
       */
      const since = util.formatTime(now - 30 * 86400000, 'YYYY-MM-DD HH:mm:ss');
      const recent = (d.loveTransactions || []).filter(function (t) {
        return Number(t.userId) === Number(me) &&
          // Number() 兜底：老流水 direction 可能是字符串，严格比较会把收入算成支出（问题8 同类坑）
          Number(t.direction) === loveValue.DIRECTION.IN &&
          String(t.createTime) >= since;
      });
      const bucket = function (type) {
        const rows = recent.filter(function (t) { return t.type === type; });
        const refs = {};
        rows.forEach(function (t) { refs[t.refNo || ('id' + t.id)] = true; });
        return {
          love: rows.reduce(function (s, t) { return s + Number(t.amount || 0); }, 0),
          count: Object.keys(refs).length,
        };
      };
      const selfBucket = bucket(loveValue.TX_TYPE.COMMISSION);
      const refBucket = bucket(loveValue.TX_TYPE.REFERRAL);
      const deductBucket = bucket(loveValue.TX_TYPE.SELF_DEDUCT);

      return {
        inviteCode: self.inviteCode,
        // 已绑定推荐人时给出摘要（文案不叫「邀请人」，见原型红线）
        inviter: (function () {
          if (!self.inviterUserId) return null;
          const row = d.distributors.filter(function (x) {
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

        // ① 爱心值卡
        love: {
          balance: love.balance,
          // 签到积分不可换零钱：单独下发，避免「余额×汇率」把不可兑部分算成现金
          giftBalance: love.giftBalance,
          exchangeableBalance: love.exchangeableBalance,
          monthIn: love.monthIn,
          totalIn: love.totalIn,
          totalOut: love.totalOut,
          loveRate: love.loveRate,
          // 只有可兑部分能折算现金（1 元 = loveRate 爱心值），只做展示参考
          yuanText: love.loveRate > 0 ? (love.exchangeableBalance / love.loveRate).toFixed(2) : '0.00',
          exchangeEnabled: love.exchangeEnabled,
          records: love.records,
        },

        // ② 三个数
        stall: {
          monthOrderCount: monthOrderCount,
          inviteeCount: invites.length,
          pendingLove: pending.total,
          pendingCount: pending.count,
          nextFreezeText: (function () {
            if (!pending.nextFreezeAt) return '';
            const days = Math.max(0, Math.ceil((pending.nextFreezeAt - now) / 86400000));
            return days > 0 ? days + ' 天后到账' : '即将到账';
          })(),
        },

        // ③ 收益构成（近 30 天，已入账）
        earn30: {
          days: 30,
          selfLove: selfBucket.love,
          selfCount: selfBucket.count,
          referralLove: refBucket.love,
          referralCount: refBucket.count,
          selfDeductLove: deductBucket.love,
          selfDeductCount: deductBucket.count,
          total: selfBucket.love + refBucket.love + deductBucket.love,
        },

        // ④ 去分享：在售商品 + 成交约可得爱心值（比例未配置时 love=null）
        shareGoods: distribute.shareGoodsOf(d, self, 4),

        summary: summary,
        rules: {
          // 比例来自结算配置层（T7 起无硬编码）；未配置显示「未配置」而不是兜默认值
          rateText: distribute.promoterRateText(d),
          rateConfigured: distribute.promoterRateBpOf(d) !== null,
          level: Number(BIZ.dist.level),
          freezeDays: Number(BIZ.dist.freezeDays),
          baseText: '商品实付金额（不含运费）',
          note: '推荐关系只有一层：你直接推荐的人成交，回馈归你；他们再推荐的人，与你无关。',
        },
      };
    },
  },

  /**
   * 选品货架（分页 + 组合筛选）
   *
   * 商品上千件时前端不可能一次拉全量，这里按 keyword / farmerId / categoryKey /
   * priceMin / priceMax / sort 收窄，一次 20 条。参数与排序口径见
   * distribute.shareGoodsPage 的注释。
   */
  'GET /api/mp/distribute/share-goods': {
    auth: 'mp',
    handle: function (ctx) {
      /*
       * 选品是只读接口，不要在这里懒创建分销身份。
       * 小摊页会并行请求 /me 与 share-goods；首次访问时两边同时写 distributors，
       * MySQL 主键会冲突，选品请求失败后页面就显示成“没有可分享商品”。
       */
      const self = (ctx.d.distributors || []).filter(function (row) {
        return Number(row.userId) === Number(ctx.user.userId);
      })[0] || {
        userId: Number(ctx.user.userId),
        inviteCode: ctx.user.inviteCode || '',
        inviterUserId: Number(ctx.user.inviterUserId || 0),
      };
      try {
        return distribute.shareGoodsPage(ctx.d, self, ctx.q);
      } catch (e) {
        // 货架一挂，页面只能退回顶部 4 个精选，用户会以为「只有这四个」。
        // 把用户与筛选条件打进日志，便于按线上数据定位是哪一件商品/哪个分面炸的。
        console.error('[mp-distribute] share-goods 失败 userId=' + (ctx.user && ctx.user.userId) +
          ' q=' + JSON.stringify(ctx.q || {}) + '：' + (e && e.stack || e));
        throw e;
      }
    },
  },

  /** 我邀请的人（脱敏，只给统计与昵称尾号） */
  'GET /api/mp/distribute/invites': {
    auth: 'mp',
    handle: function (ctx) {
      const list = ctx.d.distributors.filter(function (x) {
        return x.inviterUserId === ctx.user.userId;
      });
      const ordersByNo = {};
      (ctx.d.orders || []).forEach(function (o) { ordersByNo[String(o.orderNo)] = o; });
      const rows = list.map(function (x) {
        /*
         * 该被邀请人「卖货」给我带来的佣金。
         *
         * 口径：订单的下单人（inviterUserId）必须是我邀请的这个人，
         * 且佣金受益人是当前用户（我是直接推广员的邀请人 → shareRole=upline）。
         * 不能再用 fromUserId === x.userId：fromUserId 是买单人，
         * 那样会把我邀请的人「自己买东西」算成「他卖货」，口径正好反了。
         */
        const comms = ctx.d.commissionRecords.filter(function (c) {
          const order = ordersByNo[String(c.orderNo)];
          return Number(c.toUserId) === Number(ctx.user.userId) &&
            Number(c.commissionType) === E.commissionType.DIST &&
            !!order && Number(order.inviterUserId) === Number(x.userId);
        });
        const valid = comms.filter(function (c) {
          return c.status !== E.commissionStatus.INVALID;
        });
        const loveSum = valid.reduce(function (s, c) {
          return s + loveValue.loveOfFen(c.amountFen, loveValue.loveRateOf(ctx.d, c.orderNo));
        }, 0);
        return {
          userId: x.userId,
          nickname: '爱心用户 ' + String(x.userId).slice(-4),
          bindTimeText: x.bindTime ? util.formatTime(x.bindTime, 'YYYY-MM-DD HH:mm') : '',
          orderCount: comms.length,
          amountFen: valid.reduce(function (s, c) { return s + c.amountFen; }, 0),
          amountText: (valid.reduce(function (s, c) { return s + c.amountFen; }, 0) / 100).toFixed(2),
          // C 端只展示爱心值：金额留给内部对账
          amountLove: loveSum,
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
        return c.toUserId === ctx.user.userId &&
          Number(c.commissionType) === E.commissionType.DIST;
      });
      const status = ctx.q.status;
      if (status !== undefined && status !== '' && status !== 'all') {
        list = list.filter(function (c) { return c.status === Number(status); });
      }
      list.sort(function (a, b) { return b.id - a.id; });
      const page = rules.paginate(list, ctx.q.pageNum, Number(ctx.q.pageSize) || 10);
      page.list = page.list.map(function (c) { return distribute.commissionViewMp(ctx.d, c); });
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

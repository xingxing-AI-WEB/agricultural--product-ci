/**
 * 用户聚合（只读）
 *
 *   GET /api/admin/user/list    用户检索（昵称 / 用户 ID）
 *   GET /api/admin/user/detail  单人聚合：基础信息 + 爱心值 + 公益时长 + 佣金 + 订单 + 捐赠 + 证书
 *
 * 为什么需要这一层：
 *   后台此前没有「人」这个维度，同一个自然人在四本台账里是四种写法 ——
 *   爱心值台账「昵称 + ID」、公益时长台账「昵称 + ID 但只能按 ID 搜」、
 *   佣金台账「脱敏昵称 + 精确 ID」、订单「只有昵称、没有 ID」。
 *   客服要补一笔补偿，得先在 A 页找到 ID，再拿 ID 去 B 页搜，再回 C 页核对余额 ——
 *   中间任何一步抄错，就是补偿给错人。这里把「这个人是谁、在平台留下了什么」
 *   一次性摊开，其余台账的 userId 都可以点进来。
 *
 * 口径：
 *   - 只读，不提供任何写操作；发放/打款仍走各自模块（权限点不在这里放大）。
 *   - 余额与流水一律复用 loveValue 的口径，不重新算一套账，避免两个地方对不上。
 *   - 手机号与地址不在这里出现：那是 order/contact 受控接口的职责。
 */

const adminRules = require('../../adminRules');
const loveValue = require('../../loveValue');
const rules = require('../../rules');
const util = require('../../util');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

/** 平台内可辨认的「身份」：农户 / 商家 —— 决定运营该去哪一页处理 */
function identityOf(d, userId) {
  const farmer = (d.farmers || []).filter(function (f) {
    return Number(f.userId) === Number(userId);
  })[0] || null;
  const shop = (d.shops || []).filter(function (s) {
    return Number(s.ownerUserId) === Number(userId);
  })[0] || null;
  return {
    farmerId: farmer ? Number(farmer.farmerId) : 0,
    farmerName: farmer ? String(farmer.name || '') : '',
    farmerCertStatus: farmer ? Number(farmer.certStatus) : -1,
    shopId: shop ? Number(shop.shopId) : 0,
    shopName: shop ? String(shop.name || '') : '',
  };
}

function userOr404(d, userId) {
  const id = num(userId);
  if (!id) throw bizError(40001, '请提供小程序用户 ID（userId）');
  const u = (d.users || []).filter(function (x) { return Number(x.userId) === id; })[0];
  if (!u) throw bizError(40001, '用户不存在：请核对小程序用户 ID');
  return u;
}

module.exports = {
  'GET /api/admin/user/list': {
    auth: 'admin',
    perm: 'user:user:view',
    handle: function (ctx) {
      const kw = str(ctx.q.keyword).trim();
      let users = (ctx.d.users || []).slice();
      if (kw) {
        users = users.filter(function (u) {
          return String(u.userId).indexOf(kw) > -1 ||
            String(u.nickname || '').indexOf(kw) > -1;
        });
      }
      users.sort(function (a, b) { return Number(b.userId) - Number(a.userId); });

      /*
       * 订单聚合一次遍历算完：按人循环、每人再扫全量订单是 O(用户 × 订单)，
       * 演示数据看不出来，真跑到几万单就是列表接口超时。
       */
      const stat = {};
      (ctx.d.orders || []).forEach(function (o) {
        const k = String(o.userId || 0);
        if (!stat[k]) stat[k] = { orderCount: 0, payFen: 0, lastTime: '' };
        stat[k].orderCount += 1;
        if ([1, 2, 3, 5].indexOf(Number(o.status)) > -1) {
          stat[k].payFen += Number(o.payAmount || 0);
        }
        const t = Number(o.createTime || 0);
        if (t && (!stat[k].lastTime || t > stat[k].lastTime)) stat[k].lastTime = t;
      });

      const page = rules.paginate(users, ctx.q.pageNum, num(ctx.q.pageSize, adminRules.BIZ.PAGE_SIZE));
      page.list = page.list.map(function (u) {
        const id = Number(u.userId);
        const acc = loveValue.findAccount(ctx.d, id);
        const s = stat[String(id)] || { orderCount: 0, payFen: 0, lastTime: 0 };
        return Object.assign({
          userId: id,
          nickname: u.nickname || '',
          avatar: u.avatar || '',
          roleTag: u.roleTag || '',
          createTime: u.createTime || '',
          orderCount: s.orderCount,
          payFen: s.payFen,
          lastOrderTime: s.lastTime ? util.formatTime(s.lastTime, 'YYYY-MM-DD HH:mm:ss') : '',
          loveBalance: acc ? Number(acc.balance || 0) : 0,
          durationHours: loveValue.durationBalanceOf(ctx.d, id),
        }, identityOf(ctx.d, id));
      });
      return page;
    },
  },

  'GET /api/admin/user/detail': {
    auth: 'admin',
    perm: 'user:user:view',
    handle: function (ctx) {
      const d = ctx.d;
      const u = userOr404(d, ctx.q.userId);
      const userId = Number(u.userId);

      // 爱心值：余额/分桶/pending 全部取 loveValue 的既有口径
      const sum = loveValue.summaryOf(d, userId);
      const pending = loveValue.pendingOf(d, userId);

      // 佣金（只统计一级分销有效记录，与佣金台账同口径）
      const E = require('../../config').BIZ.enums;
      const comm = (d.commissionRecords || []).filter(function (c) {
        return Number(c.commissionType) === E.commissionType.DIST &&
          Number(c.toUserId) === userId &&
          Number(c.status) !== E.commissionStatus.INVALID;
      });
      const commFrozen = comm.filter(function (c) {
        return Number(c.status) === E.commissionStatus.FROZEN;
      }).reduce(function (s, c) { return s + Number(c.amountFen || 0); }, 0);

      // 订单
      const orders = (d.orders || []).filter(function (o) { return Number(o.userId) === userId; })
        .sort(function (a, b) { return Number(b.createTime || 0) - Number(a.createTime || 0); });

      // 捐赠（不可撤回，笔数与金额都是实账）
      const donations = (d.donations || []).filter(function (x) { return Number(x.userId) === userId; })
        .sort(function (a, b) { return String(b.createTime).localeCompare(String(a.createTime)); });

      // 证书
      const certs = (d.certs || []).filter(function (c) { return Number(c.userId) === userId; });

      // 待打款的换零钱单：客服最常问「我的钱什么时候到」
      const pendingExchanges = (d.loveExchanges || []).filter(function (x) {
        return Number(x.userId) === userId && Number(x.status) === loveValue.EXCHANGE_STATUS.PENDING;
      });

      // 最近流水：三本台账各取 5 条，够定位「最近发生了什么」，全量去各自页面看
      const recentLoveTx = (d.loveTransactions || [])
        .filter(function (t) { return Number(t.userId) === userId; })
        .sort(function (a, b) {
          const diff = Number(b.id || 0) - Number(a.id || 0);
          return diff !== 0 ? diff : String(b.createTime || '').localeCompare(String(a.createTime || ''));
        })
        .slice(0, 5)
        .map(function (t) { return loveValue.txView(t); });

      const recentDurations = (d.durationOrders || [])
        .filter(function (x) { return Number(x.userId) === userId; })
        .sort(function (a, b) { return String(b.createTime).localeCompare(String(a.createTime)); })
        .slice(0, 5)
        .map(function (x) { return loveValue.durationView(x, false); });

      const recentDonations = donations.slice(0, 5).map(function (x) {
        return loveValue.donationView(x, false);
      });

      const inviterUserId = Number(u.inviterUserId || 0);
      const inviter = inviterUserId
        ? (d.users || []).filter(function (x) { return Number(x.userId) === inviterUserId; })[0]
        : null;

      return {
        profile: Object.assign({
          userId: userId,
          nickname: u.nickname || '',
          avatar: u.avatar || '',
          roleTag: u.roleTag || '',
          createTime: u.createTime || '',
          inviteCode: u.inviteCode || '',
          inviterUserId: inviterUserId,
          inviterName: inviter ? String(inviter.nickname || '') : '',
        }, identityOf(d, userId)),

        love: {
          balance: sum.balance,
          giftBalance: sum.giftBalance,
          welfareBalance: sum.welfareBalance,
          cashBalance: sum.cashBalance,
          totalIn: sum.totalIn,
          totalOut: sum.totalOut,
          monthIn: sum.monthIn,
          recordCount: sum.records,
          durationHours: sum.durationBalance,
          // 待入账（佣金解冻后折爱心值）：用户问「我推荐的人买了东西，我怎么没到账」就看这里
          pendingLove: pending.total,
          pendingCount: pending.count,
          nextFreezeAt: pending.nextFreezeAt
            ? util.formatTime(pending.nextFreezeAt, 'YYYY-MM-DD HH:mm:ss')
            : '',
        },

        commission: {
          count: comm.length,
          amountFen: comm.reduce(function (s, c) { return s + Number(c.amountFen || 0); }, 0),
          frozenFen: commFrozen,
        },

        orders: {
          count: orders.length,
          payFen: orders.reduce(function (s, o) {
            return s + ([1, 2, 3, 5].indexOf(Number(o.status)) > -1 ? Number(o.payAmount || 0) : 0);
          }, 0),
        },

        donations: {
          count: donations.length,
          loveAmount: donations.reduce(function (s, x) { return s + Number(x.loveAmount || 0); }, 0),
          amountFen: donations.reduce(function (s, x) { return s + Number(x.amountFen || 0); }, 0),
        },

        certs: {
          count: certs.length,
          activeCount: certs.filter(function (c) { return Number(c.status) === 1; }).length,
        },

        exchanges: {
          pendingCount: pendingExchanges.length,
          pendingFen: pendingExchanges.reduce(function (s, x) { return s + Number(x.amountFen || 0); }, 0),
        },

        recent: {
          orders: orders.slice(0, 5).map(function (o) {
            return {
              orderNo: o.orderNo,
              status: Number(o.status),
              statusText: rules.fulfillStatusText(o),
              payFen: Number(o.payAmount || 0),
              createTime: util.formatTime(o.createTime, 'YYYY-MM-DD HH:mm:ss'),
            };
          }),
          loveTx: recentLoveTx,
          durations: recentDurations,
          donations: recentDonations,
        },
      };
    },
  },
};

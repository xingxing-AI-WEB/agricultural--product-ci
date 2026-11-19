/**
 * M4 · 运营端分销佣金台账（只记账）
 *
 *   GET  /api/admin/commission/list    佣金流水（按状态/订单号/受益人筛选）
 *   GET  /api/admin/commission/summary 佣金汇总（平台口径 + 按受益人 Top）
 *
 * 本期不打款：这里只提供查询、导出口径与人工核查，
 * 「打款 / 提现」按钮不在服务端开放（withdrawEnabled=false）。
 */

const adminRules = require('../../adminRules');
const rules = require('../../rules');
const distribute = require('../../distribute');
const settlementConfig = require('../../settlementConfig');
const config = require('../../config');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

const BIZ = config.BIZ;
const E = BIZ.enums;

/**
 * 脱敏昵称：不返回真实昵称，避免佣金台账泄露用户信息
 *
 * 注意保留首尾各 1 个字：早期实现是 slice(0,1) + '**' + slice(-2)，
 * 3 字昵称（张**三丰 / 王**小明）会被完整还原，等于没脱敏；
 * 2 字昵称则原样返回。这里按「首字 + 星号 + 末字」统一口径，且星号数量固定。
 */
function maskNickname(d, userId) {
  const u = (d.users || []).filter(function (x) { return Number(x.userId) === Number(userId); })[0] || null;
  if (u && u.nickname) {
    const n = String(u.nickname);
    if (n.length <= 1) return n;
    if (n.length === 2) return n.slice(0, 1) + '*';
    return n.slice(0, 1) + '**' + n.slice(-1);
  }
  return '用户 ' + userId;
}

/** 真实昵称（只用于检索比对，绝不下发） */
function nicknameOf(d, userId) {
  const u = (d.users || []).filter(function (x) { return Number(x.userId) === Number(userId); })[0];
  return u ? String(u.nickname || '') : '';
}

/**
 * 关键词检索：订单号 / 双方用户 ID / 双方昵称
 *
 * 为什么不能只认精确 toUserId：运营手上的线索是昵称（用户在小程序里报的就是昵称），
 * 用户 ID 只有用户自己那串数字、运营平常看不到。台账里昵称又是脱敏的，
 * 于是「看得见但搜不到、搜得到但要精确 ID」—— 三头堵死，只能一页页翻。
 * 检索走真实昵称，展示仍走脱敏，两者不冲突。
 */
function matchKeyword(d, c, kw) {
  if (String(c.orderNo || '').indexOf(kw) > -1) return true;
  if (String(c.fromUserId || '').indexOf(kw) > -1) return true;
  if (String(c.toUserId || '').indexOf(kw) > -1) return true;
  if (nicknameOf(d, c.fromUserId).indexOf(kw) > -1) return true;
  return nicknameOf(d, c.toUserId).indexOf(kw) > -1;
}

module.exports = {
  'GET /api/admin/commission/list': {
    auth: 'admin',
    perm: 'fund:commission:view',
    handle: function (ctx) {
      const q = ctx.q;
      // 一级分销白名单：历史代理佣金（type=2）不进入新台账
      let list = (ctx.d.commissionRecords || []).filter(function (c) {
        return Number(c.commissionType) === E.commissionType.DIST;
      });

      const status = q.status;
      if (status !== undefined && status !== '' && status !== 'all') {
        list = list.filter(function (c) { return c.status === num(status); });
      }
      const type = q.commissionType;
      if (type !== undefined && type !== '' && type !== 'all') {
        list = list.filter(function (c) { return c.commissionType === num(type); });
      }
      const orderNo = str(q.orderNo).trim();
      if (orderNo) list = list.filter(function (c) { return String(c.orderNo).indexOf(orderNo) > -1; });

      const toUserId = num(q.toUserId);
      if (toUserId) list = list.filter(function (c) { return c.toUserId === toUserId; });

      // keyword 统一检索口；orderNo / toUserId 保留兼容老调用
      const keyword = str(q.keyword).trim();
      if (keyword) list = list.filter(function (c) { return matchKeyword(ctx.d, c, keyword); });

      // 冻结到期扫描：每次查询顺带把到期的转可提现，避免运营看到过期「冻结中」
      const freed = distribute.sweepFreeze(ctx);
      if (freed) ctx.save();

      list.sort(function (a, b) { return b.id - a.id; });
      const page = rules.paginate(list, q.pageNum, num(q.pageSize, adminRules.BIZ.PAGE_SIZE));
      page.list = page.list.map(function (c) {
        return Object.assign(distribute.commissionView(c), {
          // 台账要能定位「谁推荐给谁」，因此下发用户 ID；昵称仍走脱敏
          fromUserId: c.fromUserId,
          toUserId: c.toUserId,
          distLevel: c.distLevel,
          freezeUntil: c.freezeUntil,
          fromUserName: maskNickname(ctx.d, c.fromUserId),
          toUserName: maskNickname(ctx.d, c.toUserId),
        });
      });
      page.freedCount = freed;
      return page;
    },
  },

  'GET /api/admin/commission/summary': {
    auth: 'admin',
    perm: 'fund:commission:view',
    handle: function (ctx) {
      const list = (ctx.d.commissionRecords || []).filter(function (c) {
        return Number(c.commissionType) === E.commissionType.DIST;
      });
      const freed = distribute.sweepFreeze(ctx);
      if (freed) ctx.save();

      const sumBy = function (fn) {
        return list.filter(fn).reduce(function (s, c) { return s + c.amountFen; }, 0);
      };
      const dist = list.filter(function (c) { return c.commissionType === E.commissionType.DIST; });

      // 按受益人聚合（平台运营视角：谁拿了多少）
      const byUser = {};
      dist.forEach(function (c) {
        if (c.status === E.commissionStatus.INVALID) return;
        const k = c.toUserId;
        if (!byUser[k]) byUser[k] = { userId: k, count: 0, amountFen: 0, frozenFen: 0 };
        byUser[k].count += 1;
        byUser[k].amountFen += c.amountFen;
        if (c.status === E.commissionStatus.FROZEN) byUser[k].frozenFen += c.amountFen;
      });
      const top = Object.keys(byUser).map(function (k) { return byUser[k]; })
        .sort(function (a, b) { return b.amountFen - a.amountFen; })
        .slice(0, 10)
        .map(function (r) {
          return Object.assign({}, r, {
            amountText: (r.amountFen / 100).toFixed(2),
            frozenText: (r.frozenFen / 100).toFixed(2),
            nickname: maskNickname(ctx.d, r.userId),
          });
        });

      const pendingFen = sumBy(function (c) {
        return c.commissionType === E.commissionType.DIST && c.status === E.commissionStatus.FROZEN;
      });
      const payableFen = sumBy(function (c) {
        return c.commissionType === E.commissionType.DIST && c.status === E.commissionStatus.WITHDRAWABLE;
      });
      const invalidFen = sumBy(function (c) { return c.status === E.commissionStatus.INVALID; });
      const currentCfg = settlementConfig.effective(ctx.d, {}).config;
      const configuredDays = Number(currentCfg && currentCfg.settleDays);
      const freezeDays = Number.isFinite(configuredDays) && configuredDays >= 0
        ? configuredDays : Number(BIZ.dist.freezeDays);

      return {
        // 比例读结算配置层（三层就近生效），未配置则明示「未配置」，不兜默认值
        rateText: distribute.promoterRateText(ctx.d),
        rateConfigured: distribute.promoterRateBpOf(ctx.d) !== null,
        level: Number(BIZ.dist.level),
        freezeDays: freezeDays,
        // 只记账：应付金额是「记账口径」，不是实际待打款
        payableFen: payableFen,
        payableText: (payableFen / 100).toFixed(2),
        pendingFen: pendingFen,
        pendingText: (pendingFen / 100).toFixed(2),
        invalidFen: invalidFen,
        invalidText: (invalidFen / 100).toFixed(2),
        totalFen: payableFen + pendingFen,
        totalText: ((payableFen + pendingFen) / 100).toFixed(2),
        recordCount: dist.length,
        distributorCount: Object.keys(byUser).length,
        // 本期只记账：明确告知前端不开放打款（单轨口径：解冻折爱心值，不发现金）
        withdrawEnabled: !!BIZ.platform.withdrawEnabled,
        notice: '佣金冻结期按每笔成交快照的 T+N 执行（当前默认 T+' + freezeDays +
          '），到期解冻并按汇率折算为爱心值（不发现金）；爱心值可在平台内兑换零钱。',
        top: top,
        freedCount: freed,
      };
    },
  },
};

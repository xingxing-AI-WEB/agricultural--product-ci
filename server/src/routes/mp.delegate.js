/**
 * 商家代管（plans/009）—— 一个店铺多个操作人
 *
 * 业务事实：助残农户常由家人代为管店（本人操作不便，实际发货的是配偶/子女/亲属）。
 * 系统原先只认 farmers.user_id 一个人，于是家人进不了商家版、自购拦截也覆盖不到。
 *
 * D1 已确认：代管人**只能发货**。这里只负责「谁是代管人」，不负责「代管人能做什么」——
 * 能力限制在 app.js 的 delegateGuard（服务端默认拒绝 + 5 条发货链路白名单）。
 * 只做本文件 = 绑定成功但什么都没变：进不了工作台、拦不住自购、也不受限制。三段必须一起上。
 *
 * 邀请码强度：32 位十六进制（crypto.randomBytes(16)），24 小时有效，一次性。
 * 这是能被爆破的授权凭证 —— 猜中等于把整店操作权交出去，不能用 Math.random()，不能短于 16 位。
 */

const crypto = require('crypto');
const merchantIdentity = require('../merchantIdentity');
const adminRules = require('../adminRules');
const util = require('../util');
const { bizError } = require('../http');

/** D3：一个店最多 5 个有效代管人 */
const MAX_MEMBERS = 5;
/** 邀请码有效期 24 小时 */
const INVITE_TTL_MS = 24 * 3600 * 1000;
/** 一个微信同一时刻只能代管一家店（多店会让 identityOf 的 shopIds 语义说不清） */
const ONE_SHOP_PER_USER = true;

function nowMs() { return Date.now(); }

function textOf(ms) {
  return ms ? util.formatTime(ms, 'YYYY-MM-DD HH:mm:ss') : '';
}

/** 当前店的写操作身份：必须是店主本人（代管人不能生成邀请码、不能踢人） */
function requireOwner(d, userId) {
  const who = merchantIdentity.resolve(d, userId);
  if (who.state !== merchantIdentity.STATE.OK) throw merchantIdentity.requireError(who);
  if (who.delegatedFrom) {
    // 正常情况下 delegateGuard 已经拦住，这里是第二道闸：
    // 万一以后有人把 delegate/* 加进白名单，也不该让代管人自己发码拉人。
    throw bizError(40305, '代管人只能处理发货，其他操作请联系店主');
  }
  return who;
}

function activeMembersOfShop(d, shopId) {
  return (d.merchantMembers || []).filter(function (m) {
    return Number(m.status) === 1 && Number(m.shopId) === Number(shopId);
  });
}

function nextMemberId(d) {
  const max = (d.merchantMembers || []).reduce(function (m, row) {
    return Math.max(m, Number(row.memberId) || 0);
  }, 0);
  if (!d.seq) d.seq = {};
  d.seq.merchantMember = Math.max(Number(d.seq.merchantMember || 0), max) + 1;
  return d.seq.merchantMember;
}

function nextInviteId(d) {
  const max = (d.merchantInvites || []).reduce(function (m, row) {
    return Math.max(m, Number(row.inviteId) || 0);
  }, 0);
  if (!d.seq) d.seq = {};
  d.seq.merchantInvite = Math.max(Number(d.seq.merchantInvite || 0), max) + 1;
  return d.seq.merchantInvite;
}

/** 审计口径与后台一致：`{adminId:0, name:'小程序用户<uid>'}`，便于以后统一查「谁在试越权」 */
function mpActor(userId) {
  return { adminId: 0, name: '小程序用户' + Number(userId || 0) };
}

function userOf(d, userId) {
  const uid = Number(userId || 0);
  return (d.users || []).filter(function (u) { return Number(u.userId) === uid; })[0] || null;
}

/**
 * 昵称脱敏：列表只给「张*」「李**」，不返回 openid / 手机号 / 完整昵称。
 * 代管关系本身是隐私（谁能代表哪家店），不该被同店其他人完整看到。
 */
function maskName(name) {
  const raw = String(name || '').trim();
  if (!raw) return '微信用户';
  if (raw.length === 1) return raw;
  return raw.slice(0, 1) + new Array(Math.min(raw.length, 3)).join('*');
}

function shopOf(d, shopId) {
  return (d.shops || []).filter(function (s) { return Number(s.shopId) === Number(shopId); })[0] || null;
}

/** 代管人的授权边界文案：前后端共用一份，避免前端自己编（编错了会引发真实纠纷） */
function scopeText() {
  return {
    canDo: ['查看待发货订单', '查看订单详情（收件人 / 商品 / 地址）', '填写快递公司和运单号完成发货'],
    cannot: ['改价格', '改库存', '上下架商品', '审核退款', '查看结算金额', '修改店铺设置', '以店主名义回复评价'],
    note: '此码 24 小时内有效，仅能使用一次。',
  };
}

module.exports = {
  /** 生成邀请码（店主） */
  'POST /api/mp/merchant/delegate/invite': {
    auth: 'mp',
    handle: async function (ctx) {
      const uid = Number(ctx.user.userId);
      const who = requireOwner(ctx.d, uid);
      const shopId = Number(who.shop.shopId);

      const current = activeMembersOfShop(ctx.d, shopId);
      if (current.length >= MAX_MEMBERS) {
        throw bizError(40094, '代管人数已达上限（' + MAX_MEMBERS + ' 人），请先在列表里移除不需要的代管人');
      }

      const now = nowMs();
      const expireAt = now + INVITE_TTL_MS;
      const code = crypto.randomBytes(16).toString('hex');
      if (!ctx.d.merchantInvites) ctx.d.merchantInvites = [];
      const row = {
        inviteId: nextInviteId(ctx.d),
        code: code,
        shopId: shopId,
        farmerId: Number(who.farmer.farmerId),
        // 小程序里发起的邀请没有后台账号，0 = 店主自己发起
        adminId: 0,
        expireAt: expireAt,
        usedAt: 0,
        usedBy: 0,
      };
      ctx.d.merchantInvites.push(row);

      adminRules.writeOperationLog(ctx.d, mpActor(uid), '商家管理', '生成代管邀请',
        'invite:' + row.inviteId, '店铺 ' + shopId + ' 生成代管邀请码', {}, { expireAt: expireAt });

      return {
        code: code,
        expireAt: expireAt,
        expireText: textOf(expireAt),
        ttlHours: 24,
        memberCount: current.length,
        maxMembers: MAX_MEMBERS,
        scope: scopeText(),
      };
    },
  },

  /** 兑换邀请码（代管人自己操作） */
  'POST /api/mp/merchant/delegate/accept': {
    auth: 'mp',
    handle: async function (ctx) {
      const uid = Number(ctx.user.userId);
      const body = ctx.body || {};
      const code = String(body.code || '').trim().toLowerCase();
      if (!/^[0-9a-f]{32}$/.test(code)) throw bizError(40090, '邀请码无效或已被使用');

      const now = nowMs();
      const invite = (ctx.d.merchantInvites || []).filter(function (i) {
        return String(i.code || '').toLowerCase() === code;
      })[0];

      // 校验顺序不能乱，每条单独报错：用户看到的提示必须能指向下一步动作
      // ① 码存在且未使用
      if (!invite || Number(invite.usedAt || 0) > 0) throw bizError(40090, '邀请码无效或已被使用');
      // ② 未过期
      if (Number(invite.expireAt || 0) <= now) throw bizError(40091, '邀请码已过期，请让店主重新生成');
      // ③ 不能是店主自己兑自己的码
      const self = merchantIdentity.ownerFarmer(ctx.d, uid);
      if (self && Number(self.farmerId) === Number(invite.farmerId)) {
        throw bizError(40092, '你已经是本店店主，无需代管');
      }
      // ④ 一个微信只能代管一家店
      const existing = merchantIdentity.activeMembership(ctx.d, uid);
      if (existing) {
        if (Number(existing.shopId) === Number(invite.shopId)) {
          throw bizError(40093, '你已经在代管这家店了，无需重复绑定');
        }
        if (ONE_SHOP_PER_USER) {
          throw bizError(40093, '你已在代管其他店铺，请先退出');
        }
      }

      const shop = shopOf(ctx.d, invite.shopId);
      const farmer = invite.farmerId
        ? require('../farmerProfile').findById(ctx.d, invite.farmerId) : null;
      if (!shop || !farmer) throw bizError(40090, '邀请码无效或已被使用');

      if (!ctx.d.merchantMembers) ctx.d.merchantMembers = [];
      const member = {
        memberId: nextMemberId(ctx.d),
        mpUserId: uid,
        adminId: Number(invite.adminId || 0),
        shopId: Number(invite.shopId),
        farmerId: Number(invite.farmerId),
        /*
         * role 必须写 'deliver'，不能写 'staff'。
         * delegateGuard 是「role !== 'deliver' 就全拒」——写成 staff 会让代管人
         * 绑定成功但**什么都做不了**，报错还只有一句 40305「只能处理发货」，极难定位。
         */
        role: 'deliver',
        status: 1,
        bindTime: now,
        unbindTime: 0,
        bindBy: 0,
      };
      ctx.d.merchantMembers.push(member);

      // 一次性：用完立刻标记，避免同一个码被转发给第二个人
      invite.usedAt = now;
      invite.usedBy = uid;

      adminRules.writeOperationLog(ctx.d, mpActor(uid), '商家管理', '兑换代管邀请',
        'member:' + member.memberId, '用户 ' + uid + ' 成为店铺 ' + member.shopId + ' 的代管人',
        {}, { shopId: member.shopId, role: member.role });

      return {
        shopId: Number(member.shopId),
        shopName: shop.name || farmer.name || '',
        ownerName: farmer.name || '',
        role: member.role,
        delegated: true,
        bindTimeText: textOf(now),
      };
    },
  },

  /**
   * 解绑
   *   - 代管人：不传参，退出自己（D4 已确认「能自己退出」）
   *   - 店主：传 memberId，踢人
   * 不物理删除：保留 status=0 的历史行，便于追责与「解绑后重新绑定」。
   */
  'POST /api/mp/merchant/delegate/revoke': {
    auth: 'mp',
    handle: async function (ctx) {
      const uid = Number(ctx.user.userId);
      const now = nowMs();
      const mine = merchantIdentity.activeMembership(ctx.d, uid);

      // 代管人自助退出：只解绑自己，忽略传入的 memberId（否则等于给了踢人权限）
      if (mine) {
        mine.status = 0;
        mine.unbindTime = now;
        adminRules.writeOperationLog(ctx.d, mpActor(uid), '商家管理', '退出代管',
          'member:' + mine.memberId, '用户 ' + uid + ' 退出店铺 ' + mine.shopId + ' 的代管',
          {}, { shopId: mine.shopId });
        return { revoked: 1, self: true, shopId: Number(mine.shopId) };
      }

      // 店主踢人
      const who = requireOwner(ctx.d, uid);
      const memberId = Number((ctx.body || {}).memberId || 0);
      if (!memberId) throw bizError(40095, '请指定要移除的代管人');
      const target = (ctx.d.merchantMembers || []).filter(function (m) {
        return Number(m.memberId) === memberId && Number(m.status) === 1;
      })[0];
      // 只能踢自己店里的人：数据域校验，越权按「不存在」返回（不暴露别家店有没有这个 id）
      if (!target || Number(target.shopId) !== Number(who.shop.shopId)) {
        throw bizError(40095, '代管人不存在或已移除');
      }
      target.status = 0;
      target.unbindTime = now;
      adminRules.writeOperationLog(ctx.d, mpActor(uid), '商家管理', '移除代管人',
        'member:' + memberId, '店主移除店铺 ' + target.shopId + ' 的代管人 ' + target.mpUserId,
        {}, { shopId: target.shopId });

      return { revoked: 1, self: false, memberId: memberId };
    },
  },

  /**
   * 代管列表
   *   - 店主：本店有效代管人（昵称脱敏、绑定时间），不返回 openid
   *   - 代管人：我代管哪家店
   */
  'GET /api/mp/merchant/delegate/list': {
    auth: 'mp',
    handle: async function (ctx) {
      const uid = Number(ctx.user.userId);
      const mine = merchantIdentity.activeMembership(ctx.d, uid);

      if (mine) {
        const shop = shopOf(ctx.d, mine.shopId);
        const farmer = merchantIdentity.farmerOfMembership(ctx.d, mine);
        return {
          asDelegate: true,
          shopId: Number(mine.shopId),
          shopName: shop && shop.name || '',
          ownerName: farmer && farmer.name || '',
          role: mine.role || 'deliver',
          bindTimeText: textOf(Number(mine.bindTime || 0)),
          scope: scopeText(),
          members: [],
        };
      }

      const who = requireOwner(ctx.d, uid);
      const rows = activeMembersOfShop(ctx.d, who.shop.shopId).map(function (m) {
        const u = userOf(ctx.d, m.mpUserId);
        return {
          memberId: Number(m.memberId),
          nickname: maskName(u && (u.nickname || u.name)),
          role: m.role || 'deliver',
          roleText: '仅发货',
          bindTime: Number(m.bindTime || 0),
          bindTimeText: textOf(Number(m.bindTime || 0)),
        };
      }).sort(function (a, b) { return b.bindTime - a.bindTime; });

      return {
        asDelegate: false,
        shopId: Number(who.shop.shopId),
        memberCount: rows.length,
        maxMembers: MAX_MEMBERS,
        canInvite: rows.length < MAX_MEMBERS,
        scope: scopeText(),
        members: rows,
      };
    },
  },
};

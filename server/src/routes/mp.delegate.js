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
const scopeRef = require('../scope');
const { bizError } = require('../http');

/** D3：一个店最多 5 个有效代管人 */
const MAX_MEMBERS = 5;
/** 邀请码有效期 24 小时 */
const INVITE_TTL_MS = 24 * 3600 * 1000;
/** 一个微信同一时刻只能代管一家店（多店会让 identityOf 的 shopIds 语义说不清） */
const ONE_SHOP_PER_USER = true;

/**
 * 在**请求事务内**执行一段 SQL（仅 MySQL 驱动有事务；JSON 驱动直接跳过）。
 *
 * 为什么必须走事务内钩子而不是 store.query：
 *   store.query 用的是独立连接/自动提交，改完就落库了。授权凭证这类写操作
 *   一旦「凭证标记已用、代管关系却没建成功」，用户就永久丢掉了这个码（钱退了但单没建）。
 *   钩子跑在 beginTransaction 之后、业务写之前，抛错 = 整事务回滚，两边一起消失。
 */
function inTx(ctx, fn) {
  const handle = (ctx && ctx.scope) || scopeRef.currentHandle();
  if (!handle || typeof handle.inTransaction !== 'function') return;
  handle.inTransaction(function (tx) {
    if (!tx || tx.kind !== 'mysql') return Promise.resolve();
    return fn(tx);
  });
}

/**
 * 事务内原子分配业务 id（P2-7，2026-11-25）。
 *
 * 为什么不能继续用「快照 max + 1」：
 *   MySQL 下 acquireRequestLock 是空实现，两个并发请求各自算出同一个 id，
 *   而 writeEntity 用的是 `INSERT ... ON DUPLICATE KEY UPDATE`——
 *   撞主键**不报错**，而是把别人的行静默覆盖掉（代管人张冠李戴，属于授权错乱）。
 *
 * 做法：借 sequences 表的行锁做自增，第二个请求会阻塞到第一个提交。
 *
 * **首次分配必须用表内 MAX 播种**：sequences 里没有这一行时直接 `VALUES(?,1)`
 * 会把 id 从 1 开始发，而表里可能早有 id=1 的历史行（手工插入、老数据迁移）——
 * 又是静默覆盖。所以用 `INSERT ... SELECT MAX(pk)+1 FROM 目标表`。
 *
 * 最后把值写回 d.seq[seqKey]：同一事务里「seq 落库」写的是新值，
 * 不会被快照里的旧值盖回去。
 */
async function nextIdInTx(tx, d, seqKey, table, pkColumn) {
  await tx.conn.query(
    'INSERT INTO `sequences` (`name`,`value`) ' +
      'SELECT ?, COALESCE(MAX(`' + pkColumn + '`), 0) + 1 FROM `' + table + '` ' +
      'ON DUPLICATE KEY UPDATE `value` = `value` + 1',
    [seqKey]
  );
  const [rows] = await tx.conn.query('SELECT `value` FROM `sequences` WHERE `name` = ?', [seqKey]);
  const id = Number(rows && rows[0] && rows[0].value) || 0;
  if (!id) throw new Error('分配业务 id 失败：' + seqKey);
  if (!d.seq) d.seq = {};
  d.seq[seqKey] = id;
  return id;
}

/**
 * 改完主键后补一次脏标记（P2-7 修复的第二半，2026-11-25 —— 缺了它就是白改）。
 *
 * track.js 在 `push` 的那一刻就按**当时**的主键值记下了 `markInserted(collection, pk)`，
 * 提交阶段 commitOnce 用 `byPk[dirty[k]]` 找实体：主键在事务钩子里被换成库内分配的 id 后，
 * 按旧主键查不到 → `continue` → **整行静默跳过**。
 * 实测症状：邀请码接口 200 返回了 code，库里根本没有这一行，
 * 于是兑换时「邀请码无效」，而 `sequences` 已经跳到 7（号用掉了、行没落）。
 *
 * 所以换完 id 必须显式 mark + markInserted 新主键；
 * 旧主键那两条脏标记留着无害（按旧主键同样查不到，且它们不在 deleted 里，不会触发删除）。
 */
function remarkInserted(ctx, collection, pkField, entity) {
  const handle = (ctx && ctx.scope) || scopeRef.currentHandle();
  const tracker = handle && handle.tracker;
  if (!tracker || typeof tracker.markInserted !== 'function') return;
  const pk = entity[pkField];
  if (pk === undefined || pk === null) return;
  tracker.mark(collection, pk);
  tracker.markInserted(collection, pk);
}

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
      /*
       * P3-3 遗留（2026-11-25）：发新码时把本店**未使用的旧码作废**。
       * 不然店主点了几次「生成」，手里就有好几张同时有效的码 ——
       * 随手转发一张出去都不知道是哪张、也没法「收回」，
       * 而全员上限只有 5 人，多张有效码反而让店主失去控制感。
       * 用 expireAt=now 表示作废（兑换处会按「已过期」拒绝，文案指向重新生成）。
       */
      let revokedOld = 0;
      (ctx.d.merchantInvites || []).forEach(function (i) {
        if (Number(i.shopId) !== shopId) return;
        if (Number(i.usedAt || 0) > 0) return;
        if (Number(i.expireAt || 0) <= now) return;
        i.expireAt = now;
        revokedOld += 1;
      });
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
      // MySQL：把 inviteId 改成事务内原子分配（并发下快照 max+1 会重复）
      const logRow = adminRules.writeOperationLog(ctx.d, mpActor(uid), '商家管理', '生成代管邀请',
        'invite:' + row.inviteId, '店铺 ' + shopId + ' 生成代管邀请码', {}, { expireAt: expireAt });
      inTx(ctx, async function (tx) {
        row.inviteId = await nextIdInTx(tx, ctx.d, 'merchantInvite', 'merchant_invites', 'invite_id');
        remarkInserted(ctx, 'merchantInvites', 'inviteId', row);
        // 审计日志在钩子之前就写好了（用的是快照 id），这里回填真实 id，
        // 否则后台按 targetId 反查邀请码永远查不到。
        if (logRow) logRow.targetId = 'invite:' + row.inviteId;
      });

      return {
        code: code,
        expireAt: expireAt,
        expireText: textOf(expireAt),
        ttlHours: 24,
        memberCount: current.length,
        maxMembers: MAX_MEMBERS,
        // 让前端能提示「旧的邀请码已作废」，避免店主以为旧码还能用
        revokedOldCount: revokedOld,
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

      /*
       * P2-6（2026-11-25）：人数上限在**兑换时**也要复查。
       * 只在发码时校验的话，「生成 6 张码 → 依次兑换」就能突破 5 人上限：
       * 发码那一刻每张码看到的都是「还没满」。
       */
      if (activeMembersOfShop(ctx.d, invite.shopId).length >= MAX_MEMBERS) {
        throw bizError(40094, '代管人数已达上限（' + MAX_MEMBERS + ' 人），请让店主先移除不需要的代管人');
      }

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

      /*
       * P2-7（2026-11-25）：兑换必须是 CAS，不能是「读快照 → 判 usedAt → 写 usedAt」。
       *
       * 快照是在请求开始时读的，两个并发兑换各自看到 usedAt=0，最后都会成功 ——
       * 同一个码被两个人兑走，等于把整店操作权复制了一份。
       * （MySQL 下 acquireRequestLock 是空实现，靠请求锁串行是行不通的。）
       *
       * 条件更新 `AND used_at = 0` 在事务内执行：第二个请求会阻塞到第一个提交，
       * 然后 affectedRows=0 → 抛 40090 → 整事务回滚（代管关系一并撤销）。
       * 顺带在同一事务里做三件事：库内人数复查、member_id 原子分配、邀请码幂等核对。
       */
      const logRow = adminRules.writeOperationLog(ctx.d, mpActor(uid), '商家管理', '兑换代管邀请',
        'member:' + member.memberId, '用户 ' + uid + ' 成为店铺 ' + member.shopId + ' 的代管人',
        {}, { shopId: member.shopId, role: member.role });

      inTx(ctx, async function (tx) {
        const [cas] = await tx.conn.query(
          'UPDATE `merchant_invites` SET `used_at` = ?, `used_by` = ? ' +
            'WHERE `code` = ? AND `used_at` = 0',
          [now, uid, String(invite.code)]
        );
        if (!cas || cas.affectedRows !== 1) {
          throw bizError(40090, '邀请码无效或已被使用');
        }
        // 库内实况复查人数上限（快照看不到别的请求刚提交的代管关系）
        const [cntRows] = await tx.conn.query(
          'SELECT COUNT(*) AS `c` FROM `merchant_members` WHERE `shop_id` = ? AND `status` = 1',
          [Number(member.shopId)]
        );
        const liveCount = Number(cntRows && cntRows[0] && cntRows[0].c) || 0;
        if (liveCount >= MAX_MEMBERS) {
          throw bizError(40094, '代管人数已达上限（' + MAX_MEMBERS + ' 人），请让店主先移除不需要的代管人');
        }
        member.memberId = await nextIdInTx(tx, ctx.d, 'merchantMember', 'merchant_members', 'member_id');
        remarkInserted(ctx, 'merchantMembers', 'memberId', member);
        if (logRow) logRow.targetId = 'member:' + member.memberId;
      });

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

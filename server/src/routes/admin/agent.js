/**
 * v0.4 D5/D7 · 运营端代理管理（区域代理人）
 *
 * 接口清单（与 docx/修改设计文档.md §8.3 一一对应）：
 *   GET  /api/admin/agent/list     代理列表（status / region / keyword 筛选）
 *   GET  /api/admin/agent/detail   代理详情（含名下商家、返点汇总）
 *   POST /api/admin/agent/save     新建 / 编辑（准入配置、区域、费率）
 *   POST /api/admin/agent/audit    准入审核（通过 0→1 / 驳回 0→2，驳回必填原因）
 *   POST /api/admin/agent/status   停用 / 恢复 / 解约（1↔2 停用恢复；1/2→3 解约终态）
 *
 * 设计原则：
 *   1. 代理返点率 ≤ 5%（500bp），合计费率（平台 + 分销 + 代理）封顶 10%（与门店同口径）
 *   2. 解约（status=3）是终态：不可恢复，名下商家归属由运营端处理
 *   3. 停用（status=2）：停止新增归属，已计提返点保留
 *   4. referralCode 全局唯一，新建时自动生成（AGENT + 2 位序号）
 */

const adminRules = require('../../adminRules');
const rules = require('../../rules');
const util = require('../../util');
const config = require('../../config');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

const BIZ = config.BIZ;
const E = BIZ.enums;

/** 代理状态文案（与 admin/src/config/constants.ts AGENT_STATUS 同源） */
const AGENT_STATUS_TEXT = {
  0: '待审核',
  1: '正常',
  2: '停用',
  3: '已解约',
};

/** 区域粒度文案（agentLevel 非代理层级，仅区域粒度） */
const AGENT_LEVEL_TEXT = {
  1: '城市',
  2: '区县',
  3: '街道',
};

/** 代理返点率上限：5%（500bp），单独立项校验 */
const MAX_AGENT_RATE_BP = 500;

/** 费率合计封顶：平台费 + 分销佣金 + 代理返点 ≤ 10%（design §8.3） */
const MAX_TOTAL_RATE_BP = 1000;

/** 代理列表行（运营视角） */
function agentListRow(d, a) {
  const shops = (d.shops || []).filter(function (s) {
    return Number(s.agentId) === Number(a.agentId);
  });
  const commissionRecords = (d.commissionRecords || []).filter(function (c) {
    // 代理返点：commissionType=2(AGENT)，按 agentId 归属（与 platform_ledger 口径一致）
    return Number(c.commissionType) === E.commissionType.AGENT && Number(c.agentId) === Number(a.agentId);
  });
  const commissionTotalFen = commissionRecords.reduce(function (s, c) {
    return s + Number(c.amountFen || 0);
  }, 0);
  return {
    agentId: Number(a.agentId),
    name: a.name || '',
    contact: a.contact || '',
    phone: a.phone || '',
    agentLevel: Number(a.agentLevel || 2),
    agentLevelText: AGENT_LEVEL_TEXT[Number(a.agentLevel)] || '区县',
    regionCode: a.regionCode || '',
    regionName: a.regionName || '',
    commissionRate: Number(a.commissionRate || 0),
    entryBonusFen: Number(a.entryBonusFen || 0),
    fulfillBonusFen: Number(a.fulfillBonusFen || 0),
    depositFen: Number(a.depositFen || 0),
    referralCode: a.referralCode || '',
    settleCycle: a.settleCycle || 'T+1',
    status: Number(a.status),
    statusText: AGENT_STATUS_TEXT[Number(a.status)] || '未知',
    createTime: a.createTime || '',
    shopCount: shops.length,
    commissionTotalFen: commissionTotalFen,
  };
}

/** 生成代理专属拓展码（AGENT + 2 位序号，全局唯一） */
function genReferralCode(d) {
  const existing = new Set((d.agents || []).map(function (a) { return a.referralCode; }));
  let seq = (d.agents || []).length + 1;
  let code = 'AGENT' + String(seq).padStart(2, '0');
  while (existing.has(code)) {
    seq += 1;
    code = 'AGENT' + String(seq).padStart(2, '0');
  }
  return code;
}

/** 校验保存字段，返回清洗后的 agent 对象（不写库） */
function sanitizeSave(ctx) {
  const q = ctx.q;
  const agentId = num(q.agentId);
  const name = str(q.name).trim();
  if (!name) throw bizError(40002, '代理名称必填');
  if (name.length > 128) throw bizError(40002, '代理名称过长（≤128 字）');

  const phone = str(q.phone).slice(0, 20);
  const contact = str(q.contact).slice(0, 64).trim() || name;

  const agentLevel = num(q.agentLevel, 2);
  if (!AGENT_LEVEL_TEXT[agentLevel]) throw bizError(40002, '区域粒度无效（1 城市/2 区县/3 街道）');

  const regionCode = str(q.regionCode).slice(0, 32);
  const regionName = str(q.regionName).slice(0, 128).trim();
  if (!regionName) throw bizError(40002, '区域名称必填');

  const commissionRate = Number(q.commissionRate);
  if (!isFinite(commissionRate) || commissionRate < 0 || commissionRate > 0.05) {
    throw bizError(40002, '代理返点率范围 0 ~ 5%');
  }

  const entryBonusFen = Math.max(0, num(q.entryBonusFen, 0));
  const fulfillBonusFen = Math.max(0, num(q.fulfillBonusFen, 0));
  const depositFen = Math.max(0, num(q.depositFen, 0));

  return {
    agentId: agentId,
    name: name,
    contact: contact,
    phone: phone,
    agentLevel: agentLevel,
    regionCode: regionCode,
    regionName: regionName,
    commissionRate: commissionRate,
    entryBonusFen: entryBonusFen,
    fulfillBonusFen: fulfillBonusFen,
    depositFen: depositFen,
    userId: num(q.userId, 0),
    parentAgentId: num(q.parentAgentId, 0),
    settleCycle: str(q.settleCycle).slice(0, 16) || 'T+1',
  };
}

module.exports = {
  /**
   * 代理列表
   * 筛选：status / region（城市或区县名）/ keyword（代理名/联系人/手机号）
   */
  'GET /api/admin/agent/list': {
    auth: 'admin',
    perm: 'agent:agent:view',
    handle: function (ctx) {
      const q = ctx.q;
      let list = (ctx.d.agents || []).slice();

      const status = q.status;
      if (status !== undefined && status !== '' && status !== 'all') {
        list = list.filter(function (a) { return Number(a.status) === num(status); });
      }
      const region = str(q.region).trim();
      if (region) {
        const lr = region.toLowerCase();
        list = list.filter(function (a) {
          return (a.regionName || '').toLowerCase().indexOf(lr) > -1 ||
                 (a.regionCode || '').toLowerCase().indexOf(lr) > -1;
        });
      }
      const keyword = str(q.keyword).trim();
      if (keyword) {
        list = list.filter(function (a) {
          return (a.name || '').indexOf(keyword) > -1 ||
                 (a.contact || '').indexOf(keyword) > -1 ||
                 (a.phone || '').indexOf(keyword) > -1;
        });
      }

      list.sort(function (a, b) { return Number(b.agentId) - Number(a.agentId); });
      const page = rules.paginate(list, q.pageNum, num(q.pageSize, adminRules.BIZ.PAGE_SIZE));
      page.list = page.list.map(function (a) { return agentListRow(ctx.d, a); });

      // 顶部 KPI
      const all = ctx.d.agents || [];
      page.summary = {
        total: all.length,
        normal: all.filter(function (a) { return Number(a.status) === E.agentStatus.NORMAL; }).length,
        pending: all.filter(function (a) { return Number(a.status) === E.agentStatus.PENDING; }).length,
        disabled: all.filter(function (a) { return Number(a.status) === E.agentStatus.DISABLED; }).length,
        terminated: all.filter(function (a) { return Number(a.status) === E.agentStatus.TERMINATED; }).length,
      };
      return page;
    },
  },

  /**
   * 代理详情
   * 含名下商家列表 + 返点汇总（已计提 / 待结算 / 总额）
   */
  'GET /api/admin/agent/detail': {
    auth: 'admin',
    perm: 'agent:agent:view',
    handle: function (ctx) {
      const agentId = num(ctx.q.agentId);
      if (!agentId) throw bizError(40002, 'agentId 必填');
      const a = (ctx.d.agents || []).filter(function (x) {
        return Number(x.agentId) === agentId;
      })[0];
      if (!a) throw bizError(40020, '代理不存在');

      const base = agentListRow(ctx.d, a);

      // 名下商家
      const shops = (ctx.d.shops || []).filter(function (s) {
        return Number(s.agentId) === agentId;
      }).map(function (s) {
        return {
          shopId: Number(s.shopId),
          name: s.name || '',
          city: s.city || '',
          district: s.district || '',
          status: Number(s.status),
          platformRate: Number(s.platformRate || 0),
        };
      });

      // 返点汇总
      const commissionRecords = (ctx.d.commissionRecords || []).filter(function (c) {
        return Number(c.type) === E.commissionType.AGENT && Number(c.toUserId) === Number(a.userId);
      });
      const commissionSummary = {
        totalFen: commissionRecords.reduce(function (s, c) { return s + Number(c.amountFen || 0); }, 0),
        settledFen: commissionRecords.filter(function (c) { return Number(c.status) === E.commissionStatus.SETTLED; })
          .reduce(function (s, c) { return s + Number(c.amountFen || 0); }, 0),
        pendingFen: commissionRecords.filter(function (c) { return Number(c.status) !== E.commissionStatus.SETTLED && Number(c.status) !== E.commissionStatus.INVALID; })
          .reduce(function (s, c) { return s + Number(c.amountFen || 0); }, 0),
        count: commissionRecords.length,
      };

      return Object.assign(base, {
        userId: Number(a.userId || 0),
        parentAgentId: Number(a.parentAgentId || 0),
        boundary: a.boundary || '',
        referralBonusFen: Number(a.referralBonusFen || 0),
        auditTime: a.auditTime || '',
        auditReason: a.auditReason || '',
        shops: shops,
        commissionSummary: commissionSummary,
      });
    },
  },

  /**
   * 新建 / 编辑代理
   * 新建时 status 起始 = 0（待审核），需审核后才能正常运营
   */
  'POST /api/admin/agent/save': {
    auth: 'admin',
    perm: 'agent:agent:save',
    handle: function (ctx) {
      const data = sanitizeSave(ctx);

      // 代理返点率独立校验（≤ 5%）
      const agentRateBp = Math.round(data.commissionRate * 10000);
      if (agentRateBp > MAX_AGENT_RATE_BP) {
        throw bizError(42301, '代理返点率超过封顶 5%（当前 ' + (agentRateBp / 100).toFixed(2) + '%）');
      }

      const now = Date.now();
      const timeText = util.formatTime(now, 'YYYY-MM-DD HH:mm:ss');
      let target;

      if (data.agentId) {
        target = (ctx.d.agents || []).filter(function (a) {
          return Number(a.agentId) === data.agentId;
        })[0];
        if (!target) throw bizError(40020, '代理不存在');

        const before = {
          name: target.name, commissionRate: target.commissionRate, status: target.status,
          regionName: target.regionName, entryBonusFen: target.entryBonusFen,
        };
        Object.assign(target, {
          name: data.name,
          contact: data.contact,
          phone: data.phone,
          agentLevel: data.agentLevel,
          regionCode: data.regionCode,
          regionName: data.regionName,
          commissionRate: data.commissionRate,
          entryBonusFen: data.entryBonusFen,
          fulfillBonusFen: data.fulfillBonusFen,
          depositFen: data.depositFen,
          userId: data.userId,
          parentAgentId: data.parentAgentId,
          settleCycle: data.settleCycle,
        });
        adminRules.writeOperationLog(ctx.d, ctx.admin, '代理管理', '编辑代理',
          String(target.agentId), target.name, before, {
            name: target.name, commissionRate: target.commissionRate,
            regionName: target.regionName,
          });
        ctx.save();
        return agentListRow(ctx.d, target);
      }

      // 新建
      if (!ctx.d.seq) ctx.d.seq = {};
      const newId = (ctx.d.seq.agent || 100) + 1;
      ctx.d.seq.agent = newId;
      target = Object.assign({}, data, {
        agentId: newId,
        referralCode: genReferralCode(ctx.d),
        boundary: '',
        referralBonusFen: 0,
        status: E.agentStatus.PENDING,
        auditTime: '',
        auditReason: '',
        createTime: timeText,
      });
      if (!ctx.d.agents) ctx.d.agents = [];
      ctx.d.agents.push(target);

      adminRules.writeOperationLog(ctx.d, ctx.admin, '代理管理', '新建代理',
        String(newId), target.name, {}, {
          name: target.name, regionName: target.regionName,
          commissionRate: target.commissionRate,
        });
      adminRules.pushAdminMessage(ctx.d, 'order', '新代理待审核',
        '代理「' + target.name + '」已提交，待审核后正常运营', '/agent?status=0');
      ctx.save();
      return agentListRow(ctx.d, target);
    },
  },

  /**
   * 准入审核
   * result=1 通过（status 0 → 1）；result=2 驳回（status 0 → 2，必填原因）
   * 驳回后代理处于「停用」状态，可修改后重新提交
   */
  'POST /api/admin/agent/audit': {
    auth: 'admin',
    perm: 'agent:agent:audit',
    handle: function (ctx) {
      const agentId = num(ctx.q.agentId);
      if (!agentId) throw bizError(40002, 'agentId 必填');
      const result = num(ctx.q.result);
      if (result !== 1 && result !== 2) throw bizError(40002, '审核结果无效（1 通过 / 2 驳回）');
      const reason = str(ctx.q.reason).trim();
      if (result === 2 && !reason) throw bizError(40008, '驳回原因必填');

      const a = (ctx.d.agents || []).filter(function (x) {
        return Number(x.agentId) === agentId;
      })[0];
      if (!a) throw bizError(40020, '代理不存在');
      if (Number(a.status) !== E.agentStatus.PENDING) {
        throw bizError(40920, '该代理已审核，请刷新后重试');
      }

      const before = { status: a.status };
      a.status = result === 1 ? E.agentStatus.NORMAL : E.agentStatus.DISABLED;
      a.auditTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      a.auditReason = result === 2 ? reason : '';

      adminRules.writeOperationLog(ctx.d, ctx.admin, '代理管理',
        result === 1 ? '代理审核通过' : '代理审核驳回',
        String(a.agentId), a.name, before, { status: a.status, reason: reason });
      require('../../sweep').pushMessage(ctx.d, 'order',
        result === 1 ? '代理已审核通过' : '代理审核未通过',
        '代理「' + a.name + '」' + (result === 1 ? '已通过审核，可以正常运营' : '未通过审核：' + reason),
        '/agent');
      ctx.save();
      return agentListRow(ctx.d, a);
    },
  },

  /**
   * 停用 / 恢复 / 解约
   * 1 正常 → 2 停用（停用）；2 停用 → 1 正常（恢复）；1/2 → 3 已解约（终态）
   * status=0（待审核）不在此接口处理（走 audit）
   */
  'POST /api/admin/agent/status': {
    auth: 'admin',
    perm: 'agent:agent:audit',
    handle: function (ctx) {
      const agentId = num(ctx.q.agentId);
      if (!agentId) throw bizError(40002, 'agentId 必填');
      const target = num(ctx.q.status);
      if (target !== E.agentStatus.NORMAL && target !== E.agentStatus.DISABLED && target !== E.agentStatus.TERMINATED) {
        throw bizError(40002, '目标状态无效（1 正常 / 2 停用 / 3 解约）');
      }
      const a = (ctx.d.agents || []).filter(function (x) {
        return Number(x.agentId) === agentId;
      })[0];
      if (!a) throw bizError(40020, '代理不存在');
      if (Number(a.status) === E.agentStatus.PENDING) {
        throw bizError(40921, '待审核代理不能直接启停，请先走审核流程');
      }
      if (Number(a.status) === E.agentStatus.TERMINATED) {
        throw bizError(40922, '已解约代理不可恢复，请新建代理');
      }
      if (Number(a.status) === target) {
        throw bizError(40923, '代理当前已是该状态');
      }
      // 解约是终态，需要确认
      if (target === E.agentStatus.TERMINATED) {
        const reason = str(ctx.q.reason).trim();
        if (!reason) throw bizError(40008, '解约原因必填');
        a.auditReason = reason;
      }

      const before = { status: a.status };
      a.status = target;
      const actionText = target === E.agentStatus.NORMAL ? '代理恢复'
        : target === E.agentStatus.DISABLED ? '代理停用' : '代理解约';
      adminRules.writeOperationLog(ctx.d, ctx.admin, '代理管理', actionText,
        String(a.agentId), a.name, before, { status: a.status });
      if (target === E.agentStatus.DISABLED || target === E.agentStatus.TERMINATED) {
        require('../../sweep').pushMessage(ctx.d, 'order', actionText,
          '代理「' + a.name + '」已' + (target === E.agentStatus.DISABLED ? '停用，停止新增归属' : '解约，名下商家归属由运营端处理'),
          '/agent');
      }
      ctx.save();
      return agentListRow(ctx.d, a);
    },
  },
};

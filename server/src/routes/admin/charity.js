/** 助残专区：Banner 与内容管理（/admin/charity/*） */

const adminRules = require('../../adminRules');
const rules = require('../../rules');
const util = require('../../util');
const charityProject = require('../../charityProject');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

function projectInput(p, existingId) {
  const title = str(p.title).trim();
  if (!title) throw bizError(40011, '项目标题必填');
  const goalFen = num(p.goalFen, 0);
  if (!(goalFen >= 0)) throw bizError(40011, '目标金额不能小于 0');
  return {
    projectId: Number(existingId || p.projectId || p.id || 0),
    title: title.slice(0, 128),
    subTitle: str(p.subTitle).slice(0, 255),
    cover: str(p.cover),
    intro: str(p.intro).slice(0, 2000),
    goalFen: goalFen,
    outcomes: (Array.isArray(p.outcomes) ? p.outcomes : []).map(function (x, i) {
      return {
        id: num(x.id, i + 1),
        text: str(x.text).trim(),
        costFen: Math.max(0, num(x.costFen, 0)),
        time: str(x.time).slice(0, 10),
      };
    }).filter(function (x) { return !!x.text; }),
    updates: (Array.isArray(p.updates) ? p.updates : []).map(function (x) {
      return {
        date: str(x.date).slice(0, 10),
        title: str(x.title).trim(),
        text: str(x.text).trim(),
      };
    }).filter(function (x) { return !!(x.title || x.text); }),
    status: p.status === undefined ? 1 : (num(p.status) === 0 ? 0 : (num(p.status) === 2 ? 2 : 1)),
    recommended: !!p.recommended,
    sort: num(p.sort, 0),
    startTime: str(p.startTime).slice(0, 32),
    endTime: str(p.endTime).slice(0, 32),
    /*
     * L4 受益农户（2026-12-15）：接受数组或逗号串，统一归一成逗号串落库。
     * 这里只校验「是不是正整数 id」，不校验农户是否存在 ——
     * 农户被删/停用是运营侧维护问题，不该让项目保存失败（保存失败=项目从 C 端消失）；
     * 展示时取不到名字会退回「农户 12」，比静默丢掉这条更诚实。
     */
    beneficiaryFarmerIds: charityProject.beneficiaryIdsOf(
      Array.isArray(p.beneficiaryFarmerIds)
        ? p.beneficiaryFarmerIds
        : String(p.beneficiaryFarmerIds || '').split(',')
    ).join(','),
    updateTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
  };
}

/**
 * 审核语义（P1 T3.4）：新建或改动关键内容字段（title/cover/goalFen/startTime/endTime）
 * 后项目必须重新过审（auditStatus=0 待审、清空旧审核意见），C 端在过审前不可见。
 *
 * 为什么只盯这五个字段：计划 T3.4 点名的「关键内容」就是它们（标题/封面/目标金额/
 * 起止期直接改变用户看到并决定捐赠的东西）。sort/status/recommended、帮扶成果与项目
 * 动态这类纯运营运营位字段改动不触发重审，避免运营每次微调排序都把项目从 C 端
 * 摘下来（摘下来 = 捐赠入口消失）。
 */
const AUDIT_KEY_FIELDS = ['title', 'cover', 'goalFen', 'startTime', 'endTime', 'beneficiaryFarmerIds'];

function auditTouched(existing, next) {
  if (!existing) return true; // 新建一律进待审（新建行必须显式 0，不吃 viewOf 的 undefined 兜底）
  return AUDIT_KEY_FIELDS.some(function (k) {
    return String(existing[k] === undefined || existing[k] === null ? '' : existing[k]) !==
      String(next[k] === undefined || next[k] === null ? '' : next[k]);
  });
}

function saveProject(d, admin, p) {
  // 先把默认项目实体化：否则第一个新建项目会拿到 projectId=1，和虚拟默认项目撞号
  const projects = charityProject.ensureProjects(d);
  const requested = num(p.projectId || p.id, 0);
  let row = requested
    ? projects.filter(function (x) { return Number(x.projectId) === requested; })[0]
    : null;
  const before = row ? Object.assign({}, row) : null;
  const next = projectInput(p, row && row.projectId);
  if (!row) {
    const max = projects.reduce(function (m, x) {
      return Math.max(m, Number(x.projectId) || 0);
    }, 0);
    next.projectId = max + 1;
    row = next;
    projects.push(row);
  } else {
    Object.assign(row, next);
  }
  if (row.recommended) {
    projects.forEach(function (x) {
      if (Number(x.projectId) !== Number(row.projectId)) x.recommended = false;
    });
  }
  /*
   * 保存人持 charity:project:audit 时保存即通过：运营专员这个角色本身就持有审核权
   * （授权表见 adminRules/seed），再让他「保存→等审→再点通过」只是多一次无效点击；
   * 超管随时可在审核列改判。无 audit 权的保存人只能得到待审项目。
   */
  if (auditTouched(before, next)) {
    const canAudit = adminRules.hasPermission(d, admin, 'charity:project:audit');
    row.auditStatus = canAudit ? 1 : 0;
    row.auditNote = ''; // 清空旧审核意见：上一轮的驳回原因对这一轮内容已失效
    row.auditTime = canAudit ? util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss') : '';
    row.auditAdminName = canAudit ? (admin ? admin.name : '') : '';
  }
  adminRules.writeOperationLog(d, admin, '助残专区', requested ? '编辑公益项目' : '新增公益项目',
    String(row.projectId), row.title, {
      title: before ? before.title : '',
      auditStatus: before ? before.auditStatus : undefined,
    }, {
      title: row.title, goalFen: row.goalFen, status: row.status, recommended: row.recommended,
      auditStatus: row.auditStatus,
    });
  return row;
}

module.exports = {
  'GET /api/admin/charity/summary': {
    auth: 'admin',
    perm: 'charity:banner:view',
    handle: function (ctx) {
      const d = ctx.d;
      const bannerImpressions = d.banners.reduce(function (s, b) { return s + (b.impressions || 0); }, 0);
      const charityGoods = d.goods.filter(function (g) { return g.isCharity || g.isHandmade; });
      return {
        visitTotal: bannerImpressions,
        visitDelta: 23,
        orderCount: d.orders.length,
        avgAmountFen: d.orders.length
          ? Math.round(d.orders.reduce(function (s, o) { return s + o.payAmount; }, 0) / d.orders.length)
          : 0,
        goodsCount: charityGoods.length,
        handmadeCount: d.goods.filter(function (g) { return g.isHandmade; }).length,
      };
    },
  },

  'GET /api/admin/charity/project': {
    auth: 'admin',
    perm: 'charity:content:view',
    handle: function (ctx) {
      return charityProject.recommendedOf(ctx.d) || charityProject.viewOf(ctx.d, charityProject.DEFAULT_PROJECT);
    },
  },

  'GET /api/admin/charity/projects': {
    auth: 'admin',
    perm: 'charity:content:view',
    handle: function (ctx) {
      /*
       * 运营端全量视图（P1 T3.4）：includeUnaudited 让待审/驳回行也出现在列表里，
       * 否则审核列与审核操作无从谈起。C 端 listOf 默认过滤 auditStatus===1，不受影响。
       */
      const page = charityProject.listOf(ctx.d, {
        activeOnly: false,
        includeUnaudited: true,
        pageNum: ctx.q.pageNum,
        pageSize: ctx.q.pageSize,
      });
      return page;
    },
  },

  'GET /api/admin/charity/projects/summary': {
    auth: 'admin',
    perm: 'charity:content:view',
    handle: function (ctx) {
      return charityProject.summaryOf(ctx.d);
    },
  },

  'POST /api/admin/charity/project/save': {
    auth: 'admin',
    perm: 'charity:content:save',
    handle: function (ctx) {
      const row = saveProject(ctx.d, ctx.admin, ctx.q);
      ctx.save();
      return charityProject.viewOf(ctx.d, row);
    },
  },

  'POST /api/admin/charity/project/status': {
    auth: 'admin',
    perm: 'charity:content:save',
    handle: function (ctx) {
      // 默认项目可能只是虚拟行：先实体化，否则按 id 永远查不到（客户反馈 404「不存在」）
      const row = charityProject.ensureProjects(ctx.d).filter(function (p) {
        return Number(p.projectId) === num(ctx.q.projectId);
      })[0];
      if (!row) throw bizError(40407, '公益项目不存在');
      const status = num(ctx.q.status);
      if ([0, 1, 2].indexOf(status) === -1) throw bizError(40011, '项目状态只能是启用、停用或已完成');
      const before = { status: row.status };
      row.status = status;
      row.updateTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      adminRules.writeOperationLog(ctx.d, ctx.admin, '助残专区', '修改公益项目状态',
        String(row.projectId), row.title, before, { status: row.status });
      ctx.save();
      return charityProject.viewOf(ctx.d, row);
    },
  },

  'POST /api/admin/charity/project/recommend': {
    auth: 'admin',
    perm: 'charity:content:save',
    handle: function (ctx) {
      const projects = charityProject.ensureProjects(ctx.d);
      const row = projects.filter(function (p) {
        return Number(p.projectId) === num(ctx.q.projectId);
      })[0];
      if (!row) throw bizError(40407, '公益项目不存在');
      if (Number(row.status) !== 1) throw bizError(40011, '只有启用中的项目可设为推荐');
      projects.forEach(function (p) { p.recommended = Number(p.projectId) === Number(row.projectId); });
      row.updateTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      adminRules.writeOperationLog(ctx.d, ctx.admin, '助残专区', '设置推荐公益项目',
        String(row.projectId), row.title, {}, { recommended: true });
      ctx.save();
      return charityProject.viewOf(ctx.d, row);
    },
  },

  'POST /api/admin/charity/project': {
    auth: 'admin',
    perm: 'charity:content:save',
    handle: function (ctx) {
      const existing = charityProject.ensureProjects(ctx.d)[0];
      const row = saveProject(ctx.d, ctx.admin, Object.assign({}, ctx.q, {
        projectId: existing ? existing.projectId : 1,
      }));
      ctx.save();
      return charityProject.viewOf(ctx.d, row);
    },
  },

  /**
   * 公益项目审核（P1 T3.4）：approve=通过（C 端可见）/ reject=驳回（C 端不可见）。
   *
   * 与内容审核（charity/content/audit）的差异：那里提交人不得自审（Q9），这里允许
   * 再审/改判 —— 项目审核是资金出口的看门人，纠错改判（驳回→通过、通过→驳回）比
   * 「锁死结论」更重要，且每次审核都会覆盖审核人/时间/意见留下完整轨迹。
   */
  'POST /api/admin/charity/project/audit': {
    auth: 'admin',
    perm: 'charity:project:audit',
    handle: function (ctx) {
      const row = charityProject.ensureProjects(ctx.d).filter(function (p) {
        return Number(p.projectId) === num(ctx.q.projectId);
      })[0];
      if (!row) throw bizError(40407, '公益项目不存在');
      const action = str(ctx.q.action).trim();
      if (action !== 'approve' && action !== 'reject') {
        throw bizError(40011, '审核动作只能是 approve（通过）/ reject（驳回）');
      }
      const note = str(ctx.q.note).trim().slice(0, 200);
      if (action === 'reject' && !note) throw bizError(40011, '驳回必须填写原因');
      const before = { auditStatus: row.auditStatus };
      row.auditStatus = action === 'approve' ? 1 : 2;
      row.auditNote = note;
      row.auditTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      row.auditAdminName = ctx.admin ? ctx.admin.name : '';
      adminRules.writeOperationLog(ctx.d, ctx.admin, '助残专区',
        action === 'approve' ? '公益项目审核通过' : '公益项目审核驳回',
        String(row.projectId), row.title, before,
        { auditStatus: row.auditStatus, note: note });
      ctx.save();
      return charityProject.viewOf(ctx.d, row);
    },
  },

  /**
   * 额度三方勾稽（P1 T3.3）：捐赠台账 ↔ 拆分恒等式 ↔ 公益池资金台账。
   *
   * 三本账各管一段：
   *   ① donations 每行自带 amountFen = platformFen + merchantFen 恒等式（R3 拆分矩阵）；
   *   ② welfare/gift/cash 三个爱心值分项合计应等于折算总金额对应的爱心值个数；
   *   ③ platform_ledger 的 charity_pool 分录是「无推广员时佣金池归公益池」的资金流水，
   *      与捐赠台账是两本账，这里只做并列对照（同一页看到两个口径），不强行轧平。
   */
  'GET /api/admin/charity/projects/reconciliation': {
    auth: 'admin',
    perm: 'charity:content:view',
    handle: function (ctx) {
      const d = ctx.d;
      const zero = function () {
        return { count: 0, amountFen: 0, platformFen: 0, merchantFen: 0, welfareLove: 0, giftLove: 0, cashLove: 0 };
      };
      const sums = {};
      (d.donations || []).forEach(function (x) {
        const pid = Number(x.targetProjectId || 0);
        // 与 charityProject.donationBelongsTo 同一归属口径：无项目且无农户 = 公共池捐赠归项目 1
        const belongs = pid
          ? pid
          : (Number(x.targetFarmerId || 0) ? 0 : 1);
        if (!belongs) return; // 定向农户捐赠不进项目勾稽（它没有项目拆分科目）
        const s = sums[belongs] || (sums[belongs] = zero());
        s.count += 1;
        s.amountFen += Number(x.amountFen) || 0;
        s.platformFen += Number(x.platformFen) || 0;
        s.merchantFen += Number(x.merchantFen) || 0;
        // welfareLove 是 P1 新列（C1 落库），存量行/未合入的驱动下 undefined → 按 0 计
        s.welfareLove += Number(x.welfareLove || 0);
        s.giftLove += Number(x.giftLove || 0);
        s.cashLove += Number(x.cashLove || 0);
      });

      const rows = charityProject.allOf(d).map(function (p) {
        const view = charityProject.viewOf(d, p);
        const s = sums[Number(view.projectId)] || zero();
        const diffFen = s.amountFen - s.platformFen - s.merchantFen;
        return {
          projectId: view.projectId,
          title: view.title,
          auditStatus: view.auditStatus,
          status: view.status,
          donationCount: s.count,
          amountFen: s.amountFen,
          platformFen: s.platformFen,
          merchantFen: s.merchantFen,
          welfareLove: s.welfareLove,
          giftLove: s.giftLove,
          cashLove: s.cashLove,
          loveTotal: s.welfareLove + s.giftLove + s.cashLove,
          diffFen: diffFen,
          balanced: diffFen === 0,
        };
      });

      const total = Object.keys(sums).reduce(function (acc, k) {
        const s = sums[k];
        acc.count += s.count;
        acc.amountFen += s.amountFen;
        acc.platformFen += s.platformFen;
        acc.merchantFen += s.merchantFen;
        acc.welfareLove += s.welfareLove;
        acc.giftLove += s.giftLove;
        acc.cashLove += s.cashLove;
        return acc;
      }, zero());
      const totalDiffFen = total.amountFen - total.platformFen - total.merchantFen;

      /*
       * 公益池资金台账对照（只读）：聚合方式与 routes/admin/finance.js 的台账汇总同款
       * —— 不依赖数组物理顺序，direction=1 的 charity_pool 分录才是「钱进公益池」。
       */
      const pool = (d.platformLedger || []).filter(function (r) {
        return String(r.bizType || '') === 'charity_pool';
      });
      let lastTime = '';
      pool.forEach(function (r) {
        if (String(r.createTime || '') > lastTime) lastTime = String(r.createTime || '');
      });
      const poolLedger = {
        count: pool.length,
        inFen: pool.filter(function (r) { return Number(r.direction) === 1; })
          .reduce(function (s, r) { return s + Number(r.amountFen || 0); }, 0),
        outFen: pool.filter(function (r) { return Number(r.direction) === -1; })
          .reduce(function (s, r) { return s + Number(r.amountFen || 0); }, 0),
        lastTime: lastTime,
      };

      return {
        list: rows,
        total: rows.length,
        summary: {
          donationCount: total.count,
          amountFen: total.amountFen,
          platformFen: total.platformFen,
          merchantFen: total.merchantFen,
          loveTotal: total.welfareLove + total.giftLove + total.cashLove,
          diffFen: totalDiffFen,
          balanced: totalDiffFen === 0,
        },
        poolLedger: poolLedger,
      };
    },
  },

  'GET /api/admin/charity/banner/list': {
    auth: 'admin',
    perm: 'charity:banner:view',
    handle: function (ctx) {
      const list = ctx.d.banners.slice().sort(function (a, b) { return a.sort - b.sort; }).map(function (b) {
        return Object.assign({}, b, {
          ctr: b.impressions ? adminRules.round2((b.clickCount / b.impressions) * 100) : 0,
        });
      });
      return { list: list, total: list.length, pageNum: 1, pageSize: list.length };
    },
  },

  'POST /api/admin/charity/banner/save': {
    auth: 'admin',
    perm: 'charity:banner:save',
    handle: function (ctx) {
      const p = ctx.q;
      const id = num(p.id, 0);
      if (id) {
        const b = ctx.d.banners.filter(function (x) { return x.id === id; })[0];
        if (!b) throw bizError(40009, 'Banner 不存在');
        const before = { title: b.title, image: b.image, linkType: b.linkType, linkValue: b.linkValue };
        b.title = str(p.title, b.title);
        b.image = str(p.image, b.image);
        b.position = str(p.position, b.position);
        b.linkType = str(p.linkType, b.linkType);
        b.linkValue = String(p.linkValue === undefined ? b.linkValue : p.linkValue);
        b.sort = num(p.sort, b.sort);
        b.startTime = str(p.startTime, b.startTime);
        b.endTime = str(p.endTime, b.endTime);
        adminRules.writeOperationLog(ctx.d, ctx.admin, '助残专区', '编辑 Banner', String(id), b.title, before,
          { title: b.title, linkType: b.linkType, linkValue: b.linkValue });
        ctx.save();
        return b;
      }
      ctx.d.seq.banner += 1;
      const row = {
        id: ctx.d.seq.banner,
        title: str(p.title, '未命名 Banner'),
        image: str(p.image) || adminRules.placeholder('Banner', '#2E6B4A', 750, 300),
        position: str(p.position, 'home_main'),
        linkType: str(p.linkType, 'category'),
        linkValue: str(p.linkValue),
        status: 1,
        impressions: 0,
        clickCount: 0,
        sort: num(p.sort, 99),
        startTime: str(p.startTime),
        endTime: str(p.endTime),
        createTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
      };
      ctx.d.banners.push(row);
      adminRules.writeOperationLog(ctx.d, ctx.admin, '助残专区', '新增 Banner', String(row.id), row.title, {}, { title: row.title });
      ctx.save();
      return row;
    },
  },

  'POST /api/admin/charity/banner/status': {
    auth: 'admin',
    perm: 'charity:banner:status',
    handle: function (ctx) {
      const b = ctx.d.banners.filter(function (x) { return x.id === num(ctx.q.bannerId); })[0];
      if (!b) throw bizError(40009, 'Banner 不存在');
      const before = { status: b.status };
      b.status = num(ctx.q.status) === 1 ? 1 : 0;
      adminRules.writeOperationLog(ctx.d, ctx.admin, '助残专区', b.status === 1 ? '启用 Banner' : '下架 Banner',
        String(b.id), b.title, before, { status: b.status });
      ctx.save();
      return b;
    },
  },

  'GET /api/admin/charity/content/list': {
    auth: 'admin',
    perm: 'charity:content:view',
    handle: function (ctx) {
      let list = ctx.d.contents.slice();
      const status = ctx.q.status;
      if (status !== undefined && status !== '' && status !== null && status !== 'all') {
        list = list.filter(function (c) { return c.status === num(status); });
      }
      list.sort(function (a, b) { return b.id - a.id; });
      return rules.paginate(list, ctx.q.pageNum, num(ctx.q.pageSize, adminRules.BIZ.PAGE_SIZE));
    },
  },

  'POST /api/admin/charity/content/save': {
    auth: 'admin',
    perm: 'charity:content:save',
    handle: function (ctx) {
      const p = ctx.q;
      const id = num(p.id, 0);
      if (id) {
        const c = ctx.d.contents.filter(function (x) { return x.id === id; })[0];
        if (!c) throw bizError(40010, '内容不存在');
        const before = { title: c.title, auditStatus: c.auditStatus };
        c.title = str(p.title, c.title);
        c.contentType = str(p.contentType, c.contentType);
        c.coverImage = str(p.coverImage, c.coverImage);
        c.body = str(p.body, c.body);
        c.farmerId = (p.farmerId === null || p.farmerId === '') ? null : (num(p.farmerId, 0) || null);
        c.auditStatus = 0; // 编辑后重新进入待审核
        // 编辑已发布内容必须先下线，重新审核通过后才能再发布，堵住「先审后发」被编辑绕过
        c.status = 0;
        c.submitBy = ctx.admin.name;
        adminRules.writeOperationLog(ctx.d, ctx.admin, '助残专区', '编辑内容', String(id), c.title, before,
          { title: c.title, auditStatus: c.auditStatus });
        ctx.save();
        return c;
      }
      ctx.d.seq.content += 1;
      const row = {
        id: ctx.d.seq.content,
        title: str(p.title, '未命名内容'),
        contentType: str(p.contentType, '农户故事'),
        coverImage: str(p.coverImage) || adminRules.placeholder('内容封面', '#D97A2E', 400, 240),
        body: str(p.body),
        farmerId: p.farmerId ? num(p.farmerId) : null,
        readCount: 0,
        status: 0,
        auditStatus: 0,
        auditBy: '',
        auditTime: '',
        publishTime: '',
        submitBy: ctx.admin.name,
        createTime: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
      };
      ctx.d.contents.unshift(row);
      adminRules.writeOperationLog(ctx.d, ctx.admin, '助残专区', '新增内容', String(row.id), row.title, {}, { title: row.title });
      ctx.save();
      return row;
    },
  },

  'POST /api/admin/charity/content/audit': {
    auth: 'admin',
    perm: 'charity:content:publish',
    handle: function (ctx) {
      const c = ctx.d.contents.filter(function (x) { return x.id === num(ctx.q.contentId); })[0];
      if (!c) throw bizError(40010, '内容不存在');
      if (Number(c.auditStatus) !== 0) throw bizError(40907, '该内容已审核，请勿重复审核');
      // 一级审核：提交人不得自审（主文档 Q9）
      if (c.submitBy === ctx.admin.name) throw bizError(40906, '提交人不得自审，请由其他审核人处理');
      const result = num(ctx.q.result);
      const reason = str(ctx.q.reason).trim();
      if (result !== 1 && result !== 2) throw bizError(40011, '审核结果只能是 1 通过 / 2 驳回');
      if (result === 2 && !reason) throw bizError(40011, '驳回原因必填');
      const before = { auditStatus: c.auditStatus };
      c.auditStatus = result === 1 ? 1 : 2;
      // 驳回必须同步下线，不能停留在已发布状态
      if (result === 2) c.status = 0;
      c.auditBy = ctx.admin.name;
      c.auditTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      adminRules.writeOperationLog(ctx.d, ctx.admin, '助残专区', result === 1 ? '内容审核通过' : '内容审核驳回',
        String(c.id), c.title, before, { auditStatus: c.auditStatus, reason: reason });
      ctx.save();
      return c;
    },
  },

  'POST /api/admin/charity/content/publish': {
    auth: 'admin',
    perm: 'charity:content:publish',
    handle: function (ctx) {
      const c = ctx.d.contents.filter(function (x) { return x.id === num(ctx.q.contentId); })[0];
      if (!c) throw bizError(40010, '内容不存在');
      const target = num(ctx.q.status);
      if ([0, 1].indexOf(target) === -1) throw bizError(40011, '发布状态只能是 1 发布 / 0 下线');
      if (target === 1 && c.auditStatus !== 1) throw bizError(40907, '内容需先通过一级审核才能发布');
      const before = { status: c.status };
      c.status = target;
      if (target === 1) c.publishTime = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      adminRules.writeOperationLog(ctx.d, ctx.admin, '助残专区', target === 1 ? '发布内容' : '撤回内容',
        String(c.id), c.title, before, { status: c.status });
      ctx.save();
      return c;
    },
  },
};

/**
 * 内容与荣誉：视频加热订单、招商线索、拍摄任务与证书。
 * 图片曝光卡已下线，首页只接受 story_videos 中已发布的真实视频。
 */

const util = require('../../util');
const { bizError } = require('../../http');
const certificate = require('../../certificate');

const LEAD_STATUS = { PENDING: 0, CONTACTED: 1, ADOPTED: 2, INVALID: 3 };

function nowText() {
  return util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm');
}

module.exports = {
  /* ---------------- 图片曝光卡（已下线，保留 404 路由兼容旧前端） ---------------- */

  'GET /api/admin/exposure/list': {
    auth: 'admin',
    perm: 'content:exposure:view',
    handle: function () {
      throw bizError(40400, '运营图片曝光卡已下线');
    },
  },

  'POST /api/admin/exposure/save': {
    auth: 'admin',
    perm: 'content:exposure:edit',
    handle: function () {
      throw bizError(40400, '运营图片曝光卡已下线');
    },
  },

  'POST /api/admin/exposure/toggle': {
    auth: 'admin',
    perm: 'content:exposure:edit',
    handle: function () {
      throw bizError(40400, '运营图片曝光卡已下线');
    },
  },

  'POST /api/admin/exposure/remove': {
    auth: 'admin',
    perm: 'content:exposure:edit',
    handle: function () {
      throw bizError(40400, '运营图片曝光卡已下线');
    },
  },

  /* ---------------- 曝光位订单（农户购买） ---------------- */

  'GET /api/admin/exposure-order/list': {
    auth: 'admin',
    perm: 'content:exposure:view',
    handle: function (ctx) {
      const ads = require('../../exposureAds');
      return Object.assign(ads.adminList(ctx.d, ctx.q), {
        plans: ads.plansView(ctx.d),
        boostWeight: ads.BOOST_WEIGHT,
      });
    },
  },

  'POST /api/admin/exposure-order/cancel': {
    auth: 'admin',
    perm: 'content:exposure:edit',
    handle: async function (ctx) {
      const r = await require('../../exposureAds').cancel(ctx.d, ctx.admin, ctx.q);
      ctx.save();
      return r;
    },
  },

  /* ---------------- 招商线索池 ---------------- */

  'GET /api/admin/lead/list': {
    auth: 'admin',
    perm: 'lead:view',
    handle: function (ctx) {
      const q = ctx.q;
      let list = (ctx.d.leads || []).slice();
      if (q.status !== undefined && q.status !== '' && q.status !== 'all') {
        list = list.filter(function (l) { return Number(l.status) === Number(q.status); });
      }
      const kw = String(q.keyword || '').trim();
      if (kw) {
        list = list.filter(function (l) {
          return (l.name || '').indexOf(kw) > -1 || (l.phone || '').indexOf(kw) > -1;
        });
      }
      list.sort(function (a, b) { return Number(b.createTimeMs || 0) - Number(a.createTimeMs || 0); });
      const rules = require('../../rules');
      const adminRules = require('../../adminRules');
      const page = rules.paginate(list, q.pageNum, adminRules.BIZ.PAGE_SIZE);
      return page;
    },
  },

  /**
   * 跟进：状态流转 + 备注
   * 2 已入驻 / 3 无效 为终态，不允许再改（40081）——入驻后走农户认证，别在线索池里改来改去
   */
  'POST /api/admin/lead/follow': {
    auth: 'admin',
    perm: 'lead:follow',
    handle: function (ctx) {
      const q = ctx.q;
      const row = (ctx.d.leads || []).filter(function (l) { return l.id === Number(q.id); })[0];
      if (!row) throw bizError(40400, '线索不存在');
      const status = Number(q.status);
      if ([0, 1, 2, 3].indexOf(status) === -1) throw bizError(40081, '跟进状态非法');
      if (Number(row.status) === LEAD_STATUS.ADOPTED || Number(row.status) === LEAD_STATUS.INVALID) {
        throw bizError(40081, '该线索已终态（已入驻/无效），不能再次跟进');
      }
      const before = { status: row.status, followNote: row.followNote };
      row.status = status;
      row.followNote = String(q.followNote || '').trim();
      row.followTime = nowText();
      row.followAdminName = ctx.admin.name || '';
      row.updateTime = nowText();
      require('../../adminRules').writeOperationLog(
        ctx.d, ctx.admin, '线索池', '跟进线索', 'LEAD:' + row.id,
        row.name + '（' + row.phone + '）', before, { status: row.status, followNote: row.followNote }
      );
      ctx.save();
      return row;
    },
  },

  /* ---------------- 拍摄任务流（F 批次 OP-3） ----------------
     素材文件线下微信传，系统只做台账 + 状态机 + 留痕。
     状态机：0 待拍摄 → 1 已回传 → 2 已采用；0/1 → 3 作废；2 已采用为终态。 */

  'GET /api/admin/shoot/list': {
    auth: 'admin',
    perm: 'content:shoot:view',
    handle: function (ctx) {
      const q = ctx.q;
      let list = (ctx.d.shootTasks || []).slice();
      if (q.status !== undefined && q.status !== '' && q.status !== 'all') {
        list = list.filter(function (t) { return Number(t.status) === Number(q.status); });
      }
      if (q.farmerId) {
        list = list.filter(function (t) { return Number(t.farmerId) === Number(q.farmerId); });
      }
      const kw = String(q.keyword || '').trim();
      if (kw) {
        list = list.filter(function (t) {
          return (t.title || '').indexOf(kw) > -1 || (t.assignee || '').indexOf(kw) > -1;
        });
      }
      list.sort(function (a, b) { return b.id - a.id; });
      const rules = require('../../rules');
      const adminRules = require('../../adminRules');
      return rules.paginate(list, q.pageNum, adminRules.BIZ.PAGE_SIZE);
    },
  },

  /**
   * 新建 / 编辑任务。编辑模式未传字段回退旧值（与曝光位 validateExposure 同策略）。
   * 作废/回传/采用不走这里——只走 /shoot/status，状态机集中一处好审。
   */
  'POST /api/admin/shoot/save': {
    auth: 'admin',
    perm: 'content:shoot:edit',
    handle: function (ctx) {
      const q = ctx.q;
      const existing = (ctx.d.shootTasks || []).filter(function (t) { return t.id === Number(q.id); })[0];
      if (existing && [2, 3].indexOf(Number(existing.status)) > -1) {
        throw bizError(40030, '已采用/已作废任务为终态，不能编辑');
      }
      const title = String(q.title !== undefined ? q.title : (existing ? existing.title : '')).trim();
      const type = Number(q.type !== undefined ? q.type : (existing ? existing.type : 1)) || 1;
      if (!title) throw bizError(40001, '请填写任务标题');
      if ([1, 2, 3].indexOf(type) === -1) throw bizError(40001, '任务类型非法');
      const farmerId = Number(q.farmerId !== undefined ? q.farmerId : (existing ? existing.farmerId : 0)) || 0;
      if (!farmerId) throw bizError(40001, '请选择关联农户');
      const farmer = (ctx.d.farmers || []).filter(function (f) { return Number(f.farmerId) === farmerId; })[0];
      if (!farmer) throw bizError(40007, '关联农户不存在');
      if (Number(farmer.certStatus) !== 1) throw bizError(40030, '只能给已认证农户派单');
      const goodsId = Number(q.goodsId !== undefined ? q.goodsId : (existing ? existing.goodsId : 0)) || 0;
      if (goodsId) {
        const goods = (ctx.d.goods || []).filter(function (g) { return Number(g.goodsId) === goodsId; })[0];
        if (!goods || Number(goods.farmerId) !== farmerId) {
          throw bizError(40030, '关联商品不存在或不属于该农户');
        }
      }
      let row = existing;
      const before = row ? Object.assign({}, row) : null;
      if (!row) {
        const maxId = (ctx.d.shootTasks || []).reduce(function (m, t) { return Math.max(m, Number(t.id) || 0); }, 0);
        row = {
          id: maxId + 1, status: 0, resultNote: '', resultTime: '', createTime: nowText(),
        };
        ctx.d.shootTasks.push(row);
      }
      row.farmerId = farmerId;
      row.goodsId = Number(q.goodsId !== undefined ? q.goodsId : (existing ? existing.goodsId : 0)) || 0;
      row.type = type;
      row.title = title;
      row.note = String(q.note !== undefined ? q.note : (existing ? existing.note : '')).trim();
      row.assignee = String(q.assignee !== undefined ? q.assignee : (existing ? existing.assignee : '')).trim();
      row.dueDate = String(q.dueDate !== undefined ? q.dueDate : (existing ? existing.dueDate : '')).trim();
      row.updateTime = nowText();
      require('../../adminRules').writeOperationLog(
        ctx.d, ctx.admin, '拍摄任务', before ? '编辑任务' : '新建派单', 'SHOOT:' + row.id,
        row.title, before || {}, { title: row.title, assignee: row.assignee, dueDate: row.dueDate }
      );
      ctx.save();
      return row;
    },
  },

  /** 状态流转（唯一入口）：0→1→2 正向；0/1→3 作废；2 已采用为终态不可再改 */
  'POST /api/admin/shoot/status': {
    auth: 'admin',
    perm: 'content:shoot:edit',
    handle: function (ctx) {
      const q = ctx.q;
      const row = (ctx.d.shootTasks || []).filter(function (t) { return t.id === Number(q.id); })[0];
      if (!row) throw bizError(40400, '任务不存在');
      const status = Number(q.status);
      const from = Number(row.status);
      const legal = (from === 0 && (status === 1 || status === 3)) ||
        (from === 1 && (status === 2 || status === 3));
      if (!legal) throw bizError(40082, '该状态不允许此操作（已采用为终态）');
      const resultNote = String(q.resultNote || '').trim();
      if (status === 2 && resultNote.length < 2) {
        throw bizError(40082, '采用素材必须填写结果备注');
      }
      const before = { status: row.status, resultNote: row.resultNote };
      row.status = status;
      row.resultNote = resultNote;
      row.resultTime = nowText();
      row.updateTime = nowText();
      const actionText = { 1: '素材回传', 2: '采用素材', 3: '作废任务' }[status] || '状态变更';
      require('../../adminRules').writeOperationLog(
        ctx.d, ctx.admin, '拍摄任务', actionText, 'SHOOT:' + row.id,
        row.title, before, { status: row.status, resultNote: row.resultNote }
      );
      ctx.save();
      return row;
    },
  },

  'POST /api/admin/shoot/remove': {
    auth: 'admin',
    perm: 'content:shoot:edit',
    handle: function (ctx) {
      const d = ctx.d;
      const row = (d.shootTasks || []).filter(function (t) { return t.id === Number(ctx.q.id); })[0];
      if (!row) throw bizError(40400, '任务不存在');
      if (Number(row.status) === 2) throw bizError(40082, '已采用的任务是素材台账，不能删除（可作废）');
      d.shootTasks = d.shootTasks.filter(function (t) { return t.id !== row.id; }); // 整份替换：MySQL 驱动靠它真正删行
      require('../../adminRules').writeOperationLog(
        ctx.d, ctx.admin, '拍摄任务', '删除任务', 'SHOOT:' + row.id, row.title, row, {}
      );
      ctx.save();
      return { ok: true };
    },
  },

  /* ---------------- 捐赠证书（F 批次，2026-11-02 收口为捐赠场景） ---------------- */

  /** 证书台账：编号 CERT-YYYY-序号，幂等键 type+refNo（见 src/certificate.js） */
  'GET /api/admin/cert/list': {
    auth: 'admin',
    perm: 'content:cert:view',
    handle: function (ctx) {
      return certificate.listCertificates(ctx.d, ctx.q);
    },
  },

  /** 补发捐赠证书（正常由捐赠流程自动发；同 refNo 幂等返回已有证书） */
  'POST /api/admin/cert/issue': {
    auth: 'admin',
    perm: 'content:cert:edit',
    handle: function (ctx) {
      const q = ctx.q;
      const out = certificate.issueCertificate(ctx.d, {
        userId: Number(q.userId || 0),
        holderName: q.holderName,
        type: q.type === undefined ? 1 : Number(q.type),
        refNo: q.refNo,
        title: q.title,
      });
      require('../../adminRules').writeOperationLog(
        ctx.d, ctx.admin, '捐赠证书', '补发证书', out.certNo,
        out.holderName + ' · ' + out.typeText, {}, { refNo: out.refNo, title: out.title }
      );
      /*
       * 补发证书要通知到人（2026-11-13 客户反馈「补发证书小程序不会通知」）。
       * 只在本次真正新发时才推，幂等重放不重复打扰；证书编号是幂等键。
       */
      if (out.created && out.userId) {
        require('../../notify').push(
          ctx.d, out.userId, 'fund', '捐赠证书已补发',
          '证书编号 ' + out.certNo + ' 已补发，可在「我的证书」查看。',
          { noticeKey: 'admin-cert:' + out.certNo }
        );
      }
      ctx.save();
      return out;
    },
  },

  /** 作废证书：只改状态不删记录、不回收编号；40089 重复作废 */
  'POST /api/admin/cert/revoke': {
    auth: 'admin',
    perm: 'content:cert:edit',
    handle: function (ctx) {
      const out = certificate.revokeCertificate(ctx.d, ctx.admin, {
        id: Number(ctx.q.id || 0),
        revokeNote: ctx.q.revokeNote,
      });
      require('../../adminRules').writeOperationLog(
        ctx.d, ctx.admin, '捐赠证书', '作废证书', out.certNo,
        out.holderName + ' · ' + out.typeText, { status: 1 }, { status: 0, revokeNote: out.revokeNote }
      );
      /*
       * 作废要通知到持有人：C 端证书卡会变灰并挂「已作废」，但用户不一定主动点进去看。
       * 说明作废原因，并告知需要补发可联系运营（编号不回收，补发会生成新编号）。
       */
      if (out.userId) {
        require('../../notify').push(
          ctx.d, out.userId, 'fund', '捐赠证书已作废',
          '证书 ' + out.certNo + ' 已作废' +
            (out.revokeNote ? '：' + out.revokeNote : '') +
            '。如需补发，请联系平台运营。',
          { noticeKey: 'cert-revoked:' + out.certNo }
        );
      }
      ctx.save();
      return out;
    },
  },
};

/**
 * 内容与荣誉（E 批次，2026-10-28）：曝光位管理 + 招商线索池
 *
 * 业务闭环：运营把招募卡挂进故事流曝光位 → 供货人点进「我要供货」表单
 * → 落线索池 → 跟进 → 已入驻的引导走农户认证（farmer_cert）流程。
 * 原型菜单顺序「线索池 → 资质审核 → 商品与定价 → 代发布」即入驻漏斗。
 */

const util = require('../../util');
const { bizError } = require('../../http');
const certificate = require('../../certificate');

const LEAD_STATUS = { PENDING: 0, CONTACTED: 1, ADOPTED: 2, INVALID: 3 };

function nowText() {
  return util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm');
}

/** 校验曝光位参数（save 共用；编辑时未传字段回退旧值 prev） */
function validateExposure(q, prev) {
  const title = String(q.title !== undefined ? q.title : (prev ? prev.title : '')).trim();
  const image = String(q.image !== undefined ? q.image : (prev ? prev.image : '')).trim();
  const linkType = String(q.linkType !== undefined ? q.linkType : (prev ? prev.linkType : 'none')).trim();
  if (!title) throw bizError(40001, '请填写标题');
  if (!image) throw bizError(40001, '请上传卡图');
  if (['goods', 'form', 'none'].indexOf(linkType) === -1) throw bizError(40001, '跳转类型非法');
  let linkValue = String(q.linkValue !== undefined ? q.linkValue : (prev ? prev.linkValue : '')).trim();
  if (linkType === 'goods' && !Number(linkValue)) throw bizError(40001, '请填写商品 ID');
  if (linkType === 'form' && !linkValue) linkValue = '/pages/lead-form/lead-form';
  const startAt = Number(q.startAt !== undefined ? q.startAt : (prev ? prev.startAt : 0)) || 0;
  const endAt = Number(q.endAt !== undefined ? q.endAt : (prev ? prev.endAt : 0)) || 0;
  if (startAt && endAt && endAt < startAt) throw bizError(40001, '生效结束时间不能早于开始时间');
  return { title, image, linkType, linkValue, startAt, endAt };
}

module.exports = {
  /* ---------------- 曝光位管理 ---------------- */

  'GET /api/admin/exposure/list': {
    auth: 'admin',
    perm: 'content:exposure:view',
    handle: function (ctx) {
      const list = (ctx.d.exposures || [])
        .slice()
        .sort(function (a, b) { return a.sort - b.sort || a.id - b.id; });
      return { list: list, total: list.length };
    },
  },

  'POST /api/admin/exposure/save': {
    auth: 'admin',
    perm: 'content:exposure:edit',
    handle: function (ctx) {
      const q = ctx.q;
      const existing = (ctx.d.exposures || []).filter(function (x) { return x.id === Number(q.id); })[0];
      const v = validateExposure(q, existing); // 先校验（编辑模式未传字段回退旧值）
      let row = existing;
      const before = row ? Object.assign({}, row) : null;
      if (!row) {
        const maxId = (ctx.d.exposures || []).reduce(function (m, x) { return Math.max(m, Number(x.id) || 0); }, 0);
        row = {
          id: maxId + 1, sort: Number(q.sort) || (maxId + 1) * 10, enabled: q.enabled === undefined ? true : !!q.enabled,
          viewCount: 0, clickCount: 0, createTime: nowText(),
        };
        ctx.d.exposures.push(row);
      } else if (q.sort !== undefined) {
        row.sort = Number(q.sort) || row.sort;
      }
      Object.assign(row, v, { updateTime: nowText() });
      if (q.enabled !== undefined) row.enabled = !!q.enabled;
      require('../../adminRules').writeOperationLog(
        ctx.d, ctx.admin, '曝光位管理', before ? '编辑曝光位' : '新增曝光位',
        'EX:' + row.id, row.title, before || {}, row
      );
      ctx.save();
      return row;
    },
  },

  'POST /api/admin/exposure/toggle': {
    auth: 'admin',
    perm: 'content:exposure:edit',
    handle: function (ctx) {
      const row = (ctx.d.exposures || []).filter(function (x) { return x.id === Number(ctx.q.id); })[0];
      if (!row) throw bizError(40400, '曝光位不存在');
      row.enabled = !row.enabled;
      row.updateTime = nowText();
      require('../../adminRules').writeOperationLog(
        ctx.d, ctx.admin, '曝光位管理', row.enabled ? '启用' : '停用',
        'EX:' + row.id, row.title, { enabled: !row.enabled }, { enabled: row.enabled }
      );
      ctx.save();
      return row;
    },
  },

  'POST /api/admin/exposure/remove': {
    auth: 'admin',
    perm: 'content:exposure:edit',
    handle: function (ctx) {
      const d = ctx.d;
      const row = (d.exposures || []).filter(function (x) { return x.id === Number(ctx.q.id); })[0];
      if (!row) throw bizError(40400, '曝光位不存在');
      d.exposures = d.exposures.filter(function (x) { return x.id !== row.id; }); // 整份替换：MySQL 驱动靠它真正删行
      require('../../adminRules').writeOperationLog(
        ctx.d, ctx.admin, '曝光位管理', '删除曝光位', 'EX:' + row.id, row.title, row, {}
      );
      ctx.save();
      return { ok: true };
    },
  },

  /* ---------------- 曝光位订单（农户购买） ---------------- */

  'GET /api/admin/exposure-order/list': {
    auth: 'admin',
    perm: 'content:exposure:view',
    handle: function (ctx) {
      const ads = require('../../exposureAds');
      return Object.assign(ads.adminList(ctx.d, ctx.q), { slots: ads.slotsView() });
    },
  },

  'POST /api/admin/exposure-order/audit': {
    auth: 'admin',
    perm: 'content:exposure:edit',
    handle: function (ctx) {
      const r = require('../../exposureAds').audit(ctx.d, ctx.admin, ctx.q);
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
      const title = String(q.title !== undefined ? q.title : (existing ? existing.title : '')).trim();
      const type = Number(q.type !== undefined ? q.type : (existing ? existing.type : 1)) || 1;
      if (!title) throw bizError(40001, '请填写任务标题');
      if ([1, 2, 3].indexOf(type) === -1) throw bizError(40001, '任务类型非法');
      const farmerId = Number(q.farmerId !== undefined ? q.farmerId : (existing ? existing.farmerId : 0)) || 0;
      if (!farmerId) throw bizError(40001, '请选择关联农户');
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
      const before = { status: row.status, resultNote: row.resultNote };
      row.status = status;
      row.resultNote = String(q.resultNote || '').trim();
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
      ctx.save();
      return out;
    },
  },
};

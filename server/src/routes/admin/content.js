/**
 * 内容与荣誉（E 批次，2026-10-28）：曝光位管理 + 招商线索池
 *
 * 业务闭环：运营把招募卡挂进故事流曝光位 → 供货人点进「我要供货」表单
 * → 落线索池 → 跟进 → 已入驻的引导走农户认证（farmer_cert）流程。
 * 原型菜单顺序「线索池 → 资质审核 → 商品与定价 → 代发布」即入驻漏斗。
 */

const util = require('../../util');
const { bizError } = require('../../http');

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
};

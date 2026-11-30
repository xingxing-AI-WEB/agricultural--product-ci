/** 助残专区：Banner 与内容管理（/admin/charity/*） */

const adminRules = require('../../adminRules');
const rules = require('../../rules');
const util = require('../../util');
const { bizError } = require('../../http');
const { num, str } = require('./_shared');

module.exports = {
  'GET /api/admin/charity/summary': {
    auth: 'admin',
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
        c.status = c.status === 1 ? 1 : 0;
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
      // 一级审核：提交人不得自审（主文档 Q9）
      if (c.submitBy === ctx.admin.name) throw bizError(40906, '提交人不得自审，请由其他审核人处理');
      const result = num(ctx.q.result);
      const reason = str(ctx.q.reason).trim();
      if (result !== 1 && result !== 2) throw bizError(40011, '审核结果只能是 1 通过 / 2 驳回');
      if (result === 2 && !reason) throw bizError(40011, '驳回原因必填');
      const before = { auditStatus: c.auditStatus };
      c.auditStatus = result === 1 ? 1 : 2;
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

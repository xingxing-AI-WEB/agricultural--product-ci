/**
 * 内容审核（设计稿 A40）：跨商品名/简介、故事视频标题、买家评价的违禁词命中聚合。
 *
 * 为什么做成聚合接口而不是各页各自查：
 *   运营要的是「今天有哪些内容命中违禁词、该拦截还是放行」这一张清单，
 *   散在商品列表 / 视频管理 / 评价管理三处时要跑三个页面才拼得出来。
 *
 * 口径：
 *   - 只读扫描，不改任何业务表；命中词取目前启用的违禁词（enabled=1）。
 *   - level=block 的命中标记「拦截」，warn 标记「提示」——与保存时的校验口径一致。
 *   - 处置动作（拦截下架/放行/驳回整改）写操作日志，不改被审内容的业务状态
 *     （下架等真实动作仍走各自业务接口，避免这里成为绕过状态机的后门）。
 */

const bannedWords = require('../../bannedWords');
const adminRules = require('../../adminRules');

/** 扫描结果最多返回多少条（防止一次全表扫爆响应体） */
const MAX_ROWS = 300;

/** 汇总一条命中记录 */
function hitRow(source, module, id, title, sub, text, hits, submitter, time) {
  const block = hits.filter(function (h) { return h.level === 'block'; });
  return {
    source: source,          // 商品简介 / 商品名称 / 故事视频标题 / 买家评价
    module: module,          // 内容的业务模块（商品管理 / 短视频内容 / 买家评价）
    id: id,
    title: title,            // 命中内容片段（带高亮词）
    sub: sub,                // 副行：如「商品 #1286 高山土蜂蜜」
    text: text,
    hitWords: hits.map(function (h) { return h.word; }),
    level: block.length ? 'block' : 'warn',
    moduleName: module,
    submitter: submitter || '—',
    time: time || '',
    _order: time || '',
  };
}

/** 截取命中词附近的片段，便于运营一眼看到上下文 */
function snippet(text, words) {
  const src = String(text || '');
  if (!src) return '';
  let idx = -1;
  for (let i = 0; i < words.length; i++) {
    const at = src.toLowerCase().indexOf(String(words[i]).toLowerCase());
    if (at >= 0 && (idx < 0 || at < idx)) idx = at;
  }
  if (idx < 0) return src.slice(0, 40);
  const start = Math.max(0, idx - 12);
  return (start > 0 ? '…' : '') + src.slice(start, start + 40);
}

/**
 * 扫描命中违禁词的内容。
 *
 * 商户数据域（2026-12-04 修）：商家账号只能看到**自己店里**的命中行。
 * 原实现无差别遍历 d.goods / d.storyVideos / d.reviews，而路由权限码复用了
 * `goods:goods:view`（AU 角色也持有），商家手输 /content/audit 就能看到
 * 全平台商品名、视频标题、买家评价 —— 跨商户数据泄露。
 * 这里与 admin/goods.js 保持同一套 merchantScope 口径：
 *   - 商品按 filterGoods（shop 按 shopId、farmer 按 farmerId）；
 *   - 故事视频按 shopId / farmerId 归属；
 *   - 评价按 shopId / farmerId 归属。
 */
function scanAll(d, admin) {
  const merchantScope = require('../../merchantScope');
  const m = admin ? merchantScope.merchantOf(d, admin) : { kind: 'platform' };
  const isMerchant = m && m.kind !== 'platform';
  const ownsShop = (shopId, farmerId) => {
    if (!isMerchant) return true;
    if (m.kind === 'shop') return Number(shopId) === Number(m.shopId);
    if (m.kind === 'farmer') return Number(farmerId) === Number(m.farmerId);
    return false;
  };

  const out = [];
  const push = (row) => { if (row) out.push(row); };
  /** 兼容两种主键命名：mysqlStore 用 goodsId/storyVideoId，json/mock 用 id */
  const idOf = (r) => r.goodsId || r.storyVideoId || r.id || r.reviewId;

  /* ---------------- 商品：名称 + 简介 ---------------- */
  let goodsList = d.goods || [];
  if (isMerchant) goodsList = merchantScope.filterGoods(m, goodsList.slice());
  goodsList.forEach(function (g) {
    const gid = idOf(g);
    const name = String(g.name || '');
    const desc = String(g.description || g.desc || g.intro || '');
    const nameHits = bannedWords.match(d, name);
    if (nameHits.length) {
      push(hitRow('商品名称', '商品管理', gid, snippet(name, nameHits.map(h => h.word)),
        '商品 #' + gid + ' ' + name, name, nameHits,
        g.merchantName || g.farmerName || '—', g.updateTime || g.createTime));
    }
    const descHits = bannedWords.match(d, desc);
    if (descHits.length) {
      push(hitRow('商品简介', '商品管理', gid, snippet(desc, descHits.map(h => h.word)),
        '商品 #' + gid + ' ' + name, desc, descHits,
        g.merchantName || g.farmerName || '—', g.updateTime || g.createTime));
    }
  });

  /* ---------------- 故事视频：标题 ---------------- */
  (d.storyVideos || []).forEach(function (v) {
    if (isMerchant && !ownsShop(v.shopId, v.farmerId)) return;
    const vid = idOf(v);
    const title = String(v.title || v.shareTitle || '');
    const hits = bannedWords.match(d, title);
    if (hits.length) {
      push(hitRow('故事视频标题', '短视频内容', vid, snippet(title, hits.map(h => h.word)),
        '视频 #' + vid + ' ' + title, title, hits,
        v.uploaderName || v.farmerName || '—', v.updateTime || v.createTime));
    }
  });

  /* ---------------- 买家评价：内容 ---------------- */
  (d.reviews || []).forEach(function (r) {
    if (isMerchant && !ownsShop(r.shopId, r.farmerId)) return;
    const rid = idOf(r);
    const content = String(r.content || r.text || r.remark || '');
    const hits = bannedWords.match(d, content);
    if (hits.length) {
      push(hitRow('买家评价', '买家评价', rid, snippet(content, hits.map(h => h.word)),
        '评价 #' + rid, content, hits,
        r.userName ? (r.userName + ' · 买家') : '买家', r.createTime));
    }
  });

  // 按时间倒序，取前 MAX_ROWS
  out.sort(function (a, b) { return String(b._order).localeCompare(String(a._order)); });
  return out.slice(0, MAX_ROWS).map(function (r) {
    delete r._order;
    return r;
  });
}

module.exports = {
  /*
   * 内容审核（设计稿 A40）。
   *
   * 2026-12-04：权限码从复用 `goods:goods:view` 改为专属 `content:audit:view`。
   * 复用旧码的后果是 AU（商家）角色天然持有该码 → 商家能进平台内容审核页，
   * 叠加 scanAll 原先未收窄数据域，等于把全平台内容违规明细暴露给单个商户。
   * 现在：权限码专属 + 数据域按 merchantScope 收窄，双保险。
   */
  'GET /api/admin/content/audit/list': {
    auth: 'admin',
    perm: 'content:audit:view',
    handle: function (ctx) {
      const q = ctx.q || {};
      let rows = scanAll(ctx.d, ctx.admin);

      // 级别筛选
      if (q.level && q.level !== 'all') {
        rows = rows.filter(function (r) { return r.level === q.level; });
      }
      // 来源筛选
      if (q.source && q.source !== 'all') {
        rows = rows.filter(function (r) { return r.source === q.source; });
      }
      // 关键词
      const kw = String(q.keyword || '').trim().toLowerCase();
      if (kw) {
        rows = rows.filter(function (r) {
          return (r.text + r.sub + r.submitter).toLowerCase().indexOf(kw) >= 0;
        });
      }

      const total = rows.length;
      const pageNum = Math.max(1, Number(q.pageNum || 1));
      const pageSize = Math.min(100, Math.max(1, Number(q.pageSize || 20)));
      const start = (pageNum - 1) * pageSize;

      // 汇总：拦截数 / 提示数
      const blocked = rows.filter(function (r) { return r.level === 'block'; }).length;

      return {
        list: rows.slice(start, start + pageSize),
        total: total,
        pageNum: pageNum,
        pageSize: pageSize,
        summary: {
          total: total,
          blocked: blocked,
          warned: total - blocked,
        },
      };
    },
  },

  /**
   * 处置：拦截下架 / 放行 / 驳回整改
   *
   * 刻意只写操作日志，不改业务状态 —— 真正的下架/整改仍走商品、视频各自的业务接口，
   * 这里只是「审核留痕」。传 goodsId/视频 id 时给出跳转用的定位信息。
   */
  'POST /api/admin/content/audit/handle': {
    auth: 'admin',
    perm: 'content:audit:edit',
    handle: function (ctx) {
      const q = ctx.q || {};
      const action = String(q.action || '');
      const ACTION_TEXT = {
        block: '拦截下架',
        pass: '放行',
        reject: '驳回整改',
      };
      if (!ACTION_TEXT[action]) {
        const { bizError } = require('../../http');
        throw bizError(40011, '处置类型只能是 block / pass / reject');
      }
      const note = String(q.note || '').trim();
      // 拦截与驳回必须写原因：事后追溯「为什么拦」全靠这条
      if ((action === 'block' || action === 'reject') && !note) {
        const { bizError } = require('../../http');
        throw bizError(40011, '拦截下架与驳回整改必须填写原因');
      }

      adminRules.writeOperationLog(ctx.d, ctx.admin, '内容审核',
        ACTION_TEXT[action], String(q.id || ''), String(q.sub || q.title || ''), {},
        { source: q.source, level: q.level, hitWords: q.hitWords, note: note });

      ctx.save();
      return { ok: true, action: action, note: note };
    },
  },
};

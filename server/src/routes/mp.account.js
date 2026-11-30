/** 登录 / 用户 / 收货地址 / 消息中心（7.5） */

const auth = require('../auth');
const rules = require('../rules');
const regionUtil = require('../regionText');
const { bizError } = require('../http');
const upload = require('../upload');

module.exports = {
  'POST /api/mp/auth/login': {
    handle: function (ctx) {
      if (!ctx.q.code) throw bizError(40001, '缺少 code');
      return auth.mpLogin(ctx.q.code, ctx.q.experienceDeviceId).catch(function (err) {
        // 真实微信登录失败是业务失败，不是 500：
        // 40029 = code 用过/过期；40125 = 生产 AppSecret 配错；其它按通用失败兜底
        const wxCode = err && err.wxErrCode;
        const msg = wxCode === 40029 ? '登录凭证已失效，请重试'
          : wxCode === 40125 ? '微信登录配置无效，请联系管理员'
            : '微信登录失败，请重试';
        throw bizError(40100, msg);
      });
    },
  },

  /**
   * 招商线索提交（内容与荣誉 E 批次）：供货人联系平台的表单
   * - 需登录（入口在小程序内），fromUserId 用于归因与防刷
   * - 限频：同手机号 24 小时内只收一条（40079），手机号格式 40080
   */
  'POST /api/mp/lead/submit': {
    auth: 'mp',
    handle: function (ctx) {
      const q = ctx.q;
      const name = String(q.name || '').trim();
      const phone = String(q.phone || '').trim();
      if (!name) throw bizError(40001, '请填写姓名');
      if (!/^1\d{10}$/.test(phone)) throw bizError(40080, '请填写正确的手机号');
      const dayAgo = Date.now() - 24 * 3600 * 1000;
      const dup = (ctx.d.leads || []).some(function (l) {
        return l.phone === phone && Number(l.createTimeMs || 0) > dayAgo;
      });
      if (dup) throw bizError(40079, '您已提交过，请等待平台联系（24 小时内勿重复提交）');
      const maxId = (ctx.d.leads || []).reduce(function (m, l) { return Math.max(m, Number(l.id) || 0); }, 0);
      const rawNote = String(q.note || '').trim();
      // 1104 会议：小程序端「我家有什么」口语词自动归类（红薯→时令蔬菜）。
      // 归类结果拼在补充说明开头，运营端线索池零改动即可见；未命中不拼。
      const categoryTag = String(q.categoryTag || '').trim();
      const note = categoryTag ? '【系统归类：' + categoryTag + '】' + rawNote : rawNote;
      const row = {
        id: maxId + 1,
        name: name,
        phone: phone,
        region: regionUtil.dedupeRegionText(String(q.region || '').trim()),
        category: String(q.category || '').trim(),
        scale: String(q.scale || '').trim(),
        note: note,
        status: 0,
        followNote: '',
        followTime: '',
        followAdminName: '',
        fromUserId: ctx.user ? ctx.user.userId : 0,
        createTimeMs: Date.now(),
        createTime: require('../util').formatTime(Date.now(), 'YYYY-MM-DD HH:mm'),
        updateTime: require('../util').formatTime(Date.now(), 'YYYY-MM-DD HH:mm'),
      };
      ctx.d.leads.push(row);
      // 必须在 save 之前写运营消息；先 save 再 push 的写法消息永远不会落库。
      // 线索池页面已下线，消息不再跳转死链接：联系方式直接写在正文里，运营可电话跟进。
      require('../adminRules').pushAdminMessage(ctx.d, 'lead', '新招商线索',
        row.name + '（' + phone + '）提交了供货意向，请直接电话跟进', '',
        'lead:' + row.id);
      ctx.save();
      return { ok: true };
    },
  },

  'GET /api/mp/user/profile': {
    auth: 'mp',
    handle: function (ctx) {
      return rules.profilePayload(ctx.d, ctx.user);
    },
  },

  'POST /api/mp/user/profile': {
    auth: 'mp',
    handle: function (ctx) {
      if (ctx.q.nickname) ctx.user.nickname = ctx.q.nickname;
      if (ctx.q.avatar) ctx.user.avatar = ctx.q.avatar;
      ctx.user.isLogin = true;
      ctx.save();
      return rules.profilePayload(ctx.d, ctx.user);
    },
  },

  /**
   * 微信头像上传（头像昵称填写能力产出的临时文件先在客户端压缩，
   * 再以 base64 提交到这里落盘，返回可访问的相对路径）
   */
  'POST /api/mp/user/avatar': {
    auth: 'mp',
    handle: async function (ctx) {
      const previous = ctx.user.avatar;
      const url = await upload.saveImage(
        'avatar-' + ctx.user.userId + '-' + Date.now(),
        ctx.q.data || ctx.q.base64,
        ctx.q.ext || 'jpg'
      );
      ctx.user.avatar = url;
      ctx.user.isLogin = true;
      ctx.save();
      upload.removeByUrl(previous);
      return rules.profilePayload(ctx.d, ctx.user);
    },
  },

  /**
   * 售后凭证图上传（2026-11-03）
   *
   * 为什么要有这个接口：改造前 `refund-apply` 页面把 `wx.chooseMedia` 返回的
   * **tempFilePath**（形如 http://tmp/xxx.png）直接塞进 images 提交，
   * 那个路径只在本次小程序会话内有效 —— 运营端审核时打不开，
   * 用户重开小程序后也失效，等于凭证白传。
   *
   * 这里复用头像那套 base64 落盘，返回**永久可访问 URL**；
   * 小程序端必须先把本地临时文件读成 base64 传上来，用返回的 URL 覆盖临时路径。
   */
  'POST /api/mp/upload/image': {
    auth: 'mp',
    handle: async function (ctx) {
      const q = ctx.q;
      const scene = String(q.scene || 'refund');
      // P0 修复（2026-11-05）：farmer-cert（助残农户认证材料）接入真实上传，
      // 此前 farmer-apply 只记录文件名不传文件，上线即断链
      // license（商家自助上传营业执照）走同一套：证件照必须落成永久 URL，
      // 否则运营端核验时打不开，商家重开小程序后也失效
      if (['refund', 'farmer-cert', 'goods', 'license'].indexOf(scene) < 0) {
        throw bizError(40002, '暂不支持该场景的图片上传');
      }
      const data = String(q.data || q.base64 || '');
      if (!data) throw bizError(40002, '缺少图片内容');
      // base64 体积 ≈ 原图 1.37 倍，前端已压到 ≤2MB，这里按 3MB 兜底
      if (data.length > 3 * 1024 * 1024) throw bizError(40002, '图片过大（请压缩到 2MB 以内）');
      const ext = String(q.ext || 'jpg').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'jpg';
      const maxBytes = scene === 'goods' ? 500 * 1024 : undefined;
      /*
       * 证件类文件名不能可枚举（审计 005）：原来是「userId + 毫秒 + 4 位随机」，
       * 知道大致上传时间窗就能暴破。改成 16 位 crypto 随机 hex。
       * 注意用 hex 而非 base64：saveImage 会过滤非安全字符，base64 的 +/ 会被吃掉。
       */
      const rand = require('crypto').randomBytes(8).toString('hex');
      const url = await upload.saveImage(
        scene + '-' + ctx.user.userId + '-' + Date.now() + '-' + rand,
        data, ext, maxBytes
      );
      return { url: url };
    },
  },

  /* ---------------- 收货地址 ---------------- */
  'GET /api/mp/address/list': {
    auth: 'mp',
    handle: function (ctx) {
      return ctx.d.addresses
        .filter(function (a) { return a.userId === ctx.user.userId; })
        .slice()
        .sort(function (a, b) { return b.isDefault - a.isDefault; });
    },
  },

  'POST /api/mp/address/save': {
    auth: 'mp',
    handle: function (ctx) {
      const q = ctx.q;
      if (!q.name || !q.phone || !q.detail) throw bizError(40008, '请完整填写收货信息');
      if (!/^1[3-9]\d{9}$/.test(String(q.phone))) throw bizError(40008, '请填写正确的手机号');
      const mine = ctx.d.addresses.filter(function (a) { return a.userId === ctx.user.userId; });
      /*
       * 只接受「地址本身」的字段，绝不整包 Object.assign(hit, q)。
       *
       * 原来的写法让 q 里的任意键都能落进实体：调用方带一个 userId 就能把
       * 自己的地址改挂到别人名下（或反过来把别人的地址抢过来）。addressId 同理
       * —— 在 q 里再传一次 addressId 会在 Object.assign 时把主键一起改掉，
       * 造成同一行地址在两个用户之间「跳」。
       * 归属（userId）与主键（addressId）只能由服务端决定。
       *
       * 合并结论：白名单取并集（name/phone/region/detail/postalCode/tag），
       * 并在写入前统一做长度截断（取各分支中最严的一档），兼顾字段完整性与
       * 超长输入防护。userId / addressId / isDefault 永不出现在 payload 中。
       */
      const FIELDS = ['name', 'phone', 'region', 'detail', 'postalCode', 'tag'];
      const LIMITS = { name: 32, phone: 20, region: 128, detail: 255, postalCode: 12, tag: 16 };
      const payload = {};
      FIELDS.forEach(function (k) {
        if (q[k] === undefined) return;
        const limit = LIMITS[k] || 255;
        payload[k] = String(q[k] === null ? '' : q[k]).slice(0, limit);
      });
      let addressId = q.addressId;
      if (addressId) {
        const hit = mine.filter(function (a) { return String(a.addressId) === String(addressId); })[0];
        if (!hit) throw bizError(40405, '地址不存在');
        Object.assign(hit, payload);
      } else {
        ctx.d.seq.address += 1;
        addressId = ctx.d.seq.address;
        ctx.d.addresses.push(Object.assign(
          { userId: ctx.user.userId, isDefault: mine.length ? 0 : 1 },
          payload,
          { addressId: addressId }
        ));
      }
      if (q.isDefault) {
        ctx.d.addresses.forEach(function (a) {
          if (a.userId === ctx.user.userId) a.isDefault = String(a.addressId) === String(addressId) ? 1 : 0;
        });
      }
      ctx.save();
      return { addressId: addressId };
    },
  },

  'POST /api/mp/address/delete': {
    auth: 'mp',
    handle: function (ctx) {
      ctx.d.addresses = ctx.d.addresses.filter(function (a) {
        return !(a.userId === ctx.user.userId && String(a.addressId) === String(ctx.q.addressId));
      });
      const mine = ctx.d.addresses.filter(function (a) { return a.userId === ctx.user.userId; });
      if (mine.length && !mine.some(function (a) { return a.isDefault; })) mine[0].isDefault = 1;
      ctx.save();
      return { ok: true };
    },
  },

  'POST /api/mp/address/setDefault': {
    auth: 'mp',
    handle: function (ctx) {
      ctx.d.addresses.forEach(function (a) {
        if (a.userId === ctx.user.userId) a.isDefault = String(a.addressId) === String(ctx.q.addressId) ? 1 : 0;
      });
      ctx.save();
      return { ok: true };
    },
  },

  /* ---------------- 消息中心（认证 / 订单 / 资金 3 类） ---------------- */
  'GET /api/mp/message/list': {
    auth: 'mp',
    handle: function (ctx) {
      const notify = require('../notify');
      // 不传 scope 默认买家消息：旧版小程序/全局红点不会把商家经营消息算进去
      const scope = ctx.q.scope === 'merchant' ? 'merchant' : 'user';
      const mine = ctx.d.messages.filter(function (m) {
        return m.userId === ctx.user.userId && notify.scopeOf(m) === scope;
      });
      // MySQL 快照按主键升序回填，不能依赖数组顺序；新消息必须排在最前
      let list = mine.slice().sort(function (a, b) { return Number(b.msgId) - Number(a.msgId); });
      if (ctx.q.type) list = list.filter(function (m) { return m.type === ctx.q.type; });
      const unread = mine.filter(function (m) { return !m.read; }).length;
      // 消息中心分页：默认每页 20，最新在前；以前一次返回全量，消息多了会越来越慢
      const pageNum = Math.max(1, Number(ctx.q.pageNum) || 1);
      const pageSize = Math.min(50, Math.max(1, Number(ctx.q.pageSize) || 20));
      const start = (pageNum - 1) * pageSize;
      return {
        list: list.slice(start, start + pageSize),
        total: list.length,
        pageNum: pageNum,
        pageSize: pageSize,
        hasMore: start + pageSize < list.length,
        unread: unread,
        scope: scope,
      };
    },
  },

  'POST /api/mp/message/read': {
    auth: 'mp',
    handle: function (ctx) {
      const notify = require('../notify');
      const scope = ctx.q.scope === 'merchant' ? 'merchant' : 'user';
      // 带 type = 只清当前分类（从「商品」等分类进入消息中心时，不替用户把其他分类也清掉）
      const type = String(ctx.q.type || '').trim();
      ctx.d.messages.forEach(function (m) {
        if (m.userId !== ctx.user.userId) return;
        if (ctx.q.msgId) {
          // 单条已读按 msgId 操作；调用方可能未带 scope，不因此漏标
          if (String(m.msgId) === String(ctx.q.msgId)) m.read = true;
        } else if (notify.scopeOf(m) === scope && (!type || m.type === type)) {
          // 全部已读只清当前端，商家消息不能把买家红点一起清掉，反之亦然
          m.read = true;
        }
      });
      ctx.save();
      return { ok: true };
    },
  },

  /**
   * 删除消息：单条（msgId）或清空当前端/分类（all + scope/type）。
   *
   * 只能删自己的消息；商家消息与买家消息按 scope 隔离，清空买家不会动商家未读。
   */
  'POST /api/mp/message/delete': {
    auth: 'mp',
    handle: function (ctx) {
      const notify = require('../notify');
      const scope = ctx.q.scope === 'merchant' ? 'merchant' : 'user';
      const type = String(ctx.q.type || '').trim();
      const msgId = String(ctx.q.msgId || '').trim();
      const all = ctx.q.all === true || ctx.q.all === 'true' || ctx.q.all === 1 || ctx.q.all === '1';
      if (!msgId && !all) throw require('../http').bizError(40002, '请指定要删除的消息');
      if (!Array.isArray(ctx.d.messages)) return { ok: true, deleted: 0 };
      let deleted = 0;
      // 倒序 splice：删除后索引不漂移，代理数组会把被删主键标记为 deleted
      for (let i = ctx.d.messages.length - 1; i >= 0; i--) {
        const m = ctx.d.messages[i];
        if (!m || m.userId !== ctx.user.userId) continue;
        if (msgId) {
          if (String(m.msgId) !== msgId) continue;
        } else {
          if (notify.scopeOf(m) !== scope) continue;
          if (type && m.type !== type) continue;
        }
        ctx.d.messages.splice(i, 1);
        deleted += 1;
      }
      if (deleted) ctx.save();
      return { ok: true, deleted: deleted };
    },
  },
};

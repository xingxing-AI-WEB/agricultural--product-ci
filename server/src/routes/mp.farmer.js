/**
 * 助残专区（C 端只读）与农户侧（助残农户端 M8）
 *
 * 合规红线：
 * - C 端**不下发**身份证号 / 残疾证号，只给脱敏字段（残疾类型 + 省·市·村）
 * - 认证材料仅审核人员在审核期间可查看，且每次查看写 material_access_log
 * - 认证通过后 24 小时内删除证件材料（定时任务执行，见 sweep.js）
 */

const rules = require('../rules');
const sweepTask = require('../sweep');
const util = require('../util');
const farmerProfile = require('../farmerProfile');
const merchantAccount = require('../merchantAccount');
const store = require('../store');
const careValue = require('../careValue');
const storyVideos = require('../storyVideos');
// 自捐防护下发标记（P0 2026-11-30）：列表/详情的 selfRelated / viewerIsMerchant 都从
// loveValue.relatedFarmerIdsOf 取，归属口径与 donateApply 的拦截判定保持同一份
const loveValue = require('../loveValue');
// 地区文本去重（并入自 d-wip）：直辖市「天津市天津市武清区」→「天津市武清区」，
// 与运营端农户列表/详情同一套展示口径。
const regionUtil = require('../regionText');
const { bizError } = require('../http');

const enrollAttempts = new Map();

/**
 * 残疾类型归一：库里同时存在「肢体」与「肢体残疾」、「听力」与「听力障碍」两种历史写法。
 * 筛选按类型（不按等级）匹配，所以去掉「残疾/障碍」后缀再比；
 * 这样选「肢体残疾」能看到「肢体4级」等所有等级。
 */
function disabilityKey(value) {
  return String(value || '').replace(/残疾|障碍/g, '').trim();
}

function checkEnrollRate(userId) {
  const key = String(userId || 0);
  const now = Date.now();
  const row = enrollAttempts.get(key);
  if (!row || row.resetAt <= now) return;
  if (row.count >= 5) throw bizError(40079, '入驻码尝试次数过多，请 10 分钟后再试');
}

function recordEnrollFailure(userId) {
  const key = String(userId || 0);
  const now = Date.now();
  let row = enrollAttempts.get(key);
  if (!row || row.resetAt <= now) {
    row = { count: 0, resetAt: now + 10 * 60 * 1000 };
    enrollAttempts.set(key, row);
  }
  row.count += 1;
  if (row.count >= 5) throw bizError(40079, '入驻码尝试次数过多，请 10 分钟后再试');
}

module.exports = {
  /* ---------------- 助残专区（买家可见） ---------------- */
  'GET /api/mp/farmer/list': {
    // 可选登录（P0 2026-11-30）：匿名保持原行为可浏览；登录态追加 selfRelated / viewerIsMerchant，
    // C 端据此把自家店从可捐选项里剔除（原生 picker 无法单行置灰，只能在下发侧做标记）。
    auth: 'mp-optional',
    handle: function (ctx) {
      let list = ctx.d.farmers.filter(function (f) { return f.certStatus === 1; });
      if (ctx.q.disabilityType) {
        const want = disabilityKey(ctx.q.disabilityType);
        list = list.filter(function (f) { return disabilityKey(f.disabilityType) === want; });
      }
      const uid = Number(ctx.user && ctx.user.userId) || 0;
      // 未登录恒为空集：匿名浏览不该触发任何身份判定，也绝不因此创建账户行
      const related = uid ? loveValue.relatedFarmerIdsOf(ctx.d, uid) : new Set();
      const mapped = list.map(function (f) {
        const brief = rules.farmerBrief(ctx.d, f);
        brief.selfRelated = related.has(Number(f.farmerId));
        return brief;
      });
      const page = rules.paginate(mapped, ctx.q.pageNum, ctx.q.pageSize || 20);
      // 顶层标记：登录用户有任何经营归属（含代管）即视为商家身份，C 端展示提示横幅用
      page.viewerIsMerchant = related.size > 0;
      return page;
    },
  },

  'GET /api/mp/farmer/detail': {
    // 可选登录：匿名也能看故事；登录用户额外得到「是否已关注」，用于顶部按钮初始态
    auth: 'mp-optional',
    handle: function (ctx) {
      const f = ctx.d.farmers.filter(function (x) { return String(x.farmerId) === String(ctx.q.farmerId); })[0];
      if (!f) throw bizError(40402, '农户不存在');
      const out = rules.farmerDetail(ctx.d, f);
      // 「谁支持了我」（二期 · 定向捐赠公示，脱敏）：店铺主页展示最近 10 位
      out.supporters = rules.farmerSupportersOf(ctx.d, f.farmerId, 10);
      /*
       * 故事页顶部媒体与信任信息：
       * - video 优先锁定「入口指定的那一条」：从首页故事流某张卡片点进来时，
       *   storyVideoId 跟着跳转带过来，保证「首页看的哪集、点进来还是哪集」。
       *   feedPage 是加权轮播，同一农户多条视频时首屏露出的往往不是最新那条，
       *   而 publishedForFarmer 只取最新 —— 只用兜底口径就会出现
       *   「首页看到 A、点我来帮变成 B」。
       * - 必须校验归属：否则把别人家的 storyVideoId 挂在 URL 上，
       *   这位农户的故事页会播另一位农户的视频。
       * - 该视频已下架/停用/农户掉认证时 publishedById 返回 null，回退最新一条。
       * - coverImage / avatar 回退到该农户第一件在售商品主图，不编造生活照；
       * - careTotal 与「谁关爱了 Ta」同源（careValue.statsOf）。
       */
      const goods = (ctx.d.goods || []).filter(function (g) {
        return Number(g.farmerId) === Number(f.farmerId) && Number(g.status) === 1;
      });
      const cover = (goods.filter(function (g) { return !!g.mainImage; })[0] || {}).mainImage || '';
      const pinned = storyVideos.publishedById(ctx.d, ctx.q.storyVideoId);
      out.video = (pinned && Number(pinned.farmerId) === Number(f.farmerId))
        ? pinned
        : storyVideos.publishedForFarmer(ctx.d, f.farmerId);
      out.coverImage = cover;
      out.avatar = f.avatar || cover;
      out.goodsCount = goods.length;
      out.careTotal = careValue.statsOf(ctx.d, f.farmerId).careTotal;
      const uid = Number(ctx.user && ctx.user.userId);
      out.followed = !!uid && (ctx.d.follows || []).some(function (x) {
        return Number(x.userId) === uid && Number(x.farmerId) === Number(f.farmerId);
      });
      /*
       * viewerSelfRelated（P0 2026-11-30）：登录用户是否就是这家店的归属人
       * （店主直绑/历史单例/代管统一覆盖）。C 端据此隐藏自家店的「支持/捐赠」入口（S6）；
       * 匿名恒为 false，只增不改现有字段。
       */
      out.viewerSelfRelated = !!uid && loveValue.relatedFarmerIdsOf(ctx.d, uid)
        .has(Number(f.farmerId));
      return out;
    },
  },

  /* ---------------- 农户侧（本人视角） ---------------- */
  /**
   * 认领店铺（二期多商家账号）：运营在后台代建商家并发放 6 位入驻码，
   * 商家用自己微信登录后输码认领 —— 认领后农户中心/认证/收益都是这家店。
   * 已被认领的码不能重复认领（换人需运营重置）。
   */
  'POST /api/mp/farmer/enroll': {
    auth: 'mp',
    handle: function (ctx) {
      const code = String(ctx.q.code || '').trim();
      if (!/^\d{6}$/.test(code)) throw bizError(40030, '请输入 6 位入驻码');
      checkEnrollRate(ctx.user.userId);
      const f = ctx.d.farmers.filter(function (x) { return x.enrollCode === code; })[0];
      if (!f) {
        recordEnrollFailure(ctx.user.userId);
        throw bizError(40402, '入驻码不存在，请核对后再输');
      }
      if (Number(f.certStatus) !== 1) {
        recordEnrollFailure(ctx.user.userId);
        throw bizError(40030, '该商家尚未通过认证，暂不能认领');
      }
      const uid = Number(ctx.user.userId);
      if (Number(f.userId || 0) && Number(f.userId) !== uid) {
        recordEnrollFailure(uid);
        throw bizError(40031, '该店铺已被认领，请联系平台重新发放入驻码');
      }
      const mine = ctx.d.farmers.filter(function (x) { return Number(x.userId || 0) === uid; })[0];
      if (mine && Number(mine.farmerId) !== Number(f.farmerId)) {
        recordEnrollFailure(uid);
        throw bizError(40031, '你已认领过「' + mine.name + '」，一个微信号只能经营一家店');
      }
      f.userId = uid;
      f.enrollCode = '';
      enrollAttempts.delete(String(uid));
      f.contactName = f.contactName || ctx.user.nickname || '';
      // 代建商户认领后补门店（已有则幂等返回），结算/商家版都依赖 shopId
      const shop = farmerProfile.createShopForFarmer(ctx.d, f);
      // 老账号可能在建店前就开通了（只有 farmerId）；认领时把 shopId 补上，
      // 否则账号下单/上货会落 shopId=0，结算引擎判“门店不存在”整单挂起。
      try {
        merchantAccount.openForSubject(ctx.d, {
          farmerId: f.farmerId,
          shopId: shop ? shop.shopId : 0,
        }, { adminId: 0, name: 'system' });
      } catch (e) {
        // 账号补绑失败不回滚认领；运营可在账号管理里补绑
      }
      ctx.save();
      return { farmerId: f.farmerId, name: f.name, certStatus: f.certStatus, shopId: shop ? shop.shopId : 0 };
    },
  },

  'GET /api/mp/farmer/center': {
    auth: 'mp',
    handle: function (ctx) {
      return rules.farmerCenterPayload(ctx.d, ctx.user.userId);
    },
  },

  /**
   * 隐私开关：是否允许别人看到「谁关爱了我」的头像列表。
   *
   * 只影响头像列表，不影响「已有 N 人关爱」这个数字 —— 数字是公益透明性的一部分，
   * 头像才涉及个人信息。缺省为开（需求目标是让关爱被看见，默认关等于功能不存在）。
   * 同一份开关要写两处：`farmers`（C 端故事流读这里）与 `farmerSelf`（农户端读这里），
   * 只写一处会出现「农户自己关了、别人还看得见」的错位。
   */
  'POST /api/mp/farmer/care-visible': {
    auth: 'mp',
    handle: function (ctx) {
      const uid = Number(ctx.user.userId);
      // uid=0 时不能走单例兜底：farmerSelf.userId 也是 0，会误命中
      const f = farmerProfile.findByUserId(ctx.d, uid) ||
        (uid > 0 && ctx.d.farmerSelf && Number(ctx.d.farmerSelf.userId) === uid ? ctx.d.farmerSelf : null);
      if (!f || !f.farmerId) throw bizError(40030, '请先完成农户认证');
      const visible = !(ctx.q.visible === false || ctx.q.visible === 'false' || Number(ctx.q.visible) === 0);
      f.careListVisible = visible;
      (ctx.d.farmers || []).forEach(function (x) {
        if (Number(x.farmerId) === Number(f.farmerId)) x.careListVisible = visible;
      });
      if (ctx.d.farmerSelf && Number(ctx.d.farmerSelf.farmerId) === Number(f.farmerId)) {
        ctx.d.farmerSelf.careListVisible = visible;
      }
      ctx.save();
      return { ok: true, farmerId: f.farmerId, careListVisible: visible };
    },
  },

  'GET /api/mp/farmer/cert': {
    auth: 'mp',
    handle: function (ctx) {
      return rules.farmerCertPayload(ctx.d, ctx.user.userId);
    },
  },

  'POST /api/mp/farmer/cert/submit': {
    auth: 'mp',
    handle: function (ctx) {
      const q = ctx.q;
      const current = farmerProfile.findByUserId(ctx.d, ctx.user.userId);
      if (current && (Number(current.certStatus) === 0 || Number(current.certStatus) === 1)) {
        throw bizError(40030, Number(current.certStatus) === 0
          ? '认证材料已在审核中，请等待审核结果'
          : '认证已通过，如需修改资料请联系平台客服');
      }

      if (!q.name || !String(q.name).trim()) throw bizError(40030, '请填写店铺名称');
      // 店名会直接落 shops.name（商家端限 60 字），提交时不拦住会出现“能提交、改不回”
      if (String(q.name).trim().length > 60) throw bizError(40030, '店铺名称不能超过 60 个字');
      if (!q.contactName || !String(q.contactName).trim()) throw bizError(40030, '请填写联系人姓名');
      if (!/^1[3-9]\d{9}$/.test(String(q.phone || '').trim())) throw bizError(40030, '请填写正确的联系手机号');
      if (!q.regionText) throw bizError(40030, '请选择所在地区');
      if (rules.DISABILITY_TYPES.indexOf(q.disabilityType) < 0) throw bizError(40030, '请选择残疾类型');
      if (rules.DISABILITY_LEVELS[Number(q.disabilityLevel || 0) - 1] === undefined) {
        throw bizError(40030, '请选择残疾等级（1–4 级）');
      }
      if (!q.agreed) throw bizError(40030, '请先阅读并同意《认证信息采集与使用授权》');

      const uploaded = q.materials || [];
      const uploadedKeys = uploaded.map(function (m) { return m.type; });
      // 经营类型已删除：只校验“所有类型都必传”的材料；食品/合作社证明按商品资质再校验
      const missing = rules.FARMER_MATERIAL_TYPES.filter(function (t) {
        return t.required && uploadedKeys.indexOf(t.key) < 0;
      });
      if (missing.length) throw bizError(40030, '请上传' + missing[0].name);
      /*
       * 2026-11-26（修复③）：选了「销售加工食品」就必须传食品资质。
       * 之前 food_license 永远是选填，入驻后没有信号告诉系统这家店要卖加工食品，
       * 审核时不知道该不该要求资质，商品上架时又突然要求 —— 两头对不上。
       */
      const sellsProcessedFood = Number(q.sellsProcessedFood || 0) === 1;
      if (sellsProcessedFood && uploadedKeys.indexOf('food_license') < 0) {
        throw bizError(40030, '您选择了销售加工食品，请上传食品经营资质');
      }

      /*
       * 认证材料统一由 farmerProfile.applyCertification 落库（C 的架构主线）：
       * 它会同时维护 farmerSelf（农户档案：regionJson/village/regionFull）
       * 与 farmerMaterials（运营端审核行），两端不会再分叉。
       *
       * 并入 D 的地区去重：regionText 先按直辖市规则压缩再入库，
       * 否则「天津市 天津市 武清区」会被原样存进 farmers.region_full 和审核页。
       */
      const result = farmerProfile.applyCertification(ctx.d, ctx.user.userId, {
        name: q.name,
        contactName: q.contactName,
        phone: q.phone,
        region: q.region,
        regionText: regionUtil.dedupeRegionText(q.regionText),
        disabilityType: q.disabilityType,
        disabilityLevel: q.disabilityLevel,
        materials: uploaded.map(function (m) {
          // P0 修复（2026-11-05）：材料从「只存文件名」改为存真实上传 url，
          // 运营端审核凭 url 看图（见 rules.farmerCertPayload / admin 审核弹窗）
          return {
            type: String(m.type || ''),
            name: String(m.name || ''),
            url: String(m.url || '').slice(0, 512),
          };
        }),
      });
      const f = result.farmer;

      sweepTask.pushMessage(
        ctx.d,
        ctx.user.userId,
        'cert',
        '认证材料已提交',
        '「' + f.name + '」的助残农户认证材料已提交，运营会在 1 个工作日内完成审核。',
        { scope: 'merchant' }
      );
      // 运营端待审提醒：之前只有农户本人确认，运营只能主动刷新列表
      require('../adminRules').pushAdminMessage(
        ctx.d, 'cert', '新农户认证待审核',
        '「' + f.name + '」提交了认证材料，请及时审核。', '/farmer?certStatus=0',
        'cert-submit:' + f.farmerId + ':' + Number(f.submitTime || 0)
      );
      ctx.save();
      return rules.farmerCertPayload(ctx.d, ctx.user.userId);
    },
  },

  'GET /api/mp/farmer/income': {
    auth: 'mp',
    handle: function (ctx) {
      const own = farmerProfile.findByUserId(ctx.d, ctx.user.userId);
      const legacy = (ctx.d.farmerSelf &&
        Number(ctx.d.farmerSelf.userId) === Number(ctx.user.userId)) ? ctx.d.farmerSelf : null;
      const f = own || legacy || {};
      const summary = rules.farmerIncomeSummary(ctx.d, f.farmerId || 0);
      const pageSize = ctx.q.pageSize || 10;
      if (Number(f.certStatus) !== 1) {
        return {
          certified: false,
          summary: summary,
          list: [],
          total: 0,
          pageNum: 1,
          pageSize: pageSize,
          hasMore: false,
        };
      }
      let rows = ctx.d.farmerIncome.filter(function (r) { return r.farmerId === f.farmerId; });
      if (ctx.q.settleStatus !== undefined && ctx.q.settleStatus !== '' && ctx.q.settleStatus !== null) {
        rows = rows.filter(function (r) { return String(r.settleStatus) === String(ctx.q.settleStatus); });
      }
      const page = rules.paginate(rows, ctx.q.pageNum, pageSize);
      page.list = page.list.map(rules.farmerIncomeRow);
      return Object.assign({ certified: true, summary: summary, settleText: 'T+1 人工结算' }, page);
    },
  },

  /** 我的商品（购买曝光位时选素材用） */
  'GET /api/mp/farmer/goods': {
    auth: 'mp',
    handle: function (ctx) {
      const f = farmerProfile.findByUserId(ctx.d, ctx.user.userId) || { farmerId: 0 };
      const list = (ctx.d.goods || [])
        .filter(function (g) { return Number(g.farmerId) === Number(f.farmerId); })
        .map(function (g) {
          return {
            goodsId: g.goodsId, name: g.name, image: g.mainImage || '',
            priceFen: g.price, priceText: (Number(g.price || 0) / 100).toFixed(2),
            status: g.status, statusText: Number(g.status) === 1 ? '在售' : '已下架',
          };
        });
      return { list: list, total: list.length };
    },
  },

  'GET /api/mp/farmer/material-log': {
    auth: 'mp',
    handle: function (ctx) {
      const f = farmerProfile.findByUserId(ctx.d, ctx.user.userId) || { farmerId: 0 };
      // 直接查库（只读、按农户过滤），不把审计表整表读进快照
      // P2（2026-11-05）：分页参数由小程序端下发，触底加载下一页
      return require('../store').listMaterialLogs({
        farmerId: f.farmerId,
        pageNum: ctx.q.pageNum,
        pageSize: ctx.q.pageSize,
      }).then(function (pageData) {
        return {
          list: pageData.list.map(function (l) {
            const ts = l.time || Date.parse(l.createTime) || Date.now();
            return Object.assign({}, l, {
              materialTypeText: rules.materialTypeMeta(l.materialType).name,
              timeText: util.formatTime(ts, 'YYYY-MM-DD HH:mm'),
            });
          }),
          total: pageData.total,
          hasMore: !!pageData.hasMore,
          retentionHours: 24,
          materialDeleted: !!f.materialDeleted,
          certStatus: f.certStatus,
          notice: '认证材料属敏感个人信息，仅认证审核人员在审核期间可查看，且每次查看都会留痕。认证通过后 24 小时内自动删除。',
        };
      });
    },
  },

  /**
   * 我收藏的店铺（1105 会议：关爱即自动关注收藏，不再单独做关注/收藏按钮）
   *
   * 数据源就是「关爱他一下」写入的 follows：同一用户对同一农户只留一条，
   * followTime 为首次关爱时间。这里只下发店铺展示需要的脱敏字段。
   */
  'GET /api/mp/farmer/following': {
    auth: 'mp',
    handle: function (ctx) {
      const uid = Number(ctx.user.userId);
      const follows = (ctx.d.follows || [])
        .filter(function (x) { return Number(x.userId) === uid; })
        .sort(function (a, b) {
          return (Number(b.id) || 0) - (Number(a.id) || 0);
        });

      const all = follows.map(function (x) {
        const f = (ctx.d.farmers || []).filter(function (row) {
          return Number(row.farmerId) === Number(x.farmerId) && Number(row.certStatus) === 1;
        })[0];
        if (!f) return null;
        const goods = (ctx.d.goods || []).filter(function (g) {
          return Number(g.farmerId) === Number(f.farmerId) && Number(g.status) === 1;
        });
        const prices = goods.map(function (g) { return Number(g.price) || 0; })
          .filter(function (p) { return p > 0; });
        const cover = (goods.filter(function (g) { return g.mainImage; })[0] || {}).mainImage || '';
        return {
          farmerId: Number(f.farmerId),
          name: f.name || '',
          region: f.regionFull || f.region || '',
          disabilityType: f.disabilityType || '',
          disabilityLevel: Number(f.disabilityLevel || 0),
          disabilityText: rules.disabilityText(f.disabilityType, f.disabilityLevel),
          coverImage: cover,
          goodsCount: goods.length,
          minPriceFen: prices.length ? Math.min.apply(null, prices) : 0,
          followTime: Number(x.followTime || 0),
        };
      }).filter(Boolean);
      const pageSize = Math.min(50, Math.max(1, Number(ctx.q.pageSize || ctx.q.limit) || 20));
      const page = rules.paginate(all, ctx.q.pageNum || 1, pageSize);
      page.hasMore = Number(page.pageNum) * Number(page.pageSize) < Number(page.total);
      return page;
    },
  },

  'GET /api/mp/farmer/recent-views': {
    auth: 'mp',
    handle: async function (ctx) {
      const uid = Number(ctx.user.userId);
      const events = typeof store.listUserTrackEvents === 'function'
        ? await store.listUserTrackEvents(
          uid,
          /*
           * 只认真正的「进店/看货」事件。
           * page_view 也带 farmerId（商品列表/故事页），再算一遍会让同一访问
           * 被计成 2 次；store_view 与 goods_detail_view 已覆盖全部入口。
           */
          ['store_view', 'goods_detail_view'],
          Date.now() - 90 * 86400000,
          500
        )
        : [];
      const goodsById = {};
      (ctx.d.goods || []).forEach(function (g) { goodsById[Number(g.goodsId)] = g; });
      const byFarmer = {};
      events.forEach(function (event) {
        const params = event.params || {};
        let farmerId = Number(params.farmerId || 0);
        if (!farmerId && params.goodsId && goodsById[Number(params.goodsId)]) {
          farmerId = Number(goodsById[Number(params.goodsId)].farmerId || 0);
        }
        if (!farmerId) return;
        if (!byFarmer[farmerId]) {
          byFarmer[farmerId] = { farmerId: farmerId, viewedAt: event.ts || 0, viewCount: 0 };
        }
        byFarmer[farmerId].viewCount += 1;
        byFarmer[farmerId].viewedAt = Math.max(byFarmer[farmerId].viewedAt, Number(event.ts || 0));
      });

      const all = Object.keys(byFarmer).map(function (key) {
        const visit = byFarmer[key];
        const farmer = (ctx.d.farmers || []).filter(function (row) {
          return Number(row.farmerId) === Number(visit.farmerId) && Number(row.certStatus) === 1;
        })[0];
        if (!farmer) return null;
        // 「件在售」与商品列表/选品货架同口径：售罄的不算可买商品
        const goods = (ctx.d.goods || []).filter(function (g) {
          return Number(g.farmerId) === Number(farmer.farmerId) &&
            Number(g.status) === 1 && !rules.isSoldOut(ctx.d, g.goodsId);
        });
        const prices = goods.map(function (g) { return Number(g.price || 0); })
          .filter(function (price) { return price > 0; });
        return {
          farmerId: Number(farmer.farmerId),
          name: farmer.name || '',
          region: farmer.regionFull || farmer.region || '',
          disabilityText: rules.disabilityText(farmer.disabilityType, farmer.disabilityLevel),
          coverImage: (goods.filter(function (g) { return g.mainImage; })[0] || {}).mainImage || '',
          goodsCount: goods.length,
          minPriceFen: prices.length ? Math.min.apply(null, prices) : 0,
          viewedAt: visit.viewedAt,
          viewTimeText: util.formatTime(visit.viewedAt, 'YYYY-MM-DD HH:mm'),
          viewCount: visit.viewCount,
        };
      }).filter(Boolean).sort(function (a, b) {
        return Number(b.viewedAt) - Number(a.viewedAt);
      });

      const page = rules.paginate(
        all,
        ctx.q.pageNum || 1,
        Math.min(50, Math.max(1, Number(ctx.q.pageSize) || 20))
      );
      page.hasMore = Number(page.pageNum) * Number(page.pageSize) < Number(page.total);
      return page;
    },
  },
};

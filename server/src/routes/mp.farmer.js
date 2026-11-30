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
const regionUtil = require('../regionText');
const { bizError } = require('../http');

module.exports = {
  /* ---------------- 助残专区（买家可见） ---------------- */
  'GET /api/mp/farmer/list': {
    handle: function (ctx) {
      let list = ctx.d.farmers.filter(function (f) { return f.certStatus === 1; });
      if (ctx.q.disabilityType) {
        list = list.filter(function (f) { return f.disabilityType === ctx.q.disabilityType; });
      }
      const mapped = list.map(function (f) { return rules.farmerBrief(ctx.d, f); });
      return rules.paginate(mapped, ctx.q.pageNum, ctx.q.pageSize || 20);
    },
  },

  'GET /api/mp/farmer/detail': {
    handle: function (ctx) {
      const f = ctx.d.farmers.filter(function (x) { return String(x.farmerId) === String(ctx.q.farmerId); })[0];
      if (!f) throw bizError(40402, '农户不存在');
      const out = rules.farmerDetail(ctx.d, f);
      // 「谁支持了我」（二期 · 定向捐赠公示，脱敏）：店铺主页展示最近 10 位
      out.supporters = rules.farmerSupportersOf(ctx.d, f.farmerId, 10);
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
      const f = ctx.d.farmers.filter(function (x) { return x.enrollCode === code; })[0];
      if (!f) throw bizError(40402, '入驻码不存在，请核对后再输');
      const uid = Number(ctx.user.userId);
      if (Number(f.userId || 0) && Number(f.userId) !== uid) {
        throw bizError(40031, '该店铺已被认领，请联系平台重新发放入驻码');
      }
      const mine = ctx.d.farmers.filter(function (x) { return Number(x.userId || 0) === uid; })[0];
      if (mine && Number(mine.farmerId) !== Number(f.farmerId)) {
        throw bizError(40031, '你已认领过「' + mine.name + '」，一个微信号只能经营一家店');
      }
      f.userId = uid;
      f.contactName = f.contactName || ctx.user.nickname || '';
      ctx.save();
      return { farmerId: f.farmerId, name: f.name, certStatus: f.certStatus };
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
      const f = ctx.d.farmerSelf;
      if (!f || !f.farmerId) throw bizError(40030, '请先完成农户认证');
      const visible = !(ctx.q.visible === false || ctx.q.visible === 'false' || Number(ctx.q.visible) === 0);
      f.careListVisible = visible;
      (ctx.d.farmers || []).forEach(function (x) {
        if (Number(x.farmerId) === Number(f.farmerId)) x.careListVisible = visible;
      });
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
      const f = ctx.d.farmerSelf;

      if (!q.name || !String(q.name).trim()) throw bizError(40030, '请填写农户 / 农场名称');
      if (!q.contactName || !String(q.contactName).trim()) throw bizError(40030, '请填写联系人姓名');
      if (!/^1[3-9]\d{9}$/.test(String(q.phone || '').trim())) throw bizError(40030, '请填写正确的联系手机号');
      if (!q.regionText) throw bizError(40030, '请选择所在地区');
      if (rules.DISABILITY_TYPES.indexOf(q.disabilityType) < 0) throw bizError(40030, '请选择残疾类型');
      if (rules.MANAGE_TYPES.indexOf(q.manageType) < 0) throw bizError(40030, '请选择经营类型');
      if (!q.agreed) throw bizError(40030, '请先阅读并同意《认证信息采集与使用授权》');

      const uploaded = q.materials || [];
      const uploadedKeys = uploaded.map(function (m) { return m.type; });
      const missing = rules.FARMER_MATERIAL_TYPES.filter(function (t) {
        const need = t.required || (t.requiredForManageTypes || []).indexOf(q.manageType) > -1;
        return need && uploadedKeys.indexOf(t.key) < 0;
      });
      if (missing.length) throw bizError(40030, '请上传' + missing[0].name);

      f.name = String(q.name).trim();
      f.contactName = String(q.contactName).trim();
      f.phone = String(q.phone).trim();
      f.region = q.region || [];
      f.regionText = regionUtil.dedupeRegionText(q.regionText);
      f.disabilityType = q.disabilityType;
      f.manageType = q.manageType;
      f.certStatus = 0;
      f.submitTime = Date.now();
      f.certTime = 0;
      f.rejectReason = '';
      f.materialDeleted = false;
      f.materials = uploaded.map(function (m) {
        // P0 修复（2026-11-05）：材料从「只存文件名」改为存真实上传 url，
        // 运营端审核凭 url 看图（见 rules.farmerCertPayload / admin 审核弹窗）
        return {
          type: String(m.type || ''),
          name: String(m.name || ''),
          url: String(m.url || '').slice(0, 512),
          uploadTime: Date.now(),
        };
      });

      sweepTask.pushMessage(
        ctx.d,
        'cert',
        '认证材料已提交',
        '「' + f.name + '」的助残农户认证材料已提交，运营会在 1 个工作日内完成审核。'
      );
      ctx.save();
      return rules.farmerCertPayload(ctx.d);
    },
  },

  'GET /api/mp/farmer/income': {
    auth: 'mp',
    handle: function (ctx) {
      const f = ctx.d.farmerSelf;
      const summary = rules.farmerIncomeSummary(ctx.d);
      const pageSize = ctx.q.pageSize || 10;
      if (f.certStatus !== 1) {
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
      const f = ctx.d.farmerSelf;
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
      const f = ctx.d.farmerSelf;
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
};

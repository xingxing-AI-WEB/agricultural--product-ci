/** 农户管理（/admin/farmer/*） */

const adminRules = require('../../adminRules');
const rules = require('../../rules');
const util = require('../../util');
const upload = require('../../upload');
const merchantAccount = require('../../merchantAccount');
// 地区文本去重（直辖市省名市名同名 → 压成「天津市武清区」）。
// 注意本文件 create 分支里有个局部变量也叫 regionText，所以这里取名 regionUtil 避免遮蔽。
const regionUtil = require('../../regionText');
// 问题5：农户资金口径统一（累计带动增收 / 待结算走 farmer_income 台账，不再是档案静态字段）
const farmerFund = require('../../farmerFund');
const { bizError } = require('../../http');
const { num, str, effectiveCert, farmerRow, applyCertResult } = require('./_shared');
const { claim } = require('../../claim');

/**
 * 并发审核保护：把 cert_status 原子地抢占为目标值，抢不到就说明别人先审了。
 *
 * 快照模型下「读 certStatus → 判断 !==0 → 写」不是原子的：两个管理员同时审同一
 * 农户时，两个请求各自载入的快照里 certStatus 都还是 0，于是双双通过、状态被
 * 后提交的一方覆盖，操作日志也只会落一条（审计缺失）。
 * 这里用带条件的 UPDATE 让数据库来仲裁：只有一个请求能改到行。
 */
async function claimCert(ctx, cert, result) {
  const target = result === 1 ? 1 : 2;
  const isSelf = !!cert.isSelf;
  await claim({
    table: isSelf ? 'farmer_profiles' : 'farmers',
    pk: isSelf ? 'user_id' : 'farmer_id',
    id: Number(isSelf ? (ctx.d.farmerSelf && ctx.d.farmerSelf.userId) : cert.row.farmerId),
    expect: 'cert_status = 0',
    set: { cert_status: target },
    conflictCode: 40905,
    conflictMessage: '该农户已被其他管理员审核，请刷新',
  });
}

module.exports = {
  'GET /api/admin/farmer/summary': {
    auth: 'admin',
    perm: 'farmer:farmer:view',
    handle: function (ctx) {
      const d = ctx.d;
      const total = d.farmers.length;
      const certified = d.farmers.filter(function (f) { return effectiveCert(d, f.farmerId).certStatus === 1; }).length;
      const villages = {};
      d.farmers.forEach(function (f) { villages[f.regionFull] = 1; });
      /*
       * 问题5（核心财务 Bug）：「累计带动增收」原来看的是 farmers.incomeTotal
       * —— 农户档案上的静态字段（种子里写死 3865000 分这种），跟订单/结算完全不挂钩，
       * 所以后台资金、结算、商家钱款明细都查不到这笔钱，只有小程序农户中心能查到。
       * 现在统一走 farmerFund（farmer_income 台账这一份资金事实），三端同源。
       */
      const fund = farmerFund.platformSummary(d);
      return {
        total: total,
        villageCount: Object.keys(villages).length,
        certified: certified,
        certRate: total ? adminRules.round2((certified / total) * 100) : 0,
        incomeTotalFen: fund.incomeTotalFen,
        avgIncomeFen: total ? Math.round(fund.incomeTotalFen / total) : 0,
        // 问题5：待结算/待到账口径，与结算模块、小程序农户中心同源
        settledFen: fund.settledFen,
        pendingFen: fund.pendingFen,
        pending: d.farmers.filter(function (f) { return effectiveCert(d, f.farmerId).certStatus === 0; }).length,
      };
    },
  },

  'GET /api/admin/farmer/list': {
    auth: 'admin',
    perm: 'farmer:farmer:view',
    handle: function (ctx) {
      let list = ctx.d.farmers.slice();
      const certStatus = ctx.q.certStatus;
      if (certStatus !== undefined && certStatus !== '' && certStatus !== null && certStatus !== 'all') {
        list = list.filter(function (f) { return effectiveCert(ctx.d, f.farmerId).certStatus === num(certStatus); });
      }
      const keyword = str(ctx.q.keyword).trim();
      if (keyword) {
        list = list.filter(function (f) {
          return f.name.indexOf(keyword) > -1 || f.regionFull.indexOf(keyword) > -1;
        });
      }
      const mapped = list.map(function (f) { return farmerRow(ctx.d, f); });
      return rules.paginate(mapped, ctx.q.pageNum, num(ctx.q.pageSize, adminRules.BIZ.PAGE_SIZE));
    },
  },

  'GET /api/admin/farmer/detail': {
    auth: 'admin',
    perm: 'farmer:farmer:view',
    handle: function (ctx) {
      const d = ctx.d;
      const cert = effectiveCert(d, ctx.q.farmerId);
      const f = cert.row;
      const canViewMaterial = adminRules.hasPermission(d, ctx.admin, 'farmer:material:view');
      return {
        id: f.farmerId,
        name: cert.isSelf && f.name ? f.name : f.name,
        region: regionUtil.dedupeRegionText(f.regionFull || f.regionText || ''),
        disabilityType: f.disabilityType,
        manageType: f.businessType || f.manageType || '',
        goodsCount: d.goods.filter(function (g) { return g.farmerId === f.farmerId; }).length,
        incomeFen: farmerFund.overview(d, f.farmerId).incomeTotalFen,
        certStatus: cert.certStatus,
        submitTime: cert.submitTime ? util.formatTime(cert.submitTime, 'YYYY-MM-DD HH:mm:ss') : '',
        auditTime: cert.auditTime ? util.formatTime(cert.auditTime, 'YYYY-MM-DD HH:mm:ss') : '',
        auditReason: cert.auditReason || '',
        // 材料查看权：具备 farmer:material:view 时可见完整手机号，否则脱敏
        phone: canViewMaterial ? f.phone : adminRules.maskPhone(f.phone),
        materialDeleted: !!cert.materialDeleted,
        materialCount: (cert.materials || []).length,
        goods: d.goods
          .filter(function (g) { return g.farmerId === f.farmerId; })
          .map(function (g) {
            return { id: g.goodsId, name: g.name, priceFen: g.price, stock: g.stock, status: g.status };
          }),
        incomeList: (d.farmerIncome || [])
          .filter(function (r) { return String(r.farmerId) === String(f.farmerId); })
          .slice(0, 8)
          .map(function (r) {
            return { orderNo: r.orderNo, date: r.date, incomeFen: r.incomeFen };
          }),
      };
    },
  },

  /** 认证材料原图（敏感）：需 farmer:material:view，且每次访问落材料访问记录 */
  'GET /api/admin/farmer/material': {
    auth: 'admin',
    perm: 'farmer:material:view',
    handle: function (ctx) {
      const cert = effectiveCert(ctx.d, ctx.q.farmerId);
      if (cert.materialDeleted || !(cert.materials || []).length) {
        throw bizError(41001, '认证材料已按合规要求（通过/驳回后 24 小时内）删除或匿名化');
      }
      const hit = (cert.materials || []).filter(function (m) { return m.type === str(ctx.q.type); })[0];
      // 不再回落到第一份材料：运营点「食品资质」时若未上传，应明确报缺，而不是打开身份证
      if (!hit) throw bizError(41001, '该类型认证材料未上传或已按合规要求删除');
      adminRules.writeMaterialLog(ctx.d, ctx.admin, cert.row.farmerId, cert.row.name, hit.type);
      adminRules.writeOperationLog(ctx.d, ctx.admin, '农户管理', '查看认证材料', String(cert.row.farmerId), hit.name, {}, { type: hit.type });
      ctx.save();
      // P0 修复（2026-11-05）：材料已存真实上传 url（/uploads/...，静态托管直读），
      // 返回给运营端看图；旧版提交的材料没有 url，如实提示
      return {
        type: hit.type,
        name: hit.name,
        url: hit.url || '',
        legacy: !hit.url,
        note: hit.url ? '' : '该材料提交于旧版（仅存档名称），无图片',
      };
    },
  },

  'POST /api/admin/farmer/audit': {
    auth: 'admin',
    perm: 'farmer:farmer:audit',
    handle: async function (ctx) {
      const cert = effectiveCert(ctx.d, ctx.q.farmerId);
      if (cert.certStatus !== 0) throw bizError(40905, '该农户已审核，请刷新');
      const result = num(ctx.q.result);
      const reason = str(ctx.q.reason).trim();
      if (result !== 1 && result !== 2) throw bizError(40008, '审核结果只能是 1 通过 / 2 驳回');
      if (result === 2 && !reason) throw bizError(40008, '驳回原因必填');
      await claimCert(ctx, cert, result);

      const before = { certStatus: cert.certStatus };
      applyCertResult(ctx.d, cert, result, reason, ctx.admin);

      /**
       * 认证通过即开通商家后台账号（与门店审核共用 merchantAccount.openForSubject）。
       * 商家 = 门店 = 助残农户：这位农户已有直供门店时，账号会同时挂上 shopId 并复用
       * 同一个工号，绝不另开第二个 —— 两个工号会让结算与助残溯源不知道给谁。
       */
      const opened = result === 1
        ? merchantAccount.openForSubject(ctx.d, { farmerId: cert.row.farmerId }, ctx.admin)
        : null;

      adminRules.writeOperationLog(ctx.d, ctx.admin, '农户管理', result === 1 ? '审核通过' : '审核驳回',
        String(cert.row.farmerId), cert.row.name, before, { certStatus: result === 1 ? 1 : 2, reason: reason });
      adminRules.pushAdminMessage(ctx.d, 'cert',
        result === 1 ? '农户认证已通过' : '农户认证已驳回',
        cert.row.name + (result === 1
          ? ' · 商家工号 ' + opened.account + '，激活码 ' + opened.activateCode
            + '（' + util.formatTime(opened.activateExpireAt, 'YYYY-MM-DD HH:mm') + ' 前有效，请转交商家）'
          : ' · 驳回原因已通知农户'), '/farmer');
      ctx.save();
      return { farmerId: cert.row.farmerId, certStatus: result === 1 ? 1 : 2, merchantAccount: opened };
    },
  },

  /**
   * 代编辑故事文案（F 批次代发布）：农户不会写文案，运营代填后 C 端故事流直接消费。
   * 商品「代发布」本身已被商品编辑选农户覆盖（平台商品全部由运营代建），
   * 这里的真缺口只有 story —— 运营端此前完全不可编辑。
   */
  'GET /api/admin/farmer/story': {
    auth: 'admin',
    perm: 'farmer:farmer:view',
    handle: function (ctx) {
      const farmerId = num(ctx.q.farmerId);
      const f = (ctx.d.farmers || []).filter(function (x) { return x.farmerId === farmerId; })[0];
      if (!f) throw bizError(40400, '农户不存在');
      return { farmerId: farmerId, story: f.story || '' };
    },
  },

  'POST /api/admin/farmer/story': {
    auth: 'admin',
    perm: 'farmer:story:edit',
    handle: function (ctx) {
      const farmerId = num(ctx.q.farmerId);
      const f = (ctx.d.farmers || []).filter(function (x) { return x.farmerId === farmerId; })[0];
      if (!f) throw bizError(40400, '农户不存在');
      const story = str(ctx.q.story).trim();
      if (!story) throw bizError(40001, '请填写故事文案');
      if (story.length > 500) throw bizError(40001, '故事文案不能超过 500 字');
      const before = f.story || '';
      f.story = story;
      adminRules.writeOperationLog(ctx.d, ctx.admin, '农户管理', '代编辑故事',
        String(farmerId), f.name, { story: before }, { story: story });
      ctx.save();
      return { farmerId: farmerId, story: f.story };
    },
  },

  /**
   * 故事视频上传（竖版 mp4，raw 二进制直传）。
   * app.js 对该路径特判：请求体不按 JSON 解析，ctx.body 直接是 Buffer。
   * 返回 /uploads/xxx.mp4 相对路径，由 /api/admin/farmer/video 挂到具体农户。
   */
  'POST /api/admin/upload/video': {
    auth: 'admin',
    perm: 'farmer:story:edit',
    handle: function (ctx) {
      if (!Buffer.isBuffer(ctx.body)) throw bizError(40008, '视频上传需 raw 二进制请求体');
      /*
       * 需求11：上传失败必须**持久记录**成 failed 资产。
       * 否则前端那条会永远停在「待绑定」——用户以为传上去了，其实没有。
       * 失败落库后，运营端「短视频管理」里能看到「上传失败 + 原因」并阻断绑定。
       */
      let url;
      try {
        url = upload.saveVideo(str(ctx.q.name, 'video.mp4'), ctx.body);
      } catch (e) {
        try {
          require('../../videoAssets').registerUpload(ctx.d, {
            ok: false,
            failKind: 'upload',
            failReason: String((e && e.message) || '视频上传失败'),
            bizType: 'farmer',
            title: str(ctx.q.name, '故事视频'),
          });
          ctx.save();
        } catch (ignore) {
          // 落库失败不阻断错误上抛
        }
        throw bizError(40008, '视频上传失败：' + ((e && e.message) || '请稍后重试'));
      }
      adminRules.writeOperationLog(ctx.d, ctx.admin, '农户管理', '上传故事视频', '', str(ctx.q.name),
        {}, { url: url, bytes: ctx.body.length });
      ctx.save();
      return { url: url, bytes: ctx.body.length };
    },
  },

  /** 把上传好的视频挂到农户：feed 的 videoUrl/videoPoster/videoDurationSec 通道 */
  'POST /api/admin/farmer/video': {
    auth: 'admin',
    perm: 'farmer:story:edit',
    handle: function (ctx) {
      const farmerId = num(ctx.q.farmerId);
      const f = (ctx.d.farmers || []).filter(function (x) { return x.farmerId === farmerId; })[0];
      if (!f) throw bizError(40400, '农户不存在');
      const videoUrl = str(ctx.q.videoUrl).trim();
      if (!videoUrl) throw bizError(40001, '请先上传视频');
      const videoPoster = str(ctx.q.videoPoster).trim();
      const videoDurationSec = num(ctx.q.videoDurationSec, 0);
      const before = { videoUrl: f.videoUrl || '', videoPoster: f.videoPoster || '' };
      // 换视频时清理旧文件（外部地址 / 本目录外路径 removeByUrl 自动忽略）
      if (before.videoUrl && before.videoUrl !== videoUrl) upload.removeByUrl(before.videoUrl);
      f.videoUrl = videoUrl;
      f.videoPoster = videoPoster;
      f.videoDurationSec = videoDurationSec;
      /*
       * 需求11：把这条视频登记进短视频资产表（videoAssets），
       * 否则运营端「短视频管理」看不到它，上传失败也只能永远停在「待绑定」。
       * 这里成功挂载 = 已绑定到农户，状态直接给 ready（可发布）。
       */
      try {
        const videoAssets = require('../../videoAssets');
        videoAssets.registerUpload(ctx.d, {
          ok: true,
          bizType: 'farmer',
          bizId: farmerId,
          bizName: f.name || '',
          title: (f.name || '农户') + ' 的故事视频',
          videoUrl: videoUrl,
          coverUrl: videoPoster,
          durationSec: videoDurationSec,
        });
      } catch (e) {
        // 登记失败不阻断主流程（故事视频本身已保存），但记一条日志方便排查
        console.warn('[videoAssets] 登记故事视频失败：' + (e && e.message));
      }
      adminRules.writeOperationLog(ctx.d, ctx.admin, '农户管理', '配置故事视频', String(farmerId), f.name,
        before, { videoUrl: videoUrl, videoPoster: videoPoster, videoDurationSec: videoDurationSec });
      ctx.save();
      return { farmerId: farmerId, videoUrl: f.videoUrl, videoPoster: f.videoPoster, videoDurationSec: f.videoDurationSec };
    },
  },

  /**
   * 问题5：农户资金明细（累计带动增收 / 已结算 / 待结算）。
   *
   * 这条接口存在的意义就是**消除数据孤岛**：以前「累计带动增收」那笔钱只有小程序
   * 农户中心能查到，后台资金、结算、商家钱款明细都对不上。现在运营端点「查看」
   * 就能看到这笔待结算到底挂在哪些订单上，与结算模块用的是同一份 farmer_income 台账。
   */
  'GET /api/admin/farmer/fund': {
    auth: 'admin',
    perm: 'farmer:farmer:view',
    handle: function (ctx) {
      const farmerId = num(ctx.q.farmerId, 0);
      const overview = farmerFund.overview(ctx.d, farmerId);
      return {
        farmerId: overview.farmerId,
        incomeTotalFen: overview.incomeTotalFen,
        settledFen: overview.settledFen,
        pendingFen: overview.pendingFen,
        monthFen: overview.monthFen,
        orderCount: overview.orderCount,
        // 待结算明细：与结算模块 / 商家钱款明细同源，用于对账
        pendingItems: farmerFund.pendingItems(ctx.d, farmerId),
      };
    },
  },

  'GET /api/admin/farmer/export': {
    auth: 'admin',
    perm: 'farmer:farmer:export',
    handle: function (ctx) {
      adminRules.writeOperationLog(ctx.d, ctx.admin, '农户管理', '导出名单', '', '导出农户 ' + ctx.d.farmers.length + ' 条', {}, {});
      ctx.save();
      return {
        filename: '农户名单',
        header: ['农户名称', '所在地区', '帮扶类型', '在售商品', '累计增收(元)', '认证状态'],
        rows: ctx.d.farmers.map(function (f) {
          const row = farmerRow(ctx.d, f);
          return [
            row.name,
            row.region,
            row.disabilityType + ' · ' + row.manageType,
            row.goodsCount,
            (row.incomeFen / 100).toFixed(2),
            row.certStatus === 1 ? '已认证' : row.certStatus === 0 ? '待审核' : row.certStatus === 2 ? '已驳回' : '未入驻',
          ];
        }),
      };
    },
  },

  /* ---------------- 商家账号代建（二期）：运营最少 3 字段建档 + 入驻码认领 ---------------- */

  /**
   * 代建商家档案：名称 / 联系人 / 手机号必填，其余选填。
   * 代建即运营确认，certStatus 直接 1（免商家再走材料审核），生成 6 位入驻码；
   * 商家在小程序「农户中心」输码认领后，农户端看到的才是自己的店。
   */
  'POST /api/admin/farmer/create': {
    auth: 'admin',
    perm: 'farmer:farmer:view',
    handle: function (ctx) {
      const d = ctx.d;
      const q = ctx.q;
      const name = str(q.name).trim();
      const contactName = str(q.contactName).trim();
      const phone = str(q.phone).trim();
      if (!name) throw bizError(40030, '请填写商家名称');
      if (!contactName) throw bizError(40030, '请填写联系人姓名');
      if (!/^1[3-9]\d{9}$/.test(phone)) throw bizError(40030, '请填写正确的联系手机号');
      const regionText = regionUtil.dedupeRegionText(str(q.regionText).trim());
      if (d.farmers.some(function (f) { return f.name === name; })) {
        throw bizError(40031, '商家「' + name + '」已存在');
      }
      const farmerId = d.farmers.reduce(function (m, f) { return Math.max(m, Number(f.farmerId) || 0); }, 0) + 1;
      const rec = {
        farmerId: farmerId,
        name: name,
        contactName: contactName,
        phone: phone,
        region: [],
        regionText: regionText,
        regionFull: regionText,
        village: '',
        disabilityType: str(q.disabilityType || rules.DISABILITY_TYPES[0]),
        manageType: str(q.manageType || '种植'),
        businessType: str(q.businessType || '种植'),
        certStatus: 1,
        certTime: Date.now(),
        submitTime: Date.now(),
        rejectReason: '',
        materialDeleted: true,
        materials: [],
        incomeTotal: 0,
        idCardNo: '',
        disabilityCardNo: '',
        story: str(q.story || ''),
        enrollCode: genEnrollCode(d),
        userId: 0,
        createdBy: ctx.admin.adminId || 0,
      };
      d.farmers.push(rec);
      /**
       * 代建即运营确认（certStatus=1，免材料审核），所以商家后台账号在这里一并开通，
       * 与审核通过走同一个函数 —— 否则代建的商家仍然只能靠运营手建工号 + 线下发密码。
       */
      const opened = merchantAccount.openForSubject(d, { farmerId: farmerId }, ctx.admin);
      adminRules.writeOperationLog(d, ctx.admin, '农户管理', '代建商家账号',
        'farmer-' + farmerId, name + '（入驻码 ' + rec.enrollCode + '）', {}, {});
      ctx.save();
      return {
        farmerId: farmerId, name: name, enrollCode: rec.enrollCode,
        merchantAccount: opened,
      };
    },
  },

  /** 重置入驻码：clearOwner=1 时同时解绑当前认领人（换商家接手用） */
  'POST /api/admin/farmer/enroll-reset': {
    auth: 'admin',
    perm: 'farmer:farmer:view',
    handle: function (ctx) {
      const d = ctx.d;
      const cert = effectiveCert(d, ctx.q.farmerId);
      const f = cert.row;
      f.enrollCode = genEnrollCode(d);
      let unbound = false;
      if (num(ctx.q.clearOwner) === 1 && Number(f.userId || 0)) {
        f.userId = 0;
        unbound = true;
      }
      adminRules.writeOperationLog(d, ctx.admin, '农户管理', '重置商家入驻码',
        'farmer-' + f.farmerId, f.name + ' → ' + f.enrollCode + (unbound ? '（已解绑原认领人）' : ''), {}, {});
      ctx.save();
      return { farmerId: f.farmerId, enrollCode: f.enrollCode, unbound: unbound };
    },
  },
};

/** 6 位不撞码入驻码（数字，商家好念好输） */
function genEnrollCode(d) {
  for (let i = 0; i < 50; i++) {
    const code = String(100000 + Math.floor(Math.random() * 900000));
    if (!d.farmers.some(function (f) { return f.enrollCode === code; })) return code;
  }
  throw bizError(50000, '入驻码生成失败，请重试');
}

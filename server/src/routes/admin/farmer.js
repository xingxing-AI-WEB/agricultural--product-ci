/** 农户管理（/admin/farmer/*） */

const path = require('path');
const adminRules = require('../../adminRules');
const rules = require('../../rules');
const util = require('../../util');
const upload = require('../../upload');
const merchantAccount = require('../../merchantAccount');
const farmerProfile = require('../../farmerProfile');
const farmerQualifications = require('../../farmerQualifications');
const notify = require('../../notify');
// 地区文本去重（直辖市省名市名同名 → 压成「天津市武清区」）。
// 注意本文件 create 分支里有个局部变量也叫 regionText，所以这里取名 regionUtil 避免遮蔽。
const regionUtil = require('../../regionText');
// 问题5：农户资金口径统一（累计带动增收 / 待结算走 farmer_income 台账，不再是档案静态字段）
const farmerFund = require('../../farmerFund');
const { bizError } = require('../../http');
const { num, str, effectiveCert, farmerRow, applyCertResult } = require('./_shared');
const { claim } = require('../../claim');

/**
 * 资质存档视图：原图访问与认证材料同权限。
 *
 * 资质图属于敏感原件，只有具备 farmer:material:view 的账号才能拿到 fileUrl；
 * 否则只下发类型/有效期/状态等元数据，避免仅凭 farmer:farmer:view 绕过材料权限。
 */
function qualificationViewFor(ctx, row) {
  const view = farmerQualifications.view(row);
  if (!adminRules.hasPermission(ctx.d, ctx.admin, 'farmer:material:view')) {
    view.fileUrl = '';
    view.fileUrlHidden = true;
  }
  return view;
}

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
      const materialTypes = Array.from(new Set((cert.materials || []).map(function (m) {
        // 历史材料键 id_card 表示身份证正面；新提交统一使用 id_card_front / id_card_back。
        return String(m.type || '') === 'id_card' ? 'id_card_front' : String(m.type || '');
      }).filter(Boolean)));
      /*
       * 加工食品资质是合规存档：入驻材料转档 + 商家商品页上传的资质都要让运营看得到。
       * 转档在两个写入口完成（认证审核通过 / 商品保存），启动时也会对全量农户补一次；
       * 这里不能再 sync —— GET 里写库会造成并发重复转档与主键冲突。
       */
      const qualificationRows = (d.farmerQualifications || [])
        .filter(function (row) { return Number(row.farmerId) === Number(f.farmerId); })
        .sort(function (a, b) {
          return String(b.createTime || '').localeCompare(String(a.createTime || ''));
        });
      /*
       * 详情只读，不写材料访问日志。
       * 之前按「每张资质一张图」在这里落日志，运营每刷新一次详情就新增 N 条
       * 相同记录，无法区分真正的看图行为；改为在专用原图接口落日志。
       */
      const qualifications = qualificationRows.map(function (row) {
        return qualificationViewFor(ctx, row);
      });
      return {
        id: f.farmerId,
        name: cert.isSelf && f.name ? f.name : f.name,
        region: regionUtil.dedupeRegionText(f.regionFull || f.regionText || ''),
        disabilityType: f.disabilityType,
        disabilityLevel: Number(f.disabilityLevel || 0),
        disabilityText: rules.disabilityText(f.disabilityType, f.disabilityLevel),
        // 经营类型已删除；保留空串给老前端
        manageType: '',
        goodsCount: d.goods.filter(function (g) { return g.farmerId === f.farmerId; }).length,
        incomeFen: farmerFund.overview(d, f.farmerId).incomeTotalFen,
        certStatus: cert.certStatus,
        submitTime: cert.submitTime ? util.formatTime(cert.submitTime, 'YYYY-MM-DD HH:mm:ss') : '',
        auditTime: cert.auditTime ? util.formatTime(cert.auditTime, 'YYYY-MM-DD HH:mm:ss') : '',
        auditReason: cert.auditReason || '',
        // 材料查看权：具备 farmer:material:view 时可见完整手机号，否则脱敏
        // 脱敏开关（平台设置 sensitiveMask）为关时 maskPhone 会直接返回明文
        phone: canViewMaterial ? f.phone : adminRules.maskPhone(f.phone, d),
        materialDeleted: !!cert.materialDeleted,
        materialCount: (cert.materials || []).length,
        materialTypes: materialTypes,
        qualifications: qualifications,
        goods: d.goods
          .filter(function (g) { return g.farmerId === f.farmerId; })
          .map(function (g) {
            return { id: g.goodsId, name: g.name, priceFen: g.price, stock: g.stock, status: g.status };
          }),
        incomeList: (d.farmerIncome || [])
          .filter(function (r) { return String(r.farmerId) === String(f.farmerId); })
          .sort(function (a, b) {
            // 待结算的收益最需要运营关注，优先展示；其余按日期倒序。
            const pendingA = String(a.entryType || 'income') !== 'refund_reverse' &&
              Number(a.settleStatus || 0) === 0 ? 0 : 1;
            const pendingB = String(b.entryType || 'income') !== 'refund_reverse' &&
              Number(b.settleStatus || 0) === 0 ? 0 : 1;
            if (pendingA !== pendingB) return pendingA - pendingB;
            return String(b.date || '').localeCompare(String(a.date || ''));
          })
          .slice(0, 8)
          .map(function (r) {
            const entryType = String(r.entryType || 'income');
            const settleStatus = Number(r.settleStatus || 0);
            return {
              orderNo: r.orderNo,
              date: r.date,
              incomeFen: r.incomeFen,
              entryType: entryType,
              settleStatus: settleStatus,
              settleStatusText: entryType === 'refund_reverse'
                ? '退款回冲'
                : settleStatus === 1 ? '已结算' : '待结算',
            };
          }),
      };
    },
  },

  /**
   * 加工食品资质复核：商家在商品页新上传的资质默认 pending，
   * 只有运营在这里审核通过后，商品才满足「加工食品需有效资质」的上架条件。
   */
  'POST /api/admin/farmer/qualification/audit': {
    auth: 'admin',
    perm: 'farmer:farmer:audit',
    handle: async function (ctx) {
      const row = farmerQualifications.find(ctx.d, num(ctx.q.qualificationId));
      if (!row) throw bizError(40007, '资质存档不存在');
      if (row.status !== farmerQualifications.STATUS.PENDING) {
        throw bizError(40030, '该资质已审核，请刷新');
      }
      const result = num(ctx.q.result);
      const reason = str(ctx.q.reason).trim();
      if (result !== 1 && result !== 2) throw bizError(40008, '审核结果只能是 1 通过 / 2 驳回');
      if (result === 2 && !reason) throw bizError(40008, '驳回原因必填');

      const before = { status: row.status };
      const now = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      const reviewedBy = Number(ctx.admin && ctx.admin.adminId || 0);
      /*
       * 与农户认证审核同一套并发保护：快照里的 row.status 都是 pending 时，
       * 两个管理员会各写各的结果。用条件 UPDATE 原子抢占，后提交的一方 40030。
       */
      await claim({
        table: 'farmer_qualifications',
        pk: 'qualification_id',
        id: Number(row.qualificationId),
        expect: "status = 'pending'",
        set: {
          status: result === 1 ? farmerQualifications.STATUS.APPROVED : farmerQualifications.STATUS.REJECTED,
          reviewed_by: reviewedBy,
          review_time: now,
          update_time: now,
        },
        conflictCode: 40030,
        conflictMessage: '该资质已审核，请刷新',
      });
      row.status = result === 1 ? farmerQualifications.STATUS.APPROVED : farmerQualifications.STATUS.REJECTED;
      row.reviewedBy = reviewedBy;
      row.reviewTime = now;
      row.updateTime = now;

      const farmer = (ctx.d.farmers || []).filter(function (f) {
        return Number(f.farmerId) === Number(row.farmerId);
      })[0] || (ctx.d.farmerSelf && Number(ctx.d.farmerSelf.farmerId) === Number(row.farmerId)
        ? ctx.d.farmerSelf : null);
      const ownerUserId = farmer ? Number(farmer.userId || 0) : 0;
      adminRules.writeOperationLog(ctx.d, ctx.admin, '农户管理',
        result === 1 ? '食品资质审核通过' : '食品资质审核驳回',
        String(row.qualificationId), (row.fileName || row.typeCode) + ' · 农户 ' + row.farmerId,
        before, { status: row.status, reason: reason });
      notify.push(ctx.d, ownerUserId, notify.TYPE.CERT,
        result === 1 ? '食品资质审核通过' : '食品资质审核未通过',
        result === 1
          ? '您上传的加工食品资质已通过审核，可继续提交加工食品商品上架。'
          : '您上传的加工食品资质未通过：' + reason + '。请重新上传有效资质。',
        { scope: 'merchant', noticeKey: 'qualification:' + row.qualificationId + ':' + result });
      const out = qualificationViewFor(ctx, row);
      if (out.fileUrl) {
        adminRules.writeMaterialLog(ctx.d, ctx.admin, row.farmerId,
          farmer ? farmer.name : '', row.typeCode || 'food_license',
          '食品资质审核 #' + row.qualificationId);
      }
      ctx.save();
      return out;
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
      const requestedType = str(ctx.q.type);
      const aliases = requestedType === 'id_card_front'
        ? ['id_card_front', 'id_card']
        : [requestedType];
      const hit = (cert.materials || []).filter(function (m) {
        return aliases.indexOf(m.type) > -1;
      })[0];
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
  /** 加工食品资质原图：只有真正点开看图才落材料访问日志 */
  'GET /api/admin/farmer/qualification/material': {
    auth: 'admin',
    perm: 'farmer:material:view',
    handle: function (ctx) {
      const row = farmerQualifications.find(ctx.d, num(ctx.q.qualificationId));
      if (!row || !row.fileUrl) throw bizError(41001, '该资质未上传原图或已归档');
      const farmer = (ctx.d.farmers || []).filter(function (f) {
        return Number(f.farmerId) === Number(row.farmerId);
      })[0] || (ctx.d.farmerSelf && Number(ctx.d.farmerSelf.farmerId) === Number(row.farmerId)
        ? ctx.d.farmerSelf : null);
      adminRules.writeMaterialLog(ctx.d, ctx.admin, row.farmerId,
        farmer ? farmer.name : '', row.typeCode || 'food_license',
        '加工食品资质复核 #' + row.qualificationId);
      ctx.save();
      return {
        type: row.typeCode || 'food_license',
        name: row.fileName || '加工食品资质',
        url: row.fileUrl,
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
       * 认证通过即开通商家后台账号（与店铺审核共用 merchantAccount.openForSubject）。
       * 商家 = 店铺 = 助残农户：这位农户已有直供店铺时，账号会同时挂上 shopId 并复用
       * 同一个工号，绝不另开第二个 —— 两个工号会让结算与助残溯源不知道给谁。
       */
      // 审核通过先建店：商家账号要同时挂 farmerId+shopId，结算也要求 shopId 存在
      const shop = result === 1 ? farmerProfile.createShopForFarmer(ctx.d, cert.row) : null;
      if (result === 1) farmerQualifications.syncFromFarmerMaterials(ctx.d, cert.row);
      const opened = result === 1
        ? merchantAccount.openForSubject(ctx.d, { farmerId: cert.row.farmerId }, ctx.admin)
        : null;

      adminRules.writeOperationLog(ctx.d, ctx.admin, '农户管理', result === 1 ? '审核通过' : '审核驳回',
        String(cert.row.farmerId), cert.row.name, before, { certStatus: result === 1 ? 1 : 2, reason: reason });
      // 没有绑定小程序账号的农户收不到站内信，运营提示不能写成「已通知」
      const notifyUserId = Number(
        (cert.row && cert.row.userId) ||
        (cert.isSelf && ctx.d.farmerSelf && ctx.d.farmerSelf.userId) || 0
      );
      adminRules.pushAdminMessage(ctx.d, 'cert',
        result === 1 ? '农户入驻审核已通过' : '农户入驻审核未通过',
        cert.row.name + (result === 1
          ? ' · 商家工号 ' + opened.account + '，激活码 ' + opened.activateCode
            + '（' + util.formatTime(opened.activateExpireAt, 'YYYY-MM-DD HH:mm') + ' 前有效，请转交商家）'
          : (notifyUserId ? ' · 驳回原因已通知农户' : ' · 该农户未绑定小程序账号，站内信未发送')), '/farmer',
        'cert-audit:' + cert.row.farmerId + ':' + result);
      ctx.save();
      return {
        farmerId: cert.row.farmerId,
        certStatus: result === 1 ? 1 : 2,
        shopId: shop ? shop.shopId : 0,
        merchantAccount: opened,
      };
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
    handle: async function (ctx) {
      /*
       * 2026-11-26：接受流式产物或旧 raw Buffer。
       * 流式分支用 rename 接管临时文件，全程不把视频读进内存。
       */
      const staged = ctx.body && ctx.body.path && typeof ctx.body.cleanup === 'function' ? ctx.body : null;
      if (!staged && !Buffer.isBuffer(ctx.body)) {
        throw bizError(40008, '视频上传需 raw 二进制请求体');
      }
      const sourceBytes = staged ? staged.bytes : ctx.body.length;
      const rawBody = staged ? null : ctx.body;
      ctx.body = null;
      const name = str(ctx.q.name, 'video.mp4');

      /*
       * 两种路径都收敛成「本地绝对路径」，再统一走 publishAndCleanup 推到 OSS / 转成相对 URL。
       *
       * 需求11（并入自 d-wip）：上传/落盘失败必须**持久记录**成 failed 资产，
       * 否则运营端「短视频管理」里那条会永远停在「待绑定」——用户以为传上去了，其实没有。
       * 这里用 try 只包住「落盘 + 发布」这一段：C 的流式改造与失败登记互不冲突，
       * 失败态落库在抛出之前完成，成功态由调用方（farmer/video 挂载链路）登记 ready。
       */
      let url;
      try {
        const localFile = staged
          ? require('path').join(upload.ROOT, (await upload.adoptFarmerVideo(name, staged.path, staged.bytes))
              .replace(/^\/uploads\//, ''))
          : await upload.saveVideo(name, rawBody);

        const key = 'farmer-videos/' + path.basename(localFile);
        url = await upload.publishAndCleanup(localFile, key, 'video/mp4');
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
        {}, { url: url, bytes: sourceBytes });
      ctx.save();
      return { url: url, bytes: sourceBytes };
    },
  },

  /**
   * 兼容接口：把上传好的视频挂到农户（旧链路）。
   *
   * 2026-11-26（待办 ②）：收敛到 story_videos。
   *
   * 老实现直接写 farmers.video_url 三列，绕开了 story_videos 的转码队列与状态机，
   * 是剩余「状态不一致」的来源之一（同一段视频在两套数据里各有一套状态）。
   *
   * 现在：仍然写 farmers 投影（C 端 feed 与小程序历史版本仍读这三列，不能断），
   * 但同时**创建一条 story_videos 记录并直接置为 published**，让短视频内容页
   * 能看到它、能下线、能统计。这样两套数据不再是两个事实来源，
   * story_videos 成为唯一事实，farmers 三列只是投影。
   *
   * 保留该接口本身是刻意的：旧脚本与未升级的客户端仍在调它，贸然删除会断链。
   * 但它已不再产生「只有 farmers 有、story_videos 没有」的孤儿视频。
   */
  'POST /api/admin/farmer/video': {
    auth: 'admin',
    perm: 'farmer:story:edit',
    handle: async function (ctx) {
      const farmerId = num(ctx.q.farmerId);
      const f = (ctx.d.farmers || []).filter(function (x) { return x.farmerId === farmerId; })[0];
      if (!f) throw bizError(40400, '农户不存在');
      const videoUrl = str(ctx.q.videoUrl).trim();
      if (!videoUrl) throw bizError(40001, '请先上传视频');
      const videoPoster = str(ctx.q.videoPoster).trim();
      const videoDurationSec = num(ctx.q.videoDurationSec, 0);
      const before = { videoUrl: f.videoUrl || '', videoPoster: f.videoPoster || '' };

      // 投影：C 端 feed 仍读这三列（不动）
      if (before.videoUrl && before.videoUrl !== videoUrl) upload.removeByUrl(before.videoUrl);
      f.videoUrl = videoUrl;
      f.videoPoster = videoPoster;
      f.videoDurationSec = videoDurationSec;

      /*
       * 同步进 story_videos，避免出现「两套数据两套状态」。
       * 若该农户已有一条指向同一 videoUrl 的 story_videos 记录，就复用而不是重复建，
       * 保证幂等；否则新建并直接 published（老链路语义就是「配好即上线」）。
       *
       * 说明：老链路不转码，因此新记录的 videoUrl 直接取原片地址，errorMessage
       * 标注来源，便于运营在短视频内容页看出「这条是旧接口进来的、没有转码」。
       */
      const storyVideos = require('../../storyVideos');
      const shop = (ctx.d.shops || []).filter(function (s) {
        return Number(s.farmerId) === farmerId;
      })[0];
      const now = require('../../util').formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
      const existing = storyVideos.rowsOf(ctx.d).filter(function (row) {
        return Number(row.farmerId) === farmerId && row.videoUrl === videoUrl;
      })[0];

      let storyVideoId = 0;
      if (existing) {
        existing.status = storyVideos.STATUS.PUBLISHED;
        existing.enabled = true;
        existing.publishTime = existing.publishTime || Date.now();
        if (videoDurationSec) existing.durationSec = videoDurationSec;
        if (videoPoster) existing.posterUrl = videoPoster;
        existing.updateTime = now;
        storyVideoId = existing.storyVideoId;
      } else {
        storyVideoId = storyVideos.nextId(ctx.d);
        storyVideos.rowsOf(ctx.d).unshift({
          storyVideoId: storyVideoId,
          farmerId: farmerId,
          shopId: shop ? Number(shop.shopId) || 0 : 0,
          goodsId: 0,
          primaryGoodsId: 0,
          scopeType: 'farmer_story',
          displayName: (f.name || '') + '的小店',
          title: f.name || '',
          description: '',
          sourceName: '',
          sourceUrl: videoUrl,
          videoUrl: videoUrl,
          posterUrl: videoPoster,
          durationSec: videoDurationSec,
          width: 0,
          height: 0,
          bytes: 0,
          status: storyVideos.STATUS.PUBLISHED,
          enabled: true,
          sort: 0,
          errorMessage: '由旧接口「挂载故事视频」写入：未转码，直接使用原片',
          attemptCount: 0,
          leaseUntil: 0,
          uploadAdminId: Number(ctx.admin.adminId || ctx.admin.id || 0),
          uploadAdminName: ctx.admin.name || '',
          publishTime: Date.now(),
          createTime: now,
          updateTime: now,
        });
      }

      /*
       * 需求11（并入自 d-wip）：把这条视频登记进短视频资产表（videoAssets），
       * 否则运营端「短视频管理」看不到它，上传失败也只能永远停在「待绑定」。
       * 这里成功挂载 = 已绑定到农户，状态给 uploaded（待绑定→可发布由确认转码/发布推进）。
       *
       * 与 C 的 story_videos 收敛并不冲突：story_videos 是「能上线的内容」唯一事实，
       * videoAssets 是「上传/转码生命周期」台账，两者按 videoUrl 对齐，
       * 运营端短视频页看到的是 asset 行，C 端 feed 读 farmers 投影，中间由 story_videos 承接。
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
        before, { videoUrl: videoUrl, videoPoster: videoPoster, videoDurationSec: videoDurationSec, storyVideoId: storyVideoId });
      ctx.save();
      return {
        farmerId: farmerId,
        videoUrl: f.videoUrl,
        videoPoster: f.videoPoster,
        videoDurationSec: f.videoDurationSec,
        storyVideoId: storyVideoId,
      };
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
        header: ['农户名称', '所在地区', '残疾类型/等级', '在售商品', '累计增收(元)', '认证状态'],
        rows: ctx.d.farmers.map(function (f) {
          const row = farmerRow(ctx.d, f);
          return [
            row.name,
            row.region,
            row.disabilityText,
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
    perm: 'farmer:farmer:save',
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
        region: regionText,
        regionJson: [],
        regionText: regionText,
        regionFull: regionText,
        village: '',
        disabilityType: str(q.disabilityType || rules.DISABILITY_TYPES[0]),
        disabilityLevel: num(q.disabilityLevel, 0),
        // 经营类型已删除：只留空列兼容历史
        businessType: '',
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
       * 先建店再开账号：账号要同时挂 farmerId+shopId，结算也要求 shopId 存在。
       */
      const shop = farmerProfile.createShopForFarmer(d, rec);
      const opened = merchantAccount.openForSubject(d, { farmerId: farmerId }, ctx.admin);
      adminRules.writeOperationLog(d, ctx.admin, '农户管理', '代建商家账号',
        'farmer-' + farmerId, name + '（入驻码 ' + rec.enrollCode + '）', {}, {});
      ctx.save();
      return {
        farmerId: farmerId, name: name, enrollCode: rec.enrollCode,
        shopId: shop ? shop.shopId : 0,
        merchantAccount: opened,
      };
    },
  },

  /**
   * 重置入驻码：clearOwner=1 时同时解绑当前认领人（换商家接手用）
   *
   * 注意落库行：`effectiveCert().row` 在「历史单例 farmerSelf」场景下是
   * `Object.assign({}, 种子行, ...)` 生成的**副本**，往上写 userId 不会落库 ——
   * 这正是「解绑点了没反应、商家版一直卡在待确认」的原因。这里一律写真实行。
   */
  'POST /api/admin/farmer/enroll-reset': {
    auth: 'admin',
    perm: 'farmer:farmer:save',
    handle: function (ctx) {
      const d = ctx.d;
      const cert = effectiveCert(d, ctx.q.farmerId);
      const f = cert.row;
      const real = farmerProfile.findById(d, f.farmerId) || f;
      real.enrollCode = genEnrollCode(d);
      const ownerUid = Number(real.userId || 0);
      let unbound = false;
      if (num(ctx.q.clearOwner) === 1) {
        if (ownerUid) {
          real.userId = 0;
          unbound = true;
        }
        // 同一农户的历史单例绑定、门店归属人都是同一个人，换人接手时一并清
        const self = d.farmerSelf;
        if (self && (Number(self.farmerId) === Number(real.farmerId) ||
            (ownerUid && Number(self.userId) === ownerUid))) {
          if (Number(self.userId || 0)) unbound = true;
          self.userId = 0;
          self.certStatus = -1;
        }
        (d.shops || []).forEach(function (s) {
          if (Number(s.farmerId) === Number(real.farmerId)) s.ownerUserId = 0;
        });
      }
      adminRules.writeOperationLog(d, ctx.admin, '农户管理', '重置商家入驻码',
        'farmer-' + real.farmerId, real.name + ' → ' + real.enrollCode + (unbound ? '（已解绑原认领人）' : ''), {}, {});
      ctx.save();
      return { farmerId: real.farmerId, enrollCode: real.enrollCode, unbound: unbound };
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

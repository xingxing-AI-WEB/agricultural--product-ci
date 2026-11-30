/** 运营端路由共用工具 */

const adminRules = require('../../adminRules');
const notify = require('../../notify');
const rules = require('../../rules');
/* 证件材料审核通过后要真删文件，不只是删记录（审计 005） */
const upload = require('../../upload');
const farmerProfile = require('../../farmerProfile');
const regionUtil = require('../../regionText');
// 问题5：农户资金口径统一（累计带动增收走 farmer_income 台账，不再是档案静态字段）
const farmerFund = require('../../farmerFund');


/**
 * 入驻/认证结果通知：同一农户同一结果只推一条（重复审核/重试不叠加）。
 *
 * 同时写两个端：
 *   - user：申请人平时在「我的 → 消息中心」查看（审核时还没进商家端，只看商家消息等于看不到）；
 *   - merchant：认证通过后进入商家工作台，在「商家消息」也能看到同一条结果。
 * 两个 scope 各自独立未读，不会互相清红点。
 */
/**
 * 审核通过后的下一步：认证建店用的是平台默认运费（3 元），
 * 商家直接上架就会按这个数收买家的钱，所以站内信先把人引到店铺设置。
 */
const SHOP_SETUP_HINT = '上架商品前请先到「店铺设置」确认运费和起送价，否则会按平台默认运费出售。';

function notifyCert(d, userId, farmerId, status, content) {
  const title = status === 1 ? '农户入驻审核已通过' : '农户入驻审核未通过';
  const key = Number(farmerId || 0) + ':' + Number(status || 0);
  notify.push(d, userId, notify.TYPE.CERT, title, content,
    { noticeKey: 'cert-user:' + key, scope: 'user' });
  notify.push(d, userId, notify.TYPE.CERT, title, content,
    { noticeKey: 'cert-merchant:' + key, scope: 'merchant' });
}
const { bizError } = require('../../http');

/** 取第 n 个参数（保留 mock 的 num/str 语义） */
function num(v, def) {
  const n = Number(v);
  return Number.isFinite(n) ? n : (def === undefined ? 0 : def);
}

function str(v, def) {
  return v === undefined || v === null ? (def === undefined ? '' : def) : String(v);
}

/** 已认证农户行（C 端提交的认证会覆盖同 id 的种子状态，实现跨端联动） */
function effectiveCert(d, farmerId) {
  const self = d.farmerSelf;
  if (self && String(self.farmerId) === String(farmerId) && self.certStatus > -1) {
    return {
      row: Object.assign({}, d.farmers.filter(function (f) {
        return String(f.farmerId) === String(farmerId);
      })[0], {
        name: self.name || '',
        phone: self.phone || '',
        regionFull: regionUtil.dedupeRegionText(self.regionText || ''),
      }),
      isSelf: true,
      certStatus: self.certStatus,
      submitTime: self.submitTime,
      auditTime: self.certTime,
      auditReason: self.rejectReason,
      materialDeleted: self.materialDeleted,
      materials: self.materials || [],
    };
  }
  const row = d.farmers.filter(function (f) { return String(f.farmerId) === String(farmerId); })[0];
  if (!row) throw bizError(40007, '农户不存在');
  const meta = d.farmerMaterials.filter(function (m) { return String(m.farmerId) === String(farmerId); })[0] || {};
  return {
    row: row,
    isSelf: false,
    certStatus: row.certStatus,
    submitTime: meta.submitTime || 0,
    auditTime: meta.auditTime || 0,
    auditReason: meta.auditReason || '',
    materialDeleted: !!meta.materialDeleted,
    materials: meta.materials || [],
    meta: meta,
  };
}

/** 农户列表行（脱敏） */
function farmerRow(d, f) {
  const cert = effectiveCert(d, f.farmerId);
  return {
    id: f.farmerId,
    name: cert.isSelf && cert.row.name ? cert.row.name : f.name,
    region: regionUtil.dedupeRegionText(f.regionFull || ''),
    disabilityType: f.disabilityType,
    disabilityLevel: Number(f.disabilityLevel || 0),
    disabilityText: rules.disabilityText(f.disabilityType, f.disabilityLevel),
    // 经营类型已删除；保留空串给老前端，避免 undefined
    manageType: '',
    goodsCount: d.goods.filter(function (g) { return g.farmerId === f.farmerId; }).length,
    // 问题5：累计带动增收走 farmer_income 台账（farmerFund），与结算模块同源；
    // 不再读 farmers.incomeTotal 那个种子里写死的静态字段，否则后台查不到这笔钱
    incomeFen: farmerFund.overview(d, f.farmerId).incomeTotalFen,
    certStatus: cert.certStatus,
    submitTime: cert.submitTime ? require('../../util').formatTime(cert.submitTime, 'YYYY-MM-DD HH:mm:ss') : '',
    auditTime: cert.auditTime ? require('../../util').formatTime(cert.auditTime, 'YYYY-MM-DD HH:mm:ss') : '',
    auditReason: cert.auditReason || '',
    /*
     * 列表也要下发实际存在的材料类型：
     * 之前列表页拿不到，就按「全部类型」逐个拉原图，没上传的类型各弹一次
     * 「该类型认证材料未上传」—— 4 个错误 toast 叠在材料弹窗上。
     * 现在只请求真正存在的类型；已删除/未上传的类型由弹窗自己显示占位。
     */
    materialTypes: Array.from(new Set((cert.materials || []).map(function (m) {
      return String(m.type || '') === 'id_card' ? 'id_card_front' : String(m.type || '');
    }).filter(Boolean))),
    /*
     * 账号绑定与门店存在性：运营要能一眼看出「已认证但没门店」的异常态
     * （C 端会显示「商家资料待确认 / 入驻资料已提交，店铺尚未开通」），
     * 也需要在列表上直接解绑误绑的微信账号。
     */
    boundUserId: Number(
      f.userId ||
      (cert.isSelf && d.farmerSelf ? d.farmerSelf.userId : 0) ||
      0
    ),
    hasShop: !!(require('../../farmerProfile').shopOfFarmer(d, f.farmerId)),
  };
}

/** 写入审核结果（同时落 C 端 farmerSelf 与运营端 farmerMaterials） */
function applyCertResult(d, cert, result, reason, admin) {
  const now = Date.now();
  if (cert.isSelf) {
    const f = d.farmerSelf;
    f.certStatus = result === 1 ? 1 : 2;
    f.certTime = now;
    f.rejectReason = result === 2 ? reason : '';
    if (result === 1) {
      // 身份证/残疾证属敏感证件，审核后删除；食品/合作社/村委会/政府证明是合规凭证，保留存档
      const keep = function (m) { return farmerProfile.KEEP_AFTER_APPROVE.indexOf(m.type) > -1; };
      const removed = (f.materials || []).filter(function (m) { return !keep(m); });
      f.materials = (f.materials || []).filter(keep);
      f.materialDeleted = true;
      removed.forEach(function (m, i) {
        /*
         * 合规红线（2026-11-20 审计 005）：通过后必须删掉证件文件本身，
         * 不只是删记录。原来只过滤 materials，身份证照片仍躺在磁盘上，
         * 而 /uploads/* 先于鉴权直出 —— 与「24 小时内删除」的承诺直接矛盾。
         */
        if (m && m.url) upload.removeByUrl(m.url);
        const log = adminRules.writeMaterialLog(d, admin, f.farmerId, f.name, m.type);
        log.time = now - i * 60 * 1000;
      });
      notifyCert(d, f.userId, f.farmerId, 1, '「' + f.name + '」的农户入驻审核已通过，店铺与商家能力已开通。' +
        SHOP_SETUP_HINT + '身份证/残疾证材料已按合规要求删除，资质/证明已存档。');
    } else {
      notifyCert(d, f.userId, f.farmerId, 2, '「' + f.name + '」的农户入驻审核未通过：' + reason + '。请补充材料后重新提交。');
    }
    return;
  }
  const row = cert.row;
  const meta = cert.meta;
  row.certStatus = result === 1 ? 1 : 2;
  if (meta) {
    meta.certStatus = row.certStatus;
    meta.auditTime = now;
    meta.auditReason = result === 2 ? reason : '';
    if (result === 1) {
      const keep = function (m) { return farmerProfile.KEEP_AFTER_APPROVE.indexOf(m.type) > -1; };
      (meta.materials || []).forEach(function (m) {
        if (keep(m)) return;
        /* 同上：删记录的同时必须删文件，否则证件照仍可被直接访问 */
        if (m && m.url) upload.removeByUrl(m.url);
        adminRules.writeMaterialLog(d, admin, row.farmerId, row.name, m.type);
      });
      meta.materials = (meta.materials || []).filter(keep);
      meta.materialDeleted = true;
    }
  }
  /*
   * 多农户（非 farmerSelf）也必须通知到本人：
   * 这是真实入驻用户，不是演示单例；之前只更新状态，运营消息却写「已通知农户」。
   */
  if (Number(row.userId || 0)) {
    notifyCert(
      d, row.userId, row.farmerId, result,
      result === 1
        ? '「' + row.name + '」的农户入驻审核已通过，店铺与商家能力已开通。' + SHOP_SETUP_HINT
        : '「' + row.name + '」的农户入驻审核未通过：' + (reason || '材料不符合要求') + '。请补充材料后重新提交。'
    );
  }
}

module.exports = {
  num, str, effectiveCert, farmerRow, applyCertResult, adminRules, rules,
};

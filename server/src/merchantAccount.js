/**
 * 商家后台账号开通（商家 = 店铺 = 助残农户）
 *
 * 平台口径只有一种商家：一位助残农户、它的直供店铺、以及挂在它们名下的商品，
 * 是同一个人的三面。所以「开通商家账号」必须只有一个入口、产出一个账号 ——
 * 早期店铺审核建一个工号、农户认证再建一个工号，同一家店就会出现两套归属，
 * 结算与助残溯源到底给谁全都对不上。
 *
 * 归属仍然只有两列（不引入第三套模型，见 merchantScope.js）：
 *   shopId   → 店铺侧数据域（商品/订单/发货）
 *   farmerId → 农户侧数据域（爱心值/捐赠/勋章）
 * 能同时解析出来就同时写，一条链路的两个面都通。
 *
 * 口令规则：开通时 **不落密码**。
 * 商家账号原本靠线下口头发放的 123456，等于任何人都能登进别人家的店；
 * 改成一次性激活码，由商家自己设密码，密码全程不经过运营的手。
 */

const crypto = require('crypto');

const MERCHANT_ROLE = 'AU';

/** 激活码有效期：7 天。超时由运营重发，不给永久后门 */
const ACTIVATE_TTL_MS = parseInt(process.env.XZ_ACTIVATE_TTL_DAYS, 10)
  ? parseInt(process.env.XZ_ACTIVATE_TTL_DAYS, 10) * 24 * 3600 * 1000
  : 7 * 24 * 3600 * 1000;

/** 24 位十六进制：随机足够长，不做尝试计数也不算门缝 */
function genActivateCode() {
  return crypto.randomBytes(12).toString('hex');
}

/** 是否还没设过密码（未激活） */
function isUnactivated(admin) {
  return !!admin && !admin.password;
}

function shopById(d, shopId) {
  if (!shopId) return null;
  return (d.shops || []).filter(function (s) { return Number(s.shopId) === Number(shopId); })[0] || null;
}

function farmerById(d, farmerId) {
  if (!farmerId) return null;
  return (d.farmers || []).filter(function (f) { return Number(f.farmerId) === Number(farmerId); })[0] || null;
}

/**
 * 解析主体两侧的归属。
 * 店铺没显式关联农户时，按「本店商品挂得最多的那位农户」兜底（口径同 merchantScope.farmerOf），
 * 这正是「上商品的就是商家」—— 商品是商家身份最硬的证据。
 */
function resolveSubject(d, opts) {
  let shop = shopById(d, opts.shopId);
  let farmer = farmerById(d, opts.farmerId);
  if (shop && !farmer) farmer = farmerById(d, shop.farmerId);
  if (farmer && !shop) {
    shop = (d.shops || []).filter(function (s) { return Number(s.farmerId) === Number(farmer.farmerId); })[0] || null;
  }
  if (shop && !farmer) {
    farmer = require('./merchantScope').farmerOf(d, { kind: 'shop', shopId: shop.shopId, shop: shop });
  }
  return { shop: shop, farmer: farmer };
}

/**
 * 该主体是否已有商家账号（幂等的关键）。
 * 按归属列找而不是按账号名找：账号名是数据，不是契约。
 */
function accountOfSubject(d, subject) {
  const shopId = subject.shop ? Number(subject.shop.shopId) : 0;
  const farmerId = subject.farmer ? Number(subject.farmer.farmerId) : 0;
  if (!shopId && !farmerId) return null;
  return (d.adminUsers || []).filter(function (a) {
    return (shopId && Number(a.shopId || 0) === shopId) || (farmerId && Number(a.farmerId || 0) === farmerId);
  })[0] || null;
}

/** 未被占用的登录账号：merchant{shopId} 优先，纯农户用 farmer{farmerId} */
function pickAccount(d, subject) {
  const base = subject.shop ? 'merchant' + subject.shop.shopId : 'farmer' + subject.farmer.farmerId;
  const taken = {};
  (d.adminUsers || []).forEach(function (a) { taken[a.account] = true; });
  if (!taken[base]) return base;
  for (let i = 2; i < 100; i++) {
    if (!taken[base + '_' + i]) return base + '_' + i;
  }
  throw require('./http').bizError(50000, '登录账号已用尽，请联系技术处理');
}

/**
 * 开通（或修好）商家后台账号。
 *
 * 幂等：已有账号只补归属与 AU 角色，绝不新建第二个工号；
 * 重复审核、审核后再编辑店铺都不会开出多余账号。
 *
 * @param {object} d 请求级数据快照
 * @param {object} opts { shopId?, farmerId? } 至少一个
 * @param {object} [admin] 操作人（写日志用）
 * @returns {{adminId:number, account:string, name:string, shopId:number, farmerId:number,
 *            activateCode:string, activateExpireAt:number, created:boolean}}
 */
function openForSubject(d, opts, admin) {
  const bizError = require('./http').bizError;
  const subject = resolveSubject(d, opts || {});
  if (!subject.shop && !subject.farmer) {
    throw bizError(40020, '店铺与农户都不存在，无法开通商家账号');
  }
  const name = (subject.shop && subject.shop.name) || (subject.farmer && subject.farmer.name) || '未命名商家';
  const shopId = subject.shop ? Number(subject.shop.shopId) : 0;
  const farmerId = subject.farmer ? Number(subject.farmer.farmerId) : 0;

  let account = accountOfSubject(d, subject);
  let created = false;
  if (!account) {
    if (!d.seq) d.seq = {};
    d.seq.admin = Math.max(Number(d.seq.admin || 0), 0) + 1;
    account = {
      adminId: d.seq.admin,
      account: pickAccount(d, subject),
      // 空密码 = 未激活，登录时被 adminLogin 拦下并提示用激活码设密码
      password: '',
      name: name,
      orgName: name,
      shopId: shopId,
      farmerId: farmerId,
      status: 1,
      mfaEnabled: false,
      lastLoginTime: '',
      roleCodes: [MERCHANT_ROLE],
      mfaSecret: '',
      failCount: 0,
      lockedUntil: 0,
      passwordUpdatedAt: '',
    };
    d.adminUsers.push(account);
    created = true;
  } else {
    const curShop = Number(account.shopId || 0);
    const curFarmer = Number(account.farmerId || 0);
    /**
     * 复用只补空着的一侧。已经指向别家的归属不能被改写：工号的数据域由这两列决定，
     * 覆盖一次就等于把原来那家店（或那位农户）的后台权限整片摘走。
     */
    if (shopId && curShop && curShop !== shopId) {
      throw bizError(40031, '该主体已有工号「' + account.account + '」，但它归属的是店铺 ' + curShop
        + '；请先在账号管理里解绑，再开通');
    }
    if (farmerId && curFarmer && curFarmer !== farmerId) {
      throw bizError(40031, '该主体已有工号「' + account.account + '」，但它归属的是农户 ' + curFarmer
        + '；请先在账号管理里解绑，再开通');
    }
    account.shopId = shopId || curShop;
    account.farmerId = farmerId || curFarmer;
    account.name = account.name || name;
    account.orgName = account.orgName || name;
    if (!account.roleCodes) account.roleCodes = [];
    if (account.roleCodes.indexOf(MERCHANT_ROLE) < 0) account.roleCodes.push(MERCHANT_ROLE);
    account.passwordUpdatedAt = account.passwordUpdatedAt || '';
  }

  // 店铺侧反向记归属人。ownerAdminId 与 ownerUserId 语义不同：
  // 后者是 C 端买家 id，复用会让 C 端误以为店主是某个用户。
  if (subject.shop) subject.shop.ownerAdminId = account.adminId;

  // 未激活才发码；已设过密码的账号沿用原口令，别再发一张没用的码迷惑运营
  let code = '';
  if (isUnactivated(account)) {
    code = genActivateCode();
    account.activateCode = code;
    account.activateExpireAt = Date.now() + ACTIVATE_TTL_MS;
  } else {
    account.activateCode = '';
    account.activateExpireAt = 0;
  }

  const adminRules = require('./adminRules');
  adminRules.writeOperationLog(d, admin || { adminId: 0, name: 'system' }, '商家管理',
    created ? '开通商家账号' : '更新商家账号归属',
    String(account.adminId), account.account, {},
    { shopId: account.shopId, farmerId: account.farmerId });

  return {
    adminId: account.adminId,
    account: account.account,
    name: name,
    shopId: account.shopId,
    farmerId: account.farmerId,
    activateCode: code,
    activateExpireAt: account.activateExpireAt,
    created: created,
  };
}

/**
 * 用激活码设密码。
 * @returns {{ok:true}} 或抛业务错误；口令强度由调用方 checkPolicy 校验后再进来
 */
function activate(d, accountName, code, passwordHash) {
  const bizError = require('./http').bizError;
  const account = (d.adminUsers || []).filter(function (a) { return a.account === accountName; })[0];
  if (!account) throw bizError(40014, '账号不存在，请核对登录账号');
  const input = String(code || '').trim().toLowerCase();
  if (!account.activateCode || input !== String(account.activateCode).toLowerCase()) {
    throw bizError(40107, '激活码不正确，请核对后重输');
  }
  if (Number(account.activateExpireAt || 0) < Date.now()) {
    throw bizError(40108, '激活码已过期，请让运营重新发放');
  }
  account.password = passwordHash;
  account.activateCode = '';
  account.activateExpireAt = 0;
  account.failCount = 0;
  account.lockedUntil = 0;
  account.passwordUpdatedAt = require('./util').formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
  account.tokenVersion = Number(account.tokenVersion || 0) + 1;
  return account;
}

/**
 * 账号 → 运营端视图。
 * 刻意不带 activateCode：列表接口一次下发全量账号，把码混进去等于随处可抄。
 */
function viewOf(a) {
  return {
    adminId: a.adminId,
    account: a.account,
    name: a.name || '',
    shopId: Number(a.shopId || 0),
    farmerId: Number(a.farmerId || 0),
    unactivated: isUnactivated(a),
  };
}

/**
 * 重发激活码（只给未激活账号）。
 * 已设过密码的账号拒绝重发 —— 否则凭一个码就能把别人的口令重置掉，那是后门不是功能。
 */
function reissue(d, adminId, admin) {
  const bizError = require('./http').bizError;
  const account = (d.adminUsers || []).filter(function (a) { return Number(a.adminId) === Number(adminId); })[0];
  if (!account) throw bizError(40014, '账号不存在');
  if (!isUnactivated(account)) throw bizError(40034, '该账号已设过密码，无需激活；要改密码请用重置密码');
  if (!Number(account.shopId || 0) && !Number(account.farmerId || 0)) {
    throw bizError(40033, '账号还没归属到店铺或农户，请先绑定主体');
  }
  account.activateCode = genActivateCode();
  account.activateExpireAt = Date.now() + ACTIVATE_TTL_MS;
  require('./adminRules').writeOperationLog(d, admin || { adminId: 0, name: 'system' }, '商家管理',
    '重发商家激活码', String(account.adminId), account.account, {}, {});
  return { account: account.account, activateCode: account.activateCode, activateExpireAt: account.activateExpireAt };
}

/**
 * 主体（店铺 / 农户）改名后，把商家账号的显示名跟过来。
 *
 * 账号 name 的默认值就是主体名（openForSubject 里取 shop.name / farmer.name），
 * 但那是开通那一刻的快照：店铺后来改名，运营端「账号管理」里还是旧名，
 * 一屏两个工号时很容易把归属看串。
 *
 * 只在「账号名仍等于旧名」时同步 —— 运营手工改过的名字（如「老张（代管）」）
 * 不能被冲掉，那是他们真实的意图。
 *
 * @returns {object[]} 实际被改名的账号
 */
function syncSubjectName(d, opts) {
  const o = opts || {};
  const oldName = String(o.oldName === undefined || o.oldName === null ? '' : o.oldName).trim();
  const newName = String(o.newName === undefined || o.newName === null ? '' : o.newName).trim();
  const shopId = Number(o.shopId || 0);
  const farmerId = Number(o.farmerId || 0);
  if (!oldName || !newName || oldName === newName || (!shopId && !farmerId)) return [];
  const next = newName.slice(0, 64);
  const changed = [];
  (d.adminUsers || []).forEach(function (a) {
    // 店铺侧优先：商家账号可能同时绑店与农户，店名才是运营眼里的主标识
    const matched = shopId
      ? Number(a.shopId || 0) === shopId
      : Number(a.farmerId || 0) === farmerId;
    if (!matched) return;
    if (String(a.name || '').trim() !== oldName) return;
    a.name = next;
    if (String(a.orgName || '').trim() === oldName) a.orgName = next;
    changed.push(a);
  });
  return changed;
}

module.exports = {
  MERCHANT_ROLE,
  ACTIVATE_TTL_MS,
  genActivateCode,
  isUnactivated,
  resolveSubject,
  accountOfSubject,
  openForSubject,
  activate,
  viewOf,
  reissue,
  syncSubjectName,
};

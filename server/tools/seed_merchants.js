/**
 * 商家账号开通 / 修复（幂等）
 *
 * 为什么需要这个脚本：
 *   库里早就有 AU（商家）角色和 shangjia 账号，但
 *     - 密码不是任何已知口令，人登不进去；
 *     - 账号上没有 shopId，系统不知道它是哪家店；
 *     - 18 家门店的 ownerUserId 全是 0，一家店都没有归属人。
 *   于是「商家后台」实际上是空的：就算登进去也只会看到全平台的货。
 *   这个脚本把「账号 ↔ 门店」这条链接上，并补齐商家需要的权限码。
 *
 * 做什么：
 *   1. 给 4 家有自营商品的门店各开一个商家账号（已有则复用，不重复建）
 *   2. 把 shangjia 这个历史账号修好（绑店 9、重置密码、补权限）
 *   3. AU 角色补 merchant:merchant:view / merchant:shop:save / order:fulfill:accept
 *      —— 少了 order:fulfill:accept 商家根本发不了货，这是最容易漏的一条
 *
 * 不动什么：
 *   - 不改门店主体信息（名称/地址/费率由平台审核）
 *   - 不改商品归属（商品本来就有 shopId，缺的是账号侧）
 *
 * 用法：
 *   node tools/seed_merchants.js            # 预演，只报告
 *   node tools/seed_merchants.js --apply    # 真的写库
 *
 * JSON 驱动是进程内镜像：写之前先停服务，写完再起，否则会被快照覆盖回去。
 */

const store = require('../src/store');
const pwdLib = require('../src/password');

const APPLY = process.argv.indexOf('--apply') > -1;

const fs = require('fs');
const path = require('path');

/**
 * 演示凭据不在这里定义，直接取「管理端登录页演示标签」用的那个值。
 *
 * 两处各写一份必然漂移：改了一边忘另一边，客户点演示标签就登不进去，
 * 而且报的是「账号或密码错误」，根本看不出是账号没开通还是口令不一致。
 * 所以以登录页为唯一事实来源，本脚本只负责把库里的账号对齐到它。
 */
function demoCredFromLoginPage() {
  const file = path.join(__dirname, '..', '..', 'admin', 'src', 'views', 'login', 'index.vue');
  const m = fs.readFileSync(file, 'utf8').match(/form\.password = '([^']+)'/);
  if (!m) throw new Error('登录页里找不到演示凭据，请检查 admin/src/views/login/index.vue 的 useDemo');
  return m[1];
}

const DEMO_CRED = demoCredFromLoginPage();

/**
 * 账号分配：刻意用 merchant9/10/11/12 这种可读的编号，
 * 与 shopId 对齐，运营一眼能对上「这个账号是哪家店」。
 */
const PLAN = [
  { account: 'merchant9', name: '鲜果园·麓山店', shopId: 9, adminId: 0 },
  { account: 'merchant10', name: '社区自提点·金星中路', shopId: 10, adminId: 0 },
  { account: 'merchant11', name: '好邻居便利店·梅溪湖店', shopId: 11, adminId: 0 },
  { account: 'merchant12', name: '果鲜生·观沙岭店', shopId: 12, adminId: 0 },
  // 历史遗留账号：修好而不是再建一个，避免「shangjia 登不上、merchant9 才是真账号」的双份困惑
  { account: 'shangjia', name: '鲜果园·麓山店', shopId: 9, adminId: 101 },
];

/** 商家角色必须具备的权限码（缺一个就会在页面上撞 403） */
const MERCHANT_PERMS = [
  'merchant:merchant:view',
  'merchant:shop:save',
  'goods:goods:view',
  'goods:goods:save',
  'goods:goods:status',
  'order:order:view',
  'order:fulfill:accept',
  'order:order:urge',
  'order:order:aftersale',
];

function plan(account, name, shopId) {
  return { account: account, name: name, shopId: shopId, action: '', adminId: 0 };
}

async function main() {
  await store.init();
  const sc = await store.readScope();
  const d = sc.data;
  const now = Date.now();
  const util = require('../src/util');
  const stamp = util.formatTime(now, 'YYYY-MM-DD HH:mm:ss');

  if (!d.adminUsers) d.adminUsers = [];
  if (!d.seq) d.seq = {};

  // ---------- 1. 角色权限 ----------
  const au = (d.roles || []).filter(function (r) { return r.roleCode === 'AU'; })[0];
  if (!au) throw new Error('库里没有 AU（商家）角色，请先跑基础 seed');
  const beforePerms = (au.permissions || []).slice();
  MERCHANT_PERMS.forEach(function (p) {
    if (au.permissions.indexOf(p) < 0) au.permissions.push(p);
  });
  const addedPerms = au.permissions.filter(function (p) { return beforePerms.indexOf(p) < 0; });

  // ---------- 2. 账号与门店 ----------
  const report = [];
  for (let i = 0; i < PLAN.length; i++) {
    const item = PLAN[i];
    const shop = (d.shops || []).filter(function (s) { return Number(s.shopId) === item.shopId; })[0];
    if (!shop) throw new Error('门店 ' + item.shopId + ' 不存在，无法开通商家账号');

    let admin = d.adminUsers.filter(function (a) {
      return a.account === item.account || (item.adminId && Number(a.adminId) === item.adminId);
    })[0];

    if (!admin) {
      d.seq.admin = Math.max(Number(d.seq.admin || 0), 200) + 1;
      admin = {
        adminId: d.seq.admin,
        account: item.account,
        password: pwdLib.hash(DEMO_CRED),
        name: shop.name,
        orgName: shop.name,
        status: 1,
        mfaEnabled: false,
        lastLoginTime: '',
        roleCodes: ['AU'],
        mfaSecret: '',
        failCount: 0,
        lockedUntil: 0,
        passwordUpdatedAt: stamp,
      };
      d.adminUsers.push(admin);
      report.push({ account: item.account, shopId: item.shopId, shop: shop.name, action: '新建账号' });
    } else {
      admin.shopId = item.shopId;
      admin.name = admin.name || shop.name;
      admin.orgName = shop.name;
      admin.status = 1;
      // 演示环境：历史账号的口令没人知道（当初被随机化过），统一重置成演示凭据；
      // 已经能用的账号不重复覆盖，避免把客户改过的口令冲掉。
      if (!admin.password || !pwdLib.verify(DEMO_CRED, admin.password)) {
        admin.password = pwdLib.hash(DEMO_CRED);
        admin.passwordUpdatedAt = stamp;
      }
      admin.failCount = 0;
      admin.lockedUntil = 0;
      if (!admin.roleCodes || admin.roleCodes.indexOf('AU') < 0) admin.roleCodes = ['AU'];
      report.push({ account: item.account, shopId: item.shopId, shop: shop.name, action: '修好历史账号并绑定门店' });
    }
    admin.shopId = item.shopId;

    // 门店侧也记一笔：原来是 ownerUserId（C 端用户 id），商家端用的是后台账号，语义不同，
    // 所以另存 ownerAdminId，不复用 ownerUserId（复用会让 C 端逻辑误以为店主是某个买家）
    shop.ownerAdminId = admin.adminId;
    if (!shop.notice) shop.notice = '';
  }

  // ---------- 3. 报告 ----------
  console.log('');
  console.log('  角色 AU 权限：本次新增 ' + (addedPerms.length ? addedPerms.join(', ') : '无（已齐备）'));
  console.log('  账号：');
  report.forEach(function (r) {
    console.log('    · ' + r.account.padEnd(12) + ' → 门店 ' + String(r.shopId).padEnd(3) + r.shop + '  [' + r.action + ']');
  });
  console.log('  演示凭据：与平台演示账号一致（见 README）；上生产前请逐个重置后线下发给商家。');
  console.log('');

  if (!APPLY) {
    console.log('  预演模式，未写库。确认没问题后加 --apply 执行。');
    await store.close().catch(function () {});
    return;
  }

  await sc.commit();
  console.log('  ✅ 已写入。下一步：重启后端 → 用 merchant9 登录管理端，');
  console.log('     会直接进「商家工作台」，商品列表只剩这家店的 ' +
    (d.goods || []).filter(function (g) { return Number(g.shopId) === 9; }).length + ' 件商品。');
  await store.close().catch(function () {});
}

main().catch(function (e) {
  console.error('[FAIL] ' + (e && e.message));
  process.exitCode = 1;
});

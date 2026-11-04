/**
 * 演示账号精简（幂等）
 *
 * 客户要求：「演示账号就弄一个超管和一个商家账号就行」。
 * 之前 seed_merchants.js 为了演示多店差异，给 9/10/11/12/14 号店各开了一个商家号，
 * 外加 shangjia 这个历史遗留号 —— 登录页演示标签一列 5 个，验收时不知道该点哪个。
 *
 * 口径（刻意收窄，避免误删平台内部岗位）：
 *   - 只处理 **商家域账号**（roleCodes 含 AU）
 *   - 保留 merchant9（鲜果园·麓山店，演示数据最全的那家店）
 *   - 删除其余 AU 账号，并把被删账号在 shops.ownerAdminId 上的归属清零
 *   - superadmin / operator / auditor 这类平台岗位一律不动：
 *     operator 与 auditor 是权限回归脚本（smoke_admin / smoke_api / smoke_distribute /
 *     smoke_fulfill / smoke_love_exchange）验证「越权拦截」的对照组，删了这 5 个脚本全挂。
 *
 * 用法：
 *   node tools/prune_demo_accounts.js            # 预演，只报告
 *   node tools/prune_demo_accounts.js --apply    # 真的写库
 *
 * JSON 驱动是进程内镜像：写之前先停服务，写完再起，否则会被快照覆盖回去。
 */

const store = require('../src/store');

const APPLY = process.argv.indexOf('--apply') > -1;

/** 唯一保留的商家账号：与 shopId 对齐，演示数据（订单/结算/售后）都挂在这家店 */
const KEEP_MERCHANT = 'merchant9';

async function main() {
  await store.init();
  const sc = await store.readScope();
  const d = sc.data;

  const admins = d.adminUsers || [];
  const isMerchant = function (a) {
    return (a.roleCodes || []).indexOf('AU') > -1;
  };

  const before = admins.length;
  const removed = [];
  d.adminUsers = admins.filter(function (a) {
    if (!isMerchant(a)) return true;              // 平台岗位：不碰
    if (a.account === KEEP_MERCHANT) return true; // 唯一保留的商家
    removed.push(a);
    return false;
  });

  /**
   * 关键一步：门店归属先对齐到保留账号，再清孤儿。
   * 9 号店的 ownerAdminId 历史上挂的是 shangjia（adminId 101），而真正要留的是 merchant9（201）——
   * 顺序反了会把 9 号店的归属直接清零，保留的商家反而「我的店」取不到。
   */
  const keepAdmin = d.adminUsers.filter(function (a) { return a.account === KEEP_MERCHANT; })[0];
  if (keepAdmin && Number(keepAdmin.shopId) > 0) {
    (d.shops || []).forEach(function (s) {
      if (Number(s.shopId) === Number(keepAdmin.shopId)) s.ownerAdminId = keepAdmin.adminId;
    });
  }

  // 被删账号要是还挂在门店归属上，门店会一直指向一个不存在的账号（「我的店」取不到）
  const orphanShops = [];
  (d.shops || []).forEach(function (s) {
    const ownerId = Number(s.ownerAdminId || 0);
    if (!ownerId) return;
    const stillThere = d.adminUsers.some(function (a) { return Number(a.adminId) === ownerId; });
    if (stillThere) return;
    orphanShops.push(s.shopId + ' ' + s.name);
    s.ownerAdminId = 0;
  });

  console.log('');
  console.log('  商家域账号：' + admins.filter(isMerchant).length + ' 个 → ' +
    d.adminUsers.filter(isMerchant).length + ' 个');
  if (removed.length) {
    removed.forEach(function (a) {
      console.log('    − ' + String(a.account).padEnd(12) + ' shopId ' + String(a.shopId || '-').padEnd(3) + ' ' + a.name);
    });
  } else {
    console.log('    （无需删除，已是精简状态）');
  }
  if (orphanShops.length) {
    console.log('  门店归属清零（该店暂无商家账号，可由运营后续开通）：');
    orphanShops.forEach(function (s) { console.log('    · ' + s); });
  }
  const kept = d.adminUsers.map(function (a) { return a.account; });
  console.log('  保留账号：' + kept.join(' / '));
  console.log('');

  if (!APPLY) {
    console.log('  预演模式，未写库。确认没问题后加 --apply 执行。');
    await store.close().catch(function () {});
    return;
  }

  await sc.commit();
  console.log('  ✅ 已写入。重启后端后：登录页点「商家」即 merchant9，数据域只剩鲜果园·麓山店。');
  await store.close().catch(function () {});
}

main().catch(function (e) {
  console.error('[FAIL] ' + (e && e.message));
  process.exitCode = 1;
});

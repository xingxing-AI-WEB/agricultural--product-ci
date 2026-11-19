/**
 * 「幽灵入驻态」检修：已认证但没店铺 / 账号被历史数据绑住
 *
 * 现象（用户侧）：
 *   「我的」页显示「商家资料待确认 · 入驻资料已提交，店铺尚未开通，请联系平台」，
 *   但本人从未提交过入驻资料。
 *
 * 成因：
 *   `merchantContext` 只要有 farmers 行（或历史单例 farmerSelf）就认为「这个人入过驻」，
 *   再看有没有 shops 行决定 approved / shop_missing。
 *   只要 farmers 行还在、店铺被删掉了，就会一直卡在 shop_missing —— 文案本身没撒谎，
 *   是数据不一致：**认证已通过，但门店不存在**。
 *
 * 两种处置，按「这份数据还要不要」来选：
 *   --repair   保留数据，补建缺失的门店（认证通过 → 应该有店）。适合真实入驻的农户。
 *   --reset    清掉这个账号的入驻绑定，回到「未提交」。适合测试/演示残留、误绑。
 *
 * 用法：
 *   node tools/fix_merchant_state.js                         # 只体检，不改数据
 *   node tools/fix_merchant_state.js --user 12               # 只看某个 userId
 *   node tools/fix_merchant_state.js --repair --apply        # 给所有「已认证无店」补店
 *   node tools/fix_merchant_state.js --reset --user 12 --apply   # 清掉 12 号的入驻绑定
 *   node tools/fix_merchant_state.js --reset --all-phantom --apply
 *         # 只清「无店 + 无商品 + 无订单 + 无收益」的空壳，安全的批量清法
 *
 * ⚠️ JSON 驱动执行前先停服务：jsonStore 是进程内快照，服务在跑会覆盖回去。
 *    MySQL 驱动可直接执行（只改命中行）。
 */

const APPLY = process.argv.indexOf('--apply') > -1;
const MODE_RESET = process.argv.indexOf('--reset') > -1;
const MODE_REPAIR = process.argv.indexOf('--repair') > -1;
const ALL_PHANTOM = process.argv.indexOf('--all-phantom') > -1;

const store = require('../src/store');
const config = require('../src/config');
const farmerProfile = require('../src/farmerProfile');

function argOf(name) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : '';
}
const ONLY_USER = Number(argOf('--user') || 0);

function pad(s, n) {
  s = String(s === undefined || s === null ? '' : s);
  // 中文按 2 列算，让表格在终端里对齐
  let w = 0;
  for (let i = 0; i < s.length; i += 1) w += s.charCodeAt(i) > 255 ? 2 : 1;
  while (w < n) { s += ' '; w += 1; }
  return s;
}

function num(v) { return Number(v || 0); }

/** 这个农户名下的业务量（判断能不能安全清掉） */
function loadOf(d, farmerId) {
  const id = num(farmerId);
  return {
    goods: (d.goods || []).filter(function (g) { return num(g.farmerId) === id; }).length,
    orders: (d.orders || []).filter(function (o) {
      return num(o.farmerId) === id ||
        (o.items || []).some(function (item) { return num(item.farmerId) === id; });
    }).length,
    income: (d.farmerIncome || []).filter(function (r) { return num(r.farmerId) === id; }).length,
  };
}

function userName(d, uid) {
  const u = (d.users || []).filter(function (x) { return num(x.userId) === num(uid); })[0];
  return u ? String(u.nickname || ('用户' + uid)) : '';
}

/**
 * 体检：列出所有「账号 ↔ 农户 ↔ 店铺」不一致的行。
 * 三种异常：
 *   A. 已认证（1）但没有店铺      → shop_missing，「商家资料待确认」
 *   B. 有账号绑定但门店已不存在    → 同上，且商品/订单归属成了孤儿
 *   C. 历史单例 farmerSelf 仍绑定  → 老接口按单例兜底，会把别人认成这位
 */
function diagnose(d) {
  const rows = [];

  (d.farmers || []).forEach(function (f) {
    const uid = num(f.userId);
    const shop = farmerProfile.shopOfFarmer(d, f.farmerId);
    const certStatus = num(f.certStatus);
    let issue = '';
    if (!uid) return;
    if (certStatus === 1 && !shop) issue = 'A 已认证无门店 → 显示「商家资料待确认」';
    else if (certStatus === 0 && !shop) issue = '审核中（正常，通过后会建店）';
    else if (certStatus === 2) issue = '已驳回（正常）';
    else if (certStatus !== 1 && certStatus !== 0 && certStatus !== 2) issue = '状态异常 certStatus=' + certStatus;
    if (!issue) return;
    rows.push({
      kind: 'farmers',
      uid: uid,
      nickname: userName(d, uid),
      farmerId: num(f.farmerId),
      name: String(f.name || '(未填名称)'),
      certStatus: certStatus,
      shopId: shop ? num(shop.shopId) : 0,
      issue: issue,
      load: loadOf(d, f.farmerId),
      row: f,
    });
  });

  const self = d.farmerSelf;
  if (self && num(self.userId)) {
    rows.push({
      kind: 'farmerSelf',
      uid: num(self.userId),
      nickname: userName(d, self.userId),
      farmerId: num(self.farmerId),
      name: String(self.name || '(未填名称)'),
      certStatus: num(self.certStatus),
      shopId: 0,
      issue: 'C 历史单例仍绑定该账号（老接口会把它当成本人档案）',
      load: loadOf(d, self.farmerId),
      row: self,
    });
  }

  if (ONLY_USER) return rows.filter(function (r) { return r.uid === ONLY_USER; });
  return rows;
}

function printReport(rows) {
  if (!rows.length) {
    console.log('[fix] 没有发现不一致的入驻绑定：所有账号要么未入驻，要么已认证且有门店。');
    return;
  }
  console.log(pad('来源', 12) + pad('userId', 8) + pad('昵称', 12) + pad('farmerId', 9) +
    pad('名称', 18) + pad('认证', 6) + pad('店铺', 6) + pad('商品/订单/收益', 16) + '问题');
  console.log('-'.repeat(120));
  rows.forEach(function (r) {
    console.log(
      pad(r.kind, 12) + pad(r.uid, 8) + pad(r.nickname, 12) + pad(r.farmerId, 9) +
      pad(r.name, 18) + pad(r.certStatus, 6) + pad(r.shopId || '无', 6) +
      pad(r.load.goods + '/' + r.load.orders + '/' + r.load.income, 16) + r.issue
    );
  });
  console.log('-'.repeat(120));
  console.log('共 ' + rows.length + ' 条。处置：真实入驻的用 --repair 补店；测试残留用 --reset 清绑定。');
}

/** 能否安全 reset：没有商品/订单/收益才允许 */
function resettable(r) {
  return !r.load.goods && !r.load.orders && !r.load.income;
}

/** 历史单例恢复成「空档案」：userId=0 / farmerId=0 / certStatus=-1 */
function clearSelfSingleton(d) {
  const empty = {
    farmerId: 0, userId: 0, name: '', contactName: '', phone: '',
    region: [], regionText: '', disabilityType: '', disabilityLevel: 0,
    manageType: '', certStatus: -1, submitTime: 0, certTime: 0,
    rejectReason: '', materialDeleted: false, materials: [],
  };
  const self = d.farmerSelf && typeof d.farmerSelf === 'object' ? d.farmerSelf : {};
  Object.keys(self).forEach(function (key) {
    if (!(key in empty)) delete self[key];
  });
  Object.keys(empty).forEach(function (key) { self[key] = empty[key]; });
  d.farmerSelf = self;
}

function resetOne(d, r) {
  if (!resettable(r)) {
    return 'skipped（有商品/订单/收益，保留数据请改跑 --repair）';
  }
  if (r.kind === 'farmerSelf') {
    clearSelfSingleton(d);
    return 'reset（farmerSelf 已清空）';
  }
  // farmers 行：解绑账号并删除空壳农户 + 关联认证记录
  const fid = num(r.farmerId);
  d.farmers = (d.farmers || []).filter(function (f) { return num(f.farmerId) !== fid; });
  d.farmerMaterials = (d.farmerMaterials || []).filter(function (m) { return num(m.farmerId) !== fid; });
  d.farmerQualifications = (d.farmerQualifications || []).filter(function (q) { return num(q.farmerId) !== fid; });
  d.farmerStores = (d.farmerStores || []).filter(function (s) { return num(s.farmerId) !== fid; });
  // 运营账号上残留的 farmerId 也要清，否则商家版仍会认到不存在的农户
  (d.adminUsers || []).forEach(function (a) {
    if (num(a.farmerId) === fid) a.farmerId = 0;
  });
  if (d.farmerSelf &&
      (num(d.farmerSelf.farmerId) === fid || num(d.farmerSelf.userId) === num(r.uid))) {
    d.farmerSelf.farmerId = 0;
    d.farmerSelf.userId = 0;
    d.farmerSelf.certStatus = -1;
  }
  return 'reset（农户档案已删除）';
}

/**
 * 预览必须真正只读：JSON 驱动的 runInScope 总是整文件提交，
 * 即使没有业务变更也会把迁移补齐后的快照写回。未加 --apply 时只取只读快照。
 */
function runDataScope(fn) {
  if (APPLY) return store.runInScope(fn);
  return store.readScope().then(function (sc) {
    return fn(sc.data);
  });
}

function main() {
  return store.init().then(function () {
    console.log('[fix] 驱动：' + config.driver + ' · ' + JSON.stringify(store.describe()));
    console.log('[fix] 模式：' + (APPLY ? 'APPLY（真实写入）' : 'DRY-RUN（只体检，不写）') +
      (MODE_RESET ? ' + reset' : '') + (MODE_REPAIR ? ' + repair' : ''));
    console.log('');
    return runDataScope(function (d) {
      const rows = diagnose(d);
      printReport(rows);
      if (!MODE_RESET && !MODE_REPAIR) {
        if (APPLY) console.log('[fix] 只给了 --apply 没给动作，什么都没改。');
        return true;
      }
      if (MODE_RESET && MODE_REPAIR) {
        console.log('[fix] --reset 与 --repair 只能选一个。');
        return false;
      }
      let targets = rows.filter(function (r) { return r.kind !== 'farmerSelf'; });
      if (MODE_RESET && ALL_PHANTOM) {
        targets = targets.filter(function (r) { return r.certStatus === 1 && !r.shopId; });
      }
      if (MODE_RESET && !ALL_PHANTOM && !ONLY_USER) {
        console.log('[fix] --reset 必须显式指定 --user <userId> 或 --all-phantom，避免误删。');
        return false;
      }
      if (MODE_REPAIR) {
        targets = targets.filter(function (r) { return r.certStatus === 1 && !r.shopId; });
      }
      console.log('');
      console.log('[fix] 待处理 ' + targets.length + ' 条：');
      let changed = 0;
      // 只有历史单例绑定、没有 farmers 行时，上面的列表是空的，但单例同样要清
      if (MODE_RESET && ONLY_USER && d.farmerSelf && num(d.farmerSelf.userId) === ONLY_USER) {
        if (APPLY) clearSelfSingleton(d);
        changed += 1;
        console.log('  · userId=' + ONLY_USER + ' farmerSelf → ' +
          (APPLY ? 'reset（历史单例已清空）' : 'would reset（历史单例将清空）'));
      }
      targets.forEach(function (r) {
        let note;
        if (MODE_REPAIR) {
          if (APPLY) {
            const shop = farmerProfile.createShopForFarmer(d, r.row);
            note = 'repaired（补建门店 shopId=' + (shop ? shop.shopId : 0) + '）';
          } else {
            note = 'would repair（将补建门店）';
          }
        } else {
          note = APPLY ? resetOne(d, r) : (
            resettable(r) ? 'would reset（将清除空壳绑定）' : 'skipped（有商品/订单/收益，保留数据请改跑 --repair）'
          );
        }
        if (note.indexOf('skipped') !== 0) changed += 1;
        console.log('  · userId=' + r.uid + ' farmerId=' + r.farmerId + ' ' + r.name + ' → ' + note);
      });
      if (!APPLY) {
        console.log('');
        console.log('[fix] DRY-RUN 结束，未写入。确认无误后加 --apply 执行。');
        return true;
      }
      console.log('');
      console.log('[fix] 已写入 ' + changed + ' 条变更。');
      return true;
    });
  }).then(function (ok) {
    return store.close().then(function () { return ok; });
  }).then(function (ok) {
    process.exit(ok === false ? 1 : 0);
  }).catch(function (e) {
    console.error('[fix] 失败：' + (e && e.stack || e));
    process.exit(1);
  });
}

main();

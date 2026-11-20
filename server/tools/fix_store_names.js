/**
 * 店名体检：审核通过后店里挂的是「联系人的小店」，不是入驻填的「店铺名称」
 *
 * 现象（用户侧）：
 *   入驻时填「店铺名称=星云卖瓜、联系人=肖作龙」，审核通过后运营端「店铺管理」
 *   显示「肖作龙的小店」，副标题才是「星云卖瓜 · 肖作龙」。
 *
 * 成因：
 *   入驻表单第一个字段早年叫「农户 / 农场名称」，建店时不能直接当店名，于是
 *   farmerStore.defaultStoreName 只认联系人姓名，拼成「X的小店」。表单后来改名成
 *   「店铺名称」，建店规则没跟着改 —— 商家自己起的名字被整段丢掉了。
 *   代码已修（新店直接用店铺名称），这个脚本负责把**已经建错的历史店**捞出来改掉。
 *
 * 只改「商家还没确认过店铺设置（setupTime=0）」的店：
 *   setupTime>0 说明商家进过店铺设置并保存过，名字可能是他自己改的，不动，只列出。
 *
 * 用法：
 *   node tools/fix_store_names.js              # 只体检，不改数据
 *   node tools/fix_store_names.js --apply      # 把旧规则生成的店名改成店铺名称
 *   node tools/fix_store_names.js --farmer 12  # 只看某位农户
 *
 * ⚠️ JSON 驱动执行前先停服务：jsonStore 是进程内快照，服务在跑会覆盖回去。
 */

const APPLY = process.argv.indexOf('--apply') > -1;

const store = require('../src/store');
const config = require('../src/config');
const util = require('../src/util');
const farmerStore = require('../src/farmerStore');

function argOf(name) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : '';
}
const ONLY_FARMER = Number(argOf('--farmer') || 0);

function pad(s, n) {
  s = String(s === undefined || s === null ? '' : s);
  let w = 0;
  for (let i = 0; i < s.length; i += 1) w += s.charCodeAt(i) > 255 ? 2 : 1;
  while (w < n) { s += ' '; w += 1; }
  return s;
}

function num(v) { return Number(v || 0); }

function farmerOf(d, farmerId) {
  return (d.farmers || []).filter(function (f) {
    return num(f.farmerId) === num(farmerId);
  })[0] || null;
}

/** 扫出所有「店名 ≠ 店铺名称」的店 */
function diagnose(d) {
  const rows = [];
  (d.shops || []).forEach(function (shop) {
    if (ONLY_FARMER && num(shop.farmerId) !== ONLY_FARMER) return;
    const farmer = farmerOf(d, shop.farmerId);
    if (!farmer) return;
    const want = farmerStore.defaultStoreName(farmer, shop.farmerId);
    const cur = String(shop.name || '').trim();
    if (!want || cur === want) return;
    const confirmed = num(shop.setupTime) > 0;
    /*
     * 旧规则生成的店名长这样：联系人姓名 + 「的小店」。
     * 名字对不上这个形状、商家又没确认过设置的，属于运营手工改过，不去覆盖。
     */
    const legacy = farmerStore.contactStoreName(farmer, shop.farmerId);
    rows.push({
      shopId: num(shop.shopId),
      farmerId: num(shop.farmerId),
      shopName: cur,
      want: want,
      farmerName: String(farmer.name || ''),
      contactName: String(farmer.contactName || ''),
      setupTime: num(shop.setupTime),
      confirmed: confirmed,
      generated: cur === legacy,
      // 可改：没确认过设置 + 现名正好是旧规则算出来的
      fixable: !confirmed && cur === legacy,
    });
  });
  return rows;
}

/**
 * 同步 farmerStores.storeName（运营端店铺管理读这张表）。
 * 只跟随「门店名仍是旧店名」的行，运营手工改过的不覆盖。
 */
function syncStores(d, shopId, farmerId, oldName, want, ts) {
  let changed = 0;
  (d.farmerStores || []).forEach(function (row) {
    if (num(row.storeId) !== num(shopId) && num(row.farmerId) !== num(farmerId)) return;
    const cur = String(row.storeName || '').trim();
    if (cur && cur !== oldName) return;
    row.storeName = want;
    row.updateTime = ts;
    changed += 1;
  });
  return changed;
}

/**
 * 预览必须真正只读：JSON 驱动的 runInScope 总是整文件提交，
 * 未加 --apply 时只取只读快照。
 */
function runDataScope(fn) {
  if (APPLY) return store.runInScope(fn);
  return store.readScope().then(function (sc) {
    return fn(sc.data);
  });
}

function main() {
  return store.init().then(function () {
    console.log('[names] 驱动：' + config.driver + ' · ' + JSON.stringify(store.describe()));
    console.log('[names] 模式：' + (APPLY ? 'APPLY（真实写入）' : 'DRY-RUN（只体检，不写）'));
    console.log('');
    return runDataScope(function (d) {
      const rows = diagnose(d);
      if (!rows.length) {
        console.log('[names] 没有发现店名与「店铺名称」不一致的店，无需处理。');
        return true;
      }
      console.log(pad('shopId', 8) + pad('farmerId', 10) + pad('现店名', 22) +
        pad('应取店名', 22) + pad('店铺名称 / 联系人', 24) + pad('设置已确认', 12) + '处置');
      console.log('-'.repeat(120));
      let changed = 0;
      rows.forEach(function (r) {
        let note;
        if (r.fixable) {
          if (APPLY) {
            const shop = (d.shops || []).filter(function (s) { return num(s.shopId) === r.shopId; })[0];
            const ts = util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss');
            if (shop) {
              shop.name = r.want;
              shop.updateTime = ts;
            }
            const n = syncStores(d, r.shopId, r.farmerId, r.shopName, r.want, ts);
            note = 'renamed（门店同步 ' + n + ' 行）';
          } else {
            note = 'would rename';
          }
          changed += 1;
        } else if (r.confirmed) {
          note = 'skipped（商家已保存过店铺设置，名字可能是他自己改的；要改请商家在店铺设置里改）';
        } else {
          note = 'skipped（店名不是旧规则生成的样子，疑似运营手工改过，不覆盖）';
        }
        console.log(
          pad(r.shopId, 8) + pad(r.farmerId, 10) + pad(r.shopName, 22) +
          pad(r.want, 22) + pad(r.farmerName + ' / ' + r.contactName, 24) +
          pad(r.confirmed ? '是' : '否', 12) + note
        );
      });
      console.log('-'.repeat(120));
      console.log('共 ' + rows.length + ' 条不一致，可自动改 ' + changed + ' 条。');
      if (!APPLY) {
        console.log('');
        console.log('[names] DRY-RUN 结束，未写入。确认无误后加 --apply 执行。');
        return true;
      }
      console.log('');
      console.log('[names] 已写入 ' + changed + ' 条变更。');
      return true;
    });
  }).then(function (ok) {
    return store.close().then(function () { return ok; });
  }).then(function (ok) {
    process.exit(ok === false ? 1 : 0);
  }).catch(function (e) {
    console.error('[names] 失败：' + (e && e.stack || e));
    process.exit(1);
  });
}

main();

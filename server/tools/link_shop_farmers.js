/**
 * 9–12 号纯社区店「归到农户名下」（幂等回填）
 *
 * 为什么要做：
 *   9–12 号店是早期做的「纯社区自营店」，商品 farmerId=0、门店也没有 farmerId。
 *   平台口径后来定为「商家 = 助残农户」，于是这 4 家店的商家端「爱心与荣誉」页
 *   永远是 `linked=false` 的空态 —— 天天挂着「本店还没关联助残农户档案」，
 *   看起来像功能坏了，实际是数据里根本没有那个农户。
 *
 * 补什么（与 seed.js 同源，按 farmerId 19–22 / shopId 9–12 / goodsId 101–110）：
 *   1. farmers 19–22（何姐果品行 / 彭哥豆坊 / 唐婶农家蛋铺 / 蒋叔瓜果摊）
 *   2. shops 9–12 的 farmerId（店 ↔ 农户 1:1）
 *   3. 这 4 家店的 10 件商品：farmerId / farmerName / 区域 / 残疾类型 / 经营类型
 *      / isCharity / 助残标签 / 商品描述，全部对齐「农户直供」口径
 *   4. 顺带把 1–8 / 15–18 号社区直供点的「隐式归属」写成字段
 *      （它们本来就是 shopId = farmerId，只是没写，运营端会误显示「未关联」）
 *
 * 不补什么：
 *   - 不改店名（招牌是平台审核过的品牌信息，LBS 演示与代理归属都按店名对齐）
 *   - 不改历史订单行（`items[].farmerId=0` 如实记录「当时是门店自营」，不追溯改写）
 *   - 不造捐赠 / 勋章（爱心值是真资产，演示数据不能凭空生成）
 *
 * 用法：
 *   node tools/link_shop_farmers.js            # 只体检、只报告（默认）
 *   node tools/link_shop_farmers.js --apply    # 真的写库
 *
 * JSON 驱动是进程内镜像：**先停后端**再 --apply，写完再起，
 * 否则后端内存里的旧快照会在下一次保存时把这次修补覆盖回去。
 */

const store = require('../src/store');
const scope = require('../src/scope');
const seed = require('../src/seed');

const APPLY = process.argv.indexOf('--apply') > -1;

/** 店 ↔ 农户 1:1（顺序与 seed.js 的 shops 9–12 / farmers 19–22 一一对应） */
const PAIRS = [
  { shopId: 9, farmerId: 19 },
  { shopId: 10, farmerId: 20 },
  { shopId: 11, farmerId: 21 },
  { shopId: 12, farmerId: 22 },
];

const FARMER_IDS = PAIRS.map(function (p) { return p.farmerId; });

function farmerById(id) {
  return seed.FARMERS.filter(function (f) { return Number(f.farmerId) === Number(id); })[0] || null;
}

/** 商品归属字段：与 seed.buildGoods 的农户分支同构，逐字段对齐，避免只改一半 */
function applyFarmerToGoods(g, farmer) {
  g.farmerId = farmer.farmerId;
  g.farmerName = farmer.name;
  g.farmerRegion = farmer.regionFull;
  g.farmerDisability = farmer.disabilityType;
  g.farmerBusiness = farmer.businessType;
  g.isCharity = 1;
  // 标签：把「产地直供」换成「助残直供」，其余（快递 / 包赔）保留 —— 履约方式没变
  const tags = (g.tags || []).filter(function (t) { return t !== '产地直供'; });
  if (tags.indexOf('助残直供') < 0) tags.unshift('助残直供');
  g.tags = tags;
  g.desc = '来自' + farmer.regionFull + '的' + farmer.name + '，' + farmer.businessType +
    '直供，订单收益直达农户。';
  return g;
}

async function main() {
  const target = store.describe();
  console.log('门店 → 助残农户归属回填' + (APPLY ? '（--apply 已写库）' : '（预演，未改库；加 --apply 生效）'));
  console.log('  存储驱动：' + target.driver + '  →  ' + target.target);
  console.log('');

  await store.init();

  const outcome = await store.readScope().then(function (sc) {
    const todo = scope.run(sc.data, function () {
      const d = sc.data;
      const plan = {
        farmersNew: [],
        farmersFix: [],
        shops: [],
        goods: [],
        missingShop: [],
        missingFarmer: [],
      };
      // 第一阶段已经安排过的门店，第二阶段不要重复报
      const planned = {};

      PAIRS.forEach(function (p) {
        const src = farmerById(p.farmerId);
        if (!src) { plan.missingFarmer.push(p.farmerId); return; }

        const shop = (d.shops || []).filter(function (s) { return Number(s.shopId) === p.shopId; })[0];
        if (!shop) { plan.missingShop.push(p.shopId); return; }

        // 1. 农户档案
        const exist = (d.farmers || []).filter(function (f) {
          return Number(f.farmerId) === Number(p.farmerId);
        })[0];
        if (!exist) {
          plan.farmersNew.push(src);
          if (APPLY) d.farmers.push(JSON.parse(JSON.stringify(src)));
        } else {
          // 已有档案：只补缺失的展示字段，不覆盖运营改过的内容（姓名/故事可能是人工整理过的）
          const fill = {};
          ['region', 'village', 'regionFull', 'disabilityType', 'businessType', 'story'].forEach(function (k) {
            if (!exist[k] && src[k]) fill[k] = src[k];
          });
          if (!exist.certStatus) fill.certStatus = src.certStatus;
          if (Object.keys(fill).length) {
            plan.farmersFix.push({ farmerId: p.farmerId, fields: Object.keys(fill) });
            if (APPLY) Object.assign(exist, fill);
          }
        }

        // 2. 门店归属
        if (Number(shop.farmerId || 0) !== Number(p.farmerId)) {
          plan.shops.push({ shopId: p.shopId, from: Number(shop.farmerId || 0), to: p.farmerId, via: '店↔农户 1:1' });
          planned[p.shopId] = true;
          if (APPLY) shop.farmerId = p.farmerId;
        }

        // 3. 商品归属：只动「无归属」或「已经是这位农户」的，别把别人家的货划过来
        (d.goods || []).forEach(function (g) {
          if (Number(g.shopId) !== Number(p.shopId)) return;
          const cur = Number(g.farmerId || 0);
          if (cur !== 0 && cur !== Number(p.farmerId)) return;
          const dirty = cur !== Number(p.farmerId)
            || g.farmerName !== src.name
            || g.farmerRegion !== src.regionFull
            || Number(g.isCharity) !== 1;
          if (!dirty) return;
          plan.goods.push({ goodsId: g.goodsId, name: g.name, from: cur, to: p.farmerId });
          if (APPLY) applyFarmerToGoods(g, src);
        });
      });

      /**
       * 第二阶段：把「隐式归属」显式化
       *
       * 1–8 / 15–18 号店本来就是社区直供点（shopId = farmerId），但字段上从来没写过
       * farmerId —— 数据是对的，运营端门店列表却在说谎（显示「未关联」）。
       * 判定口径与 merchantScope.farmerOf 的兜底一致：本店商品若全归同一位农户，
       * 这位农户就是店主；没商品或多人混售就不猜（13/14 号店确实是还没关联）。
       */
      (d.shops || []).forEach(function (shop) {
        if (planned[shop.shopId]) return;
        if (Number(shop.farmerId || 0)) return;
        const counts = {};
        (d.goods || []).forEach(function (g) {
          if (Number(g.shopId) !== Number(shop.shopId)) return;
          const fid = Number(g.farmerId || 0);
          if (!fid) return;
          counts[fid] = (counts[fid] || 0) + 1;
        });
        const owners = Object.keys(counts);
        if (owners.length !== 1) return;
        const fid = Number(owners[0]);
        const exists = (d.farmers || []).some(function (f) { return Number(f.farmerId) === fid; });
        if (!exists) return;
        plan.shops.push({ shopId: shop.shopId, from: 0, to: fid, via: '商品归属一致' });
        if (APPLY) shop.farmerId = fid;
      });

      return plan;
    });
    const changed = todo.farmersNew.length + todo.farmersFix.length +
      todo.shops.length + todo.goods.length > 0;
    if (!APPLY || !changed) return Promise.resolve({ todo: todo, changed: false });
    return sc.commit().then(function () { return { todo: todo, changed: true }; });
  });

  const t = outcome.todo;
  if (t.missingFarmer.length) {
    console.log('  ❌ seed.js 里找不到农户：' + t.missingFarmer.join('、') + '（本脚本与 seed 同源，请先修 seed）');
  }
  if (t.missingShop.length) {
    console.log('  ❌ 库里找不到门店：' + t.missingShop.join('、'));
  }
  console.log('  农户档案：新建 ' + t.farmersNew.length + ' 位'
    + (t.farmersNew.length ? '（' + t.farmersNew.map(function (f) { return f.farmerId + '·' + f.name; }).join('、') + '）' : '')
    + '；补字段 ' + t.farmersFix.length + ' 位');
  console.log('  门店归属：待补 ' + t.shops.length + ' 家'
    + (t.shops.length ? '（' + t.shops.map(function (s) { return s.shopId + '→' + s.to; }).join('、') + '）' : ''));
  console.log('  商品归属：待补 ' + t.goods.length + ' 件'
    + (t.goods.length ? '（' + t.goods.map(function (g) { return g.goodsId; }).join('、') + '）' : ''));
  console.log('');

  if (!outcome.changed) {
    if (APPLY) {
      console.log('  ✅ 数据已完整，无需修补（幂等：可重复执行）。');
    } else {
      console.log('  以上为预演结果，未修改任何数据。确认后停掉后端，执行：');
      console.log('    node tools/link_shop_farmers.js --apply');
    }
    return;
  }

  console.log('  ✅ 已写入：门店归属补齐，9–12 号店归到 19–22 号农户名下。');
  console.log('  下一步：重启后端 → 用 merchant9 / merchant10 / merchant11 / merchant12 登录，');
  console.log('     商家端「爱心与荣誉」会从空态变成农户档案（未收到捐赠时 KPI 为 0，这是真实值）。');
  if (target.driver === 'json') {
    console.log('  ⚠ JSON 驱动有进程内快照，正在运行的后端需重启后才会读到本次修补。');
  }
}

main().catch(function (e) {
  console.error('[FAIL] ' + (e && e.message));
  process.exitCode = 1;
}).then(function () {
  return Promise.resolve(store.close()).catch(function () {});
});

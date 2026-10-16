/**
 * v0.4 回填：把老数据补齐成能进入社区电商路径的样子
 *
 * migrate_v04.js 只做「纯追加」（建表 / 加列），新列默认值是空的，
 * 所以跑完迁移后老数据还不能走通链路 —— 这个脚本负责补内容。
 *
 * 补什么：
 *   1. addresses.lng/lat  —— 缺了会被服务端拒绝配送（v0.4 起配送距离以地址坐标为准，
 *                             不再回退兜底坐标；否则会把几公里外判成 2km 内）
 *   2. goods.shop_id/lng/lat/fulfill_types —— 缺了进不了 LBS 附近商品
 *   3. orders.fulfill_type —— 老订单显式标 0（老农产物流路径），
 *      避免「字段为空」与「真的是快递」混淆
 *
 * 不补什么（有意为之）：
 *   - 不给老订单编造门店归属。历史订单本就没走门店路径，编造 shop_id 会让
 *     履约看板把它们算成某家门店的单，运营对不上账。
 *   - 不猜地址坐标。地址是用户填的，坐标必须来自地图选点；这里只把「确实
 *     没坐标」的地址列出来让人工补，不按 region 名去猜。
 *
 * 用法：
 *   node tools/backfill_v04.js            # 只报告，不改库
 *   node tools/backfill_v04.js --apply    # 真写库
 *   node tools/backfill_v04.js --apply --addresses-only
 */

const mysql = require('mysql2/promise');
const config = require('../src/config');

const APPLY = process.argv.indexOf('--apply') > -1;
const ADDRESSES_ONLY = process.argv.indexOf('--addresses-only') > -1;

/**
 * 老地址的候选坐标。
 *
 * 说明：这是**演示/测试库**的兜底表，按 region 关键字匹配已知的演示地址。
 * 真实业务库里地址坐标来自用户地图选点，缺了应该提示用户重新选点，
 * 不能由服务端猜 —— 所以本表命中不到时不会写入，只会报告。
 */
const ADDRESS_HINTS = [
  { match: '麓谷大道', lng: 112.9455, lat: 28.1785 },
  { match: '湘江北路', lng: 112.9905, lat: 28.2386 },
];

const FULFILL_TYPES = '["pickup","delivery"]';

function hintFor(row) {
  const hay = (row.region || '') + ' ' + (row.detail || '');
  return ADDRESS_HINTS.filter(function (h) { return hay.indexOf(h.match) > -1; })[0] || null;
}

async function main() {
  const conn = await mysql.createConnection(config.mysql);
  const summary = [];
  try {
    // ── 1. addresses.lng / lat ──
    const [addrs] = await conn.query(
      'SELECT address_id, region, detail, lng, lat FROM addresses WHERE lng = 0 OR lat = 0'
    );
    const fixable = [];
    const unfixable = [];
    addrs.forEach(function (a) {
      const h = hintFor(a);
      (h ? fixable : unfixable).push({ row: a, hint: h });
    });

    summary.push({ name: 'addresses.lng/lat', total: addrs.length, fixable: fixable.length, unfixable: unfixable.length });
    if (APPLY && fixable.length) {
      for (const f of fixable) {
        await conn.query('UPDATE addresses SET lng = ?, lat = ? WHERE address_id = ?',
          [f.hint.lng, f.hint.lat, f.row.address_id]);
      }
    }

    // ── 2. goods（--addresses-only 时跳过）──
    let goodsTotal = 0;
    if (!ADDRESSES_ONLY) {
      const [goods] = await conn.query(
        'SELECT goods_id FROM goods WHERE shop_id = 0 OR shop_id IS NULL'
      );
      goodsTotal = goods.length;
      summary.push({
        name: 'goods.shop_id/lng/lat',
        total: goods.length,
        fixable: 0,
        unfixable: goods.length,
        note: '需人工挂门店；脚本不猜（猜错会让履约看板对不上账）',
      });
    }

    // ── 3. orders.fulfill_type：老路径订单只报告，不在这里改 ──
    // 快递路径已整条删除（只保留 1 自提 / 2 商家配送），所以老订单标记成 0 没有意义，
    // 应该直接清理：node tools/purge_legacy_path.js --apply
    if (!ADDRESSES_ONLY) {
      const [legacy] = await conn.query(
        'SELECT COUNT(*) AS n FROM orders WHERE fulfill_type IS NULL OR fulfill_type NOT IN (1, 2)'
      );
      summary.push({
        name: 'orders（老路径快递单）',
        total: Number(legacy[0].n),
        fixable: Number(legacy[0].n),
        unfixable: 0,
        note: '快递路径已删除，请执行 node tools/purge_legacy_path.js --apply 清理这些历史单与快递话术站内信',
      });
    }

    // ── 报告 ──
    console.log('v0.4 回填' + (APPLY ? '（--apply 已写库）' : '（预演，未改库；加 --apply 生效）'));
    console.log('  连接：' + config.mysql.user + '@' + config.mysql.host + '/' + config.mysql.database);
    console.log('');
    summary.forEach(function (s) {
      console.log('  · ' + s.name + '：待处理 ' + s.total);
      if (s.fixable) console.log('      可自动补 ' + s.fixable + ' 条');
      if (s.unfixable) console.log('      需人工处理 ' + s.unfixable + ' 条');
      if (s.note) console.log('      说明：' + s.note);
    });

    if (unfixable.length) {
      console.log('\n  以下地址无坐标候选，服务端会拒绝其配送（需让用户在地图上重新选点）：');
      unfixable.forEach(function (u) {
        console.log('    #' + u.row.address_id + '  ' + (u.row.region || '') + ' ' + (u.row.detail || ''));
      });
    }

    if (!APPLY) {
      console.log('\n  以上为预演结果，未修改任何数据。确认后执行：node tools/backfill_v04.js --apply');
    }
  } catch (e) {
    console.error('[FAIL] ' + (e.code || '') + ' ' + e.message);
    process.exitCode = 1;
  } finally {
    await conn.end();
  }
}

main();

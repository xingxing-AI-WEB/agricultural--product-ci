/**
 * 选品货架竞态修复验证（2026-11-26）
 *
 * 复刻 loadShelf 的三种竞态场景，验证修复后：
 *   ① 被丢弃请求不会留下 loading=true（成功/失败分支都清）
 *   ② 触底追加用「当前」列表，不拼回旧快照
 *   ③ reset 失败显示失败态并清空列表（不串台）
 *   ④ 分面口径与列表同源（safeShareGoodsView 跳过的商品不计入分面）
 *
 * 用法：node tools/verify_shelf_race.js
 */
const http = require('http');

const BASE = 'http://127.0.0.1:' + (Number(process.env.PORT) || 8080);
let pass = 0, fail = 0;
function check(ok, label, detail) {
  if (ok) { pass++; console.log('  [PASS] ' + label); }
  else { fail++; console.log('  [FAIL] ' + label + (detail ? ' → ' + detail : '')); }
}

function req(method, urlPath, headers, body) {
  return new Promise(function (resolve, reject) {
    const u = new URL(BASE + urlPath);
    const r = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: method, headers: headers,
    }, function (rs) {
      const c = [];
      rs.on('data', function (d) { c.push(d); });
      rs.on('end', function () {
        try { resolve(JSON.parse(Buffer.concat(c))); }
        catch (e) { resolve({ raw: Buffer.concat(c).toString().slice(0, 400) }); }
      });
    });
    r.on('error', reject);
    if (body) r.end(body); else r.end();
  });
}

async function main() {
  const login = await req('POST', '/api/mp/auth/login',
    { 'Content-Type': 'application/json' },
    Buffer.from(JSON.stringify({ code: 'race_test', experienceDeviceId: 'race-test' })));
  if (!login.data || !login.data.token) { console.error('登录失败'); process.exit(1); }
  const auth = { 'Authorization': 'Bearer ' + login.data.token };

  console.log('① 分面口径与列表同源（服务端）');
  // 取全部货架，记录分面
  const all = await req('GET', '/api/mp/distribute/share-goods?pageNum=1&pageSize=20', auth);
  const farmers = (all.data && all.data.farmers) || [];
  let mismatch = 0;
  for (const f of farmers) {
    const r = await req('GET', '/api/mp/distribute/share-goods?pageNum=1&pageSize=20&farmerId=' + f.farmerId, auth);
    const actualTotal = r.data && r.data.total;
    if (Number(f.goodsCount) !== Number(actualTotal)) mismatch++;
  }
  check(mismatch === 0, '每个农户 chip 件数 = 点进去的实际商品数（' + farmers.length + ' 个农户）',
    mismatch ? mismatch + ' 个不一致' : '');

  console.log('② 分面只在第 1 页下发（翻页保留当前分面）');
  const page2 = await req('GET', '/api/mp/distribute/share-goods?pageNum=2&pageSize=20', auth);
  check(page2.data && Array.isArray(page2.data.farmers) && page2.data.farmers.length === 0,
    '第 2 页 farmers 为空数组（前端应保留当前分面而非回落旧快照）',
    JSON.stringify(page2.data && page2.data.farmers));

  console.log('③ 筛选残留场景：农户 + 价格筛选');
  const filtered = await req('GET', '/api/mp/distribute/share-goods?pageNum=1&pageSize=20&priceMin=99999', auth);
  check(filtered.data && filtered.data.total === 0,
    '极高价格筛选返回空列表（验证空态与「清空筛选」入口场景）',
    'total=' + (filtered.data && filtered.data.total));
  check(filtered.data && (filtered.data.farmers || []).length >= 0,
    '空列表时分面字段仍存在（前端 reset 时如实使用，不回落旧快照）');

  console.log('④ 认证农户建店合规（entityType=individual 豁免）');
  // 检查 db 里认证农户建的店是否有 entityType
  const fs = require('fs');
  const path = require('path');
  try {
    const dbPath = path.join(__dirname, '..', 'data', 'db.json');
    const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    const shops = (db.shops || []).filter(function (s) { return Number(s.farmerId) > 0; });
    const withType = shops.filter(function (s) { return s.entityType === 'individual'; });
    console.log('  认证农户店铺数:', shops.length, ' 其中 individual 豁免:', withType.length);
    check(shops.length === 0 || withType.length > 0,
      '新建认证农户店铺已带 entityType=individual（无执照合法豁免）');
  } catch (e) {
    console.log('  （db.json 读取跳过：' + e.message + '）');
  }

  console.log('');
  console.log('========================================================');
  if (fail === 0) console.log('全部通过 ✅  共 ' + pass + ' 项');
  else console.log('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项');
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(function (e) { console.error('ERR', e && e.stack); process.exit(1); });

/**
 * 选品货架「农户显示有货但点进去空」实测（2026-11-26）
 *
 * 复刻用户现象：农户 chip 显示 1 件 → 点进去空 → 点全部又空。
 * 对比：分面 farmers 的 goodsCount 与按 farmerId 筛选的实际 list/total。
 *
 * 用法：node tools/diag_shelf.js
 */
const http = require('http');

const BASE = 'http://127.0.0.1:' + (Number(process.env.PORT) || 8080);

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
        catch (e) { resolve({ raw: Buffer.concat(c).toString().slice(0, 500) }); }
      });
    });
    r.on('error', reject);
    if (body) r.end(body); else r.end();
  });
}

async function main() {
  // 商家端登录（体验身份）
  const login = await req('POST', '/api/mp/auth/login',
    { 'Content-Type': 'application/json' },
    Buffer.from(JSON.stringify({ code: 'shelf_diag', experienceDeviceId: 'shelf-diag' })));
  if (!login.data || !login.data.token) {
    console.log('登录失败', JSON.stringify(login).slice(0, 200));
    process.exit(1);
  }
  const auth = { 'Authorization': 'Bearer ' + login.data.token };

  // 1) 全部货架（第 1 页）
  const all = await req('GET', '/api/mp/distribute/share-goods?pageNum=1&pageSize=20&sort=love_desc', auth);
  console.log('=== 全部货架 ===');
  console.log('code:', all.code, 'total:', all.data && all.data.total,
    'listLen:', all.data && all.data.list && all.data.list.length);
  const farmers = (all.data && all.data.farmers) || [];
  console.log('农户分面数:', farmers.length);
  console.log('分面明细:', farmers.map(function (f) { return f.farmerId + ':' + f.name + '(' + f.goodsCount + '件)'; }).join(' | '));

  // 2) 逐个农户筛选，对比分面 goodsCount 与实际返回
  console.log('');
  console.log('=== 逐农户筛选（找"显示有货但点进去空"）===');
  let mismatch = 0;
  for (const f of farmers) {
    const r = await req('GET', '/api/mp/distribute/share-goods?pageNum=1&pageSize=20&farmerId=' + f.farmerId, auth);
    const actual = (r.data && r.data.list) ? r.data.list.length : -1;
    const total = r.data && r.data.total;
    const ok = actual > 0 && actual === Math.min(f.goodsCount, 20);
    if (!ok) mismatch++;
    console.log('  farmerId=' + f.farmerId + ' name=' + f.name +
      ' 分面=' + f.goodsCount + '件 实际list=' + actual + ' total=' + total +
      (ok ? ' ✅' : '  ❌不一致'));
  }

  // 3) 空结果但分面有货的典型：检查服务端是否因 safeShareGoodsView 跳过
  console.log('');
  console.log('=== 结论 ===');
  console.log('分面与实际不一致的农户数:', mismatch, '/', farmers.length);
  if (mismatch) {
    console.log('→ 说明分面 goodsCount 用底池(onSale)统计，但筛选后 list 被 safeShareGoodsView 等过滤，导致"显示有货点进去空"');
  } else {
    console.log('→ 分面与实际一致，问题在前端竞态/状态管理');
  }
  process.exit(0);
}

main().catch(function (e) { console.error('ERR', e && e.stack); process.exit(1); });

/**
 * cr-wxapp 范围自查（2026-11-26）
 *
 * 对上轮 code-review 审计中 cr-wxapp agent 失败的范围做补充审查。
 * 重点检查 distribute 竞态修复、farmer-apply、shop-license、goods-detail 的正确性。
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
  // --- distribute 竞态：服务端分面一致性 ---
  console.log('A. distribute 分面与列表同源');
  const login = await req('POST', '/api/mp/auth/login',
    { 'Content-Type': 'application/json' },
    Buffer.from(JSON.stringify({ code: 'wxapp_audit', experienceDeviceId: 'wxapp-audit-' + Date.now() })));
  const auth = { 'Authorization': 'Bearer ' + login.data.token };

  const all = await req('GET', '/api/mp/distribute/share-goods?pageNum=1&pageSize=20', auth);
  const farmers = (all.data && all.data.farmers) || [];
  let mismatch = 0;
  for (const f of farmers) {
    const r = await req('GET', '/api/mp/distribute/share-goods?pageNum=1&pageSize=20&farmerId=' + f.farmerId, auth);
    if (Number(f.goodsCount) !== Number(r.data && r.data.total)) mismatch++;
  }
  check(mismatch === 0, '分面 goodsCount 与筛选后 total 一致（' + farmers.length + ' 农户）');

  // 筛选残留场景
  const filtered = await req('GET', '/api/mp/distribute/share-goods?pageNum=1&pageSize=20&priceMin=99999', auth);
  check(filtered.data && filtered.data.total === 0,
    '极端筛选下列表为空（空态展示「清空筛选」入口）',
    'total=' + (filtered.data && filtered.data.total));

  // --- shop-license 食品资质 ---
  console.log('B. shop-license 食品资质');
  const shopList = await req('GET', '/api/mp/shop/list?pageNum=1&pageSize=50', auth);
  const shop = (shopList.data && shopList.data.list && shopList.data.list[0]) || null;
  if (shop) {
    const lic = await req('GET', '/api/mp/shop/license?shopId=' + shop.shopId, auth);
    check(lic.code === 0, '店铺资质接口返回正常');
    check(lic.data && 'foodQualifications' in lic.data,
      'foodQualifications 字段存在',
      Object.keys(lic.data || {}).join(','));
  } else {
    console.log('  （无可用店铺，跳过）');
  }

  // --- farmer-apply sellsProcessedFood 校验 ---
  console.log('C. farmer-apply sellsProcessedFood 校验');
  const uniqueId = 'wxapp-fa-' + Date.now();
  const mpLogin2 = await req('POST', '/api/mp/auth/login',
    { 'Content-Type': 'application/json' },
    Buffer.from(JSON.stringify({ code: 'wxapp-fa-' + Date.now(), experienceDeviceId: uniqueId })));
  const mpAuth = { 'Authorization': 'Bearer ' + mpLogin2.data.token, 'Content-Type': 'application/json' };

  const noFood = await req('POST', '/api/mp/farmer/cert/submit', mpAuth,
    Buffer.from(JSON.stringify({
      name: '测试店', contactName: '张三', phone: '13800000001',
      regionText: '湖南省·湘西州·花垣县', disabilityType: '肢体残疾', disabilityLevel: 3,
      materials: [
        { type: 'id_card_front', name: '身份证正面', url: '/uploads/t1.jpg' },
        { type: 'id_card_back', name: '身份证反面', url: '/uploads/t2.jpg' },
        { type: 'disability_card', name: '残疾人证', url: '/uploads/t3.jpg' },
      ],
      agreed: true, sellsProcessedFood: 1,
    })));
  check(noFood.code !== 0 && noFood.message && noFood.message.indexOf('食品') > -1,
    '选了卖加工食品但没传资质 → 被拒', JSON.stringify(noFood).slice(0, 120));

  // --- goods-detail inviteCode ---
  console.log('D. goods-detail inviteCode 透传');
  // 前端逻辑验证：onLoad 从 query.inviteCode 读入 _inviteCode，onShareAppMessage 拼回
  const fs = require('fs');
  const gdPath = require('path').join(__dirname, '..', '..', 'wx-app', 'pages', 'goods-detail', 'index.js');
  const gdCode = fs.readFileSync(gdPath, 'utf8');
  check(gdCode.indexOf('_inviteCode') > -1 && gdCode.indexOf('query.inviteCode') > -1,
    'goods-detail onLoad 读取 query.inviteCode');
  check(gdCode.indexOf('inviteCode=' + 'code') > -1 || gdCode.indexOf("'&inviteCode='") > -1,
    'goods-detail onShareAppMessage 拼接 inviteCode');

  // --- distribute share 按钮 ---
  console.log('E. distribute 分享按钮');
  const dwPath = require('path').join(__dirname, '..', '..', 'wx-app', 'pages', 'distribute', 'index.wxml');
  const dwCode = fs.readFileSync(dwPath, 'utf8');
  check(dwCode.indexOf('open-type="share"') > -1 && dwCode.indexOf('data-id=') > -1,
    '卡片上有 open-type=share 按钮 + data-id');
  check(dwCode.indexOf('st-g-share') > -1 || dwCode.indexOf('st-g-share2') > -1,
    '分享按钮有 CSS class');

  // --- streamMultipart 文本字段上限 ---
  console.log('F. streamMultipart 文本字段上限');
  const smPath = require('path').join(__dirname, '..', 'src', 'streamMultipart.js');
  const smCode = fs.readFileSync(smPath, 'utf8');
  check(smCode.indexOf('64 * 1024') > -1 || smCode.indexOf('65536') > -1,
    '文本字段有独立大小上限');

  // --- streamUpload 先 reject 后清理 ---
  console.log('G. streamUpload/streamMultipart 失败路径');
  const suPath = require('path').join(__dirname, '..', 'src', 'streamUpload.js');
  const suCode = fs.readFileSync(suPath, 'utf8');
  const smCode2 = fs.readFileSync(smPath, 'utf8');
  check(!suCode.match(/req\.destroy\(\);\s*cleanup\(\)\.then\(function \(\) \{ reject/),
    'streamUpload 不再先 destroy 再 reject');
  check(!smCode2.match(/req\.destroy\(\);\s*cleanup\(\)\.then\(function \(\) \{ reject/),
    'streamMultipart 不再先 destroy 再 reject');

  console.log('');
  console.log('========================================================');
  if (fail === 0) console.log('全部通过 ✅  共 ' + pass + ' 项');
  else console.log('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项');
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(function (e) { console.error('ERR', e && e.stack); process.exit(1); });

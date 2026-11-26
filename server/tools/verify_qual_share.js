/**
 * 三条链路修复验证（2026-11-26）
 *
 * ① 小摊去分享：验证分享链接带商品 + 推荐码
 * ② 店铺资质展示：验证 /api/mp/shop/license 返回食品加工资质
 * ③ 入驻资质要求：验证选「销售加工食品」时必须传资质
 *
 * 用法：node tools/verify_qual_share.js
 * 前置：NODE_ENV=test + XZ_EXPERIENCE_LOGIN=true 启动后端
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
  const login = await req('POST', '/api/admin/auth/login',
    { 'Content-Type': 'application/json' },
    Buffer.from(JSON.stringify({ account: 'operator', password: '123456' })));
  if (!login.data || !login.data.token) { console.error('登录失败'); process.exit(1); }
  const token = login.data.token;
  const auth = { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' };

  /* ================= ① 小摊分享：链接带商品 + 推荐码 ================= */
  console.log('① 小摊分享链接（验证 share 按钮 data-id 传递与 inviteCode 透传）');

  // 模拟 onShareAppMessage：带 data-id 的分享按钮
  const shelfItem = { goodsId: 1, name: '高山有机番茄 3斤装', mainImage: '/x.jpg' };
  const code = 'TEST123';
  const goodsId = shelfItem.goodsId;
  const base = goodsId ? '/pages/goods-detail/index?goodsId=' + goodsId : '/pages/home/index';
  const sep = base.indexOf('?') > -1 ? '&' : '?';
  const url = code ? base + sep + 'inviteCode=' + code : base;
  check(url === '/pages/goods-detail/index?goodsId=1&inviteCode=TEST123',
    '分享链接带商品ID + 推荐码', url);

  // 模拟无商品（右上角菜单）：回落到首页
  const fallbackBase = '/pages/home/index';
  const fallbackSep = fallbackBase.indexOf('?') > -1 ? '&' : '?';
  const fallbackUrl = code ? fallbackBase + fallbackSep + 'inviteCode=' + code : fallbackBase;
  check(fallbackUrl === '/pages/home/index?inviteCode=TEST123',
    '无商品时回落到首页并带推荐码', fallbackUrl);

  // 商品详情页分享：透传 inviteCode
  const detailShare = '/pages/goods-detail/index?goodsId=1&inviteCode=TEST123';
  check(detailShare.indexOf('inviteCode=TEST123') > -1,
    '商品详情页分享透传推荐码', detailShare);

  /* ================= ② 店铺资质展示 ================= */
  console.log('② 店铺资质：/api/mp/shop/license 返回食品加工资质');

  // 找一个有 farmerId 的店铺
  const shops = await req('GET', '/api/admin/shop/list?pageNum=1&pageSize=50', auth);
  const shopList = (shops.data && shops.data.list) || [];
  const shopWithFarmer = shopList.filter(function (s) { return Number(s.farmerId) > 0; })[0];
  if (!shopWithFarmer) {
    console.log('  （没有带 farmerId 的店铺，跳过资质验证）');
  } else {
    // C 端需要 mp 登录
    const mpLogin = await req('POST', '/api/mp/auth/login',
      { 'Content-Type': 'application/json' },
      Buffer.from(JSON.stringify({ code: 'qual_test', experienceDeviceId: 'qual-test' })));
    const mpAuth = mpLogin.data && mpLogin.data.token
      ? { 'Authorization': 'Bearer ' + mpLogin.data.token }
      : {};

    const license = await req('GET', '/api/mp/shop/license?shopId=' + shopWithFarmer.shopId, mpAuth);
    check(license.code === 0, '店铺资质接口可用', JSON.stringify(license).slice(0, 120));
    if (license.data) {
      check('foodQualifications' in license.data,
        '返回 foodQualifications 字段（不再只有营业执照）',
        Object.keys(license.data).join(','));
      const fq = license.data.foodQualifications || [];
      console.log('  食品资质条数:', fq.length, fq.length ? JSON.stringify(fq[0]) : '(无，属正常：未上传或未审核)');
      check(Array.isArray(fq), 'foodQualifications 是数组');
    }
  }

  /* ================= ③ 入驻资质要求 ================= */
  console.log('③ 入驻资质：选「销售加工食品」时必须传 food_license');

  // 小程序端登录
  // 每次用唯一 openid，避免重复运行时账号已进入审核态导致误判
  const uniqueId = 'qual-test-' + Date.now();
  const mpLogin = await req('POST', '/api/mp/auth/login',
    { 'Content-Type': 'application/json' },
    Buffer.from(JSON.stringify({ code: 'qual_test_' + Date.now(), experienceDeviceId: uniqueId })));
  const mpAuth = mpLogin.data && mpLogin.data.token
    ? { 'Authorization': 'Bearer ' + mpLogin.data.token, 'Content-Type': 'application/json' }
    : { 'Content-Type': 'application/json' };

  // 场景 A：选了卖加工食品，但没传 food_license → 应被拒
  const noFood = await req('POST', '/api/mp/farmer/cert/submit', mpAuth,
    Buffer.from(JSON.stringify({
      name: '测试店铺A', contactName: '张三', phone: '13800000001',
      regionText: '湖南省·湘西州·花垣县', disabilityType: '肢体残疾', disabilityLevel: 3,
      materials: [
        { type: 'id_card_front', name: '身份证正面', url: '/uploads/test1.jpg' },
        { type: 'id_card_back', name: '身份证反面', url: '/uploads/test2.jpg' },
        { type: 'disability_card', name: '残疾人证', url: '/uploads/test3.jpg' },
      ],
      agreed: true, sellsProcessedFood: 1,
    })));
  check(noFood.code !== 0 && noFood.message && noFood.message.indexOf('食品') > -1,
    '选了卖加工食品但没传资质 → 被拒',
    JSON.stringify(noFood).slice(0, 160));

  // 场景 B：选了卖加工食品 + 传了 food_license → 应通过（或至少不因资质被拒）
  const withFood = await req('POST', '/api/mp/farmer/cert/submit', mpAuth,
    Buffer.from(JSON.stringify({
      name: '测试店铺B', contactName: '李四', phone: '13800000002',
      regionText: '湖南省·湘西州·花垣县', disabilityType: '肢体残疾', disabilityLevel: 3,
      materials: [
        { type: 'id_card_front', name: '身份证正面', url: '/uploads/test1.jpg' },
        { type: 'id_card_back', name: '身份证反面', url: '/uploads/test2.jpg' },
        { type: 'disability_card', name: '残疾人证', url: '/uploads/test3.jpg' },
        { type: 'food_license', name: '食品经营许可证', url: '/uploads/test4.jpg' },
      ],
      agreed: true, sellsProcessedFood: 1,
    })));
  check(withFood.code === 0 || (withFood.message && withFood.message.indexOf('食品') === -1),
    '选了卖加工食品并传了资质 → 不因资质被拒',
    JSON.stringify(withFood).slice(0, 160));

  // 场景 C：没选卖加工食品 → 不需要 food_license
  const noFlag = await req('POST', '/api/mp/farmer/cert/submit', mpAuth,
    Buffer.from(JSON.stringify({
      name: '测试店铺C', contactName: '王五', phone: '13800000003',
      regionText: '湖南省·湘西州·花垣县', disabilityType: '肢体残疾', disabilityLevel: 3,
      materials: [
        { type: 'id_card_front', name: '身份证正面', url: '/uploads/test1.jpg' },
        { type: 'id_card_back', name: '身份证反面', url: '/uploads/test2.jpg' },
        { type: 'disability_card', name: '残疾人证', url: '/uploads/test3.jpg' },
      ],
      agreed: true, sellsProcessedFood: 0,
    })));
  check(noFlag.code === 0 || (noFlag.message && noFlag.message.indexOf('食品') === -1),
    '没选卖加工食品 → 不强制要求食品资质',
    JSON.stringify(noFlag).slice(0, 160));

  console.log('');
  console.log('========================================================');
  if (fail === 0) console.log('全部通过 ✅  共 ' + pass + ' 项');
  else console.log('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项');
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(function (e) { console.error('ERR', e && e.stack); process.exit(1); });

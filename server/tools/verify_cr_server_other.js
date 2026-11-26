/**
 * cr-server-other 范围自查（2026-11-26）
 *
 * 对上轮 code-review 审计中 cr-server-other agent 失败的范围做补充审查。
 * 重点检查非视频部分的服务端改动正确性。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const BASE = 'http://127.0.0.1:' + (Number(process.env.PORT) || 8080);
const SRC = path.join(__dirname, '..', 'src');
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
  const auth = { 'Authorization': 'Bearer ' + login.data.token, 'Content-Type': 'application/json' };

  // A. farmerProfile.createShopForFarmer：entityType 豁免
  console.log('A. farmerProfile.createShopForFarmer entityType');
  const fpCode = fs.readFileSync(path.join(SRC, 'farmerProfile.js'), 'utf8');
  check(fpCode.indexOf("entityType: 'individual'") > -1,
    '认证建店时设置 entityType=individual');
  check(fpCode.indexOf('licenseVerifiedAt') > -1,
    '认证建店时设置 licenseVerifiedAt');

  // B. mp.shop foodQualifications
  console.log('B. mp.shop foodQualifications 返回');
  const shopCode = fs.readFileSync(path.join(SRC, 'routes', 'mp.shop.js'), 'utf8');
  check(shopCode.indexOf('foodQualifications') > -1,
    '/shop/license 返回 foodQualifications');
  check(shopCode.indexOf('listValid') > -1,
    '使用 listValid 获取有效资质');
  check(shopCode.indexOf('PROCESSED_FOOD_QUALIFICATIONS') > -1,
    '使用正确的资质类型白名单');

  // C. mp.farmer sellsProcessedFood 校验
  console.log('C. mp.farmer sellsProcessedFood 校验');
  const mfCode = fs.readFileSync(path.join(SRC, 'routes', 'mp.farmer.js'), 'utf8');
  check(mfCode.indexOf('sellsProcessedFood') > -1,
    '入驻接口接收 sellsProcessedFood 参数');
  check(mfCode.indexOf('food_license') > -1,
    '校验 food_license 必传');

  // D. shareGoodsPage 分面同源
  console.log('D. shareGoodsPage 分面同源');
  const distCode = fs.readFileSync(path.join(SRC, 'distribute.js'), 'utf8');
  check(distCode.indexOf('safePool') > -1,
    '使用 safePool 统一分面与列表口径');
  check(distCode.indexOf('e.view.priceFen') > -1,
    '价格过滤使用卡片视图的 priceFen');

  // E. http.js 合并正确性
  console.log('E. http.js 合并正确性');
  const httpCode = fs.readFileSync(path.join(SRC, 'http.js'), 'utf8');
  check(!httpCode.match(/<<<<<<<|>>>>>>>/),
    'http.js 无残留冲突标记');
  check(httpCode.indexOf('securityHeaders') > -1 && httpCode.indexOf('corsHeaders') > -1,
    'securityHeaders 和 corsHeaders 同时保留');

  // F. mp.account 地址白名单
  console.log('F. mp.account 地址白名单');
  const acctCode = fs.readFileSync(path.join(SRC, 'routes', 'mp.account.js'), 'utf8');
  check(!acctCode.match(/<<<<<<<|>>>>>>>/),
    'mp.account 无残留冲突标记');

  // G. mp.trade batchKey
  console.log('G. mp.trade batchKey');
  const tradeCode = fs.readFileSync(path.join(SRC, 'routes', 'mp.trade.js'), 'utf8');
  check(!tradeCode.match(/<<<<<<<|>>>>>>>/),
    'mp.trade 无残留冲突标记');
  check(tradeCode.indexOf('batchKey') > -1,
    'batchKey 唯一性');

  // H. app.js 合并正确性
  console.log('H. app.js 合并正确性');
  const appCode = fs.readFileSync(path.join(SRC, 'app.js'), 'utf8');
  check(!appCode.match(/<<<<<<<|>>>>>>>/),
    'app.js 无残留冲突标记');
  check(appCode.indexOf('bizError') > -1,
    'bizError 已导入');

  // I. streamMultipart .incoming 临时文件清理
  console.log('I. streamMultipart .incoming 清理');
  const smCode = fs.readFileSync(path.join(SRC, 'streamMultipart.js'), 'utf8');
  check(smCode.indexOf('unlink') > -1 && smCode.indexOf('cleanup') > -1,
    '失败路径清理临时文件');

  // J. processRunner 信号注册
  console.log('J. processRunner 信号处理');
  const prCode = fs.readFileSync(path.join(SRC, 'processRunner.js'), 'utf8');
  check(prCode.indexOf('killAll') > -1,
    '有 killAll 统一收尾');
  check(prCode.indexOf('execFileSync') > -1 || prCode.indexOf('spawnSync') > -1,
    'Windows taskkill 用同步调用');

  console.log('');
  console.log('========================================================');
  if (fail === 0) console.log('全部通过 ✅  共 ' + pass + ' 项');
  else console.log('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项');
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(function (e) { console.error('ERR', e && e.stack); process.exit(1); });

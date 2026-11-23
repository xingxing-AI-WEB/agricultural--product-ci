#!/usr/bin/env node
/**
 * 店铺主体证照门禁自测（JSON 驱动 + 临时库，不碰 server/data）
 *
 * 背景：上线前审计发现 `shops` 表没有任何主体资质字段，平台无法回答
 * 「这家店背后是谁、有没有执照、哪天到期」——《电子商务法》第二十七条
 * 要求平台核验登记平台内经营者的身份与行政许可，第二十八条要求报送。
 * 这一套字段与门禁是补这个 P0 缺口，不是可选功能。
 *
 * 覆盖：
 *   ① 枚举防漂移：运营端表单的主体类型 key 必须与 server 侧 ENTITY_TYPES 一致
 *   ② 种子口径：直供点=个人自销（免登记）、社区店=个体工商户（持证）
 *   ③ 未登记证照 → 审核拦截
 *   ④ 证照往返：小写信用代码保存后读回是大写（库/接口不各写一套口径）
 *   ⑤ 过期证照 → 审核拦截（而不是「有值就放行」）
 *   ⑥ 补齐后审核通过 → 自动落核验时间
 *   ⑦ 改动证照 → 核验时间清零（换张别人的执照不能还算已核验）
 *   ⑧ 核验接口可恢复「已核验」
 *   ⑨ 个人豁免但没关联农户 → 同样拦截（豁免不等于不用核）
 *   ⑩ 格式非法（信用代码/有效期）→ 40002，不是静默存进去
 *   ⑪ 不传 entityType 的保存不动证照（改个电话不该把证照清了）
 *   ⑫ licenseState=gap 筛选只回未核验的店
 *   ⑬ C 端公示只给「已核验 + 未过期」，且永不下发照片
 *   ⑭ 30 天临期窗口与筛选
 *   ⑮ 停业→复业的证照门禁（堵住绕过审核的旁路）
 *   ⑯ 商家自助上传：不许自授豁免 / 缺项退回 / 过期不收 / 无变更 no-op /
 *      提交不清核验时间不清零以外的任何东西 / 驳回带原因并可重提
 *
 * 用法：node tools/smoke_shop_license.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = Number(process.env.SMOKE_PORT || 8802);
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-shop-license-' + Date.now());
const ROOT = path.resolve(__dirname, '../..');
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');

/* 先在进程内把环境变量设好，再加载服务（服务在 require 时开始监听） */
process.env.PORT = String(PORT);
if (USE_MYSQL) {
  /*
   * MySQL 模式：库由调用方先用 setup_mysql.js 建好并灌种子
   * （本套件会写数据，绝不能指向开发库 —— DB_NAME 必须显式给出）。
   */
  process.env.DB_DRIVER = 'mysql';
  if (!process.env.DB_NAME) {
    console.error('MySQL 模式必须显式指定 DB_NAME（本套件会写数据）');
    process.exit(1);
  }
} else {
  process.env.DB_DRIVER = 'json';
  process.env.XZ_DATA_DIR = DATA_DIR;
}
process.env.XZ_JWT_SECRET = 'smoke-secret';
process.env.NODE_ENV = 'test';
process.env.XZ_PAY_MODE = 'mock';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.XZ_TEST_BYPASS_OWN_SHOP_GUARD = 'true';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';

const server = require(path.join(__dirname, '..', 'src', 'app.js'));
const store = require(path.join(__dirname, '..', 'src', 'store.js'));
const auth = require(path.join(__dirname, '..', 'src', 'auth.js'));
const shopLicense = require(path.join(__dirname, '..', 'src', 'shopLicense.js'));
const farmerProfile = require(path.join(__dirname, '..', 'src', 'farmerProfile.js'));

let passed = 0;
const failures = [];

function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

async function api(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, {
    method: method,
    headers: headers,
    body: body === undefined || body === null ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token, label) {
  const r = await api(method, url, body, token);
  assert.strictEqual(r.code, 0, (label || url) + ' 应成功，实际：' + r.message);
  return r.data;
}

/** 断言业务失败且错误码符合预期 */
async function expectFail(method, url, body, token, code, label) {
  const r = await api(method, url, body, token);
  assert.notStrictEqual(r.code, 0, (label || url) + ' 应该失败但成功了');
  assert.strictEqual(r.code, code, (label || url) + ' 期望错误码 ' + code + '，实际 ' + r.code + '：' + r.message);
  return r;
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health')
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (j.code === 0) return resolve(j.data);
          throw new Error('health 返回异常');
        })
        .catch(function (e) {
          if (Date.now() > deadline) return reject(new Error('服务启动超时：' + e.message));
          setTimeout(poll, 200);
        });
    })();
  });
}

/** 建一家店（默认待审核 status=0），失败直接抛 */
async function createShop(token, extra) {
  const payload = Object.assign({
    name: '证照门禁测试店' + Math.floor(Math.random() * 100000),
    shopType: 1,
    province: '湖南',
    city: '长沙',
    district: '岳麓区',
    address: '岳麓区测试路 1 号',
    lng: 112.9,
    lat: 28.2,
    deliveryEnabled: 1,
    deliveryFeeFen: 300,
    freeDeliveryFen: 0,
    minOrderFen: 0,
    businessHours: '08:00-22:00',
    avgPrepareMin: 20,
    platformRate: 0.06,
  }, extra || {});
  return call('POST', '/api/admin/shop/save', payload, token, '新建店铺');
}

/**
 * 组装「改店铺」的完整 payload。
 *
 * 运营端 save 是整体覆盖语义，少传基础字段会被当成清空，
 * 所以每次改一家店都要把基础字段带全（证照字段例外：不传 = 不改）。
 */
function shopPayload(shopId, name, extra) {
  return Object.assign({
    shopId: shopId,
    name: name,
    shopType: 1,
    province: '湖南',
    city: '长沙',
    district: '岳麓区',
    address: '岳麓区测试路 1 号',
    lng: 112.9,
    lat: 28.2,
    deliveryEnabled: 1,
    deliveryFeeFen: 300,
    freeDeliveryFen: 0,
    minOrderFen: 0,
    businessHours: '08:00-22:00',
    avgPrepareMin: 20,
    platformRate: 0.06,
  }, extra || {});
}

/** 相对今天的日期文本（YYYY-MM-DD），用于临期边界断言 */
function dayText(offsetDays) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

(async function run() {
  let failed = null;
  try {
    await waitHealthy(15000);
    /*
     * 直接签发起超管会话，不走登录接口。
     * 本套件验证的是证照门禁，不是登录链路（登录由 smoke_account_security 覆盖）；
     * 用 seed 里的超管身份换来一个合法 token，鉴权路径仍然是真实的那一条。
     */
    const sc = await store.readScope();
    const admins = (sc.data && sc.data.adminUsers) || [];
    const adminRow = admins.filter(function (a) {
      return Number(a.status) === 1 && (a.roleCodes || []).indexOf('super_admin') > -1;
    })[0] || admins.filter(function (a) {
      return Number(a.status) === 1;
    })[0];
    assert.ok(adminRow, '种子数据里应有可用管理员');
    const token = auth.signToken({ scope: 'admin', adminId: adminRow.adminId }, 3600 * 1000);

    console.log('店铺主体证照门禁自测（' + (USE_MYSQL ? 'MySQL 驱动' : 'JSON 驱动') + '）');
    console.log('========================================================');

    /* ---------------- ① 枚举防漂移 ---------------- */
    console.log('① 运营端表单与后端枚举同源');
    const vue = fs.readFileSync(path.join(ROOT, 'admin/src/views/shop/index.vue'), 'utf8');
    shopLicense.ENTITY_TYPES.forEach(function (t) {
      assert.ok(
        vue.indexOf("key: '" + t.key + "'") > -1,
        '运营端 LICENSE_ENTITY_OPTIONS 缺少主体类型 ' + t.key + '（改后端忘了改前端，表单会存不进这个类型）',
      );
    });
    ok('运营端表单覆盖全部 ' + shopLicense.ENTITY_TYPES.length + ' 种主体类型');

    /* ---------------- ② 种子口径 ---------------- */
    console.log('② 种子数据：直供点免登记 / 社区店持证');
    const list = await call('GET', '/api/admin/shop/list?pageNum=1&pageSize=50', null, token, '店铺列表');
    const byId = {};
    list.list.forEach(function (s) { byId[s.shopId] = s; });

    const directPoint = byId[1];
    assert.ok(directPoint, '种子应有 shopId=1 的直供点');
    assert.strictEqual(directPoint.license.exempt, true, '直供点应标记为个人自销（免登记）');
    assert.strictEqual(directPoint.license.eligible, true, '免登记店铺只要挂了农户就应可审核');
    ok('直供点 #1：个人自销免登记，eligible=true');

    const fruitShop = byId[9];
    assert.ok(fruitShop, '种子应有 shopId=9 的社区水果店');
    assert.strictEqual(fruitShop.license.entityType, 'individual_business', '社区水果店应登记为个体工商户');
    assert.strictEqual(fruitShop.license.state, 'verified', '种子社区店应是已核验状态');
    assert.ok(fruitShop.license.licenseNo, '已核验店铺应能读到信用代码');
    ok('社区水果店 #9：个体工商户 + 已核验');

    const unregistered = byId[12];
    assert.strictEqual(unregistered.license.state, 'missing', '种子 #12 应演示「未登记」');
    assert.ok(unregistered.license.reason.indexOf('主体类型') > -1, '未登记时 reason 应指向主体类型');
    ok('社区水果店 #12：未登记，reason 文案正确');

    /* ---------------- ③ 未登记 → 审核拦截 ---------------- */
    console.log('③ 证照未登记时不能通过审核');
    const plain = await createShop(token, { name: '无证照测试店' });
    assert.strictEqual(plain.status, 0, '新建店铺应进入待审核');
    assert.strictEqual(plain.license.state, 'missing', '新建未填证照应为未登记');
    const blocked = await expectFail('POST', '/api/admin/shop/audit',
      { shopId: plain.shopId, result: 1 }, token, 40030, '无证照审核');
    assert.ok(blocked.message.indexOf('证照未就绪') > -1, '报错应说明是证照问题，实际：' + blocked.message);
    ok('未登记证照 → 40030「' + blocked.message.slice(0, 28) + '…」');

    // 驳回不该被证照拦（否则队列永远清不掉）
    const rejected = await call('POST', '/api/admin/shop/audit',
      { shopId: plain.shopId, result: 2, reason: '证照未提供，请补齐后重新提交' }, token, '驳回');
    assert.strictEqual(rejected.status, 2, '缺证照的店仍应能被驳回');
    ok('缺证照的店可以正常驳回（门禁只拦「通过」）');
    // 驳回后必须走 resubmit 才能再审核（status 2 → 0），后面还要用它验证过期拦截
    await call('POST', '/api/admin/shop/resubmit', { shopId: plain.shopId }, token, '重新提交');

    /* ---------------- ④ 证照往返 ---------------- */
    console.log('④ 证照保存后原样读回（信用代码统一大写）');
    const saved = await call('POST', '/api/admin/shop/save', {
      shopId: plain.shopId,
      name: plain.name,
      shopType: 1,
      province: '湖南', city: '长沙', district: '岳麓区',
      address: '岳麓区测试路 1 号', lng: 112.9, lat: 28.2,
      deliveryEnabled: 1, deliveryFeeFen: 300, freeDeliveryFen: 0, minOrderFen: 0,
      businessHours: '08:00-22:00', avgPrepareMin: 20, platformRate: 0.06,
      entityType: 'individual_business',
      licenseNo: '92430104ma4l9z9k9x',
      licenseName: '长沙市岳麓区测试水果店',
      licenseImg: '/uploads/seed/license-demo.png',
      licenseExpire: '长期',
    }, token, '保存证照');
    assert.strictEqual(saved.license.licenseNo, '92430104MA4L9Z9K9X', '信用代码应统一成大写');
    assert.strictEqual(saved.license.state, 'pending', '刚录入但未核验应为待核验');

    const detail = await call('GET', '/api/admin/shop/detail?shopId=' + plain.shopId, null, token, '店铺详情');
    assert.strictEqual(detail.license.licenseNo, '92430104MA4L9Z9K9X', '详情读回的信用代码应与写入一致');
    assert.strictEqual(detail.license.licenseName, '长沙市岳麓区测试水果店', '主体名称应原样读回');
    assert.strictEqual(detail.license.licenseImg, '/uploads/seed/license-demo.png', '执照图片应原样读回');
    assert.ok(Array.isArray(detail.license.options) && detail.license.options.length >= 4, '详情应下发主体类型下拉');
    ok('save → detail 往返一致，且下发 ' + detail.license.options.length + ' 个主体类型选项');

    /* ---------------- ⑤ 过期证照拦截 ---------------- */
    console.log('⑤ 证照过期不能通过审核');
    await call('POST', '/api/admin/shop/save', {
      shopId: plain.shopId, name: plain.name, shopType: 1,
      province: '湖南', city: '长沙', district: '岳麓区',
      address: '岳麓区测试路 1 号', lng: 112.9, lat: 28.2,
      deliveryEnabled: 1, deliveryFeeFen: 300, freeDeliveryFen: 0, minOrderFen: 0,
      businessHours: '08:00-22:00', avgPrepareMin: 20, platformRate: 0.06,
      entityType: 'individual_business',
      licenseNo: '92430104MA4L9Z9K9X',
      licenseName: '长沙市岳麓区测试水果店',
      licenseImg: '/uploads/seed/license-demo.png',
      licenseExpire: '2020-01-01',
    }, token, '保存过期证照');
    const expiredBlocked = await expectFail('POST', '/api/admin/shop/audit',
      { shopId: plain.shopId, result: 1 }, token, 40030, '过期证照审核');
    assert.ok(expiredBlocked.message.indexOf('到期') > -1, '报错应点明已到期，实际：' + expiredBlocked.message);
    ok('已过期证照 → 40030（不是「有值就放行」）');

    /* ---------------- ⑥ 补齐后审核通过 ---------------- */
    console.log('⑥ 补齐证照后审核通过，并自动落核验时间');
    await call('POST', '/api/admin/shop/save', {
      shopId: plain.shopId, name: plain.name, shopType: 1,
      province: '湖南', city: '长沙', district: '岳麓区',
      address: '岳麓区测试路 1 号', lng: 112.9, lat: 28.2,
      deliveryEnabled: 1, deliveryFeeFen: 300, freeDeliveryFen: 0, minOrderFen: 0,
      businessHours: '08:00-22:00', avgPrepareMin: 20, platformRate: 0.06,
      entityType: 'individual_business',
      licenseNo: '92430104MA4L9Z9K9X',
      licenseName: '长沙市岳麓区测试水果店',
      licenseImg: '/uploads/seed/license-demo.png',
      licenseExpire: '长期',
    }, token, '补齐证照');
    const audited = await call('POST', '/api/admin/shop/audit',
      { shopId: plain.shopId, result: 1 }, token, '审核通过');
    assert.strictEqual(audited.status, 1, '审核通过后应营业中');
    assert.strictEqual(audited.license.state, 'verified', '审核通过即视为已核验');
    assert.ok(audited.license.verifiedAt > 0, '应落核验时间戳');
    ok('审核通过 → state=verified，核验时间已落库');

    /* ---------------- ⑦ 改动证照清零核验 ---------------- */
    console.log('⑦ 改动证照字段必须清零核验时间');
    const edited = await call('POST', '/api/admin/shop/save', {
      shopId: plain.shopId, name: plain.name, shopType: 1,
      province: '湖南', city: '长沙', district: '岳麓区',
      address: '岳麓区测试路 1 号', lng: 112.9, lat: 28.2,
      deliveryEnabled: 1, deliveryFeeFen: 300, freeDeliveryFen: 0, minOrderFen: 0,
      businessHours: '08:00-22:00', avgPrepareMin: 20, platformRate: 0.06,
      entityType: 'individual_business',
      // 换了一张别人的执照
      licenseNo: '92430104MA4L9Z9K9Y',
      licenseName: '长沙市岳麓区另一家水果店',
      licenseImg: '/uploads/seed/license-demo.png',
      licenseExpire: '长期',
    }, token, '换证');
    assert.strictEqual(edited.license.verifiedAt, 0, '换证后核验时间必须清零');
    assert.strictEqual(edited.license.state, 'pending', '换证后应回到待核验');
    ok('换证 → 核验时间清零，状态回到待核验');

    /* ---------------- ⑧ 核验接口恢复 ---------------- */
    console.log('⑧ 核验接口可把待核验恢复成已核验');
    const verified = await call('POST', '/api/admin/shop/verify-license',
      { shopId: plain.shopId }, token, '核验证照');
    assert.strictEqual(verified.state, 'verified', '核验后应为已核验');
    assert.ok(verified.verifiedAt > 0, '核验后应有时间戳');
    ok('verify-license → state=verified');

    /* ---------------- ⑨ 豁免但没农户 ---------------- */
    console.log('⑨ 个人豁免必须挂在已认证农户上');
    const solo = await createShop(token, { name: '无农户个人店', shopType: 3 });
    await call('POST', '/api/admin/shop/save', {
      shopId: solo.shopId, name: solo.name, shopType: 3,
      province: '湖南', city: '长沙', district: '岳麓区',
      address: '岳麓区测试路 2 号', lng: 112.9, lat: 28.2,
      deliveryEnabled: 1, deliveryFeeFen: 300, freeDeliveryFen: 0, minOrderFen: 0,
      businessHours: '08:00-22:00', avgPrepareMin: 20, platformRate: 0.06,
      entityType: 'individual',
      // 刻意不传 farmerId
    }, token, '个人店设置主体类型');
    const soloBlocked = await expectFail('POST', '/api/admin/shop/audit',
      { shopId: solo.shopId, result: 1 }, token, 40030, '无农户个人店审核');
    assert.ok(soloBlocked.message.indexOf('农户') > -1, '报错应指向农户关联，实际：' + soloBlocked.message);
    ok('个人豁免但未关联农户 → 40030（理由指向农户）');

    /* ---------------- ⑩ 格式非法 ---------------- */
    console.log('⑩ 非法格式直接拒绝，不静默入库');
    const badNo = await expectFail('POST', '/api/admin/shop/save', {
      shopId: plain.shopId, name: plain.name, shopType: 1,
      province: '湖南', city: '长沙', district: '岳麓区',
      address: '岳麓区测试路 1 号', lng: 112.9, lat: 28.2,
      deliveryEnabled: 1, deliveryFeeFen: 300, freeDeliveryFen: 0, minOrderFen: 0,
      businessHours: '08:00-22:00', avgPrepareMin: 20, platformRate: 0.06,
      entityType: 'individual_business', licenseNo: '!!非法!!',
    }, token, 40002, '非法信用代码');
    assert.ok(badNo.message.indexOf('信用代码') > -1, '报错应指向信用代码，实际：' + badNo.message);

    const badDate = await expectFail('POST', '/api/admin/shop/save', {
      shopId: plain.shopId, name: plain.name, shopType: 1,
      province: '湖南', city: '长沙', district: '岳麓区',
      address: '岳麓区测试路 1 号', lng: 112.9, lat: 28.2,
      deliveryEnabled: 1, deliveryFeeFen: 300, freeDeliveryFen: 0, minOrderFen: 0,
      businessHours: '08:00-22:00', avgPrepareMin: 20, platformRate: 0.06,
      entityType: 'individual_business', licenseExpire: '2026-02-31',
    }, token, 40002, '假日期');
    assert.ok(badDate.message.indexOf('有效期') > -1, '报错应指向有效期，实际：' + badDate.message);
    ok('非法信用代码 / 2026-02-31 这类假日期 → 40002');

    /* ---------------- ⑪ 不传 entityType 不动证照 ---------------- */
    console.log('⑪ 不传主体验照字段的保存不能冲掉证照');
    const before = await call('GET', '/api/admin/shop/detail?shopId=' + plain.shopId, null, token, '改前详情');
    await call('POST', '/api/admin/shop/save', {
      // 老前端 / 脚本：只改电话，整组证照字段一个都不传
      shopId: plain.shopId, name: plain.name, shopType: 1,
      province: '湖南', city: '长沙', district: '岳麓区',
      address: '岳麓区测试路 1 号', lng: 112.9, lat: 28.2,
      deliveryEnabled: 1, deliveryFeeFen: 300, freeDeliveryFen: 0, minOrderFen: 0,
      businessHours: '08:00-22:00', avgPrepareMin: 20, platformRate: 0.06,
      phone: '13800001111',
    }, token, '只改电话');
    const after = await call('GET', '/api/admin/shop/detail?shopId=' + plain.shopId, null, token, '改后详情');
    assert.strictEqual(after.license.licenseNo, before.license.licenseNo, '信用代码不该被清空');
    assert.strictEqual(after.license.verifiedAt, before.license.verifiedAt, '核验时间不该被清零');
    assert.strictEqual(after.phone, '13800001111', '电话应该真的改了');
    ok('只改电话：证照与核验时间原样保留');

    /* ---------------- ⑫ gap 筛选 ---------------- */
    console.log('⑫ licenseState=gap 只回未核验的店');
    const gap = await call('GET', '/api/admin/shop/list?licenseState=gap&pageNum=1&pageSize=50', null, token, 'gap 筛选');
    assert.ok(gap.list.length > 0, '种子里有未核验的店，gap 不应为空');
    gap.list.forEach(function (s) {
      assert.notStrictEqual(s.license.state, 'verified', 'gap 结果里不该出现已核验的店：' + s.name);
    });
    const verifiedList = await call('GET', '/api/admin/shop/list?licenseState=verified&pageNum=1&pageSize=50', null, token, 'verified 筛选');
    verifiedList.list.forEach(function (s) {
      assert.strictEqual(s.license.state, 'verified', 'verified 筛选只该回已核验：' + s.name);
    });
    ok('gap=' + gap.list.length + ' 家待办，verified=' + verifiedList.list.length + ' 家已核验');

    /* ---------------- KPI 口径自洽 ---------------- */
    const sum = verifiedList.summary.license;
    assert.strictEqual(
      sum.verified + sum.missing + sum.expired + sum.pending,
      verifiedList.summary.total,
      '证照五态之和应等于店铺总数（KPI 不能漏算）',
    );
    ok('KPI 口径自洽：verified ' + sum.verified + ' + missing ' + sum.missing +
      ' + expired ' + sum.expired + ' + pending ' + sum.pending + ' = ' + verifiedList.summary.total);

    /* ---------------- ⑬ C 端公示（《电商法》第十五条） ---------------- */
    console.log('⑬ C 端公示：只公示已核验且有效的主体信息');
    const pub = await call('GET', '/api/mp/shop/license?shopId=' + plain.shopId,
      null, undefined, 'C 端公示');
    assert.strictEqual(pub.license.disclosed, true, '已核验且营业中的店应当公示');
    assert.strictEqual(pub.license.licenseNo, '92430104MA4L9Z9K9Y', '公示的信用代码应与核验登记一致');
    assert.strictEqual(pub.license.exempt, false, '个体工商户不属于免登记主体');
    assert.ok(pub.license.licenseName, '公示必须带主体名称 —— 报送与人工核对都靠它');
    assert.ok(pub.license.verifiedDate, '公示要给核验日期，否则说不清「什么时候核过」');
    /*
     * 照片不下发：营业执照原图外流会被拿去冒用开店。
     * 这里断言整个响应体不含 /uploads/ 路径，比只查一个字段更严 ——
     * 以后有人「顺手」加个 img 字段进来，这条也会挡住。
     */
    assert.strictEqual(pub.license.licenseImg, undefined, '公示内容不得包含执照照片字段');
    assert.ok(JSON.stringify(pub).indexOf('/uploads/') === -1, '响应体里不该出现任何上传文件路径');
    ok('已核验店公示：' + pub.license.entityTypeLabel + ' / ' + pub.license.licenseNo + '（不含照片）');

    // 未核验 / 已过期 / 要素不全：一律不公示 —— 没核过就挂出去，比不公示更糟
    const nowMs = Date.now();
    const sample = {
      entityType: 'individual_business',
      licenseNo: '92430104MA4L9Z9K9Y',
      licenseName: '长沙市岳麓区测试水果店',
      licenseImg: '/uploads/seed/license-demo.png',
      licenseExpire: '长期',
    };
    assert.strictEqual(
      shopLicense.publicView(Object.assign({}, sample, { licenseVerifiedAt: 0 }), nowMs).disclosed,
      false, '未核验不得公示');
    assert.strictEqual(
      shopLicense.publicView(Object.assign({}, sample, {
        licenseVerifiedAt: nowMs, licenseExpire: '2020-01-01',
      }), nowMs).disclosed,
      false, '已过期不得公示');
    assert.strictEqual(
      shopLicense.publicView(Object.assign({}, sample, { licenseVerifiedAt: nowMs, licenseImg: '' }), nowMs).disclosed,
      false, '要素不全不得公示');
    ok('未核验 / 已过期 / 要素不全 → 一律不公示');

    // 免登记主体（个人自销自产农副产品）：公示的是「无需登记」这个事实本身
    const exemptPub = shopLicense.publicView(
      { entityType: 'individual', farmerId: 1, licenseVerifiedAt: nowMs }, nowMs);
    assert.strictEqual(exemptPub.disclosed, true, '豁免户已核验应公示免登记说明');
    assert.strictEqual(exemptPub.exempt, true, '应标记为免登记');
    assert.ok(exemptPub.note.indexOf('第十条') > -1, '免登记说明要给出法条依据，实际：' + exemptPub.note);
    assert.strictEqual(exemptPub.licenseNo, '', '豁免户没有信用代码，不能编一个出来');
    assert.strictEqual(exemptPub.licenseExpire, '', '豁免户没有证照有效期');
    ok('免登记主体：公示「依法无需办理市场主体登记」+ 法条依据');

    /* ---------------- ⑭ 临期提醒（第二十七条「定期核验更新」） ---------------- */
    console.log('⑭ 证照 30 天内到期要能提前发现');
    assert.strictEqual(shopLicense.isExpiring(dayText(20)), true, '20 天后到期应算临期');
    assert.strictEqual(shopLicense.isExpiring(dayText(29)), true, '29 天后到期应算临期');
    assert.strictEqual(shopLicense.isExpiring(dayText(40)), false,
      '40 天后到期不该报临期 —— 提醒放太宽就变成噪音，没人会看');
    assert.strictEqual(shopLicense.isExpiring('长期'), false, '长期证照永不临期');
    assert.strictEqual(shopLicense.isExpiring('2020-01-01'), false, '已过期归「已过期」，不混进临期');
    ok('临期窗口 30 天：20/29 天算，40 天不算，长期与已过期都不算');

    // 接口层：临期的店要能被筛出来（运营的实际动作是「点一下拿到换证清单」）
    const soonText = dayText(20);
    await call('POST', '/api/admin/shop/save', shopPayload(plain.shopId, plain.name, {
      entityType: 'individual_business',
      licenseNo: '92430104MA4L9Z9K9Y',
      licenseName: '长沙市岳麓区测试水果店',
      licenseImg: '/uploads/seed/license-demo.png',
      licenseExpire: soonText,
    }), token, '改成临期');
    const expiringList = await call('GET',
      '/api/admin/shop/list?licenseState=expiring&pageNum=1&pageSize=50', null, token, '临期筛选');
    const soonRow = expiringList.list.filter(function (s) { return s.shopId === plain.shopId; })[0];
    assert.ok(soonRow, '刚改成 ' + soonText + ' 到期的店应出现在临期队列里');
    assert.strictEqual(soonRow.license.expiring, true, '列表行应标出临期');
    assert.ok(expiringList.summary.license.expiring >= 1, 'KPI 临期数应 >= 1');
    // 临期不改变核验状态本身（换证清零是另一条规则，这里只改有效期，核验时间保持）
    assert.notStrictEqual(soonRow.license.state, 'expired', '临期不等于过期，状态不该是 expired');
    ok('临期筛选：命中 ' + expiringList.list.length + ' 家，KPI 计数 ' +
      expiringList.summary.license.expiring);

    // 复原成长期有效并重新核验，避免影响后面的复业用例
    await call('POST', '/api/admin/shop/save', shopPayload(plain.shopId, plain.name, {
      entityType: 'individual_business',
      licenseNo: '92430104MA4L9Z9K9Y',
      licenseName: '长沙市岳麓区测试水果店',
      licenseImg: '/uploads/seed/license-demo.png',
      licenseExpire: '长期',
    }), token, '复原长期');
    await call('POST', '/api/admin/shop/verify-license', { shopId: plain.shopId }, token, '重新核验');

    /* ---------------- ⑮ 复业门禁 ---------------- */
    console.log('⑮ 停业后复业同样要过证照门禁（堵住绕过审核的旁路）');
    const reopen = await createShop(token, { name: '复业门禁测试店' + Math.floor(Math.random() * 10000) });
    const reopenLicense = {
      entityType: 'individual_business',
      licenseNo: '92430104MA4L8Y8J8W',
      licenseName: '长沙市岳麓区复业测试水果店',
      licenseImg: '/uploads/seed/license-demo.png',
      licenseExpire: '长期',
    };
    await call('POST', '/api/admin/shop/save',
      shopPayload(reopen.shopId, reopen.name, reopenLicense), token, '补齐证照');
    const opened = await call('POST', '/api/admin/shop/audit',
      { shopId: reopen.shopId, result: 1 }, token, '审核通过');
    assert.strictEqual(opened.status, 1, '证照齐全应能审核通过并营业');

    await call('POST', '/api/admin/shop/status', { shopId: reopen.shopId, status: 3 }, token, '先停业');
    // 停业期间执照到期：这是真实会发生的场景（一停半年，回来执照已经过期）
    await call('POST', '/api/admin/shop/save', shopPayload(reopen.shopId, reopen.name,
      Object.assign({}, reopenLicense, { licenseExpire: '2020-01-01' })), token, '执照到期');
    const reopenBlocked = await expectFail('POST', '/api/admin/shop/status',
      { shopId: reopen.shopId, status: 1 }, token, 40030, '证照过期复业');
    assert.ok(reopenBlocked.message.indexOf('证照') > -1,
      '报错应指向证照问题，实际：' + reopenBlocked.message);
    ok('执照到期的停业店不能直接复业 → 40030「' + reopenBlocked.message.slice(0, 24) + '…」');

    // 换证后应当能正常复业（门禁不能变成「永远开不了门」）
    await call('POST', '/api/admin/shop/save', shopPayload(reopen.shopId, reopen.name,
      Object.assign({}, reopenLicense, { licenseExpire: '2030-12-31' })), token, '换新证');
    await call('POST', '/api/admin/shop/verify-license', { shopId: reopen.shopId }, token, '核验新证');
    const reopened = await call('POST', '/api/admin/shop/status',
      { shopId: reopen.shopId, status: 1 }, token, '换证后复业');
    assert.strictEqual(reopened.status, 1, '换证并核验后应能复业');
    ok('换证 + 核验后可以正常复业（门禁只拦不合规，不挡正常经营）');

    /* ---------------- ⑯ 商家自助上传 ---------------- */
    console.log('⑯ 商家自助上传：能填，但不能自己核、不能自授豁免');
    const mpLogin = await call('POST', '/api/mp/auth/login', { code: 'shop-license-mp' }, null, '商家登录');
    const mpToken = mpLogin.token;
    const mpUid = Number((mpLogin.userInfo && mpLogin.userInfo.userId) || mpLogin.userId || 0);
    assert.ok(mpUid > 0, '登录应返回 userId');

    const mx = await store.runInScope(function (d) {
      const farmer = (d.farmers || [])[0];
      assert.ok(farmer, '种子里应有农户');
      farmer.userId = mpUid;
      farmer.certStatus = 1;
      let shop = (d.shops || []).filter(function (s) {
        return Number(s.farmerId) === Number(farmer.farmerId);
      })[0];
      if (!shop) shop = farmerProfile.createShopForFarmer(d, farmer);
      shop.status = 1;
      shop.ownerUserId = mpUid;
      // 清空证照：模拟「运营还没代录，等商家自己交」——商家自助上传的主场景
      shop.entityType = '';
      shop.licenseNo = '';
      shop.licenseName = '';
      shop.licenseImg = '';
      shop.licenseExpire = '';
      shop.licenseVerifiedAt = 0;
      shop.licenseSubmitAt = 0;
      shop.licenseRejectReason = '';
      return { farmerId: Number(farmer.farmerId), shopId: Number(shop.shopId) };
    });
    ok('准备数据：认证农户 + 门店（证照留空）');

    const view0 = await call('GET', '/api/mp/merchant/shop', undefined, mpToken, '商家读店铺');
    assert.strictEqual(view0.license.state, 'missing', '初始应为未登记，实际：' + view0.license.state);
    ok('商家端视图：未登记（含主体类型下拉与提示文案）');

    /*
     * 这条是整个自助上传里最要紧的门禁：`individual` 能免执照。
     * 如果商家能自己勾，「平台核验」就变成了「商家自己宣布免检」。
     */
    await expectFail('POST', '/api/mp/merchant/shop/license',
      { entityType: 'individual' }, mpToken, 40311, '商家自选豁免');
    ok('商家不能自己勾「个人自产自销」免登记 → 40311（豁免只能由平台裁定）');

    const miss = await expectFail('POST', '/api/mp/merchant/shop/license',
      { entityType: 'individual_business', licenseNo: '92430104MA4L7X7H7Y' },
      mpToken, 40311, '缺项提交');
    assert.ok(miss.message.indexOf('证照主体名称') > -1,
      '应指出缺主体名称，实际：' + miss.message);
    ok('缺项一次退回：' + miss.message.slice(0, 28) + '…');

    await expectFail('POST', '/api/mp/merchant/shop/license', {
      entityType: 'individual_business',
      licenseNo: '92430104MA4L7X7H7Y',
      licenseName: '长沙市岳麓区商家自传水果店',
      licenseImg: '/uploads/seed/license-demo.png',
      licenseExpire: '2020-01-01',
    }, mpToken, 40311, '过期执照');
    ok('过期执照不收（运营端可留档，商家端交了也是白交）');

    const goodLicense = {
      entityType: 'individual_business',
      // 故意小写：服务端要转大写，库与接口不能各写一套口径
      licenseNo: '92430104ma4l7x7h7y',
      licenseName: '长沙市岳麓区商家自传水果店',
      licenseImg: '/uploads/seed/license-demo.png',
      licenseExpire: '长期',
    };
    const sub1 = await call('POST', '/api/mp/merchant/shop/license', goodLicense, mpToken, '商家提交');
    assert.strictEqual(sub1.changed, true, '首次提交应 changed=true');
    assert.strictEqual(sub1.license.state, 'pending', '提交后应为待核验');
    assert.strictEqual(sub1.license.verifiedAt, 0, '商家提交不能自己变成已核验');
    assert.ok(sub1.license.submitAt > 0, '应记录提交时间');
    assert.strictEqual(sub1.license.licenseNo, '92430104MA4L7X7H7Y', '证号应转大写');
    ok('提交成功 → 待核验、核验时间仍为 0、证号已转大写');

    const adminList = await call('GET',
      '/api/admin/shop/list?pageNum=1&pageSize=200', undefined, token, '运营列表');
    const mpShopRow = (adminList.list || []).filter(function (s) {
      return Number(s.shopId) === mx.shopId;
    })[0];
    assert.ok(mpShopRow, '运营列表应能查到该店');
    assert.strictEqual(mpShopRow.license.state, 'pending', '运营端应看到待核验');
    assert.ok(mpShopRow.license.submitAt > 0, '列表要带商家提交时间');
    assert.ok(adminList.summary.license.merchantSubmitted >= 1,
      'KPI 应统计到商家自助提交，实际：' + adminList.summary.license.merchantSubmitted);
    ok('运营端列表：待核验 + 提交时间 + 「商家提交 ' +
      adminList.summary.license.merchantSubmitted + ' 家」KPI');

    await call('POST', '/api/admin/shop/verify-license', { shopId: mx.shopId }, token, '核验通过');

    /*
     * 最容易被忽略的一条：商家点一下「保存」但什么都没改，不能把已核验冲掉。
     * 冲掉的直接后果是 C 端公示凭空消失 —— 平台自己在违反第十五条。
     */
    const noop = await call('POST', '/api/mp/merchant/shop/license',
      Object.assign({}, goodLicense, { licenseNo: '92430104MA4L7X7H7Y' }), mpToken, '原样重提');
    assert.strictEqual(noop.changed, false, '内容未变应 changed=false');
    assert.strictEqual(noop.license.state, 'verified', '不能把已核验冲成待核验');
    ok('一字未改就保存 → no-op，已核验不被冲掉（否则公示会消失）');

    const sub2 = await call('POST', '/api/mp/merchant/shop/license',
      Object.assign({}, goodLicense, { licenseNo: '92430104MA4L7X7H7Z' }), mpToken, '换证');
    assert.strictEqual(sub2.changed, true, '改动应 changed=true');
    assert.strictEqual(sub2.license.state, 'pending', '换证后应回到待核验');
    assert.strictEqual(sub2.license.verifiedAt, 0, '换证必须清零核验');
    ok('商家换证 → 立刻转待核验，公示随之暂停（宁可暂时不公示，也不公示没核过的）');

    await expectFail('POST', '/api/admin/shop/verify-license',
      { shopId: mx.shopId, action: 'reject' }, token, 40002, '空理由驳回');
    ok('驳回不写理由 → 40002（否则商家不知道该改什么）');

    const rej = await call('POST', '/api/admin/shop/verify-license',
      { shopId: mx.shopId, action: 'reject', reason: '执照照片反光，主体名称看不清' },
      token, '驳回');
    assert.strictEqual(rej.state, 'rejected', '应为已驳回，实际：' + rej.state);
    assert.strictEqual(rej.rejected, true, 'rejected 标记应置位');
    assert.ok(String(rej.rejectReason || '').indexOf('反光') > -1, '列表摘要应带驳回原因');
    ok('驳回成功 → 状态「已驳回」+ 原因落库（列表就能看到）');

    const viewRej = await call('GET', '/api/mp/merchant/shop', undefined, mpToken, '商家读驳回');
    assert.strictEqual(viewRej.license.state, 'rejected');
    assert.ok(viewRej.license.tip.indexOf('反光') > -1,
      '商家端提示要含原因，实际：' + viewRej.license.tip);
    ok('商家端看到原因：「' + viewRej.license.tip.slice(0, 22) + '…」');

    const requeue = await call('POST', '/api/mp/merchant/shop/license',
      Object.assign({}, goodLicense, { licenseNo: '92430104MA4L7X7H7Z' }), mpToken, '重提');
    assert.strictEqual(requeue.changed, true, '驳回后原样重提应重新排队');
    assert.strictEqual(requeue.license.rejectReason, '', '重提要清掉旧的驳回原因');
    assert.strictEqual(requeue.license.state, 'pending');
    ok('驳回后原样重提 → 重新排队，旧原因清空（不然商家一直看到旧的未通过）');

    await call('POST', '/api/admin/shop/verify-license', { shopId: mx.shopId }, token, '再核验');
    const afterPass = await call('GET', '/api/mp/merchant/shop', undefined, mpToken, '读通过后');
    assert.strictEqual(afterPass.license.state, 'verified');
    assert.strictEqual(afterPass.license.rejectReason, '', '通过后驳回记录要清空');
    ok('核验通过后驳回记录清空，商家端不再挂旧理由');
  } catch (e) {
    failed = e;
  } finally {
    if (typeof server.close === 'function') server.close();
    // 临时数据目录不留垃圾（同 run_regression 里其它用例的做法）
    if (!USE_MYSQL) {
      try {
        fs.rmSync(DATA_DIR, { recursive: true, force: true });
      } catch (e) { /* 文件可能还被占用，忽略 */ }
    }
  }

  console.log('--------------------------------------------------------');
  if (failed) {
    console.error('失败：' + failed.message);
    console.error(failed.stack);
    console.log('PASS ' + passed + ' / FAIL 1');
    process.exit(1);
  }
  console.log('全部通过：PASS ' + passed + ' / FAIL ' + failures.length);
  process.exit(0);
})();

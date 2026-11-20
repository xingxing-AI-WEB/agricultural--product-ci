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

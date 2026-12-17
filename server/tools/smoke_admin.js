process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * 运营端接口契约自测
 *
 * 逐条对应 admin/src/api/*.ts 里前端真正调用的接口与字段，
 * 断言「页面读得到的字段」都存在（TypeScript 接口要求的字段全部覆盖）。
 *
 * 用法：node tools/smoke_admin.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8789;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-admin-smoke-' + Date.now());

process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
// ≥ 32 位：NODE_ENV=production 时 config 会拦截 17 位短密钥，不让脚本因为短密钥而启动失败
process.env.XZ_JWT_SECRET = 'admin-smoke-secret-0123456789abcdef';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
// 测试夹具使用固定假 code，必须隔离真实微信凭据；否则会请求 code2session 并得到 40029。
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';

const server = require(path.join(__dirname, '..', 'src', 'app.js'));

let passed = 0;
let skipped = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

async function api(method, url, body, token, params) {
  const qs = params
    ? '?' + Object.keys(params).filter(function (k) {
        return params[k] !== undefined && params[k] !== null;
      }).map(function (k) {
        return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
      }).join('&')
    : '';
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url + qs, {
    method: method,
    headers: headers,
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json = await res.json();
  return { status: res.status, code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token, params) {
  const r = await api(method, url, body, token, params);
  assert.strictEqual(r.code, 0, url + ' 应成功，实际：' + r.message);
  return r.data;
}

/** 断言对象包含指定字段（值为 undefined 视为缺失） */
function hasFields(obj, fields, label) {
  fields.forEach(function (f) {
    assert.ok(obj && obj[f] !== undefined, (label || '') + ' 缺少字段 ' + f);
  });
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health')
        .then(function (r) { return r.json(); })
        .then(function (j) { resolve(j.data); })
        .catch(function () {
          if (Date.now() > deadline) return reject(new Error('服务启动超时'));
          setTimeout(poll, 200);
        });
    })();
  });
}

/** 完整登录（MFA 已下线，所有账号均为一步） */
async function login(account) {
  return call('POST', '/api/admin/auth/login', { account: account, password: '123456' });
}

(async function run() {
  let failed = null;
  try {
    await waitHealthy(15000);
    await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的运营数据污染断言
    console.log('运营端接口契约自测（服务已在 :' + PORT + ' 启动）');
    console.log('========================================================');
    console.log('① 登录 / 权限');

    const superLogin = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
    assert.strictEqual(superLogin.mfaRequired, undefined, 'MFA 已下线，登录不应再返回 mfaRequired');
    assert.ok(superLogin.token, '登录成功应直接返回 token');
    ok('超管一步登录：账号密码 → 直接签发 token（无动态码）');

    const bad = await api('POST', '/api/admin/auth/login', { account: 'superadmin', password: 'wrong-password' }, null);
    assert.notStrictEqual(bad.code, 0, '错误密码应被拒');
    ok('错误密码被拦截：' + bad.message);

    hasFields(superLogin, ['token', 'userInfo', 'roleCodes', 'permissions'], 'LoginResult');
    hasFields(superLogin.userInfo, ['id', 'account', 'name', 'orgName'], 'userInfo');
    assert.ok(superLogin.permissions.indexOf('*') > -1, '超管权限应为 *');
    const superToken = superLogin.token;
    ok('一步登录响应 → token + userInfo{id,account,name,orgName} + roleCodes');

    const profile = await call('GET', '/api/admin/auth/profile', null, superToken);
    hasFields(profile, ['userInfo', 'roleCodes', 'permissions'], 'ProfileResult');
    ok('当前账号信息（ProfileResult）字段齐备');

    const operatorLogin = await login('operator');
    const operatorToken = operatorLogin.token;
    assert.ok(operatorLogin.permissions.length > 5 && operatorLogin.permissions.indexOf('*') === -1, '运营专员应为权限子集');
    ok('运营专员登录（权限 ' + operatorLogin.permissions.length + ' 项，无 *）');

    const auditorLogin = await login('auditor');
    const auditorToken = auditorLogin.token;
    ok('农户审核员登录（角色 ' + auditorLogin.roleCodes.join('/') + '）');
    const auditorCreate = await api('POST', '/api/admin/farmer/create', {
      name: '越权建档测试', contactName: '测试', phone: '13800009998',
    }, auditorToken);
    assert.strictEqual(auditorCreate.code, 40302, '审核员不能代建商家');
    const auditorReset = await api('POST', '/api/admin/farmer/enroll-reset', {
      farmerId: 1, clearOwner: 1,
    }, auditorToken);
    assert.strictEqual(auditorReset.code, 40302, '审核员不能解绑商家入驻人');
    ok('只读审核员不能代建商家或重置入驻码');

    // 2026-11-12：运营专员补齐资金只读权限（结算 / 台账 / 分账配置），
    // 但仍不能确认结算、登记打款 —— 只读与写入必须是两个权限码。
    const canReadSettlement = await api('GET', '/api/admin/settlement/list', null, operatorToken, { pageNum: 1 });
    assert.strictEqual(canReadSettlement.code, 0, '运营专员应能只读结算管理');
    const canReadLedger = await api('GET', '/api/admin/finance/ledger', null, operatorToken, { pageNum: 1 });
    assert.strictEqual(canReadLedger.code, 0, '运营专员应能只读支付台账');
    const canReadSplit = await api('GET', '/api/admin/settlement-config/list', null, operatorToken);
    assert.strictEqual(canReadSplit.code, 0, '运营专员应能只读分账配置');
    const noSettleConfirm = await api('POST', '/api/admin/settlement/confirm', {
      settlementNo: 'SMOKE-NOT-EXIST', status: 1,
    }, operatorToken);
    assert.strictEqual(noSettleConfirm.code, 40302, '运营专员确认结算仍应 403');
    ok('运营专员资金页只读可达，确认结算仍 403（服务端权限二次校验）');

    const noRoleRead = await api('GET', '/api/admin/system/role/list', null, operatorToken);
    assert.strictEqual(noRoleRead.code, 40302, '运营专员读取角色管理应 403');
    ok('越权读取角色管理 → 403（只读接口同样校验权限）');

    const noAudit = await api('POST', '/api/admin/farmer/audit', { farmerId: 1, result: 1 }, operatorToken);
    assert.strictEqual(noAudit.code, 40302, '运营专员无审核权限');
    ok('越权农户审核 → 403');

    console.log('========================================================');
    console.log('② 工作台');

    const kpi = await call('GET', '/api/admin/dashboard/kpi', null, superToken);
    // v0.4：「待发货」口径改为门店履约的「待接单」（pendingAccept / pendingAcceptOverdue）
    hasFields(kpi, ['todayOrder', 'todayOrderDelta', 'todayAmountFen', 'todayAmountDelta', 'pendingAccept',
      'pendingAcceptOverdue', 'charityIncomeTotalFen', 'farmerCount', 'villageCount'], 'DashboardKpi');
    ok('KPI 9 个字段齐备（今日订单 ' + kpi.todayOrder + ' / 待接单 ' + kpi.pendingAccept + ' / 帮扶农户 ' + kpi.farmerCount + '）');

    const trend = await call('GET', '/api/admin/dashboard/trend', null, superToken, { days: 14 });
    hasFields(trend, ['dates', 'amounts', 'orders'], 'TrendData');
    assert.strictEqual(trend.dates.length, 14, '趋势天数应与请求一致');
    ok('销售趋势 14 天（旧版双 Y 轴数据）');

    const pie = await call('GET', '/api/admin/dashboard/category-pie', null, superToken);
    assert.ok(Array.isArray(pie) && (pie.length === 0 || pie[0].name !== undefined), '品类占比应为 [{name,value}]');
    ok('品类占比 ' + pie.length + ' 项');

    const todo = await call('GET', '/api/admin/dashboard/todo', null, superToken);
    todo.forEach(function (t) { hasFields(t, ['type', 'title', 'desc', 'targetPage'], 'TodoItem'); });
    ok('待办 ' + todo.length + ' 条（含 targetPage 可跳转）');

    const latest = await call('GET', '/api/admin/dashboard/latest-orders', null, superToken, { limit: 5 });
    latest.forEach(function (o) {
      hasFields(o, ['orderNo', 'buyerName', 'goodsText', 'payAmountFen', 'status', 'createTime'], 'LatestOrder');
    });
    assert.ok(latest[0].buyerName.indexOf('*') > -1 || latest[0].buyerName === '-', '买家姓名应脱敏');
    ok('最新订单 ' + latest.length + ' 条（买家姓名已脱敏）');

    console.log('========================================================');
    console.log('③ 商品管理');

    const cats = await call('GET', '/api/admin/goods/categories', null, superToken);
    assert.strictEqual(cats.length, 16);
    ok('分类字典 16 个叶子分类（按商品性质拆分）');

    const templates = await call('GET', '/api/admin/goods/spec-templates', null, superToken);
    assert.ok(templates.length >= 1 && templates[0].values.length > 0, '规格模板应含候选值');
    ok('规格模板 ' + templates.length + ' 组');

    const goodsList = await call('GET', '/api/admin/goods/list', null, superToken, { pageNum: 1, pageSize: 10 });
    goodsList.list.forEach(function (g) {
      hasFields(g, ['id', 'name', 'categoryKey', 'categoryName', 'farmerId', 'farmerName', 'priceFen',
        'stock', 'status', 'image', 'isCharity', 'isHandmade', 'goodsType', 'licenseType', 'licenseUrl',
        'videoUrl', 'sales'], 'GoodsListItem');
    });
    ok('商品列表 ' + goodsList.total + ' 条（GoodsListItem 13 个字段齐备）');

    const filtered = await call('GET', '/api/admin/goods/list', null, superToken, { categoryKey: 'veg', status: 1, pageNum: 1, pageSize: 20 });
    assert.ok(filtered.list.every(function (g) { return g.categoryKey === 'veg' && g.status === 1; }), '筛选应生效');
    ok('商品筛选（分类 + 状态）生效，' + filtered.total + ' 条');

    const freightOptions = await call('GET', '/api/admin/freight-template/options', null, superToken);
    assert.strictEqual(freightOptions.defaults.regionRules.length, 2);
    assert.ok(freightOptions.defaults.remoteProvinces.indexOf('新疆') > -1);
    assert.strictEqual(freightOptions.defaults.baseFeeFen, 300);
    ok('运费模板新建默认值由服务端统一提供');

    const gDetail = await call('GET', '/api/admin/goods/detail', null, superToken, { goodsId: 1 });
    hasFields(gDetail, ['skus', 'swiper', 'description', 'specs'], 'GoodsDetail');
    hasFields(gDetail.skus[0], ['skuId', 'spec', 'priceFen', 'stock', 'image'], 'SkuItem');
    ok('商品详情（含 skus/swiper/description/specs）');

    const missingName = await api('POST', '/api/admin/goods/save', {
      categoryKey: 'veg', farmerName: '王阿姨蔬菜基地', priceFen: 990, stock: 10, specs: ['默认'],
    }, superToken);
    assert.strictEqual(missingName.code, 40030);
    assert.ok(String(missingName.message).indexOf('商品名称') > -1);
    const missingPrice = await api('POST', '/api/admin/goods/save', {
      name: '缺价格商品', categoryKey: 'veg', farmerName: '王阿姨蔬菜基地', stock: 10, specs: ['默认'],
    }, superToken);
    assert.strictEqual(missingPrice.code, 40030);
    assert.ok(String(missingPrice.message).indexOf('商品价格') > -1);
    ok('商品保存服务端校验名称和价格，不能落未命名/0 元商品');

    const created = await call('POST', '/api/admin/goods/save', {
      name: '契约测试黄瓜 2斤装', categoryKey: 'veg', farmerName: '王阿姨蔬菜基地',
      priceFen: 990, stock: 60, isHandmade: false, specs: ['2斤装', '4斤装'], image: '',
    }, superToken);
    assert.strictEqual(created.status, 0, '新增商品默认下架');
    ok('新增商品成功（id=' + created.id + '，默认下架待上架）');

    // 商品性质：工艺品免资质可建；加工食品默认开关关闭时被拦
    const craft = await call('POST', '/api/admin/goods/save', {
      name: '契约测试手串', categoryKey: 'hand', farmerName: '张大姐竹编工坊',
      priceFen: 1990, stock: 20, goodsType: 3, specs: ['默认'],
    }, superToken);
    assert.strictEqual(Number(craft.goodsType), 3, '工艺品应保存 goodsType=3');
    ok('工艺品商品可建（免资质，goodsType=3）');

    const processed = await api('POST', '/api/admin/goods/save', {
      name: '契约测试咸鸭蛋', categoryKey: 'dry', farmerName: '孙叔山货坊',
      priceFen: 1590, stock: 20, goodsType: 2, specs: ['默认'],
      licenseType: 'coop_certificate', licenseUrl: '/uploads/x.jpg', licenseIssuer: '测试合作社',
    }, superToken);
    assert.notStrictEqual(processed.code, 0, '加工食品开关关闭时应被拦');
    assert.ok(processed.message.indexOf('加工食品') > -1, '提示应指向加工食品未开放');
    ok('加工食品开关关闭时被拦：' + processed.message);

    const onShelf = await call('POST', '/api/admin/goods/status', { goodsId: created.id, status: 1 }, superToken);
    assert.strictEqual(onShelf.status, 1);
    ok('商品上架成功（小程序端可见）');

    const editDetail = await call('GET', '/api/admin/goods/detail', null, superToken, { goodsId: created.id });
    assert.deepStrictEqual(editDetail.specs, ['2斤装', '4斤装'], '规格应保存');
    const edited = await call('POST', '/api/admin/goods/save', {
      id: created.id, name: '契约测试黄瓜 3斤装', categoryKey: 'veg', farmerName: '王阿姨蔬菜基地',
      priceFen: 1290, stock: 90, specs: ['3斤装'],
      onBehalfReason: '契约测试：验证代改原因必填',
    }, superToken);
    assert.strictEqual(edited.priceFen, 1290);
    ok('编辑商品成功（价格 9.90 → 12.90，规格同步重建 SKU）');

    // 小程序端应看到上架后的新商品
    const mpList = await call('GET', '/api/mp/goods/list', null, null, { categoryKey: 'veg', pageNum: 1, pageSize: 20 });
    assert.ok(mpList.list.some(function (g) { return g.goodsId === created.id; }), '小程序端应能查到新上架商品');
    ok('跨端联动：运营端上架 → 小程序端商品列表可见');

    const upload = await call('POST', '/api/admin/upload/image', {}, superToken);
    assert.ok(upload.url && upload.url.indexOf('data:image') === 0, '上传应返回可预览 url');
    ok('图片上传占位返回（演示环境 data URI）');

    console.log('========================================================');
    console.log('④ 订单管理');

    const orderList = await call('GET', '/api/admin/order/list', null, superToken, { pageNum: 1, pageSize: 10 });
    orderList.list.forEach(function (o) {
      hasFields(o, ['orderNo', 'buyerName', 'goodsText', 'payAmountFen', 'status', 'createTime', 'payTime', 'urgeCount'], 'OrderListItem');
    });
    ok('订单列表 ' + orderList.total + ' 条（OrderListItem 字段齐备）');

    const pendingOrder = orderList.list.filter(function (o) { return o.status === 1; })[0]
      || orderList.list.filter(function (o) { return o.status === 0; })[0];
    assert.ok(pendingOrder, '应有可操作订单');

    const od = await call('GET', '/api/admin/order/detail', null, superToken, { orderNo: pendingOrder.orderNo });
    hasFields(od, ['orderNo', 'status', 'buyerName', 'buyerPhone', 'address', 'items', 'goodsAmountFen',
      'freightFen', 'payAmountFen', 'farmerIncomeFen', 'createTime', 'payTime', 'shipTime', 'expressCompany',
      'expressNo', 'urgeCount', 'refundReason', 'refundRemark', 'refundVoucher', 'afterSaleResult', 'acceptOverdue'], 'OrderDetail');
    assert.ok(od.buyerPhone.indexOf('****') > -1, '买家手机号应脱敏');
    // 售后原因分类与全部凭证图（F2）：运营端售后弹窗据此分流/看图
    hasFields(od, ['refundReasonCode', 'refundCategory', 'refundCategoryText', 'refundImages'], 'OrderDetail.F2');
    ok('订单详情 21 个字段齐备（手机号脱敏，农户收益 ' + (od.farmerIncomeFen / 100).toFixed(2) + ' 元）');

    // v0.4：独立的「订单发货 / 快递公司 / 物流轨迹」接口已下线 ——
    // 发货语义并入门店履约（自提核销 / 商家配送 = 接单即发货），详见 smoke_fulfill.js
    const legacyShip = await api('POST', '/api/admin/order/ship', {
      orderNo: pendingOrder.orderNo, expressCompany: '顺丰速运', expressNo: 'SF1',
    }, superToken);
    assert.strictEqual(legacyShip.code, 40400, '旧「订单发货」接口应已下线（发货统一走履约接单）');
    ok('旧「订单发货 / 快递公司 / 物流轨迹」接口已下线（统一走履约管理 → 履约接单）');

    // 待付款订单：催付 2 次后应达上限
    if (pendingOrder.status === 0) {
      const u1 = await call('POST', '/api/admin/order/urge', { orderNo: pendingOrder.orderNo }, superToken);
      assert.strictEqual(u1.urgeCount, 1);
      const u2 = await call('POST', '/api/admin/order/urge', { orderNo: pendingOrder.orderNo }, superToken);
      assert.strictEqual(u2.max, 2);
      const u3 = await api('POST', '/api/admin/order/urge', { orderNo: pendingOrder.orderNo }, superToken);
      assert.notStrictEqual(u3.code, 0, '第 3 次催付应被拦');
      ok('催付限次规则生效（2 次后拦截：' + u3.message + '）');
    }

    console.log('========================================================');
    console.log('⑤ 农户管理 + 跨端联动');

    const summary = await call('GET', '/api/admin/farmer/summary', null, superToken);
    hasFields(summary, ['total', 'villageCount', 'certified', 'certRate', 'incomeTotalFen', 'avgIncomeFen', 'pending'], 'FarmerSummary');
    ok('农户统计：' + summary.total + ' 户 / 已认证 ' + summary.certified + ' / 认证率 ' + summary.certRate + '%');

    const farmerList = await call('GET', '/api/admin/farmer/list', null, superToken, { pageNum: 1, pageSize: 20 });
    farmerList.list.forEach(function (f) {
      hasFields(f, ['id', 'name', 'region', 'disabilityType', 'disabilityLevel', 'disabilityText',
        'manageType', 'goodsCount', 'incomeFen', 'certStatus', 'submitTime', 'auditTime', 'auditReason'], 'FarmerListItem');
      assert.strictEqual(f.phone, undefined, '列表不得下发手机号');
    });
    ok('农户列表 ' + farmerList.total + ' 条（脱敏：无手机号 / 无证件号）');

    // 小程序端提交认证 → 运营端出现待审核
    const mpLogin = await call('POST', '/api/mp/auth/login', { code: 'admin-smoke-mp' });
    const mpToken = mpLogin.token;
    await call('POST', '/api/mp/farmer/cert/submit', {
      name: '李大哥家庭农场', contactName: '李建国', phone: '13877218899',
      region: ['湖南省', '湘西州', '十八洞村'], regionText: '湖南省 湘西州 十八洞村',
      disabilityType: '肢体残疾', disabilityLevel: 2,
      materials: [
        { type: 'id_card_front', name: '身份证正面.jpg' },
        { type: 'id_card_back', name: '身份证反面.jpg' },
        { type: 'disability_card', name: '残疾人证.jpg' },
        { type: 'food_license', name: '食品经营许可证.jpg' },
      ],
      agreed: true,
    }, mpToken);
    const pendingList = await call('GET', '/api/admin/farmer/list', null, superToken, { certStatus: 0, pageNum: 1, pageSize: 20 });
    assert.ok(pendingList.total >= 1, '小程序提交后运营端应出现待审核农户');
    ok('跨端联动：小程序提交认证 → 运营端待审核列表出现 ' + pendingList.total + ' 条');

    const auditFarmerId = pendingList.list[0].id;
    const fDetail = await call('GET', '/api/admin/farmer/detail', null, auditorToken, { farmerId: auditFarmerId });
    hasFields(fDetail, ['id', 'name', 'region', 'disabilityType', 'disabilityLevel', 'disabilityText',
      'manageType', 'goodsCount', 'incomeFen', 'certStatus', 'submitTime', 'auditTime', 'auditReason',
      'phone', 'materialDeleted', 'materialCount', 'materialTypes', 'goods', 'incomeList'], 'FarmerDetail');
    assert.strictEqual(fDetail.materialCount, 4, '审核员应看到 4 份材料');
    ok('审核员查看农户详情（材料 4 份，含在用商品 ' + fDetail.goods.length + ' 个）');

    const material = await call('GET', '/api/admin/farmer/material', null, auditorToken, { farmerId: auditFarmerId, type: 'id_card_front' });
    hasFields(material, ['type', 'name', 'url'], 'material');
    ok('查看认证材料原图（敏感操作，已留痕）');

    // 材料访问记录页需要 system:material-log:view（审核员只有 farmer:material:view）
    const materialLogs = await call('GET', '/api/admin/audit/material/list', null, superToken, { pageNum: 1, pageSize: 10 });
    assert.ok(materialLogs.total >= 2, '材料访问记录应累加');
    hasFields(materialLogs.list[0], ['id', 'farmerId', 'farmerName', 'adminId', 'adminName', 'materialType',
      'action', 'purpose', 'ip', 'location', 'createTime'], 'MaterialLogItem');
    ok('材料访问记录 ' + materialLogs.total + ' 条（含 IP / 地点 / 用途）');

    const auditResult = await call('POST', '/api/admin/farmer/audit', { farmerId: auditFarmerId, result: 1 }, auditorToken);
    assert.strictEqual(auditResult.certStatus, 1);
    assert.ok(auditResult.shopId > 0, '审核通过应自动建店并返回 shopId');
    const mpCert = await call('GET', '/api/mp/farmer/cert', null, mpToken);
    assert.strictEqual(mpCert.certStatus, 1, '小程序端应同步为已认证');
    assert.strictEqual(mpCert.materialDeleted, true, '证件材料应删除');
    ok('审核通过 → 小程序端同步「已认证」且证件材料删除');

    const afterAuditMaterial = await api('GET', '/api/admin/farmer/material', null, auditorToken, { farmerId: auditFarmerId, type: 'id_card_front' });
    assert.notStrictEqual(afterAuditMaterial.code, 0, '材料删除后不应还可下载');
    ok('材料删除后下载被拒：' + afterAuditMaterial.message);

    const farmerExport = await call('GET', '/api/admin/farmer/export', null, superToken);
    hasFields(farmerExport, ['filename', 'header', 'rows'], 'ExportPayload');
    assert.strictEqual(farmerExport.rows.length, farmerList.total);
    ok('导出农户名单 ' + farmerExport.rows.length + ' 行（表头 ' + farmerExport.header.length + ' 列）');

    console.log('========================================================');
    console.log('⑥ 助残专区（Banner / 内容）');

    const charitySummary = await call('GET', '/api/admin/charity/summary', null, superToken);
    hasFields(charitySummary, ['visitTotal', 'visitDelta', 'orderCount', 'avgAmountFen', 'goodsCount', 'handmadeCount'], 'CharitySummary');
    ok('专区统计：曝光 ' + charitySummary.visitTotal + ' / 助农产品 ' + charitySummary.goodsCount + ' 个');

    const bannerList = await call('GET', '/api/admin/charity/banner/list', null, superToken);
    assert.ok(bannerList.list.length >= 2, 'Banner 列表应有数据');
    hasFields(bannerList.list[0], ['id', 'title', 'image', 'position', 'linkType', 'linkValue', 'status',
      'impressions', 'clickCount', 'ctr', 'sort', 'startTime', 'endTime'], 'BannerItem');
    ok('Banner 列表 ' + bannerList.total + ' 条（含曝光 / 点击率）');

    const newBanner = await call('POST', '/api/admin/charity/banner/save', {
      title: '契约测试 Banner', image: '', position: 'home_main', linkType: 'category', linkValue: 'fruit', sort: 9,
    }, superToken);
    assert.ok(newBanner.id);
    ok('新增 Banner 成功（id=' + newBanner.id + '）');

    const offBanner = await call('POST', '/api/admin/charity/banner/status', { bannerId: newBanner.id, status: 0 }, superToken);
    assert.strictEqual(offBanner.status, 0);
    const mpBanners = await call('GET', '/api/mp/home/banner');
    assert.ok(!mpBanners.some(function (b) { return b.id === newBanner.id; }), '下架 Banner 不应出现在小程序首页');
    ok('Banner 下架 → 小程序首页不可见（跨端联动）');

    const contentList = await call('GET', '/api/admin/charity/content/list', null, superToken, { pageNum: 1, pageSize: 10 });
    hasFields(contentList.list[0], ['id', 'title', 'contentType', 'coverImage', 'body', 'farmerId', 'readCount',
      'status', 'auditStatus', 'auditBy', 'auditTime', 'publishTime', 'submitBy', 'createTime'], 'ContentItem');
    ok('专区内容 ' + contentList.total + ' 条（含审核状态与提交人）');

    const newContent = await call('POST', '/api/admin/charity/content/save', {
      title: '契约测试内容', contentType: '农户故事', body: '正文占位',
    }, superToken);
    const publishTooEarly = await api('POST', '/api/admin/charity/content/publish', { contentId: newContent.id, status: 1 }, superToken);
    assert.notStrictEqual(publishTooEarly.code, 0, '未过审不得发布');
    ok('未过审直接发布被拦截：' + publishTooEarly.message);

    const selfAudit = await api('POST', '/api/admin/charity/content/audit', { contentId: newContent.id, result: 1 }, superToken);
    assert.notStrictEqual(selfAudit.code, 0, '提交人不得自审');
    ok('提交人自审被拦截：' + selfAudit.message);

    // 换人审核（运营管理员）→ 通过 → 发布
    const operatorLogin2 = await login('operator');
    await call('POST', '/api/admin/charity/content/save', { id: newContent.id, title: '契约测试内容' }, operatorToken);
    const auditedByOther = await call('POST', '/api/admin/charity/content/audit',
      { contentId: newContent.id, result: 1 }, superToken);
    assert.strictEqual(auditedByOther.auditStatus, 1);
    const published = await call('POST', '/api/admin/charity/content/publish', { contentId: newContent.id, status: 1 }, superToken);
    assert.strictEqual(published.status, 1);
    ok('一级审核通过 → 发布成功（提交人不可自审规则生效）');

    /*
     * 助残项目：默认项目是「虚拟行」时，新建项目会撞 id、设推荐/停用会 404。
     * 2026-11-13 客户反馈的正是这条链路，这里锁死。
     */
    const projects0 = await call('GET', '/api/admin/charity/projects', null, superToken, { pageNum: 1, pageSize: 50 });
    assert.ok(projects0.list.some(function (p) { return p.projectId === 1; }), '应有默认公益项目');
    const createdProject = await call('POST', '/api/admin/charity/project/save', {
      title: '契约测试公益项目', goalFen: 10000, status: 1, recommended: false, sort: 0,
    }, superToken);
    assert.notStrictEqual(createdProject.projectId, 1, '新项目不能和默认项目撞 projectId');
    const projects1 = await call('GET', '/api/admin/charity/projects', null, superToken, { pageNum: 1, pageSize: 50 });
    assert.ok(projects1.list.some(function (p) { return p.projectId === 1; }), '新建后默认项目不能消失');
    assert.ok(projects1.list.some(function (p) { return p.projectId === createdProject.projectId; }), '新建项目应出现在列表');
    // 头部 KPI 走后端全量汇总：不能再靠「拉一页在前端求和」，否则项目超过一页就静默偏小
    const projectSummary = await call('GET', '/api/admin/charity/projects/summary', null, superToken);
    hasFields(projectSummary, ['total', 'activeCount', 'raisedFen', 'supporters'], 'CharityProjectSummary');
    assert.strictEqual(projectSummary.total, projects1.total, '汇总项目数应与列表 total 一致（与分页无关）');
    assert.ok(projectSummary.activeCount >= 0 && projectSummary.activeCount <= projectSummary.total, '进行中项目数不能超过总数');
    /**
     * 真分页语义：`rules.paginate` 有 MAX_PAGE_SIZE=50 的硬上限。
     * 前端曾按 pageSize=200「一次取完」，实际只回 50 条 —— 项目超过 50 个就看不到，
     * 页面提示还写着「前 200 个」。这里锁住「分页拿得到全部、total 不受分页影响」。
     */
    const projPage1 = await call('GET', '/api/admin/charity/projects', null, superToken, { pageNum: 1, pageSize: 1 });
    const projPage2 = await call('GET', '/api/admin/charity/projects', null, superToken, { pageNum: 2, pageSize: 1 });
    assert.strictEqual(projPage1.list.length, 1, 'pageSize=1 应只返回 1 条');
    assert.strictEqual(projPage1.total, projects1.total, '换页不应改变 total');
    assert.notStrictEqual(projPage1.list[0].projectId, projPage2.list[0].projectId, '第 1、2 页不能返回同一条项目');
    const projOverflow = await call('GET', '/api/admin/charity/projects', null, superToken, { pageNum: 999, pageSize: 20 });
    assert.strictEqual(projOverflow.list.length, 0, '越界页应返回空列表而不是报错');
    assert.strictEqual(projOverflow.total, projects1.total, '越界页仍要回 total，前端才能据此回退页码');
    const recommendedDefault = await call('POST', '/api/admin/charity/project/recommend', { projectId: 1 }, superToken);
    assert.strictEqual(recommendedDefault.recommended, true, '默认项目应能设为推荐');
    const disabledDefault = await call('POST', '/api/admin/charity/project/status', { projectId: 1, status: 0 }, superToken);
    assert.strictEqual(disabledDefault.status, 0, '默认项目应能停用');
    await call('POST', '/api/admin/charity/project/status', { projectId: 1, status: 1 }, superToken);
    const mpProjects = await call('GET', '/api/mp/love/projects', null, null, { pageNum: 1, pageSize: 20 });
    assert.ok(mpProjects.list.some(function (p) { return p.projectId === createdProject.projectId; }),
      '新建项目应即时出现在小程序项目列表');
    ok('助残项目：新建 id=' + createdProject.projectId + ' / 默认项目可推荐可停用 / 小程序可见');

    console.log('========================================================');
    console.log('⑦ 数据统计');

    const overview = await call('GET', '/api/admin/stats/overview', null, superToken, { range: '30d' });
    hasFields(overview, ['amountFen', 'orderCount', 'avgAmountFen', 'repurchaseRate', 'delta'], 'StatsOverview');
    hasFields(overview.delta, ['amount', 'order', 'avg', 'repurchase'], 'delta');
    ok('统计概览（金额 ' + (overview.amountFen / 100).toFixed(2) + ' 元 / 客单价 ' + (overview.avgAmountFen / 100).toFixed(2) + ' 元）');

    const statsTrend = await call('GET', '/api/admin/stats/trend', null, superToken, { days: 30 });
    assert.strictEqual(statsTrend.dates.length, 30);
    ok('30 日趋势');

    const orderState = await call('GET', '/api/admin/stats/order-state', null, superToken);
    orderState.forEach(function (s) { hasFields(s, ['status', 'name', 'value'], 'orderState'); });
    ok('订单状态分布 ' + orderState.length + ' 项');

    const farmerTop = await call('GET', '/api/admin/stats/farmer-top', null, superToken, { limit: 5 });
    assert.ok(farmerTop.length <= 5 && farmerTop.every(function (f) { return f.name && f.value !== undefined; }));
    ok('农户增收 TOP' + farmerTop.length);

    const drill = await call('GET', '/api/admin/stats/drill', null, superToken, { dimension: 'category', value: '时令蔬菜' });
    hasFields(drill, ['path', 'query'], 'drill');
    assert.strictEqual(drill.query.categoryKey, 'veg');
    ok('数字下钻（品类「时令蔬菜」→ /goods?categoryKey=veg）');

    /* 内容数据看板（S3/C3）：字段契约 + 权限点 */
    const csOverview = await call('GET', '/api/admin/content-stats/overview', null, superToken, { range: '7d' });
    hasFields(csOverview, ['range', 'window', 'summary', 'videos', 'farmers', 'goods'], 'ContentStatsOverview');
    hasFields(csOverview.summary, ['exposure', 'play', 'playRate', 'complete', 'completeRate',
      'avgDwellSec', 'toStore', 'storeRate', 'orderCount', 'orderAmountFen', 'orderRate'], 'ContentStatsSummary');
    const csRoi = await call('GET', '/api/admin/content-stats/boost-roi', null, superToken, { range: '30d' });
    hasFields(csRoi, ['rows'], 'ContentStatsBoostRoi');
    ok('内容数据看板接口契约（总览 6 字段 + 汇总 11 指标 + 加热 ROI）');

    console.log('========================================================');
    console.log('⑧ 结算管理');

    const settlementList = await call('GET', '/api/admin/settlement/list', null, superToken, { pageNum: 1, pageSize: 10 });
    hasFields(settlementList, ['list', 'total', 'summary'], 'MerchantSettlementPage');
    hasFields(settlementList.summary, ['pendingCount', 'pendingFen', 'paidCount', 'paidFen', 'reversalFen'],
      'MerchantSettlementSummary');
    if (settlementList.list[0]) {
      hasFields(settlementList.list[0], ['settlementNo', 'shopId', 'shopName', 'orderNo', 'gmvFen',
        'feeFen', 'actualFen', 'status', 'statusText', 'sourceType', 'canHandle'], 'MerchantSettlementItem');
    }
    ok('商家结算主账 ' + settlementList.total + ' 条（分页与汇总同口径）');

    const legacyList = await call('GET', '/api/admin/settlement/legacy/list', null, superToken,
      { pageNum: 1, pageSize: 10 });
    assert.strictEqual(legacyList.readOnly, true);
    hasFields(legacyList.list[0], ['settlementNo', 'farmerId', 'farmerName', 'periodStart', 'periodEnd',
      'orderCount', 'incomeFen', 'deductDebtFen', 'actualFen', 'status', 'voucherUrl', 'remark',
      'settleTime', 'createTime'], 'LegacySettlementItem');
    const legacyDetail = await call('GET', '/api/admin/settlement/legacy/detail', null, superToken, {
      settlementNo: legacyList.list[0].settlementNo,
    });
    assert.strictEqual(legacyDetail.readOnly, true);
    hasFields(legacyDetail, ['items'], 'LegacySettlementDetail');
    ok('历史农户结算只读保留（' + legacyList.total + ' 条）');

    const debtBefore = await call('GET', '/api/admin/settlement/debt/list', null, superToken, { pageNum: 1, pageSize: 20 });
    hasFields(debtBefore.list[0], ['id', 'farmerId', 'farmerName', 'orderNo', 'refundNo', 'amountFen', 'status',
      'deductSettlementNo', 'createTime'], 'DebtItem');
    const obsoleteGenerate = await api('POST', '/api/admin/settlement/generate', {}, superToken);
    assert.strictEqual(obsoleteGenerate.code, 40011, '旧结算生成接口应停用');
    ok('旧结算生成已停用；欠款改在商家结算确认应付时抵扣');

    const stExport = await call('GET', '/api/admin/settlement/export', null, superToken);
    hasFields(stExport, ['filename', 'header', 'rows'], 'ExportPayload');
    const legacyExport = await call('GET', '/api/admin/settlement/legacy/export', null, superToken);
    hasFields(legacyExport, ['filename', 'header', 'rows'], 'LegacyExportPayload');
    ok('导出商家结算 ' + stExport.rows.length + ' 行 / 历史结算 ' + legacyExport.rows.length + ' 行');

    console.log('========================================================');
    console.log('⑨ 消息中心 / 角色 / 账号 / 审计');

    const msgList = await call('GET', '/api/admin/message/list', null, superToken, { pageNum: 1, pageSize: 20 });
    hasFields(msgList.list[0], ['id', 'type', 'title', 'content', 'link', 'readFlag', 'createTime'], 'MessageItem');
    const unread = await call('GET', '/api/admin/message/unread-count', null, superToken);
    assert.strictEqual(typeof unread.count, 'number');
    ok('消息中心 ' + msgList.total + ' 条 / 未读 ' + unread.count + ' 条');

    /*
     * 用「目标消息自身的 readFlag」验证已读，不用「全局未读数 -1」。
     * 原因（plans/008 执行中实测）：后台 sweep 每 3 秒跑一次资金对账，
     * 种子数据里有几笔已支付订单缺分账快照/收单入账，sweep 一旦扫到就会推
     * 「【超管必读】资金对账」站内信 —— 全局未读数会在两次查询之间凭空 +N。
     * 原来那条 strictEqual(unread2, unread - 1) 是竞态断言，能过不能过全看
     * 第一次 sweep 落在标记已读之前还是之后。
     */
    const msgTarget = msgList.list[0];
    await call('POST', '/api/admin/message/read', { ids: [msgTarget.id] }, superToken);
    const afterRead = await call('GET', '/api/admin/message/list', null, superToken, { pageNum: 1, pageSize: 20 });
    const readRow = (afterRead.list || []).filter(function (m) { return m.id === msgTarget.id; })[0];
    assert.ok(readRow, '标记已读后该消息应仍在列表中');
    assert.strictEqual(readRow.readFlag, true, '标记已读后该条 readFlag 应为 true');
    const unread2 = await call('GET', '/api/admin/message/unread-count', null, superToken);
    ok('标记已读生效（未读 ' + unread.count + ' → ' + unread2.count +
      '，目标消息 readFlag=' + readRow.readFlag + '）');

    const tree = await call('GET', '/api/admin/system/permission/tree', null, superToken);
    assert.ok(tree.length >= 4 && tree[0].children, '权限树应为三级结构');
    ok('权限树 ' + tree.length + ' 个一级模块');

    const roles = await call('GET', '/api/admin/system/role/list', null, superToken);
    hasFields(roles.list[0], ['id', 'roleCode', 'roleName', 'builtin', 'status', 'remark', 'permissions'], 'RoleItem');
    ok('角色列表 ' + roles.total + ' 个（含内置角色）');

    const builtinSave = await api('POST', '/api/admin/system/role/save', {
      id: roles.list[0].id, roleName: '改名测试', permissions: [],
    }, superToken);
    assert.notStrictEqual(builtinSave.code, 0, '内置角色不可修改');
    ok('内置角色保护生效：' + builtinSave.message);

    const newRole = await call('POST', '/api/admin/system/role/save', {
      roleCode: 'smoke_role', roleName: '契约测试角色', remark: '自动化测试创建', permissions: ['dashboard:view'],
    }, superToken);
    assert.strictEqual(newRole.builtin, false);
    ok('新增角色成功（' + newRole.roleCode + '，权限 ' + newRole.permissions.length + ' 项）');

    const admins = await call('GET', '/api/admin/system/admin/list', null, superToken);
    hasFields(admins.list[0], ['id', 'account', 'name', 'orgName', 'status', 'lastLoginTime', 'roleCodes'], 'AdminItem');
    assert.strictEqual(admins.list[0].password, undefined, '不得下发密码');
    ok('账号列表 ' + admins.total + ' 个（不下发密码）');

    const assigned = await call('POST', '/api/admin/system/role/assign', {
      adminId: admins.list[1].id, roleCodes: ['OPERATOR', 'AUDITOR'],
    }, superToken);
    assert.strictEqual(assigned.roleCodes.length, 2);
    ok('分配角色成功（账号 ' + assigned.account + ' → ' + assigned.roleCodes.join('/') + '）');

    // 口令强度策略：弱口令必须被拒
    const weakPwd = await api('POST', '/api/admin/system/admin/save', {
      account: 'smoke_weak', name: '弱口令账号', password: '123456', orgName: '乡村振兴项目组', roleCodes: ['OPERATOR'],
    }, superToken);
    assert.notStrictEqual(weakPwd.code, 0, '弱口令应被策略拦截');
    ok('口令强度策略生效：' + weakPwd.message);

    const newAdmin = await call('POST', '/api/admin/system/admin/save', {
      account: 'smoke_admin', name: '契约测试账号', password: 'Smoke2026pwd', orgName: '乡村振兴项目组', roleCodes: ['OPERATOR'],
    }, superToken);
    assert.ok(newAdmin.id);
    assert.strictEqual(newAdmin.mfaEnabled, undefined, 'MFA 已下线，账号视图不应再下发该字段');
    assert.strictEqual(newAdmin.password, undefined, '接口不得回传密码明文/哈希');
    ok('新增账号成功（' + newAdmin.account + '，密码已哈希入库，登录只需账号密码）');

    const shopPage = await call('GET', '/api/admin/shop/list', null, superToken, {
      pageNum: 1, pageSize: 1, status: 0,
    });
    assert.ok(shopPage.list[0], '应有待审核门店供审核流程自测');
    const rejectedShop = await call('POST', '/api/admin/shop/audit', {
      shopId: shopPage.list[0].shopId, result: 2, reason: '门店资料不完整',
    }, superToken);
    assert.strictEqual(rejectedShop.status, 2);
    const rejectedShopDetail = await call('GET', '/api/admin/shop/detail', null, superToken, {
      shopId: shopPage.list[0].shopId,
    });
    hasFields(rejectedShopDetail, ['auditReason', 'auditTime'], 'ShopDetail');
    assert.strictEqual(rejectedShopDetail.auditReason, '门店资料不完整');
    assert.ok(rejectedShopDetail.auditTime,
      '驳回时间必须落库 —— resubmit 的幂等键依赖 auditTime/auditReason，缺了会重复推送通知');
    const resubmittedShop = await call('POST', '/api/admin/shop/resubmit', {
      shopId: shopPage.list[0].shopId,
    }, superToken);
    assert.strictEqual(resubmittedShop.status, 0);
    assert.strictEqual(resubmittedShop.auditReason, '');
    ok('门店驳回详情返回原因/时间，重新提交后回到待审核');

    const opLogs = await call('GET', '/api/admin/audit/operation/list', null, superToken, { pageNum: 1, pageSize: 20 });
    hasFields(opLogs.list[0], ['id', 'adminId', 'adminName', 'module', 'action', 'targetId', 'targetDesc',
      'beforeJson', 'afterJson', 'ip', 'location', 'createTime'], 'OperationLogItem');
    assert.ok(opLogs.total >= 10, '本次测试应写入多条操作日志');
    ok('操作日志 ' + opLogs.total + ' 条（含前后值 JSON / IP / 地点）');

    const alertLogs = await call('GET', '/api/admin/audit/operation/list', null, superToken,
      { pageNum: 1, pageSize: 50, keyword: '越权' });
    const alerts = alertLogs.list.filter(function (l) { return l.action === '越权访问被拦截'; });
    assert.ok(alerts.length >= 2, '越权访问应落告警日志');
    ok('越权告警日志 ' + alerts.length + ' 条（合规 C-2）');

    /* ---------------- 跨端可达性：此前「页面写了但没挂路由」的两条链路 ---------------- */

    // 招商线索池：小程序「供货入驻」提交到这里，运营必须能打开列表跟进
    const leadList = await call('GET', '/api/admin/lead/list', null, superToken,
      { pageNum: 1, pageSize: 10 });
    assert.ok(Array.isArray(leadList.list), '线索池列表接口必须可用（否则线索进库无人跟进）');
    ok('招商线索池接口可达（/admin/lead/list 挂在运营端）');

    // 完整收件信息：详情页手机号强制脱敏，客服回电需要受控的完整号码入口
    const anyOrder = await call('GET', '/api/admin/order/list', null, superToken,
      { pageNum: 1, pageSize: 1 });
    if (anyOrder.list && anyOrder.list.length) {
      const orderNo = anyOrder.list[0].orderNo;
      const detailView = await call('GET', '/api/admin/order/detail', null, superToken, { orderNo });
      assert.ok(String(detailView.buyerPhone || '').indexOf('****') > -1,
        '订单详情里的手机号必须默认脱敏');
      const contactView = await call('GET', '/api/admin/order/contact', null, superToken, { orderNo });
      assert.ok(/^\d{6,}$/.test(contactView.receiverPhone),
        '受控接口应返回完整手机号（供客服回电），实际：' + contactView.receiverPhone);
      assert.strictEqual(contactView.receiverPhone.indexOf('****'), -1);
      ok('完整收件信息：详情脱敏 / 受控接口全量（含操作日志）');

      /* ------------- D-07：客服手上的线索从来不是订单号 ------------- */

      assert.ok(Number(anyOrder.list[0].userId) > 0,
        '订单列表必须下发下单用户 ID，否则后台的订单无法与用户台账对上人');

      const keywordUid = Number(anyOrder.list[0].userId);
      const byUid = await call('GET', '/api/admin/order/list', null, superToken,
        { keyword: String(keywordUid), pageNum: 1, pageSize: 20 });
      assert.ok(byUid.total > 0, '按用户 ID 应能检索到订单');
      assert.ok(byUid.list.every(function (r) { return Number(r.userId) === keywordUid; }),
        '按用户 ID 检索的结果必须都属于该用户');

      // 手机号后四位：客服最常拿到的线索
      const tail4 = String(contactView.receiverPhone).slice(-4);
      const byTail = await call('GET', '/api/admin/order/list', null, superToken,
        { keyword: tail4, pageNum: 1, pageSize: 50 });
      assert.ok(byTail.list.some(function (r) { return r.orderNo === orderNo; }),
        '按手机号后四位 ' + tail4 + ' 应能检索到订单');
      assert.notStrictEqual(byTail.list[0].buyerName, contactView.receiverName,
        '关键词检索不得让买家姓名脱敏失效');

      // 昵称：运营在小程序侧看到的就是昵称，订单表却不存昵称
      const keywordUser = await call('GET', '/api/admin/love/users', null, superToken,
        { keyword: String(keywordUid), pageNum: 1, pageSize: 10 });
      const keywordNick = (keywordUser.list[0] || {}).nickname || '';
      if (keywordNick) {
        const byNick = await call('GET', '/api/admin/order/list', null, superToken,
          { keyword: keywordNick, pageNum: 1, pageSize: 50 });
        assert.ok(byNick.list.some(function (r) { return r.orderNo === orderNo; }),
          '按买家昵称「' + keywordNick + '」应能检索到订单');
        ok('订单检索支持 订单号 / 昵称「' + keywordNick + '」/ 用户 ID / 手机号后四位 ' + tail4);
      }
    }

    /* ------------- D-09：佣金台账按昵称 / 用户 ID 检索 ------------- */

    const commAll = await call('GET', '/api/admin/commission/list', null, superToken,
      { pageNum: 1, pageSize: 5 });
    if (commAll.list && commAll.list.length) {
      const target = commAll.list[0];
      const byBeneficiary = await call('GET', '/api/admin/commission/list', null, superToken,
        { keyword: String(target.toUserId), pageNum: 1, pageSize: 50 });
      assert.ok(byBeneficiary.total > 0, '佣金台账按受益人 ID 应能检索到记录');
      assert.ok(
        byBeneficiary.list.every(function (c) { return Number(c.toUserId) === Number(target.toUserId); }),
        '按受益人 ID 检索的结果必须都属于该受益人'
      );
      const nickText = String(target.toUserName || '');
      assert.ok(nickText.length > 0, '受益人昵称不得为空（空串等于无法辨认）');
      if (nickText.length >= 3 && nickText.indexOf('用户 ') !== 0) {
        assert.ok(nickText.indexOf('*') > -1, '受益人昵称必须脱敏，实际：' + nickText);
      }
      ok('佣金台账按关键词检索可用（' + nickText + ' #' + target.toUserId + '）');
    }

    /* ------------- D-06：用户聚合（后台唯一的「人」视角） ------------- */

    const userList = await call('GET', '/api/admin/user/list', null, superToken,
      { pageNum: 1, pageSize: 5 });
    assert.ok(Array.isArray(userList.list) && userList.list.length > 0,
      '用户列表必须可用（否则其余台账的 userId 无处可点）');
    const u0 = userList.list[0];
    assert.ok(Number(u0.userId) > 0, '用户行必须带 userId');
    assert.ok(typeof u0.loveBalance === 'number', '用户行必须带爱心值余额');
    assert.ok(typeof u0.orderCount === 'number', '用户行必须带订单数');
    ok('用户列表可用（' + (u0.nickname || '未设昵称') + ' #' + u0.userId + '）');

    const userDetail = await call('GET', '/api/admin/user/detail', null, superToken, { userId: u0.userId });
    assert.strictEqual(Number(userDetail.profile.userId), Number(u0.userId));
    assert.ok(userDetail.love && typeof userDetail.love.balance === 'number', '聚合详情必须含爱心值余额');
    assert.ok(typeof userDetail.love.durationHours === 'number', '聚合详情必须含公益时长');
    assert.ok(userDetail.commission && typeof userDetail.commission.amountFen === 'number', '含佣金汇总');
    assert.ok(userDetail.orders && typeof userDetail.orders.count === 'number', '含订单汇总');
    assert.ok(userDetail.donations && typeof userDetail.donations.count === 'number', '含捐赠汇总');
    assert.ok(userDetail.certs && typeof userDetail.certs.count === 'number', '含证书汇总');
    assert.ok(Array.isArray(userDetail.recent.orders) && Array.isArray(userDetail.recent.loveTx),
      '含最近订单与最近爱心值流水');
    const userOrders = await call('GET', '/api/admin/order/list', null, superToken,
      { keyword: String(u0.userId), pageNum: 1, pageSize: 200 });
    const openedOrders = (userOrders.list || []).filter(function (o) {
      return Number(o.userId) === Number(u0.userId);
    });
    const expectedPaidFen = openedOrders.reduce(function (sum, o) {
      return sum + ([1, 2, 3, 5].indexOf(Number(o.status)) > -1 ? Number(o.payAmountFen || 0) : 0);
    }, 0);
    assert.strictEqual(Number(u0.payFen), expectedPaidFen,
      '用户列表实付金额必须排除待付款、已取消和已退款订单');
    assert.strictEqual(Number(userDetail.orders.payFen), expectedPaidFen,
      '用户详情实付金额必须与用户列表一致');
    ok('用户聚合详情 6 类资产齐备（用户 #' + u0.userId + '）');
    ok('用户实付口径：排除待付款、已取消和已退款订单');

    const badUser = await api('GET', '/api/admin/user/detail', null, superToken, { userId: 999999 });
    assert.strictEqual(badUser.code, 40001, '不存在的 userId 必须明确报「用户不存在」，实际：' + badUser.code);
    ok('用户聚合对不存在的 ID 明确报错（40001，不返回空壳）');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言' +
      (skipped ? '（另有 ' + skipped + ' 项 SKIP，见上方 [SKIP] 原因）' : ''));
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
  } finally {
    server.close();
    await harness.close(); // 关连接池，否则 MySQL 模式下进程不退出（断言全绿却 exit=124）
    setTimeout(function () {
      try {
        fs.rmSync(DATA_DIR, { recursive: true, force: true });
      } catch (err) {}
      process.exit(failed ? 1 : 0);
    }, 300);
  }
})();

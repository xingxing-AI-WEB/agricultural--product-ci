/**
 * 证件材料审核后「文件真的被删了」回归（审计 005）
 *
 * 之前只删 materials 记录、不删文件：身份证照片仍躺在 uploads 目录，
 * 而 /uploads/* 在鉴权之前直出，与「24 小时内删除」的合规承诺直接矛盾。
 *
 * 本用例走真实链路：HTTP 上传 → 提交入驻 → 服务端审核通过函数，
 * 然后直接查磁盘断言文件存在性（记录删了但文件还在 = FAIL）。
 *
 * 用法：cd server && node tools/smoke_cert_material_purge.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8798;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-cert-purge-' + Date.now());
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

process.env.PORT = String(PORT);
process.env.NODE_ENV = 'test';
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
// 上传目录与驱动无关：证件文件始终落磁盘，MySQL 下也要能断言「文件真的被删了」
process.env.XZ_UPLOAD_DIR = UPLOAD_DIR;
process.env.XZ_PAY_MODE = 'mock';
process.env.XZ_JWT_SECRET = 'cert-purge-secret-0123456789abcdef';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';

/* 1×1 像素 PNG，够 saveImage 落盘即可 */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let passed = 0;
function ok(name, cond, detail) {
  if (cond) {
    passed += 1;
    console.log('  [PASS] ' + name);
  } else {
    console.log('  [FAIL] ' + name + (detail ? ' → ' + detail : ''));
    process.exitCode = 1;
  }
}

async function api(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, {
    method: method,
    headers: headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.json();
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health').then(function (r) { return r.json(); }).then(function (j) {
        if (j.code === 0) return resolve(j);
        throw new Error('health 返回异常');
      }).catch(function (e) {
        if (Date.now() > deadline) return reject(new Error('启动超时：' + e.message));
        setTimeout(poll, 200);
      });
    })();
  });
}

/** /uploads/xxx.jpg → 磁盘绝对路径 */
function fileOf(url) {
  const name = String(url || '').split('?')[0].replace(/^\/uploads\//, '');
  return path.join(UPLOAD_DIR, name);
}

(async function run() {
  await harness.prepare();
  const app = require(path.join(__dirname, '..', 'src', 'app.js'));
  await waitHealthy(15000);

  const login = await api('POST', '/api/mp/auth/login', { code: 'cert_purge_code' });
  assert.strictEqual(login.code, 0, '登录应成功');
  const token = login.data.token;

  /* ---- 1. 上传 3 类必传证件 + 1 类保留资质 ---- */
  const upload = async function (scene) {
    const r = await api('POST', '/api/mp/upload/image', {
      scene: scene, data: PNG_BASE64, ext: 'png',
    }, token);
    assert.strictEqual(r.code, 0, '上传应成功：' + r.message);
    return r.data.url;
  };
  const urlFront = await upload('farmer-cert');
  const urlBack = await upload('farmer-cert');
  const urlDisability = await upload('farmer-cert');
  const urlFood = await upload('farmer-cert');

  ok('上传返回 /uploads/ 地址', urlFront.indexOf('/uploads/') === 0, urlFront);

  /* ---- 2. 随机段不可枚举（≥16 位 hex）---- */
  const nameOf = function (u) { return String(u).replace(/^\/uploads\//, '').replace(/\.[a-z0-9]+$/i, ''); };
  const tailOf = function (u) { const p = nameOf(u).split('-'); return p[p.length - 1]; };
  ok('证件文件名随机段 ≥ 16 位（原来只有 4 位数字）',
    tailOf(urlFront).length >= 16, 'tail=' + tailOf(urlFront) + ' len=' + tailOf(urlFront).length);
  assert.notStrictEqual(nameOf(urlFront), nameOf(urlBack), '两次上传不能同名');

  /* ---- 3. 提交入驻 ---- */
  const submit = await api('POST', '/api/mp/farmer/cert/submit', {
    name: '证件删除测试农场',
    contactName: '测试联系人',
    phone: '13900001111',
    regionText: '云南省昆明市五华区',
    disabilityType: '肢体残疾',
    disabilityLevel: 2,
    agreed: true,
    materials: [
      { type: 'id_card_front', url: urlFront },
      { type: 'id_card_back', url: urlBack },
      { type: 'disability_card', url: urlDisability },
      { type: 'food_license', url: urlFood },
    ],
  }, token);
  assert.strictEqual(submit.code, 0, '提交入驻应成功：' + submit.message);
  ok('入驻提交成功，farmerId=' + submit.data.farmerId, true);

  /* ---- 4. 审核前：四个文件都在盘上 ---- */
  ok('审核前证件文件确实存在（前置条件）',
    fs.existsSync(fileOf(urlFront)) && fs.existsSync(fileOf(urlBack)) &&
    fs.existsSync(fileOf(urlDisability)) && fs.existsSync(fileOf(urlFood)));

  /* ---- 5. 审核通过（走运营端同一函数，避免依赖后台登录态）---- */
  const store = require(path.join(__dirname, '..', 'src', 'store'));
  const sweep = require(path.join(__dirname, '..', 'src', 'sweep'));
  const shared = require(path.join(__dirname, '..', 'src', 'routes', 'admin', '_shared'));
  const farmerId = submit.data.farmerId;
  await store.runInScope(function (d) {
    /*
     * 材料落在 farmerMaterials 行（不是 farmerSelf），所以必须用 effectiveCert
     * 定位到真实那一行，再调 applyCertResult —— 这与运营端点审核走的是同一条路径。
     */
    const cert = shared.effectiveCert(d, farmerId);
    shared.applyCertResult(d, cert, 1, '', { adminId: 1, name: '自动测试审核' });
    return null;
  });

  /* ---- 6. 断言：证件文件被删、保留类仍在 ---- */
  ok('审核通过后 身份证正面 文件已删除', !fs.existsSync(fileOf(urlFront)), fileOf(urlFront));
  ok('审核通过后 身份证反面 文件已删除', !fs.existsSync(fileOf(urlBack)), fileOf(urlBack));
  ok('审核通过后 残疾人证 文件已删除', !fs.existsSync(fileOf(urlDisability)), fileOf(urlDisability));
  ok('保留类（食品资质）文件仍然存在', fs.existsSync(fileOf(urlFood)), fileOf(urlFood));

  /* ---- 7. 记录侧也清干净了 ---- */
  let remain = null;
  await store.runInScope(function (d) {
    const meta = d.farmerMaterials.filter(function (m) {
      return String(m.farmerId) === String(farmerId);
    })[0] || {};
    remain = (meta.materials || []).map(function (m) { return m.type; });
    return null;
  });
  ok('materials 里只剩保留类',
    remain.length === 1 && remain[0] === 'food_license', JSON.stringify(remain));

  /* ---- 8. 24 小时保留期兜底也要删文件 ---- */
  const urlStale = await upload('farmer-cert');
  await store.runInScope(function (d) {
    d.farmerMaterials.push({
      farmerId: 9999,
      materials: [{ type: 'id_card_front', url: urlStale }],
      materialDeleted: false,
      submitTime: Date.now() - 3 * 24 * 3600 * 1000,
    });
    return null;
  });
  await store.runInScope(async function (d) {
    /*
     * 必须调 sweep.sweep(d, now) 并 await：sweepOnce() 是「自带作用域」的定时任务入口，
     * 参数会被忽略、且它是 async —— 旧写法等价于「什么都没等」，JSON 下靠 sweepOnce
     * 自己又读了一遍盘侥幸变绿，MySQL 下作用域已提交、连接池已关，断言必红。
     */
    await sweep.sweep(d, Date.now());
    return null;
  });
  ok('24 小时保留期到期后，孤立证件文件也被删除', !fs.existsSync(fileOf(urlStale)), fileOf(urlStale));

  /* ---- 9. 删除失败不能假装成功：保留记录并下一轮重试 ---- */
  const blockedName = 'blocked-' + Date.now() + '.jpg';
  const blockedPath = path.join(UPLOAD_DIR, blockedName);
  fs.mkdirSync(blockedPath, { recursive: true });
  const blockedUrl = '/uploads/' + blockedName;
  try {
    await store.runInScope(function (d) {
      d.farmerMaterials.push({
        farmerId: 9998,
        materials: [{ type: 'id_card_front', url: blockedUrl }],
        materialDeleted: false,
        submitTime: Date.now() - 3 * 24 * 3600 * 1000,
      });
      return null;
    });
    await store.runInScope(async function (d) {
      await sweep.sweep(d, Date.now());
      return null;
    });
    let blockedMeta = null;
    await store.runInScope(function (d) {
      blockedMeta = d.farmerMaterials.filter(function (m) {
        return Number(m.farmerId) === 9998;
      })[0] || {};
      return null;
    });
    ok('删除失败时保持 materialDeleted=false 且材料保留待重试',
      blockedMeta.materialDeleted === false &&
        Array.isArray(blockedMeta.materials) && blockedMeta.materials.length === 1,
      JSON.stringify({ materialDeleted: blockedMeta.materialDeleted, materials: blockedMeta.materials }));
  } finally {
    fs.rmSync(blockedPath, { recursive: true, force: true });
  }

  console.log('');
  console.log((process.exitCode ? 'FAILED' : 'OK') + '：' + passed + ' 项断言通过');
  try { app.close(); } catch (e) {}
  await harness.close();
  setTimeout(function () { process.exit(process.exitCode || 0); }, 250);
})().catch(async function (e) {
  console.error('[FAIL] ' + (e && e.message ? e.message : e));
  if (e && e.stack) console.error(e.stack.split('\n').slice(0, 5).join('\n'));
  try { await harness.close(); } catch (e2) {}
  process.exit(1);
});

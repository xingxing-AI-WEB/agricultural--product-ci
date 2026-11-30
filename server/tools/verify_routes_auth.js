/**
 * verify_routes_auth.js —— 新增路由鉴权 / 权限码落地（从零编写，起真实 HTTP 服务）
 *
 * 覆盖：ai.js / video.js / uploadChunk.js 的 auth、perm 是否真的生效；
 *       content:video:view/edit 是否在服务端权限树 / 种子角色里登记。
 *
 * 独立运行：node tools/verify_routes_auth.js（json 驱动 + 临时目录）
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8791;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-verify-auth-' + Date.now());

process.env.PORT = String(PORT);
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = 'json';
process.env.XZ_JWT_SECRET = 'verify-auth-secret';
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
delete process.env.LLM_API_KEY;

require(path.join(__dirname, '..', 'src', 'app.js'));

let passed = 0;
let failed = 0;
function ok(msg) { passed += 1; console.log('  [PASS] ' + msg); }
function bad(msg) { failed += 1; console.log('  [FAIL] ' + msg); }
function step(msg) { console.log('--- ' + msg); }

async function api(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, {
    method: method,
    headers: headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch (e) {}
  return { status: res.status, code: json && json.code, message: json && json.message, data: json && json.data };
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health').then(function (r) { return r.json(); }).then(function (j) {
        if (j.code === 0) return resolve(j.data);
        throw new Error('health 异常');
      }).catch(function (e) {
        if (Date.now() > deadline) return reject(new Error('启动超时 ' + e.message));
        setTimeout(poll, 200);
      });
    })();
  });
}

async function expectCode(r, code, label) {
  if (r.code === code) ok(label + ' → ' + code + '（' + (r.message || '') + '）');
  else bad(label + ' → code=' + r.code + ' / http=' + r.status + '（期望 ' + code + '，' + (r.message || '') + '）');
}

(async function run() {
  await waitHealthy(15000);

  step('① 未登录：三个新路由都必须拒');
  await expectCode(await api('GET', '/api/admin/video/list'), 40102, '未登录 GET /api/admin/video/list');
  await expectCode(await api('POST', '/api/admin/video/publish', { videoId: 1 }), 40102, '未登录 POST /video/publish');
  await expectCode(await api('POST', '/api/admin/ai/goods-story', { goodsName: '番茄' }), 40102, '未登录 POST /ai/goods-story');
  await expectCode(await api('POST', '/api/admin/upload/video/init', { name: 'a.mp4', totalBytes: 100 }), 40102, '未登录 POST /upload/video/init');
  await expectCode(await api('GET', '/api/admin/upload/video/usage'), 40102, '未登录 GET /upload/video/usage');

  step('② 登录：superadmin（MFA）/ operator / auditor');
  const s1 = await api('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
  const s2 = await api('POST', '/api/admin/auth/mfa', { mfaToken: s1.data.mfaToken, code: '123456' });
  const superToken = s2.data.token;
  const op = await api('POST', '/api/admin/auth/login', { account: 'operator', password: '123456' });
  const opToken = op.data.token;
  const au = await api('POST', '/api/admin/auth/login', { account: 'auditor', password: '123456' });
  const auToken = au.data.token;
  if (superToken && opToken && auToken) ok('三个角色登录成功');
  else bad('登录失败：' + JSON.stringify({ s: !!superToken, o: !!opToken, a: !!auToken }));

  step('③ video.js 权限码 content:video:view/edit 真的被校验 + 是否登记在权限树/种子');
  await expectCode(await api('GET', '/api/admin/video/list', undefined, superToken), 0, 'superadmin 列表可用');
  const opList = await api('GET', '/api/admin/video/list', undefined, opToken);
  /*
   * 「无权限应被 40302」用 **AUDITOR** 验证：它只有农户审核相关权限，
   * 明确不含 content:video:* / farmer:story:edit。
   * 不能用 OPERATOR —— 种子里 OPERATOR 现在**有**这些内容运营权限（否则视频管理只有超管能用），
   * 拿它验「无权限被拒」前提就不成立。
   */
  await expectCode(opList, 0, 'OPERATOR（含 content:video:view）列表放行');
  await expectCode(await api('POST', '/api/admin/video/publish', { videoId: 1 }, auToken), 40302,
    'AUDITOR（无 content:video:edit）发布被拒');
  await expectCode(await api('POST', '/api/admin/video/bind', { videoId: 1, bizType: 'goods', bizId: 1 }, auToken), 40302, 'AUDITOR 绑定被拒');

  // 权限树登记检查（服务端 adminRules.PERMISSION_TREE 是 /system/permission/tree 的数据源）
  const tree = await api('GET', '/api/admin/system/permission/tree', undefined, superToken);
  const codes = [];
  (function walk(nodes) {
    (nodes || []).forEach(function (n) {
      if (n.code) codes.push(n.code);
      if (n.children) walk(n.children);
    });
  })(tree.data);
  if (codes.indexOf('content:video:view') > -1 && codes.indexOf('content:video:edit') > -1) {
    ok('权限树已登记 content:video:view/edit（角色编辑器可授权）');
  } else {
    bad('权限树未登记 content:video:view/edit（GET /api/admin/system/permission/tree 共 ' + codes.length +
      ' 个码，无 video 项）→ 角色编辑器无法给运营授权，非超管永远进不去视频页');
  }
  // 种子角色是否带上了视频权限
  const store = require(path.join(__dirname, '..', 'src', 'store.js'));
  const sc = await store.readScope();
  const d = sc.data;
  const operator = (d.adminUsers || []).filter(function (a) { return a.account === 'operator'; })[0];
  const role = (d.roles || []).filter(function (r) { return r.roleCode === 'OPERATOR'; })[0];
  const rolePerms = (role && role.permissions) || [];
  if (rolePerms.indexOf('content:video:view') > -1) ok('种子 OPERATOR 角色含 content:video:view');
  else bad('种子 OPERATOR 角色不含 content:video:*（server/src/seed.js 权限列表未同步新增权限码）');

  step('④ ai.js 权限（perm=goods:goods:save）');
  await expectCode(await api('POST', '/api/admin/ai/goods-story', { goodsName: '高山番茄' }, auToken), 40302, 'AUDITOR（无 goods:goods:save）调 AI 被拒');
  const aiOp = await api('POST', '/api/admin/ai/goods-story', { goodsName: '高山番茄' }, opToken);
  if (aiOp.code === 0 && aiOp.data.text) ok('OPERATOR（有 goods:goods:save）调 AI 成功（degraded=' + aiOp.data.degraded + '）');
  else bad('OPERATOR 调 AI 失败：' + JSON.stringify(aiOp));

  step('⑤ uploadChunk.js：perm 必须与整块直传一致（farmer:story:edit）');
  // AUDITOR 无 farmer:story:edit → 4 条分片路由都应被 40302 拦下
  const opInit = await api('POST', '/api/admin/upload/video/init', { name: 'a.mp4', totalBytes: 100 }, opToken);
  if (opInit.code === 0) {
    // OPERATOR 种子里有 farmer:story:edit（既定授权）→ 应放行，这才是 perm 生效的正向证据
    ok('OPERATOR（有 farmer:story:edit）init 放行');
    await api('POST', '/api/admin/upload/video/abort', { uploadId: opInit.data.uploadId }, opToken);
  } else {
    bad('OPERATOR 有 farmer:story:edit 却被拒：code=' + opInit.code + '（perm 口径与整块直传不一致）');
  }
  const auInit = await api('POST', '/api/admin/upload/video/init', { name: 'b.mp4', totalBytes: 100 }, auToken);
  if (auInit.code === 0) bad('AUDITOR（审核岗）也能建上传会话（同样缺 perm）');
  else ok('AUDITOR init 被拒：' + auInit.code);

  step('⑥ 视频接口业务错误不落 500（videoAssets 的 40002/40401 映射）');
  const badPub = await api('POST', '/api/admin/video/publish', { videoId: 999999 }, superToken);
  if (badPub.code === 40401 && badPub.status < 500) ok('不存在的视频 → ' + badPub.code + '（非 500）');
  else bad('异常映射：' + JSON.stringify(badPub));

  console.log('========================================================');
  console.log('verify_routes_auth: ' + passed + ' PASS / ' + failed + ' FAIL');
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch(function (e) {
  console.error('[FATAL] ' + (e && e.stack || e));
  process.exit(1);
});

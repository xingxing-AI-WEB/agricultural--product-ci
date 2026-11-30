/**
 * 内容与荣誉自测（E 批次，2026-10-28）
 * 曝光位：CRUD / feed 穿插 / 曝光与点击计数 / 停用即隐藏
 * 线索池：提交 / 手机号格式 / 24h 限频 / 状态流转 / 终态锁定
 *
 * 用法：node tools/smoke_content.js
 */

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = 8794;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-content-smoke-' + Date.now());

process.env.PORT = String(PORT);
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = 'json';
process.env.XZ_JWT_SECRET = 'content-smoke-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';

const server = require(path.join(__dirname, '..', 'src', 'app.js'));

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

async function api(method, url, body, token) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const json = await res.json();
  return { code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token) {
  const r = await api(method, url, body, token);
  assert.strictEqual(r.code, 0, url + ' 应成功，实际：' + r.message);
  return r.data;
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health')
        .then(function () { return resolve(); })
        .catch(function () {
          if (Date.now() > deadline) return reject(new Error('服务启动超时'));
          setTimeout(poll, 200);
        });
    })();
  });
}

(async function run() {
  let failed = null;
  try {
    await waitHealthy(15000);
    console.log('内容与荣誉自测（曝光位 + 招商线索）');
    console.log('========================================================');
    console.log('① 登录');

    const adminLogin = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
    const adminToken = (await call('POST', '/api/admin/auth/mfa', { mfaToken: adminLogin.mfaToken, code: '123456' })).token;
    ok('运营端登录');

    const mpLogin = await call('POST', '/api/mp/auth/login', { code: 'content-smoke' });
    const mpToken = mpLogin.token;
    assert.strictEqual(mpLogin.userInfo.userId, 1, '首个普通登录应认领预置用户 userId=1');
    ok('小程序端登录（认领预置用户）');

    console.log('========================================================');
    console.log('② 曝光位 CRUD');

    // 种子里有 1 条招募卡（id=1）
    const seedList = await call('GET', '/api/admin/exposure/list', null, adminToken);
    assert.strictEqual(seedList.total, 1, '种子应有 1 条曝光位');
    assert.strictEqual(seedList.list[0].linkType, 'form', '种子卡应指向供货表单');
    ok('种子曝光位就位（招募卡 → 供货表单）');

    const saved = await call('POST', '/api/admin/exposure/save', {
      title: ' 秋收特惠专场 ', image: '/assets/uploads/exp2.jpg',
      linkType: 'goods', linkValue: '3', sort: 2,
    }, adminToken);
    assert.ok(saved.id >= 2, '新增应分配新 id');
    assert.strictEqual(saved.title, '秋收特惠专场', '标题应去首尾空格');
    ok('新增曝光位（跳商品详情）');

    await call('POST', '/api/admin/exposure/save', { id: saved.id, title: '秋收专场（改）', sort: 2 }, adminToken);
    const afterEdit = (await call('GET', '/api/admin/exposure/list', null, adminToken)).list
      .filter(function (x) { return x.id === saved.id; })[0];
    assert.strictEqual(afterEdit.title, '秋收专场（改）');
    assert.strictEqual(afterEdit.linkType, 'goods', '编辑未传字段应保留');
    ok('编辑曝光位（未传字段保留）');

    // 参数校验：goods 类型不给 goodsId
    const bad = await api('POST', '/api/admin/exposure/save', { title: 'x', image: '/x.jpg', linkType: 'goods', linkValue: '' }, adminToken);
    assert.strictEqual(bad.code, 40001, 'goods 类型缺商品 ID 应 40001');
    ok('参数校验：goods 类型必须给商品 ID');

    console.log('========================================================');
    console.log('③ 故事流穿插与计数');

    // 种子商户的故事数：曝光卡应插在第 3、6…位
    const feed = await call('GET', '/api/mp/story/feed', null, mpToken);
    const stories = feed.list.filter(function (x) { return x.cardType === 'story'; });
    const cards = feed.list.filter(function (x) { return x.cardType === 'exposure'; });
    assert.ok(stories.length >= 3, '故事流应有足够故事');
    assert.strictEqual(cards.length, 2, '2 张启用曝光卡应全部下发');
    assert.strictEqual(feed.list[3].cardType, 'exposure', '第 3 张故事卡后应紧跟曝光卡');
    assert.ok(feed.list[7] && feed.list[7].cardType === 'exposure', '第 6 张故事卡后是第二张曝光卡');
    ok('故事流穿插：每 3 张故事卡插 1 张曝光卡');

    const listAfter = (await call('GET', '/api/admin/exposure/list', null, adminToken)).list;
    const seedCard = listAfter.filter(function (x) { return x.id === 1; })[0];
    assert.strictEqual(seedCard.viewCount, 1, '种子卡本次 feed 下发应计 1 次曝光');
    ok('曝光计数：feed 下发即计（viewCount=1）');

    await call('POST', '/api/mp/exposure/click', { id: 1 }, mpToken);
    await call('POST', '/api/mp/exposure/click', { id: 1 }, mpToken);
    const afterClick = (await call('GET', '/api/admin/exposure/list', null, adminToken)).list
      .filter(function (x) { return x.id === 1; })[0];
    assert.strictEqual(afterClick.clickCount, 2, '两次点击应计 2');
    ok('点击计数：上报 2 次计 2');

    await call('POST', '/api/admin/exposure/toggle', { id: 1 }, adminToken);
    const feed2 = await call('GET', '/api/mp/story/feed', null, mpToken);
    assert.strictEqual(feed2.list.filter(function (x) { return x.cardType === 'exposure'; }).length, 1,
      '停用后 feed 只剩 1 张卡');
    ok('停用即隐藏（feed 不再下发）');
    await call('POST', '/api/admin/exposure/toggle', { id: 1 }, adminToken); // 恢复

    console.log('========================================================');
    console.log('④ 招商线索：提交与限频');

    const badPhone = await api('POST', '/api/mp/lead/submit', {
      name: '王农户', phone: '123', region: '十八洞村',
    }, mpToken);
    assert.strictEqual(badPhone.code, 40080, '手机号格式非法应 40080');
    ok('手机号格式校验 40080');

    const lead1 = await call('POST', '/api/mp/lead/submit', {
      name: '王农户', phone: '13800007777',
      region: '湖南省 湘西州 十八洞村', category: '猕猴桃', scale: '10 亩',
      note: '想加入平台卖山货',
    }, mpToken);
    assert.ok(lead1.ok, '线索提交应成功');
    ok('线索提交成功（归因 fromUserId=' + mpLogin.userInfo.userId + '）');

    const dup = await api('POST', '/api/mp/lead/submit', {
      name: '王农户', phone: '13800007777', region: '十八洞村',
    }, mpToken);
    assert.strictEqual(dup.code, 40079, '同手机号 24h 内重复提交应 40079');
    ok('24 小时限频 40079');

    const lead2 = await call('POST', '/api/mp/lead/submit', {
      name: '李果商', phone: '13800008888', region: '浏阳市', category: '柑橘', scale: '20 亩', note: '',
    }, mpToken);
    assert.ok(lead2.ok);

    console.log('========================================================');
    console.log('⑤ 线索池：筛选与跟进');

    const all = await call('GET', '/api/admin/lead/list', { pageNum: 1, pageSize: 20 }, adminToken);
    assert.strictEqual(all.total, 2, '应有 2 条线索');
    assert.strictEqual(all.list[0].name, '李果商', '列表按提交时间倒序');
    ok('线索列表（倒序 / total 正确）');

    const filtered = await call('GET', '/api/admin/lead/list?status=0&pageNum=1&pageSize=20', null, adminToken);
    assert.strictEqual(filtered.total, 2, '待跟进 2 条');
    await call('POST', '/api/admin/lead/follow', { id: all.list[1].id, status: 1, followNote: '已电话联系，下周看果园' }, adminToken);
    const contacted = await call('GET', '/api/admin/lead/list?status=1&pageNum=1&pageSize=20', null, adminToken);
    assert.strictEqual(contacted.total, 1);
    assert.strictEqual(contacted.list[0].followAdminName, '超级管理员', '跟进人应落库');
    ok('状态流转：待跟进 → 已联系（备注与跟进人落库）');

    await call('POST', '/api/admin/lead/follow', { id: all.list[1].id, status: 2, followNote: '已提交农户认证' }, adminToken);
    const frozen = await api('POST', '/api/admin/lead/follow', { id: all.list[1].id, status: 0, followNote: '' }, adminToken);
    assert.strictEqual(frozen.code, 40081, '终态（已入驻）再跟进应 40081');
    ok('终态锁定 40081（已入驻线索不能改回待跟进）');

    console.log('========================================================');
    console.log('⑥ 拍摄任务流（F 批次）：派单 → 回传 → 采用 / 作废');

    const noTitle = await api('POST', '/api/admin/shoot/save', { farmerId: 1, title: '' }, adminToken);
    assert.strictEqual(noTitle.code, 40001, '缺标题应 40001');
    const noFarmer = await api('POST', '/api/admin/shoot/save', { farmerId: 0, title: '拍猕猴桃' }, adminToken);
    assert.strictEqual(noFarmer.code, 40001, '缺农户应 40001');
    const t1 = await call('POST', '/api/admin/shoot/save', {
      farmerId: 1, goodsId: 0, type: 2, title: '李大哥果园故事视频',
      note: '竖版 30s，讲采摘', assignee: '小刘', dueDate: '2026-11-05',
    }, adminToken);
    assert.ok(t1.id, '新建任务应返回 id');
    assert.strictEqual(t1.status, 0, '初始待拍摄');
    const t1edit = await call('POST', '/api/admin/shoot/save', { id: t1.id, dueDate: '2026-11-08' }, adminToken);
    assert.strictEqual(t1edit.title, '李大哥果园故事视频', '编辑未传字段回退旧值');
    assert.strictEqual(t1edit.dueDate, '2026-11-08', '编辑传入字段生效');
    ok('新建/编辑：校验 40001 / 编辑保留未传字段');

    const illegalSkip = await api('POST', '/api/admin/shoot/status', { id: t1.id, status: 2, resultNote: '跳过回传直接采用' }, adminToken);
    assert.strictEqual(illegalSkip.code, 40082, '待拍摄不能直接采用（状态机 40082）');
    await call('POST', '/api/admin/shoot/status', { id: t1.id, status: 1, resultNote: '素材已微信传回' }, adminToken);
    const adopted = await call('POST', '/api/admin/shoot/status', { id: t1.id, status: 2, resultNote: '选用第 2 条' }, adminToken);
    assert.strictEqual(adopted.status, 2);
    assert.ok(adopted.resultTime, '状态流转时间应落库');
    const afterFinal = await api('POST', '/api/admin/shoot/status', { id: t1.id, status: 3 }, adminToken);
    assert.strictEqual(afterFinal.code, 40082, '已采用为终态，不能作废');
    const delAdopted = await api('POST', '/api/admin/shoot/remove', { id: t1.id }, adminToken);
    assert.strictEqual(delAdopted.code, 40082, '已采用任务不能删除');
    ok('状态机：0→1→2 正向 / 越级与终态改动 40082 / 已采用禁删');

    // 作废分支 + 删除 + 筛选
    const t2 = await call('POST', '/api/admin/shoot/save', {
      farmerId: 2, type: 1, title: '王阿姨菜地商品图', assignee: '小刘',
    }, adminToken);
    await call('POST', '/api/admin/shoot/status', { id: t2.id, status: 3, resultNote: '档期冲突' }, adminToken);
    const removed = await call('POST', '/api/admin/shoot/remove', { id: t2.id }, adminToken);
    assert.ok(removed.ok, '已作废任务可删除');
    const openList = await call('GET', '/api/admin/shoot/list?status=0&pageNum=1&pageSize=20', null, adminToken);
    assert.strictEqual(openList.total, 0, '作废+采用后待拍摄应为 0');
    const allShoot = await call('GET', '/api/admin/shoot/list?pageNum=1&pageSize=20', null, adminToken);
    assert.strictEqual(allShoot.total, 1, '全量应剩 1 条（已采用的台账）');
    ok('作废→删除 / 状态筛选');

    console.log('========================================================');
    console.log('⑦ 代发布·故事文案代编辑（F 批次）');

    const storyMiss = await api('POST', '/api/admin/farmer/story', { farmerId: 999, story: 'x' }, adminToken);
    assert.strictEqual(storyMiss.code, 40400, '农户不存在应 40400');
    const storyEmpty = await api('POST', '/api/admin/farmer/story', { farmerId: 1, story: '  ' }, adminToken);
    assert.strictEqual(storyEmpty.code, 40001, '空文案应 40001');
    const storyOk = await call('POST', '/api/admin/farmer/story', {
      farmerId: 1, story: '李大哥因工致残后回乡务农，如今果园挂果满枝，等一场好收成。',
    }, adminToken);
    assert.ok(storyOk.story.indexOf('等一场好收成') > -1, '代编辑应生效');
    // C 端故事流回读：代编辑的文案要能被首页消费
    const feedRead = await call('GET', '/api/mp/story/feed', null, adminToken);
    const s1 = feedRead.list.filter(function (c) { return c.cardType === 'story'; })
      .filter(function (s) { return s.farmerId === 1; })[0];
    assert.ok(s1 && s1.story.indexOf('等一场好收成') > -1, 'C 端故事流应读到代编辑后的文案');
    ok('代编辑故事：校验 40400/40001 + 写入生效 + C 端 feed 回读');

    console.log('========================================================');
    console.log('⑧ 捐赠证书（2026-11-02 收口）：编号体系 + 幂等 + 作废 + 乡善集落款');

    const certBad = await api('POST', '/api/admin/cert/issue',
      { type: 9, refNo: 'X1', holderName: '张三' }, adminToken);
    assert.strictEqual(certBad.code, 40001, '非法类型应 40001（只支持捐赠证书）');
    const certNoRef = await api('POST', '/api/admin/cert/issue',
      { type: 1, holderName: '张三' }, adminToken);
    assert.strictEqual(certNoRef.code, 40001, '缺业务单号应 40001');
    ok('发证校验：非捐赠类型 40001 / 缺业务单号 40001');

    const cert1 = await call('POST', '/api/admin/cert/issue', {
      type: 1, refNo: 'DONATE-SMOKE-1', userId: 1, title: '补发捐赠证书',
    }, adminToken);
    assert.ok(/^CERT-\d{4}-\d{4}$/.test(cert1.certNo), '编号应形如 CERT-YYYY-XXXX，实际：' + cert1.certNo);
    assert.strictEqual(cert1.holderName, '爱心用户 1234', 'userId 反查昵称作持有人');
    assert.strictEqual(cert1.typeText, '捐赠感谢卡');
    assert.strictEqual(cert1.brand.name, '乡善集');
    assert.ok(/launch-logo\.png$/.test(cert1.brand.logo || ''), '证书 logo 用本产品 logo');
    assert.ok(cert1.copy.indexOf('乡善集') > -1, '证书文案带品牌');
    // 幂等：同一业务事实（type+refNo）只发一张
    const certDup = await call('POST', '/api/admin/cert/issue', {
      type: 1, refNo: 'DONATE-SMOKE-1', holderName: '随便写也不影响',
    }, adminToken);
    assert.strictEqual(certDup.certNo, cert1.certNo, '同 type+refNo 应返回已有证书（不新发）');
    ok('发证：编号 ' + cert1.certNo + ' / userId 反查昵称 / 幂等（同 refNo 不重复发）');

    // 无账号持有人：holderName 必填
    const certManual = await call('POST', '/api/admin/cert/issue', {
      type: 1, refNo: 'DONATE-SMOKE-2', holderName: '爱心人士', title: '线下捐赠补录',
    }, adminToken);
    assert.strictEqual(certManual.holderName, '爱心人士');
    ok('无账号持有人：holderName 直填也可发证');

    const certList = await call('GET', '/api/admin/cert/list', null, adminToken);
    assert.strictEqual(certList.total, 2, '台账应有 2 张');
    assert.strictEqual(certList.list[0].statusText, '有效');
    assert.ok(certList.list.every(function (x) { return x.typeText === '捐赠感谢卡'; }), '台账只含捐赠证书');
    ok('运营台账：2 张，均为捐赠证书');

    const myCerts = await call('GET', '/api/mp/cert/list', null, mpToken);
    assert.strictEqual(myCerts.total, 1, 'userId=1 名下应有 1 张');
    assert.strictEqual(myCerts.list[0].typeText, '捐赠感谢卡');
    assert.ok(myCerts.list[0].photo, 'C 端应下发作证书配图');
    assert.ok(myCerts.list[0].copy, 'C 端应下发证书文案');
    assert.ok(myCerts.list[0].brand && myCerts.list[0].brand.name === '乡善集', 'C 端应下发品牌落款');
    assert.strictEqual(myCerts.list[0].revokeNote, undefined, 'C 端不下发作废备注');
    ok('我的证书：1 张捐赠证书，带配图/文案/品牌，无内部备注');

    const revoked = await call('POST', '/api/admin/cert/revoke', {
      id: certManual.id, revokeNote: '持有人名称有误',
    }, adminToken);
    assert.strictEqual(revoked.statusText, '已作废');
    assert.ok(/^CERT-/.test(revoked.certNo), '作废不回收编号');
    const revokeAgain = await api('POST', '/api/admin/cert/revoke', { id: certManual.id }, adminToken);
    assert.strictEqual(revokeAgain.code, 40089, '重复作废应 40089');
    const myAfter = await call('GET', '/api/mp/cert/list', null, mpToken);
    assert.strictEqual(myAfter.total, 1, '作废的不是该用户的，我的证书不变');
    ok('作废：状态翻转 / 编号不复用 / 重复作废 40089');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
    process.exit(0);
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
    process.exit(1);
  }
})();

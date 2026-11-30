process.env.XZ_MFA_DEMO_CODE = '123456';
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
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_JWT_SECRET = 'content-smoke-secret';
// 自测一律走稳定 demo openid：开发机 .env 常配真实微信密钥，会让假 code 在登录就被 40029 拒掉
process.env.XZ_FORCE_MP_DEMO_LOGIN = '1';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';

const server = require(path.join(__dirname, '..', 'src', 'app.js'));
const store = require(path.join(__dirname, '..', 'src', 'store.js'));

let passed = 0;
let skipped = 0;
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
    await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的数据污染断言
    console.log('内容与荣誉自测（曝光位 + 招商线索）');
    console.log('========================================================');
    console.log('① 登录');

    const adminLogin = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
    const adminToken = (adminLogin).token;
    ok('运营端登录');

    const mpLogin = await call('POST', '/api/mp/auth/login', { code: 'content-smoke' });
    const mpToken = mpLogin.token;
    assert.strictEqual(mpLogin.userInfo.userId, 1, '首个普通登录应认领预置用户 userId=1');
    ok('小程序端登录（认领预置用户）');

    console.log('========================================================');
    console.log('② 图片曝光卡下线与纯视频流');

    const cardList = await api('GET', '/api/admin/exposure/list', null, adminToken);
    const cardSave = await api('POST', '/api/admin/exposure/save', {
      title: '不应存在的图片卡', image: '/assets/images/charity-1.jpg',
    }, adminToken);
    assert.strictEqual(cardList.code, 40400, '运营图片卡列表应已下线');
    assert.strictEqual(cardSave.code, 40400, '运营图片卡保存应已下线');
    ok('图片曝光卡 CRUD 已彻底下线');

    const emptyFeed = await call('GET', '/api/mp/story/feed', null, mpToken);
    assert.strictEqual(emptyFeed.list.length, 0, '没有 ready 视频时首页应为空');
    ok('无视频时首页返回空池，不落图片兜底');

    const ids = await store.runInScope(function (d) {
      const farmer = d.farmers.filter(function (f) { return f.certStatus === 1; })[0];
      const goods = d.goods.filter(function (g) {
        return Number(g.farmerId) === Number(farmer.farmerId) && g.status === 1 && Number(g.stock) > 0;
      })[0];
      const shop = d.shops.filter(function (s) {
        return Number(s.farmerId) === Number(farmer.farmerId);
      })[0];
      d.storyVideos.push({
        storyVideoId: 1, farmerId: farmer.farmerId, shopId: shop.shopId, goodsId: goods.goodsId,
        displayName: '测试联系人' + goods.name, title: goods.name, description: '测试视频',
        sourceName: 'smoke.mp4', sourceUrl: '/uploads/smoke-source.mp4',
        videoUrl: '/uploads/smoke.mp4', posterUrl: '/uploads/smoke.jpg',
        durationSec: 12, width: 720, height: 1280, bytes: 100,
        status: 'ready', enabled: true, sort: 0, errorMessage: '', attemptCount: 1,
        uploadAdminName: '超级管理员', publishTime: Date.now() - 1000,
        createTime: '2026-11-06 10:00:00', updateTime: '2026-11-06 10:00:00',
      });
      return { farmerId: farmer.farmerId, goodsId: goods.goodsId };
    });
    const feed = await call('GET', '/api/mp/story/feed', null, mpToken);
    assert.strictEqual(feed.list.length, 1, 'ready + 发布视频应进入首页');
    assert.strictEqual(feed.list[0].farmerId, ids.farmerId);
    assert.strictEqual(feed.list[0].goodsId, ids.goodsId);
    assert.ok(feed.list[0].displayName.indexOf('测试联系人') === 0);
    assert.ok(feed.list[0].videoUrl);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(feed.list[0], 'coverImage'), false);
    assert.strictEqual(feed.list.every(function (x) { return x.cardType !== 'exposure'; }), true);
    ok('纯视频流：一条 ready 视频绑定商家与商品，且无图片卡字段');

    await call('POST', '/api/admin/story-videos/action', { storyVideoId: 1, action: 'disable' }, adminToken);
    const disabledFeed = await call('GET', '/api/mp/story/feed', null, mpToken);
    assert.strictEqual(disabledFeed.list.length, 0, '停用视频后首页立即隐藏');
    ok('视频停用后首页即时隐藏');

    console.log('========================================================');
    console.log('③ 视频加热订单');
    const plans = await call('GET', '/api/mp/exposure/plans', null, mpToken);
    assert.strictEqual(plans.list.length, 3, '应提供日/周/月三档加热价格');
    assert.strictEqual(plans.list[0].fen, 1990);
    assert.strictEqual(plans.list[1].fen, 9900);
    assert.strictEqual(plans.list[2].fen, 29900);
    ok('视频加热价格：19.9 / 99 / 299 元');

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
    const storedStory = await store.runInScope(function (d) {
      return (d.farmers || []).filter(function (f) { return Number(f.farmerId) === 1; })[0].story;
    });
    assert.ok(storedStory.indexOf('等一场好收成') > -1, '代编辑后的文案应持久化');
    ok('代编辑故事：校验 40400/40001 + 写入持久化');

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
    // 补发证书要通知到人：小程序消息中心能收到；幂等重放不重复推
    const certMsgs = await call('GET', '/api/mp/message/list', null, mpToken, { type: 'fund' });
    const certNotices = (certMsgs.list || []).filter(function (m) {
      return String(m.title).indexOf('证书') > -1;
    });
    assert.strictEqual(certNotices.length, 1, '补发证书应推一条站内信，实际 ' + certNotices.length + ' 条');
    ok('发证：编号 ' + cert1.certNo + ' / userId 反查昵称 / 幂等（同 refNo 不重复发）/ 小程序收到通知');

    // 无账号持有人：holderName 必填
    const certManual = await call('POST', '/api/admin/cert/issue', {
      type: 1, refNo: 'DONATE-SMOKE-2', holderName: '爱心人士', title: '线下捐赠补录',
    }, adminToken);
    assert.strictEqual(certManual.holderName, '爱心人士');
    ok('无账号持有人：holderName 直填也可发证');

    const certList = await call('GET', '/api/admin/cert/list', null, adminToken);
    assert.strictEqual(certList.total, 2, '台账应有 2 张');
    assert.strictEqual(certList.list[0].statusText, '有效');
    assert.ok(certList.list.every(function (x) { return x.typeText === '捐赠感谢卡'; }), '台账只含捐赠感谢卡');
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
    // 作废持证人自己的证书：C 端要收到站内信（2026-11-13 客户问「作废是什么效果」）
    await call('POST', '/api/admin/cert/revoke', { id: cert1.id, revokeNote: '测试作废通知' }, adminToken);
    const revokeMsgs = await call('GET', '/api/mp/message/list', null, mpToken, { type: 'fund' });
    assert.ok((revokeMsgs.list || []).some(function (m) {
      return String(m.title).indexOf('作废') > -1;
    }), '作废持证人的证书后，小程序应收到「证书已作废」通知');
    const mineAfterRevoke = await call('GET', '/api/mp/cert/list', null, mpToken);
    assert.strictEqual(mineAfterRevoke.list[0].statusText, '已作废', 'C 端证书状态应为已作废');
    ok('作废：状态翻转 / 编号不复用 / 重复作废 40089 / 持证人收到通知');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言' +
      (skipped ? '（另有 ' + skipped + ' 项 SKIP，见上方 [SKIP] 原因）' : ''));
    await harness.close(); // 关连接池，否则 MySQL 模式下进程不退出（断言全绿却 exit=124）
    process.exit(0);
  } catch (e) {
    failed = e;
    console.error('\n[FAIL] ' + (e && e.message));
    console.error(e && e.stack);
    await harness.close();
    process.exit(1);
  }
})();

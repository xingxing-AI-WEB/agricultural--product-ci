/**
 * verify_video_guard.js —— 短视频状态机守卫（从零编写）
 *
 * 重点（需求10/11）：
 *   ① failed 必须渲染「上传失败 / 转码失败」，不得回落「待绑定」
 *   ② failed 阻断「绑定商品」与「发布」；只有 ready 能发布；只有 failed 能重转
 *   ③ 投影行（farmer.story 视频）只读，写操作不得误伤
 *   ④ registerUpload 失败必须持久成 failed 资产（不再永远停在待绑定）
 *   ⑤ 状态计数 / 状态迁移表合法性
 *
 * 独立运行：node tools/verify_video_guard.js
 */
const assert = require('assert');
const path = require('path');

const va = require(path.join(__dirname, '..', 'src', 'videoAssets.js'));

let passed = 0;
let failed = 0;
function ok(msg) { passed += 1; console.log('  [PASS] ' + msg); }
function bad(msg) { failed += 1; console.log('  [FAIL] ' + msg); }
function step(msg) { console.log('--- ' + msg); }

function expectThrow(fn, code, label) {
  try {
    fn();
    bad(label + '（应拒绝但通过了）');
    return null;
  } catch (e) {
    if (code && Number(e.code) !== code) bad(label + '（错误码 ' + e.code + ' ≠ ' + code + '）');
    else ok(label + ' → [' + e.code + '] ' + e.message);
    return e;
  }
}

const d = { seq: {}, farmers: [], videoAssets: [] };

step('① registerUpload：失败必须落 failed（上传失败 / 转码失败）');
const failUpload = va.registerUpload(d, { ok: false, failKind: 'upload', failReason: '网络中断', bizType: 'farmer', bizId: 1 });
const failTrans = va.registerUpload(d, { ok: false, failKind: 'transcode', failReason: '编码器超时', bizType: 'goods', bizId: 2 });
const okUpload = va.registerUpload(d, { ok: true, bizType: 'farmer', bizId: 3 });
if (failUpload.status === 'failed' && failUpload.statusText === '上传失败' && failUpload.failReason === '网络中断') {
  ok('上传失败 → status=failed / statusText=「上传失败」/ 原因持久保留');
} else bad('上传失败落库异常：' + JSON.stringify(failUpload));
if (failTrans.status === 'failed' && failTrans.statusText === '转码失败') {
  ok('转码失败 → statusText=「转码失败」（区分失败种类，不显示待绑定）');
} else bad('转码失败落库异常：' + JSON.stringify(failTrans));
if (okUpload.status === 'uploaded' && okUpload.statusText === '待绑定') ok('成功上传 → 「待绑定」');
else bad('成功上传状态异常：' + JSON.stringify(okUpload));

step('② failed 阻断绑定与发布 / 只有 ready 能发布 / 只有 failed 能重转');
expectThrow(() => va.bind(d, { videoId: failUpload.videoId, bizType: 'goods', bizId: 9 }), 40002, 'failed 绑定商品被拒');
expectThrow(() => va.publish(d, failUpload.videoId), 40002, 'failed 发布被拒');
expectThrow(() => va.publish(d, okUpload.videoId), 40002, 'uploaded（待绑定）直接发布被拒');
expectThrow(() => va.retry(d, okUpload.videoId), 40002, '未失败的视频「重新转码」被拒');
expectThrow(() => va.retry(d, failUpload.videoId + 1000), 40401, '不存在的视频任何操作被拒');

const retried = va.retry(d, failUpload.videoId);
if (retried.status === 'queued' && failUpload.failReason === '网络中断') {
  ok('failed 重新转码 → queued（失败原因留档不清）');
} else bad('重转后状态异常：' + JSON.stringify(retried));

// 转码流水线：queued → processing → ready → published
va.advance(d, failUpload.videoId, 'processing');
const ready = va.advance(d, failUpload.videoId, 'ready');
if (ready.status === 'ready' && ready.statusText === '可发布' && ready.failKind === '') {
  ok('queued→processing→ready 推进正常，ready 时清空失败标记');
} else bad('ready 视图异常：' + JSON.stringify(ready));
const bound = va.bind(d, { videoId: failUpload.videoId, bizType: 'goods', bizId: 5, bizName: '番茄' });
if (bound.status === 'ready' && bound.bizId === 5) ok('ready 绑定商品成功');
else bad('绑定结果异常：' + JSON.stringify(bound));
const pub = va.publish(d, failUpload.videoId);
if (pub.status === 'published') ok('ready → published 发布成功');
else bad('发布结果异常：' + JSON.stringify(pub));

step('③ 投影行（老数据故事视频）只读，写操作不误伤');
d.farmers.push({ farmerId: 42, name: '李大哥', videoUrl: '/uploads/old.mp4', videoPoster: '/uploads/p.jpg', videoDurationSec: 30 });
const rows = va.allRows(d);
const proj = rows.filter(function (r) { return r.videoId === 100042; })[0];
if (proj && proj.status === 'published') ok('投影行 videoId=100042 以「已发布」出现（列表有真实数据）');
else bad('投影行缺失：' + JSON.stringify(rows.map(function (r) { return r.videoId; })));
expectThrow(() => va.bind(d, { videoId: 100042, bizType: 'goods', bizId: 1 }), 40401, '投影行绑定被拒（只读）');
expectThrow(() => va.publish(d, 100042), 40401, '投影行发布被拒');
expectThrow(() => va.setStatus(d, 100042, 'disabled'), 40401, '投影行停用被拒');
assert.strictEqual(d.farmers[0].videoUrl, '/uploads/old.mp4', '投影数据不得被写');
ok('投影数据源（farmers.videoUrl）未被写操作改动');

step('④ nextId 不与投影行撞号');
const n1 = va.registerUpload(d, { ok: true, bizType: 'farmer', bizId: 42 });
if (n1.videoId !== 100042 && n1.videoId > 100042) ok('新资产 videoId=' + n1.videoId + '，不遮蔽投影行 100042');
else bad('videoId 撞号：' + n1.videoId);

step('⑤ 状态机迁移表 / 计数 / 筛选');
const need = ['uploaded', 'queued', 'processing', 'ready', 'published', 'failed', 'disabled'];
const missing = need.filter(function (s) { return !va.TRANSITIONS[s]; });
if (!missing.length) ok('TRANSITIONS 覆盖全部 7 态');
else bad('TRANSITIONS 缺 ' + missing.join(','));
if (va.TRANSITIONS.published.indexOf('ready') === -1 && va.TRANSITIONS.published.indexOf('uploaded') === -1) {
  ok('published 只能 → disabled（不能回退重绑）');
} else bad('published 迁移表有回退通道');
const page = va.list(d, {});
if (page.counts.all === va.allRows(d).length && page.counts.failed === 1 && page.counts.published >= 2) {
  ok('状态计数正确：all=' + page.counts.all + ' failed=' + page.counts.failed + ' published=' + page.counts.published);
} else bad('状态计数异常：' + JSON.stringify(page.counts));
const failedFirst = va.list(d, {});
if (failedFirst.list[0].status === 'failed') ok('失败排最前（运营先处理失败积压）');
else bad('排序异常：首行 ' + failedFirst.list[0].status);
const filterFailed = va.list(d, { status: 'failed' });
if (filterFailed.list.every(function (r) { return r.status === 'failed'; })) ok('状态筛选生效');
else bad('状态筛选失效');

step('⑥ 停用 / 恢复守卫');
const dis = va.setStatus(d, n1.videoId, 'disabled');
if (dis.status === 'disabled' && dis.statusText === '已停用') ok('停用生效');
else bad('停用异常：' + JSON.stringify(dis));
expectThrow(() => va.bind(d, { videoId: n1.videoId, bizType: 'goods', bizId: 1 }), 40002, 'disabled 绑定被拒');
const restored = va.setStatus(d, n1.videoId, 'ready');
if (restored.status === 'ready') ok('disabled → ready 恢复生效');
else bad('恢复异常：' + JSON.stringify(restored));

console.log('========================================================');
console.log('verify_video_guard: ' + passed + ' PASS / ' + failed + ' FAIL');
process.exit(failed ? 1 : 0);

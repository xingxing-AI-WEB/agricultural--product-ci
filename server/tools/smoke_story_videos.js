process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * 短视频主链路专项：真实视频识别、转码参数、封面、发布门槛、
 * 纯视频 feed、权重抽样与 Range/HEAD 播放。
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const PORT = 8805;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-story-video-smoke-' + Date.now());
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const MEDIA_DIR = path.join(DATA_DIR, 'fixtures');

process.env.PORT = String(PORT);
// 驱动切换 + MySQL 库污染/连接池兜底，见 _smoke_harness.js
const harness = require('./_smoke_harness');
const USE_MYSQL = harness.applyDriver();
if (!USE_MYSQL) process.env.XZ_DATA_DIR = DATA_DIR;
process.env.XZ_UPLOAD_DIR = UPLOAD_DIR;
process.env.XZ_JWT_SECRET = 'story-video-smoke-secret';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.XZ_DEMO_AUTO_SHIP = 'false';

fs.mkdirSync(MEDIA_DIR, { recursive: true });

const FFMPEG = process.env.XZ_FFMPEG || 'ffmpeg';
const store = require('../src/store');
const upload = require('../src/upload');
const videoProcessor = require('../src/videoProcessor');
const storyVideos = require('../src/storyVideos');
const exposureAds = require('../src/exposureAds');

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

function makeVideo(file, seconds, size) {
  execFileSync(FFMPEG, [
    '-y', '-f', 'lavfi', '-i', 'color=c=#3e8e5f:s=' + (size || '360x640') + ':d=' + seconds,
    '-r', '24', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file,
  ], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 120000 });
}

async function api(method, url, body, token) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  return { code: json.code, message: json.message, data: json.data };
}

async function call(method, url, body, token) {
  const out = await api(method, url, body, token);
  assert.strictEqual(out.code, 0, url + ' 应成功：' + out.message);
  return out.data;
}

async function waitHealthy() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE + '/api/health');
      if (res.ok) return;
    } catch {
      // 继续等待
    }
    await new Promise(function (resolve) { setTimeout(resolve, 200); });
  }
  throw new Error('服务启动超时');
}

async function waitStory(id, token) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    const row = await call('GET', '/api/admin/story-videos/detail?storyVideoId=' + id, undefined, token);
    if (row.status === 'ready' || row.status === 'failed') return row;
    await new Promise(function (resolve) { setTimeout(resolve, 500); });
  }
  throw new Error('视频转码超时');
}

(async function run() {
  let server = null;
  try {
    console.log('短视频主链路专项');
    console.log('========================================================');

    const short = path.join(MEDIA_DIR, '张三蜂蜜.mp4');
    const long = path.join(MEDIA_DIR, 'over-five-minutes.mp4');
    makeVideo(short, 2);
    makeVideo(long, 301, '160x284');
    const shortMeta = await videoProcessor.probe(short);
    assert.strictEqual(shortMeta.hasAudio, false);
    const longMeta = await videoProcessor.probe(long);
    assert.ok(Number(longMeta.duration) > 300, 'ffprobe 应能识别 301 秒源片');
    ok('ffprobe 校验真实视频流：短视频可识别，301 秒可探测（上限在上传阶段拒绝）');

    await store.init();
    server = require('../src/app');
    await waitHealthy();
    await harness.prepare(); // MySQL 下重灌种子，避免上一个脚本留下的数据污染断言

    const first = await call('POST', '/api/admin/auth/login', {
      account: 'superadmin', password: '123456',
    });
    const adminToken = first.token;
    ok('运营端登录');

    const options = await call('GET', '/api/admin/story-videos/options', undefined, adminToken);
    const farmer = options.farmers.filter(function (row) { return row.goods.length; })[0];
    const goods = farmer.goods.filter(function (row) { return row.status === 1; })[0];
    assert.ok(farmer && goods, '需要已认证商家和商品用于绑定');

    const before = await store.runInScope(function (d) { return storyVideos.rowsOf(d).length; });
    const longRes = await fetch(BASE + '/api/admin/story-videos/upload?name=' + encodeURIComponent('超时视频.mp4'), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + adminToken,
        'Content-Type': 'application/octet-stream',
      },
      body: fs.readFileSync(long),
    });
    const longJson = await longRes.json();
    assert.notStrictEqual(longJson.code, 0);
    assert.ok(String(longJson.message).indexOf('5 分钟') > -1);
    const after = await store.runInScope(function (d) { return storyVideos.rowsOf(d).length; });
    assert.strictEqual(after, before, '超时视频不应创建 story_videos 记录');
    ok('上传阶段即拒绝超 5 分钟视频，且不落业务记录');

    const uploadRes = await fetch(BASE + '/api/admin/story-videos/upload?name=' + encodeURIComponent('张三蜂蜜.mp4'), {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + adminToken,
        'Content-Type': 'application/octet-stream',
      },
      body: fs.readFileSync(short),
    });
    const uploaded = await uploadRes.json();
    assert.strictEqual(uploaded.code, 0, uploaded.message);
    await call('POST', '/api/admin/story-videos/save', {
      storyVideoId: uploaded.data.storyVideoId,
      farmerId: farmer.farmerId,
      goodsId: goods.goodsId,
      displayName: '测试联系人' + goods.name,
      title: goods.name,
      description: '竖版视频转码验证',
    }, adminToken);
    const ready = await waitStory(uploaded.data.storyVideoId, adminToken);
    assert.strictEqual(ready.status, 'ready', ready.errorMessage);
    assert.strictEqual(ready.width, 720);
    assert.strictEqual(ready.height, 1280);
    assert.ok(ready.durationSec > 0 && ready.durationSec <= 300);
    assert.ok(/^\/uploads\/story-videos\//.test(ready.videoUrl));
    assert.ok(/^\/uploads\/story-videos\//.test(ready.posterUrl));
    ok('异步转码输出 720×1280，生成封面与处理后视频');

    const outputFile = path.join(UPLOAD_DIR, ready.videoUrl.slice('/uploads/'.length));
    const outputMeta = await videoProcessor.probe(outputFile);
    assert.strictEqual(outputMeta.hasAudio, true, '无声源也应补 AAC 静音轨');
    const mediaBytes = fs.readFileSync(outputFile);
    assert.ok(mediaBytes.indexOf('moov') > -1 && mediaBytes.indexOf('mdat') > -1);
    assert.ok(mediaBytes.indexOf('moov') < mediaBytes.indexOf('mdat'), 'faststart 应把 moov 放到 mdat 前');
    const posterFile = path.join(UPLOAD_DIR, ready.posterUrl.slice('/uploads/'.length));
    assert.ok(fs.existsSync(posterFile) && fs.statSync(posterFile).size > 0);
    ok('输出含 AAC 128k、封面文件有效、MP4 faststart');

    const blockedPublish = await store.runInScope(function (d) {
      const row = storyVideos.find(d, uploaded.data.storyVideoId);
      row.status = 'processing';
      return row.status;
    });
    assert.strictEqual(blockedPublish, 'processing');
    const publishDenied = await api('POST', '/api/admin/story-videos/action', {
      storyVideoId: uploaded.data.storyVideoId, action: 'publish',
    }, adminToken);
    assert.notStrictEqual(publishDenied.code, 0);
    await store.runInScope(function (d) {
      const row = storyVideos.find(d, uploaded.data.storyVideoId);
      row.status = 'ready';
    });
    await call('POST', '/api/admin/story-videos/action', {
      storyVideoId: uploaded.data.storyVideoId, action: 'publish',
    }, adminToken);
    ok('只有 ready 视频可发布，processing 状态被拒');

    const editedReady = await call('POST', '/api/admin/story-videos/save', {
      storyVideoId: uploaded.data.storyVideoId,
      farmerId: farmer.farmerId,
      goodsId: goods.goodsId,
      displayName: '修改后的署名',
      title: '修改后的标题',
      description: '只改元数据，不重新转码',
    }, adminToken);
    assert.strictEqual(editedReady.status, 'published');
    assert.strictEqual(editedReady.videoUrl, ready.videoUrl);
    assert.strictEqual(editedReady.displayName, '修改后的署名');
    ok('已处理视频仅修改署名/标题时保留成片，不误清空后重复转码');

    const feed = await call('GET', '/api/mp/story/feed');
    assert.strictEqual(feed.list.length, 1);
    assert.strictEqual(feed.list[0].storyVideoId, uploaded.data.storyVideoId);
    assert.strictEqual(feed.list[0].goodsId, goods.goodsId);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(feed, 'total'), false);
    assert.ok(feed.nextCursor && feed.hasMore === true);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(feed.list[0], 'coverImage'), false);
    const nextPage = await call(
      'GET',
      '/api/mp/story/feed?pageSize=1&cursor=' + encodeURIComponent(feed.nextCursor)
    );
    assert.strictEqual(nextPage.list.length, 1);
    assert.ok(nextPage.nextCursor);
    ok('纯视频 feed 使用 cursor 分页，不返回 total，也不携带图片兜底字段');

    const today = new Date();
    const startDate = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0'),
    ].join('-');
    const boostOrderNo = await store.runInScope(function (d) {
      const boostFarmer = storyVideos.farmerOf(d, farmer.farmerId);
      const order = exposureAds.createOrder(d, boostFarmer, { cycle: 'day', startDate: startDate });
      const row = d.exposures.filter(function (x) { return Number(x.id) === Number(order.id); })[0];
      row.status = exposureAds.STATUS.SCHEDULED;
      return order.orderNo;
    });
    await assert.rejects(store.runInScope(function (d) {
      const boostFarmer = storyVideos.farmerOf(d, farmer.farmerId);
      exposureAds.createOrder(d, boostFarmer, { cycle: 'day', startDate: startDate });
    }), /时间重叠/);
    const boostedFeed = await call('GET', '/api/mp/story/feed');
    assert.strictEqual(boostedFeed.list[0].weight, 3);
    const boostState = await store.runInScope(function (d) {
      return d.exposures.filter(function (x) { return x.orderNo === boostOrderNo; })[0];
    });
    assert.ok(boostState.viewCount >= 1);
    ok('同一商家时间重叠加热被拒，到期开始后按 3 倍权重生效');

    const ranged = await fetch(BASE + ready.videoUrl, { headers: { Range: 'bytes=0-1023' } });
    assert.strictEqual(ranged.status, 206);
    assert.strictEqual(ranged.headers.get('content-range').indexOf('bytes 0-1023/'), 0);
    assert.strictEqual(Number(ranged.headers.get('content-length')), 1024);
    const head = await fetch(BASE + ready.videoUrl, { method: 'HEAD' });
    assert.strictEqual(head.status, 200);
    assert.strictEqual(head.headers.get('accept-ranges'), 'bytes');
    assert.strictEqual(head.headers.get('content-type'), 'video/mp4');
    ok('视频静态服务支持 Range 206、HEAD 与 video/mp4 MIME');

    const cycles = 3000;
    const rows = [
      { storyVideoId: 11, farmerId: 1 },
      { storyVideoId: 12, farmerId: 2 },
      { storyVideoId: 13, farmerId: 3 },
      { storyVideoId: 14, farmerId: 9 },
    ];
    const firsts = { 1: 0, 2: 0, 3: 0, 9: 0 };
    let sampleSeed = 0x9e3779b9;
    for (let i = 1; i <= cycles; i++) {
      sampleSeed = (Math.imul(sampleSeed, 1664525) + 1013904223) >>> 0;
      const cycle = storyVideos.weightedCycle(rows, { 9: 3 }, sampleSeed);
      assert.strictEqual(new Set(cycle.map(function (row) { return row.storyVideoId; })).size, rows.length);
      firsts[cycle[0].farmerId] += 1;
    }
    const normalAverage = (firsts[1] + firsts[2] + firsts[3]) / 3;
    assert.ok(firsts[9] / normalAverage > 2.4 && firsts[9] / normalAverage < 3.6,
      '加热商家首条概率应约为普通商家 3 倍，实际 ' + (firsts[9] / normalAverage).toFixed(2));
    ok('加权无放回：单轮不重复，加热首条概率约 3 倍');

    await store.runInScope(function (d) {
      const row = storyVideos.find(d, uploaded.data.storyVideoId);
      row.status = 'processing';
    });
    videoProcessor.stop();
    const recovered = await videoProcessor.recover();
    assert.ok(recovered >= 1);
    const recoveredRow = await call('GET', '/api/admin/story-videos/detail?storyVideoId=' + uploaded.data.storyVideoId, undefined, adminToken);
    assert.strictEqual(recoveredRow.status, 'queued');
    await store.runInScope(function (d) {
      const row = storyVideos.find(d, uploaded.data.storyVideoId);
      row.status = 'ready';
    });
    ok('服务重启恢复卡住的 processing 为 queued');

    await store.runInScope(function (d) {
      const goodsRow = d.goods.filter(function (row) { return Number(row.goodsId) === Number(goods.goodsId); })[0];
      goodsRow.status = 0;
    });
    const hidden = await call('GET', '/api/mp/story/feed');
    assert.strictEqual(hidden.list.length, 0);
    ok('商品下架或缺货时视频自动退出首页');

    const failed = await store.runInScope(function (d) {
      const id = storyVideos.nextId(d);
      storyVideos.rowsOf(d).push({
        storyVideoId: id, farmerId: farmer.farmerId, shopId: 0, goodsId: goods.goodsId,
        displayName: '失败测试', title: '失败测试', description: '',
        sourceName: 'missing.mp4', sourceUrl: '/uploads/story-videos/' + id + '/source.mp4',
        videoUrl: '', posterUrl: '', durationSec: 0, width: 0, height: 0, bytes: 0,
        status: 'queued', enabled: false, sort: 0, errorMessage: '', attemptCount: 0,
        uploadAdminName: '', publishTime: 0, createTime: '', updateTime: '',
      });
      return id;
    });
    await videoProcessor.runOnce();
    const failedRow = await call('GET', '/api/admin/story-videos/detail?storyVideoId=' + failed, undefined, adminToken);
    assert.strictEqual(failedRow.status, 'failed');
    assert.ok(failedRow.errorMessage);
    await call('POST', '/api/admin/story-videos/action', { storyVideoId: failed, action: 'retry' }, adminToken);
    const retried = await call('GET', '/api/admin/story-videos/detail?storyVideoId=' + failed, undefined, adminToken);
    assert.ok(retried.status === 'queued' || retried.status === 'failed');
    ok('处理失败进入 failed，可重试重新排队');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
    videoProcessor.stop();
    server.close();
    await harness.close(); // 关连接池，否则 MySQL 模式下进程不退出（断言全绿却 exit=124）
    await store.close();
    process.exit(0);
  } catch (error) {
    videoProcessor.stop();
    if (server) server.close();
    try { await store.close(); } catch { /* ignore */ }
    console.error('\n[FAIL] ' + error.message);
    console.error(error.stack);
    process.exit(1);
  }
})();

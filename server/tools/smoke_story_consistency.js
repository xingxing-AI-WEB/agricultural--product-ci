process.env.XZ_MFA_DEMO_CODE = '123456';
/**
 * 修复验收 · 首页故事流 ⇄ 农户故事页 视频一致性（双库专项）
 *
 * 客户反馈（2026-11-17）：
 *   「故事首页和『我来帮』进去的农户故事页视频不一样」
 *
 * 根因（已用探针实测确认）：
 *   两条路径都在读 storyVideos，但取数函数不同 ——
 *     · 首页故事流 GET /api/mp/story/feed        → feedPage()
 *       用 weightedCycle 把**全部**可发布视频加权轮播打散；
 *     · 农户故事页 GET /api/mp/farmer/detail     → publishedForFarmer()
 *       固定取该农户 publishTime **最新**的一条。
 *   同一农户有多条可发布视频时，首屏露出的往往不是最新那条，
 *   于是「首页看的是第 2 集、点我来帮进去变成第 3 集」。
 *
 * 修复：首页跳转时把当前卡片的 storyVideoId 带进故事页，
 *   服务端 publishedById() 优先锁这一条（仍过 eligible，防止旧 id 复活），
 *   取不到才回退「最新一条」。
 *
 * 验收标准（本脚本断言的就是这条）：
 *   故事流 **每一张** 卡片，用它自己的 storyVideoId 进农户详情，
 *   拿回的必须是同一条视频（id 相同 + 播放地址相同）。
 *
 * 用法：
 *   node tools/smoke_story_consistency.js                     # JSON 驱动
 *   SMOKE_DRIVER=mysql node tools/smoke_story_consistency.js   # MySQL 驱动（独立库，会 reset）
 */

const assert = require('assert');
const os = require('os');
const path = require('path');

const PORT = Number(process.env.SMOKE_PORT || 8793);
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = path.join(os.tmpdir(), 'xz-story-consistency-' + Date.now());
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');

process.env.PORT = String(PORT);
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
  if (!process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_youxuan_smoke_story_consistency';
} else {
  process.env.DB_DRIVER = 'json';
  process.env.XZ_DATA_DIR = DATA_DIR;
}
process.env.XZ_JWT_SECRET = 'story-consistency-secret';
process.env.XZ_DEMO_AUTO_SHIP = 'false';
process.env.XZ_DEMO_AUTO_CERT = 'false';
process.env.WX_APPID = '';
process.env.WX_SECRET = '';
process.env.XZ_ALLOW_DEMO_LOGIN = 'true';
process.env.NODE_ENV = 'test';

if (USE_MYSQL) {
  require('./smoke_database_guard').requireSafeMysqlDatabase(require('../src/config'));
}
const server = require(path.join(__dirname, '..', 'src', 'app.js'));
const store = require(path.join(__dirname, '..', 'src', 'store.js'));
const storyVideos = require(path.join(__dirname, '..', 'src', 'storyVideos.js'));

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log('  [PASS] ' + msg);
}

async function api(method, url, body) {
  const res = await fetch(BASE + url, {
    method: method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, code: json.code, message: json.message, data: json.data };
}

async function call(method, url) {
  const r = await api(method, url);
  assert.strictEqual(r.code, 0, url + ' 应成功，实际：' + r.code + ' ' + r.message);
  return r.data;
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

(async function run() {
  const driverName = USE_MYSQL ? 'mysql' : 'json';
  let failed = null;
  try {
    await waitHealthy(20000);
    await store.init();
    if (USE_MYSQL) {
      await store.reset();
    }
    const cfg = require(path.join(__dirname, '..', 'src', 'config'));
    console.log('驱动：' + cfg.driver +
      (USE_MYSQL ? ' → ' + cfg.mysql.user + '@' + cfg.mysql.host + ':' + cfg.mysql.port + '/' + cfg.mysql.database : ' → 临时目录'));
    console.log('========================================================');
    console.log('首页故事流 ⇄ 农户故事页 视频一致性（DB_DRIVER=' + driverName + '）');
    console.log('========================================================');

    /* ---------------- 造数：两位农户，各自多条视频 ---------------- */
    /*
     * 必须造成「每位农户 ≥ 2 条」才有意义：
     * 只有一条时 feedPage 和 publishedForFarmer 天然一致，测不出这次的问题。
     * publishTime 递增，保证「最新一条」是确定可预期的（= 最后创建的那条）。
     */
    const seed = await store.runInScope(function (d) {
      const now = Date.now();
      const certFarmers = (d.farmers || []).filter(function (f) { return Number(f.certStatus) === 1; });
      const picked = [];
      for (let i = 0; i < certFarmers.length && picked.length < 2; i += 1) {
        const f = certFarmers[i];
        const shop = (d.shops || []).filter(function (s) {
          return Number(s.farmerId) === Number(f.farmerId) && Number(s.status) === 1;
        })[0];
        if (!shop) continue;
        picked.push({ farmerId: Number(f.farmerId), shopId: Number(shop.shopId) });
      }
      if (!d.storyVideos) d.storyVideos = [];
      const made = [];
      picked.forEach(function (p, fi) {
        for (let i = 0; i < 3; i += 1) {
          const row = {
            storyVideoId: storyVideos.nextId(d),
            farmerId: p.farmerId,
            shopId: p.shopId,
            title: '验收视频 农户' + p.farmerId + ' 第' + (i + 1) + '集',
            description: '',
            videoUrl: 'https://fixture.invalid/f' + p.farmerId + '/ep' + i + '.mp4',
            posterUrl: 'https://fixture.invalid/f' + p.farmerId + '/ep' + i + '.jpg',
            durationSec: 10 + i,
            status: storyVideos.STATUS.READY,
            enabled: true,
            // 越晚创建越新；两位农户的时间区间错开，避免排序歧义
            publishTime: now - 100000 + fi * 10000 + i * 1000,
            createTime: now - 200000,
          };
          d.storyVideos.push(row);
          made.push({
            storyVideoId: Number(row.storyVideoId),
            farmerId: p.farmerId,
            videoUrl: row.videoUrl,
            publishTime: row.publishTime,
          });
        }
      });
      return { picked: picked, made: made };
    });
    assert.ok(seed.picked.length === 2, '需要至少 2 位「已认证 + 店铺营业中」的农户来构造多视频场景');
    ok('造数完成：' + seed.picked.length + ' 位农户 × 3 条视频 = ' + seed.made.length + ' 条可发布视频');

    const latestOf = {};
    seed.made.forEach(function (m) {
      const k = String(m.farmerId);
      if (!latestOf[k] || m.publishTime > latestOf[k].publishTime) latestOf[k] = m;
    });

    /* ============================================================
     * ① 核心：故事流每张卡片 → 进故事页必须还是同一条
     * ============================================================ */
    console.log('');
    console.log('① 故事流卡片 → 农户详情：逐张比对（这条是客户反馈的正主）');

    const feed = await call('GET', '/api/mp/story/feed?pageNum=1&pageSize=10');
    assert.ok(Array.isArray(feed.list) && feed.list.length > 0, '故事流应有内容');

    const cards = feed.list.filter(function (c) { return c.cardType === 'story' && c.storyVideoId; });
    assert.ok(cards.length > 0, '故事流应有带 storyVideoId 的卡片');

    let matched = 0;
    const mismatched = [];
    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i];
      const detail = await call('GET', '/api/mp/farmer/detail?farmerId=' + card.farmerId +
        '&storyVideoId=' + card.storyVideoId);
      const v = detail.video;
      if (!v) {
        mismatched.push('卡片 storyVideoId=' + card.storyVideoId + ' 进故事页后没有视频');
        continue;
      }
      if (Number(v.storyVideoId) !== Number(card.storyVideoId)) {
        mismatched.push('卡片 ' + card.storyVideoId + ' → 故事页 ' + v.storyVideoId);
        continue;
      }
      if (String(v.videoUrl) !== String(card.videoUrl)) {
        mismatched.push('id 相同但地址不同：卡片 ' + card.videoUrl + ' → 故事页 ' + v.videoUrl);
        continue;
      }
      matched += 1;
    }
    assert.strictEqual(mismatched.length, 0,
      '存在入口与落地视频不一致：' + mismatched.slice(0, 3).join(' / '));
    ok('逐张比对通过：' + matched + '/' + cards.length + ' 张卡片，入口视频 = 故事页视频（id + 播放地址都一致）');

    /*
     * 再补一条「反证」：如果服务端退回到旧逻辑（只取最新），
     * 那么凡是卡片不是最新那条，上面必然对不上。
     * 这里显式报告「有多少张卡片本身就不是最新一条」——
     * 数量为 0 说明本次造的数是巧合，测试没有真正覆盖到缺陷场景。
     */
    const notLatest = cards.filter(function (c) {
      const latest = latestOf[String(c.farmerId)];
      return latest && Number(c.storyVideoId) !== latest.storyVideoId;
    });
    assert.ok(notLatest.length > 0,
      '本次故事流里每张卡片都是「最新一条」，测不出旧逻辑的缺陷，需加大视频条数或调整加权');
    ok('覆盖充分：' + notLatest.length + '/' + cards.length + ' 张卡片并非该农户最新一条 → 旧逻辑下必然错位');

    /* ============================================================
     * ② 兜底：不带入口参数时取该农户最新一条
     * ============================================================ */
    console.log('');
    console.log('② 无入口参数时回退「该农户最新一条」');

    for (let i = 0; i < seed.picked.length; i += 1) {
      const fid = String(seed.picked[i].farmerId);
      const latest = latestOf[fid];
      const d1 = await call('GET', '/api/mp/farmer/detail?farmerId=' + fid);
      assert.ok(d1.video, '农户 ' + fid + ' 应有视频');
      assert.strictEqual(Number(d1.video.storyVideoId), Number(latest.storyVideoId),
        '不带 storyVideoId 时应回退到最新一条（期望 ' + latest.storyVideoId + '，实际 ' + d1.video.storyVideoId + '）');
      ok('农户 ' + fid + ' 无参数 → 回退最新一条 storyVideoId=' + latest.storyVideoId);
    }

    /* ============================================================
     * ③ 安全：不能拿别人家的 storyVideoId 串播
     * ============================================================ */
    console.log('');
    console.log('③ 越权保护：入口视频不属于该农户时不得串播');

    const fA = String(seed.picked[0].farmerId);
    const fB = String(seed.picked[1].farmerId);
    const latestB = latestOf[fB];
    const cross = await call('GET', '/api/mp/farmer/detail?farmerId=' + fA +
      '&storyVideoId=' + latestB.storyVideoId);
    assert.ok(cross.video, '农户 A 仍应有视频（回退生效，不是报错）');
    assert.notStrictEqual(Number(cross.video.storyVideoId), Number(latestB.storyVideoId),
      '把农户 B 的视频 id 挂在农户 A 的 URL 上，不能播 B 的视频');
    assert.strictEqual(Number(cross.video.farmerId), Number(fA),
      '返回的视频必须属于 URL 里的这位农户');
    ok('跨农户 storyVideoId 被忽略，回退到农户 A 自己的视频（' + cross.video.storyVideoId + '）');

    /* ============================================================
     * ④ 失效保护：视频下架后旧链接不能靠 id 复活
     * ============================================================ */
    console.log('');
    console.log('④ 失效保护：视频停用 / 农户掉认证后，旧 id 不得复活');

    const victim = waitFor(seed.made, function (m) {
      return Number(m.farmerId) === Number(fA) && Number(m.storyVideoId) !== Number(latestOf[fA].storyVideoId);
    });
    assert.ok(victim, '应能找到农户 A 的一条非最新视频用于停用测试');
    await store.runInScope(function (d) {
      const row = (d.storyVideos || []).filter(function (x) {
        return Number(x.storyVideoId) === Number(victim.storyVideoId);
      })[0];
      row.status = storyVideos.STATUS.DISABLED;
      row.enabled = false;
    });

    const afterDisable = await call('GET', '/api/mp/farmer/detail?farmerId=' + fA +
      '&storyVideoId=' + victim.storyVideoId);
    assert.notStrictEqual(Number(afterDisable.video.storyVideoId), Number(victim.storyVideoId),
      '已停用的视频不能靠 URL 参数复活');
    ok('停用 storyVideoId=' + victim.storyVideoId + ' 后请求被忽略，回退到 ' + afterDisable.video.storyVideoId);

    /* ============================================================
     * ⑤ 字段同构：卡片与详情下发的视频字段必须能一一对上
     * ============================================================ */
    console.log('');
    console.log('⑤ 字段同构：故事流卡片与故事页视频视图口径一致');

    const feed2 = await call('GET', '/api/mp/story/feed?pageNum=1&pageSize=10');
    const card = feed2.list.filter(function (c) { return c.cardType === 'story' && c.storyVideoId; })[0];
    const dv = await call('GET', '/api/mp/farmer/detail?farmerId=' + card.farmerId +
      '&storyVideoId=' + card.storyVideoId);
    assert.strictEqual(String(dv.video.videoUrl), String(card.videoUrl), 'videoUrl 应一致');
    assert.strictEqual(String(dv.video.posterUrl), String(card.videoPoster), 'posterUrl 应一致');
    assert.strictEqual(Number(dv.video.durationSec), Number(card.videoDurationSec), 'durationSec 应一致');
    ok('videoUrl / posterUrl / durationSec 三项逐字段一致');

    console.log('');
    console.log('--------------------------------------------------------');
    console.log('驱动 ' + driverName + ' 全部通过：' + passed + ' 项');
    console.log('--------------------------------------------------------');
  } catch (e) {
    failed = e;
    console.error('');
    console.error('  [FAIL] ' + e.message);
  } finally {
    try { await (store.close && store.close()); } catch (e) { /* ignore */ }
    try { server.close && server.close(); } catch (e) { /* ignore */ }
    setTimeout(function () { process.exit(failed ? 1 : 0); }, 300);
  }
})();

function waitFor(list, pred) {
  for (let i = 0; i < list.length; i += 1) if (pred(list[i])) return list[i];
  return null;
}

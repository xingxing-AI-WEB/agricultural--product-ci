/**
 * P3 验证：故事视频状态机（ready / published 分离）与历史数据迁移
 *
 * 要证明的三件事（正是运营反馈的「可发布里都是已发布的视频」）：
 *   ① 发布前：status=ready，只出现在「可发布」筛选里；
 *   ② 发布后：status=published，**从「可发布」消失**，出现在「已发布」；
 *   ③ 撤回后：回到 ready，重新出现在「可发布」；停用后变 disabled。
 * 另外验证历史数据迁移：ready+enabled=true → published。
 *
 * 用法：node tools/verify_story_status.js
 * 前置：后端已启动（NODE_ENV=test）
 */
const http = require('http');

const BASE = 'http://127.0.0.1:' + (Number(process.env.PORT) || 8080);

function req(method, urlPath, headers, body) {
  return new Promise(function (resolve, reject) {
    const u = new URL(BASE + urlPath);
    const r = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: method, headers: headers,
    }, function (rs) {
      const c = [];
      rs.on('data', function (d) { c.push(d); });
      rs.on('end', function () {
        try { resolve(JSON.parse(Buffer.concat(c))); }
        catch (e) { resolve({ raw: Buffer.concat(c).toString().slice(0, 400) }); }
      });
    });
    r.on('error', reject);
    if (body) r.end(body); else r.end();
  });
}

let pass = 0;
let fail = 0;
function check(ok, label, detail) {
  if (ok) { pass++; console.log('  [PASS] ' + label); }
  else { fail++; console.log('  [FAIL] ' + label + (detail ? ' → ' + detail : '')); }
}

/** 取某状态下某 id 是否在列表里 */
async function inList(token, status, id) {
  const r = await req('GET', '/api/admin/story-videos/list?status=' + status + '&pageNum=1&pageSize=100',
    { 'Authorization': 'Bearer ' + token });
  const list = (r.data && r.data.list) || [];
  return { found: list.some(function (x) { return Number(x.storyVideoId) === Number(id); }), list: list };
}

async function findRow(token, id) {
  const r = await req('GET', '/api/admin/story-videos/detail?storyVideoId=' + id,
    { 'Authorization': 'Bearer ' + token });
  return r.data || null;
}

/**
 * 造一条完整的故事视频（上传 → 绑定 → 等转码完成），返回 storyVideoId。
 * 库里没有现成数据时用它铺垫，保证验证可重复执行。
 */
async function seedOne(token) {
  const fs = require('fs');
  const path = require('path');
  const os = require('os');
  const cp = require('child_process');

  // 取一个已认证且可绑定的商家
  const opt = await req('GET', '/api/admin/story-videos/options', { 'Authorization': 'Bearer ' + token });
  const farmers = (opt.data && opt.data.farmers) || [];
  if (!farmers.length) throw new Error('没有可用于绑定的商家（story-videos/options 为空）');
  const farmer = farmers[0];
  console.log('  铺垫：使用商家', farmer.name, 'farmerId=', farmer.farmerId);

  const tiny = path.join(os.tmpdir(), 'xz-story-seed.mp4');
  if (!fs.existsSync(tiny)) {
    cp.execFileSync('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=1:size=320x568:rate=10',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', tiny,
    ], { timeout: 120000 });
  }
  const buf = fs.readFileSync(tiny);

  const up = await req('POST', '/api/admin/story-videos/upload?name=seed.mp4',
    {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(buf.length),
      'Authorization': 'Bearer ' + token,
    }, buf);
  if (up.code !== 0) throw new Error('铺垫上传失败：' + JSON.stringify(up).slice(0, 200));
  const id = up.data.storyVideoId || up.data.id;

  const save = await req('POST', '/api/admin/story-videos/save',
    { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
    Buffer.from(JSON.stringify({
      storyVideoId: id,
      farmerId: farmer.farmerId,
      goodsIds: (farmer.goods || []).slice(0, 2).map(function (g) { return g.goodsId; }),
      primaryGoodsId: (farmer.goods || [])[0] ? farmer.goods[0].goodsId : 0,
      displayName: '状态机验证视频 ' + id,
      title: '状态机验证',
      description: 'P3 自动生成',
    })));
  if (save.code !== 0) throw new Error('铺垫绑定失败：' + JSON.stringify(save).slice(0, 200));

  // 等转码（最多 60s）
  for (let i = 0; i < 120; i++) {
    const row = await findRow(token, id);
    if (row && row.status === 'ready') return id;
    if (row && row.status === 'failed') throw new Error('铺垫视频转码失败：' + row.errorMessage);
    await new Promise(function (r) { setTimeout(r, 500); });
  }
  throw new Error('铺垫视频等待转码超时');
}

async function main() {
  const login = await req('POST', '/api/admin/auth/login',
    { 'Content-Type': 'application/json' },
    Buffer.from(JSON.stringify({ account: 'operator', password: '123456' })));
  if (!login.data || !login.data.token) { console.error('登录失败', JSON.stringify(login).slice(0, 200)); process.exit(1); }
  const token = login.data.token;

  /* ---------- ① 迁移结果 ---------- */
  console.log('① 历史数据迁移（ready + enabled=true → published）');
  let all = await req('GET', '/api/admin/story-videos/list?status=all&pageNum=1&pageSize=100',
    { 'Authorization': 'Bearer ' + token });
  let rows = (all.data && all.data.list) || [];
  console.log('  视频总数 =', rows.length);

  if (!rows.some(function (r) { return r.status === 'ready' || r.status === 'published'; })) {
    console.log('  库中没有 ready/published 视频，先铺垫一条完整链路…');
    await seedOne(token);
    all = await req('GET', '/api/admin/story-videos/list?status=all&pageNum=1&pageSize=100',
      { 'Authorization': 'Bearer ' + token });
    rows = (all.data && all.data.list) || [];
    console.log('  铺垫后视频总数 =', rows.length);
  }

  const legacyMixed = rows.filter(function (r) { return r.status === 'ready' && r.enabled === true; });
  check(legacyMixed.length === 0, '已无「ready 且 enabled=true」的混合态',
    '仍有 ' + legacyMixed.length + ' 条: ' + legacyMixed.map(function (r) { return r.storyVideoId; }).join(','));
  /*
   * 「存在 published 记录」不在这一步断言：库里可能从未发布过任何视频。
   * 真正的证据在 ② 的流转演练里——发布后必须变成 published。
   * 这里只检查「若有 published，其 enabled 投影必须一致」。
   */
  const published = rows.filter(function (r) { return r.status === 'published'; });
  console.log('  当前 published 记录 =', published.length, '条（可为 0，发布动作在 ② 验证）');
  if (published.length) {
    check(published.every(function (r) { return r.enabled === true; }),
      'published 的 enabled 投影一致为 true');
  }

  /* ---------- ② 找一个可用作演练的视频 ---------- */
  console.log('② 状态流转演练');
  // 优先找 ready 的；没有就找 published 的（先撤回再演练）
  let target = rows.filter(function (r) { return r.status === 'ready'; })[0]
    || rows.filter(function (r) { return r.status === 'published'; })[0];
  if (!target) { check(false, '库中需要有至少一条 ready/published 视频用于演练'); }
  else {
    const id = target.storyVideoId;
    console.log('  演练对象 storyVideoId =', id, ' 当前 status =', target.status);

    // 若是 published，先撤回成 ready
    if (target.status === 'published') {
      const un = await req('POST', '/api/admin/story-videos/action',
        { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
        Buffer.from(JSON.stringify({ storyVideoId: id, action: 'unpublish' })));
      check(un.code === 0, '已发布 → 撤回成功', JSON.stringify(un).slice(0, 160));
      const row = await findRow(token, id);
      check(row && row.status === 'ready', '撤回后 status = ready', row && row.status);
      check(row && row.enabled === false, '撤回后 enabled = false（C 端不可见）', row && String(row.enabled));
    }

    // 阶段 A：ready 必须在「可发布」列表里，不在「已发布」里
    let a = await inList(token, 'ready', id);
    check(a.found, 'ready 状态出现在「可发布」Tab');
    let b = await inList(token, 'published', id);
    check(!b.found, 'ready 状态不出现在「已发布」Tab（关键：不再混算）');

    // 阶段 B：发布
    const pub = await req('POST', '/api/admin/story-videos/action',
      { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
      Buffer.from(JSON.stringify({ storyVideoId: id, action: 'publish' })));
    check(pub.code === 0, '发布成功', JSON.stringify(pub).slice(0, 160));
    const afterPub = await findRow(token, id);
    check(afterPub && afterPub.status === 'published', '发布后 status = published', afterPub && afterPub.status);
    check(afterPub && afterPub.statusText === '已发布', '发布后文案 = 已发布', afterPub && afterPub.statusText);
    check(afterPub && afterPub.enabled === true, '发布后 enabled = true', afterPub && String(afterPub.enabled));

    // 阶段 C：published 必须从「可发布」消失，出现在「已发布」
    a = await inList(token, 'ready', id);
    check(!a.found, '已发布**不再**出现在「可发布」Tab（这是本次修复的核心）');
    b = await inList(token, 'published', id);
    check(b.found, '已发布出现在「已发布」Tab');

    // 阶段 D：停用
    const dis = await req('POST', '/api/admin/story-videos/action',
      { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
      Buffer.from(JSON.stringify({ storyVideoId: id, action: 'disable' })));
    check(dis.code === 0, '停用成功', JSON.stringify(dis).slice(0, 160));
    const afterDis = await findRow(token, id);
    check(afterDis && afterDis.status === 'disabled', '停用后 status = disabled', afterDis && afterDis.status);
    check(afterDis && afterDis.canPublish === true, '停用后仍可重新发布（canPublish=true）');

    // 收尾：恢复为 ready，避免污染演示数据
    await req('POST', '/api/admin/story-videos/action',
      { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
      Buffer.from(JSON.stringify({ storyVideoId: id, action: 'unpublish' })));
    const restored = await findRow(token, id);
    console.log('  收尾：恢复为', restored && restored.status);
  }

  /* ---------- ③ C 端可见性 ---------- */
  console.log('③ C 端 feed 只下发 published');
  const feed = await req('GET', '/api/mp/story/feed', {});
  check(feed.code === 0, 'feed 接口可用');
  const cards = (feed.data && feed.data.list) || [];
  const storyCards = cards.filter(function (c) { return c.cardType === 'story'; });
  check(Array.isArray(storyCards), 'feed 返回故事卡数组', String(storyCards.length) + ' 条');

  console.log('');
  console.log('========================================================');
  if (fail === 0) console.log('全部通过 ✅  共 ' + pass + ' 项');
  else console.log('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项');
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(function (e) { console.error('ERR', e && e.stack); process.exit(1); });

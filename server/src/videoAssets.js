/**
 * 短视频资产与状态机（问题10、11）
 *
 * 需求11：视频上传/转码失败后，列表里依然显示「待绑定」，用户误解。
 * 这里把状态机做实：
 *   uploaded   待绑定    —— 已上传，还没绑到商品/农户
 *   queued     等待处理  —— 已进转码队列
 *   processing 转码中
 *   ready      可发布
 *   published  已发布
 *   failed     上传失败 / 转码失败（带 failKind + failReason，**持久记录**）
 *   disabled   已停用
 *
 * 不变式（在服务端强制，前端禁用按钮只是体验层）：
 *   ① 只有 uploaded / ready 能「绑定」；failed 一律拒绝 —— 不让脏数据进库；
 *   ② 只有 ready 能「发布」；
 *   ③ 只有 failed 能「重新转码」；
 *   ④ FAILED 必须带 failKind（upload / transcode）与 failReason，不能回落成「待绑定」。
 *
 * 数据来源：`d.videoAssets` 是显式资产表（上传/转码生命周期在这里记）；
 * 另外从 `d.farmers` 的 story video 三列（videoUrl/videoPoster/videoDurationSec）**投影**出
 * 已发布的故事视频，让运营端一进来就有真实数据可看，而不是空列表。
 */

const util = require('./util');

/** 状态机：合法迁移表。key 是当前态，value 是允许迁移到的态 */
const TRANSITIONS = {
  uploaded: ['uploaded', 'queued', 'ready', 'failed', 'disabled'],
  queued: ['queued', 'processing', 'failed', 'disabled'],
  processing: ['processing', 'ready', 'failed', 'disabled'],
  ready: ['ready', 'published', 'failed', 'disabled'],
  published: ['published', 'disabled'],
  failed: ['failed', 'queued', 'disabled'], // failed → queued = 重新转码
  disabled: ['disabled', 'ready'],
};

const STATUS_TEXT = {
  uploaded: '待绑定',
  queued: '等待处理',
  processing: '转码中',
  ready: '可发布',
  published: '已发布',
  failed: '上传失败',
  disabled: '已停用',
};

/** 失败细分：上传失败 / 转码失败（问题11 点名要求区分） */
const FAIL_KIND_TEXT = { upload: '上传失败', transcode: '转码失败' };

function assetsOf(d) {
  if (!d.videoAssets) d.videoAssets = [];
  return d.videoAssets;
}

function nowText(ts) {
  return util.formatTime(ts, 'YYYY-MM-DD HH:mm:ss');
}

/** 状态展示文案：failed 必须按 failKind 区分「上传失败 / 转码失败」 */
function statusTextOf(rec) {
  if (rec.status === 'failed') {
    return FAIL_KIND_TEXT[rec.failKind] || STATUS_TEXT.failed;
  }
  return STATUS_TEXT[rec.status] || rec.status || '';
}

/**
 * 状态迁移校验。
 * 非法迁移直接 400 —— 服务端是最后一道防线，前端禁用按钮挡不住绕过 UI 的调用。
 */
function assertTransition(from, to, action) {
  const allowed = TRANSITIONS[from] || [];
  if (allowed.indexOf(to) === -1) {
    const e = new Error('当前状态「' + (STATUS_TEXT[from] || from) + '」不能' + action +
      '（可选动作仅限：' + allowed.map(function (s) { return STATUS_TEXT[s] || s; }).join(' / ') + '）');
    e.code = 40002;
    throw e;
  }
}

/** 把一行资产转成对外视图 */
function viewOf(rec) {
  return {
    videoId: rec.videoId,
    bizType: rec.bizType,
    bizId: rec.bizId,
    bizName: rec.bizName || '',
    title: rec.title || '',
    videoUrl: rec.videoUrl || '',
    coverUrl: rec.coverUrl || '',
    durationSec: Number(rec.durationSec || 0),
    status: rec.status,
    statusText: statusTextOf(rec),
    failKind: rec.failKind || '',
    failReason: rec.failReason || '',
    progress: Number(rec.progress || 0),
    dataVersion: Number(rec.dataVersion === undefined ? 1 : rec.dataVersion),
    legacy: Number(rec.dataVersion === undefined ? 1 : rec.dataVersion) !== 1,
    createTime: rec.createTime || '',
    updateTime: rec.updateTime || '',
  };
}

/**
 * 从 `d.farmers` 的故事视频三列投影出「已发布」资产。
 *
 * 这些是老数据（运营端「故事视频」弹窗直写 farmers.video_*），
 * 没有独立的资产行 —— 投影成 published 表示「已经在 C 端可见」，
 * 这样运营端一进短视频页就能看到真实内容，而不是空列表。
 */
function projectFarmerStoryVideos(d) {
  return (d.farmers || [])
    .filter(function (f) { return f.videoUrl; })
    .map(function (f) {
      return {
        videoId: 100000 + Number(f.farmerId || 0),
        bizType: 'farmer',
        bizId: Number(f.farmerId || 0),
        bizName: f.name || '',
        title: (f.name || '农户') + ' 的故事视频',
        videoUrl: f.videoUrl || '',
        coverUrl: f.videoPoster || '',
        durationSec: Number(f.videoDurationSec || 0),
        status: 'published',
        failKind: '',
        failReason: '',
        progress: 100,
        dataVersion: 1,
        createTime: '',
        updateTime: '',
      };
    });
}

/** 全量列表：显式资产行 + 故事视频投影（显式行优先，投影行不与显式行撞 videoId） */
function allRows(d) {
  const explicit = assetsOf(d).slice();
  const seen = {};
  explicit.forEach(function (r) { seen[r.videoId] = 1; });
  const projected = projectFarmerStoryVideos(d).filter(function (r) { return !seen[r.videoId]; });
  return explicit.concat(projected);
}

function findRow(d, videoId) {
  const id = Number(videoId || 0);
  return allRows(d).filter(function (r) { return Number(r.videoId) === id; })[0] || null;
}

/** 显式资产行（投影行只读，不参与写操作） */
function findWritable(d, videoId) {
  const id = Number(videoId || 0);
  return assetsOf(d).filter(function (r) { return Number(r.videoId) === id; })[0] || null;
}

function nextId(d) {
  /*
   * 必须把**投影行**的 id 一起算进来：
   * 投影行用 100000 + farmerId，如果只在显式行里取 max，第一条显式资产会拿到 100001
   * 与农户 1 的投影行撞号 —— 投影行被遮蔽，列表里那条故事视频就凭空消失了。
   */
  let max = 0;
  allRows(d).forEach(function (r) { max = Math.max(max, Number(r.videoId) || 0); });
  if (!d.seq) d.seq = {};
  d.seq.videoAsset = Math.max(Number(d.seq.videoAsset || 0), max, 100000) + 1;
  return d.seq.videoAsset;
}

/**
 * 列表查询（问题10：状态筛选栏要能按状态过滤 + 显示各状态计数）。
 */
function list(d, q) {
  let rows = allRows(d);
  const status = q && q.status ? String(q.status) : 'all';
  const bizType = q && q.bizType ? String(q.bizType) : 'all';
  const kw = q && q.keyword ? String(q.keyword).trim() : '';

  if (status !== 'all' && status) {
    rows = rows.filter(function (r) { return String(r.status) === status; });
  }
  if (bizType !== 'all' && bizType) {
    rows = rows.filter(function (r) { return String(r.bizType) === bizType; });
  }
  if (kw) {
    rows = rows.filter(function (r) {
      return String(r.title).indexOf(kw) > -1 ||
        String(r.bizName).indexOf(kw) > -1 ||
        String(r.videoUrl).indexOf(kw) > -1;
    });
  }

  // 失败的排最前面：运营打开页面第一件事是处理失败积压
  rows.sort(function (a, b) {
    const sa = a.status === 'failed' ? 0 : 1;
    const sb = b.status === 'failed' ? 0 : 1;
    if (sa !== sb) return sa - sb;
    return String(b.updateTime || b.createTime).localeCompare(String(a.updateTime || a.createTime));
  });

  const counts = { all: 0, uploaded: 0, queued: 0, processing: 0, ready: 0, published: 0, failed: 0, disabled: 0 };
  allRows(d).forEach(function (r) {
    counts.all += 1;
    if (counts[r.status] !== undefined) counts[r.status] += 1;
  });

  const rules = require('./rules');
  const page = rules.paginate(rows.map(viewOf), q && q.pageNum, q && q.pageSize);
  page.counts = counts;
  return page;
}

/** 绑定商品/农户：只有 uploaded / ready 能绑（问题11：失败态阻断） */
function bind(d, input) {
  const rec = findWritable(d, input.videoId);
  if (!rec) {
    const e = new Error('视频不存在，或属于只读投影数据，不能绑定');
    e.code = 40401;
    throw e;
  }
  if (rec.status === 'failed') {
    const e = new Error((FAIL_KIND_TEXT[rec.failKind] || '视频处理失败') +
      '，请先「重新转码」再绑定，避免产生脏数据');
    e.code = 40002;
    throw e;
  }
  /*
   * 显式要求 uploaded / ready，不能只靠 TRANSITIONS：
   * 需求11 明确「失败态阻断绑定」，而 disabled / published 也不该被重新绑定。
   */
  if (rec.status !== 'uploaded' && rec.status !== 'ready') {
    const e = new Error('当前状态「' + (STATUS_TEXT[rec.status] || rec.status) + '」不支持绑定商品');
    e.code = 40002;
    throw e;
  }
  assertTransition(rec.status, 'ready', '绑定商品');
  const ts = nowText(Date.now());
  rec.bizType = String(input.bizType || rec.bizType);
  rec.bizId = Number(input.bizId || rec.bizId);
  rec.bizName = String(input.bizName || rec.bizName || '');
  rec.status = 'ready';
  rec.failKind = '';
  rec.failReason = '';
  rec.progress = 100;
  rec.updateTime = ts;
  return viewOf(rec);
}

/** 发布：只有 ready 能发布 */
function publish(d, videoId) {
  const rec = findWritable(d, videoId);
  if (!rec) {
    const e = new Error('视频不存在，或属于只读投影数据，不能发布');
    e.code = 40401;
    throw e;
  }
  // 显式要求 ready（同 bind：不只靠迁移表，需求11 的口径要写死在代码里）
  if (rec.status !== 'ready') {
    const e = new Error('只有「可发布」状态才能发布（当前：' + (STATUS_TEXT[rec.status] || rec.status) + '）');
    e.code = 40002;
    throw e;
  }
  assertTransition(rec.status, 'published', '发布');
  rec.status = 'published';
  rec.progress = 100;
  rec.updateTime = nowText(Date.now());
  return viewOf(rec);
}

/** 重新转码：只对 failed 有意义（failed → queued） */
function retry(d, videoId) {
  const rec = findWritable(d, videoId);
  if (!rec) {
    const e = new Error('视频不存在，或属于只读投影数据，不能重新转码');
    e.code = 40401;
    throw e;
  }
  /*
   * 显式要求 status === 'failed'，不能只靠 TRANSITIONS：
   * uploaded 的合法迁移里也含 queued（上传完自动进队列），
   * 只看迁移表会让「未失败的视频」也点得动重新转码。
   */
  if (rec.status !== 'failed') {
    const e = new Error('只有处理失败的视频才需要重新转码（当前：' + (STATUS_TEXT[rec.status] || rec.status) + '）');
    e.code = 40002;
    throw e;
  }
  assertTransition(rec.status, 'queued', '重新转码');
  rec.status = 'queued';
  // 失败原因留档不清空：运营要知道上一次为什么失败
  rec.progress = 0;
  rec.updateTime = nowText(Date.now());
  return viewOf(rec);
}

/** 转码流水线推进：queued → processing → ready / failed（供转码 worker 调用） */
function advance(d, videoId, to, failInfo) {
  const rec = findWritable(d, videoId);
  if (!rec) {
    const e = new Error('视频不存在，或属于只读投影数据，不能推进转码');
    e.code = 40401;
    throw e;
  }
  assertTransition(rec.status, to, '推进转码');
  rec.status = to;
  const ts = nowText(Date.now());
  if (to === 'ready') {
    rec.progress = 100;
    rec.failKind = '';
    rec.failReason = '';
  } else if (to === 'failed') {
    rec.failKind = failInfo && failInfo.failKind === 'upload' ? 'upload' : 'transcode';
    rec.failReason = String((failInfo && failInfo.failReason) || '处理失败');
    rec.progress = 0;
  }
  rec.updateTime = ts;
  return viewOf(rec);
}

/** 停用 / 恢复 */
function setStatus(d, videoId, to) {
  const rec = findWritable(d, videoId);
  if (!rec) {
    const e = new Error('视频不存在，或属于只读投影数据，不能修改状态');
    e.code = 40401;
    throw e;
  }
  const target = to === 'disabled' ? 'disabled' : 'ready';
  assertTransition(rec.status, target, target === 'disabled' ? '停用' : '恢复');
  rec.status = target;
  rec.updateTime = nowText(Date.now());
  return viewOf(rec);
}

/**
 * 登记一次上传结果（供 `POST /api/admin/upload/video` 与故事视频保存链路调用）。
 * 上传失败必须落一条 failed 记录 —— 这正是需求11 要的「失败态持久化」，
 * 否则列表里那条会永远停在「待绑定」。
 */
function registerUpload(d, input) {
  const ts = nowText(Date.now());
  const rec = {
    videoId: nextId(d),
    bizType: input.bizType === 'goods' ? 'goods' : 'farmer',
    bizId: Number(input.bizId || 0),
    bizName: String(input.bizName || ''),
    title: String(input.title || ''),
    videoUrl: String(input.videoUrl || ''),
    coverUrl: String(input.coverUrl || ''),
    durationSec: Number(input.durationSec || 0),
    status: input.ok ? 'uploaded' : 'failed',
    failKind: input.ok ? '' : (input.failKind === 'transcode' ? 'transcode' : 'upload'),
    failReason: input.ok ? '' : String(input.failReason || '上传失败'),
    progress: input.ok ? 0 : 0,
    dataVersion: 1,
    createTime: ts,
    updateTime: ts,
  };
  assetsOf(d).unshift(rec);
  return viewOf(rec);
}

module.exports = {
  TRANSITIONS: TRANSITIONS,
  STATUS_TEXT: STATUS_TEXT,
  FAIL_KIND_TEXT: FAIL_KIND_TEXT,
  statusTextOf: statusTextOf,
  viewOf: viewOf,
  list: list,
  bind: bind,
  publish: publish,
  retry: retry,
  advance: advance,
  setStatus: setStatus,
  registerUpload: registerUpload,
  findRow: findRow,
  allRows: allRows,
};

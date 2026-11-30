/**
 * 视频分片上传（断点续传）
 *
 * 为什么要有它：`upload.js` 的 `saveVideo` 是「整个文件一次 POST」，
 * 120MB 的故事视频走单请求有三个硬伤 ——
 *   ① 内存：`app.js` 的 readRawBody 会把 128MB **整块读进内存**；
 *   ② 超时：网关/代理的 60s/120s 超时会在中途掐断，前端只能从 0 重传；
 *   ③ 无续传：失败一次就全废，运营要重选 120MB 文件重来。
 *
 * 改成「会话 + 分片 + 按偏移写入」后：
 *   - 每片只有 CHUNK_SIZE（默认 4MB），内存恒定；
 *   - 某片失败只需重传那片，`init` 返回已收到的分片下标做断点续传；
 *   - 直接按 `index * chunkSize` 偏移写进同一个 .tmp 文件，
 *     完成时 rename 成品，**没有拼接步骤**，也没有半成品被读到的风险。
 *
 * 三条不变式：
 *   ① 只有全部分片到齐才 rename 成品，半成品一律留在 .chunks/.tmp 里；
 *   ② uploadId 必须是路径安全的短 token，杜绝 `../` 穿越；
 *   ③ 会话可过期清理，.chunks 不会无限膨胀。
 */

const fs = require('fs');
const path = require('path');

const { bizError } = require('./http');

const ROOT = process.env.XZ_UPLOAD_DIR || path.join(__dirname, '..', 'data', 'uploads');
const CHUNK_ROOT = path.join(ROOT, '.chunks');

/** 单片上限：调用方会按这个值切片；太大失去续传意义，太小请求数爆炸 */
const CHUNK_SIZE = 4 * 1024 * 1024;
/** 单次上传总量上限，与 upload.js 的 MAX_VIDEO_BYTES 保持一致（120MB 素材留到 128MB） */
const MAX_VIDEO_BYTES = 128 * 1024 * 1024;
/**
 * 会话过期时间：24 小时。
 *
 * 与前端 `admin/src/utils/uploadSession.ts` 的指纹保留时长**对齐** ——
 * 续传窗口由两边「短的那个」决定，服务端 2h、前端 24h 的话，
 * 表面上能续传，其实服务端早把 .tmp 删了，`init` 只能新建会话从 0 开始。
 * 既然要做「跨刷新续传」，窗口就统一成 24h。
 */
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
/**
 * .chunks 目录容量上限（默认 2GB，可用 XZ_CHUNKS_MAX_BYTES 覆盖）。
 *
 * 窗口拉到 24h 之后，中途弃单的 .tmp 会留下来占磁盘：
 * 一个 120MB 的半截文件 × 若干会话就能吃掉几个 GB。
 * 超限时按 mtime **最旧优先**淘汰；正在传的会话每收一片都会刷 mtime，
 * 所以自然不会被误删。
 *
 * 走环境变量是为了让运维能按磁盘容量调，不用改代码重发。
 */
const MAX_CHUNKS_BYTES = (function () {
  const v = Number(process.env.XZ_CHUNKS_MAX_BYTES);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 2 * 1024 * 1024 * 1024;
})();
/**
 * 活跃保护窗：mtime 在 10 分钟内的会话视为「正在传」，
 * 容量淘汰时**尽量**跳过它们（除非整目录只有这些，那只能按最旧删）。
 */
const ACTIVE_GUARD_MS = 10 * 60 * 1000;

const VIDEO_EXT_WHITELIST = { mp4: 'mp4' };

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

/** 生成路径安全的短 token（不引第三方库） */
function newToken() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/** uploadId 必须过这一关：只允许 [a-z0-9]，杜绝 ../ 穿越 */
function assertSafeToken(id) {
  const s = String(id || '');
  if (!/^[a-z0-9]{6,40}$/.test(s)) throw bizError(40002, '上传会话标识非法');
  return s;
}

function sessionDir(uploadId) {
  return path.join(CHUNK_ROOT, assertSafeToken(uploadId));
}

function metaPath(uploadId) {
  return path.join(sessionDir(uploadId), 'meta.json');
}

function tmpPath(uploadId) {
  return path.join(sessionDir(uploadId), 'data.tmp');
}

function readMeta(uploadId) {
  try {
    return JSON.parse(fs.readFileSync(metaPath(uploadId), 'utf8'));
  } catch (e) {
    return null;
  }
}

/**
 * meta.json **原子写**（tmp + rename）。
 * 直接 writeFileSync 在崩溃时会留下半截 JSON，下次读到就抛语法错、会话凭空丢失。
 */
function writeMeta(uploadId, meta) {
  ensureDir(sessionDir(uploadId));
  const final = metaPath(uploadId);
  const tmp = final + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(meta));
  fs.renameSync(tmp, final);
}

/**
 * 分片标记文件名：`p<index>.ok`
 *
 * 为什么不用 meta.json 里的 `received` map：那要「读 meta → 改 → 写回」，
 * 跨进程/重试并发时会**丢更新**（审计实测 5 轮并发丢 1 轮：数据已落盘但
 * received 少记一片，complete() 误报缺片）。
 * 改成每片一个标记文件后，「已收到哪些片」由 readdir 派生，
 * 创建标记文件本身就是原子的，**没有任何读-改-写**。
 */
function partMarkName(index) {
  return 'p' + index + '.ok';
}

/** 从标记文件派生已收到的分片下标（升序） */
function receivedList(uploadId) {
  let entries = [];
  try {
    entries = fs.readdirSync(sessionDir(uploadId));
  } catch (e) {
    return [];
  }
  return entries
    .map(function (n) {
      const m = /^p(\d+)\.ok$/.exec(n);
      return m ? Number(m[1]) : -1;
    })
    .filter(function (n) { return n >= 0; })
    .sort(function (a, b) { return a - b; });
}

/**
 * 开启（或恢复）一次分片上传会话。
 *
 * @param {object} input { name, totalBytes, uploadId? }
 *   - 不带 uploadId：新开会话
 *   - 带 uploadId 且会话仍在：**恢复**，返回已收到的分片下标，前端跳过这些片
 * @returns {{uploadId:string, chunkSize:number, chunkCount:number, received:number[], resumed:boolean}}
 */
function init(input) {
  const name = String((input && input.name) || '');
  const totalBytes = Math.floor(Number((input && input.totalBytes) || 0));
  const ext = VIDEO_EXT_WHITELIST[name.toLowerCase().split('.').pop().replace(/^\./, '')];
  if (!ext) throw bizError(40008, '不支持的视频格式（仅支持 mp4）');
  if (!(totalBytes > 0)) throw bizError(40008, '缺少视频体积');
  if (totalBytes > MAX_VIDEO_BYTES) throw bizError(40008, '视频不能超过 120MB');

  const chunkCount = Math.ceil(totalBytes / CHUNK_SIZE);
  if (chunkCount > 4096) throw bizError(40008, '视频过大，分片数超限');

  // 恢复：同名同体积的未完成会话继续用，跳过已传分片
  const wantResume = input && input.uploadId ? String(input.uploadId) : '';
  if (wantResume) {
    const id = assertSafeToken(wantResume);
    const old = readMeta(id);
    if (old && old.totalBytes === totalBytes && old.name === name && !old.completedAt) {
      return {
        uploadId: id,
        chunkSize: CHUNK_SIZE,
        chunkCount: old.chunkCount,
        received: receivedList(id),
        resumed: true,
      };
    }
  }

  const uploadId = newToken();
  // meta 只存**不可变**的会话配置；「已收到哪些片」由 p<index>.ok 标记文件派生，
  // 这样 putPart 全程没有读-改-写，跨进程并发不会丢更新。
  const meta = {
    uploadId: uploadId,
    name: name,
    base: String(name).replace(/\.[^.]*$/, '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'video',
    totalBytes: totalBytes,
    chunkSize: CHUNK_SIZE,
    chunkCount: chunkCount,
    createdAt: Date.now(),
    completedAt: 0,
  };
  writeMeta(uploadId, meta);
  // 预开 .tmp 并截断到目标长度：偏移写入不会越界，也避免边写边扩
  ensureDir(sessionDir(uploadId));
  const fd = fs.openSync(tmpPath(uploadId), 'w');
  try {
    fs.ftruncateSync(fd, totalBytes);
  } finally {
    fs.closeSync(fd);
  }
  return { uploadId: uploadId, chunkSize: CHUNK_SIZE, chunkCount: chunkCount, received: [], resumed: false };
}

/**
 * 收一片。同一片重复收是幂等的（前端重试/断点续传都会重发）。
 *
 * @param {object} input { uploadId, index }
 * @param {Buffer} buf 分片内容
 * @returns {{received:number[], done:boolean}}
 */
function putPart(input, buf) {
  const uploadId = assertSafeToken(input && input.uploadId);
  const meta = readMeta(uploadId);
  if (!meta) throw bizError(40404, '上传会话不存在或已过期，请重新开始上传');
  if (meta.completedAt) throw bizError(40008, '该上传已完成，无法再写入分片');

  const index = Math.floor(Number(input && input.index));
  if (!Number.isInteger(index) || index < 0 || index >= meta.chunkCount) {
    throw bizError(40008, '分片序号非法');
  }
  if (!Buffer.isBuffer(buf) || !buf.length) throw bizError(40008, '缺少分片内容');

  // 最后一片允许短于 chunkSize，其余片必须精确等于 chunkSize（否则偏移会错位）
  const expected = index === meta.chunkCount - 1
    ? meta.totalBytes - index * meta.chunkSize
    : meta.chunkSize;
  if (buf.length !== expected) {
    throw bizError(40008, '分片长度不符（第 ' + (index + 1) + ' 片应为 ' + expected + ' 字节，实际 ' + buf.length + '）');
  }

  // 按偏移写入同一个 .tmp：没有拼接步骤，重复写同一片也安全
  let fd;
  try {
    fd = fs.openSync(tmpPath(uploadId), 'r+');
    try {
      fs.writeSync(fd, buf, 0, buf.length, index * meta.chunkSize);
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    // .tmp 被外部删掉（磁盘清理/人工误删）时不要抛原始 ENOENT → HTTP 500
    if (e && e.code === 'ENOENT') {
      throw bizError(40404, '上传会话的临时文件已丢失，请重新开始上传');
    }
    throw e;
  }

  /*
   * 标记文件 `p<index>.ok`：创建即原子，重复收同一片也只是重复建同一个空文件。
   * **不在 meta.json 里记 received** —— 那是读-改-写，并发会丢更新（审计实测复现）。
   */
  try {
    fs.closeSync(fs.openSync(path.join(sessionDir(uploadId), partMarkName(index)), 'w'));
  } catch (e) {
    if (e && e.code === 'ENOENT') {
      throw bizError(40404, '上传会话不存在或已过期，请重新开始上传');
    }
    throw e;
  }

  const received = receivedList(uploadId);
  return { received: received, done: received.length === meta.chunkCount };
}

/**
 * 全部到齐后合并成成品。
 * 校验「收到的片数 == 声明的片数」才 rename —— 半成品永远不会出现在 /uploads 下。
 */
function complete(input) {
  const uploadId = assertSafeToken(input && input.uploadId);
  const meta = readMeta(uploadId);
  if (!meta) throw bizError(40404, '上传会话不存在或已过期，请重新开始上传');
  const received = receivedList(uploadId);
  if (received.length !== meta.chunkCount) {
    const got = {};
    received.forEach(function (i) { got[i] = 1; });
    const missing = [];
    for (let i = 0; i < meta.chunkCount; i++) {
      if (!got[i]) missing.push(i + 1);
    }
    throw bizError(40008, '还有 ' + missing.length + ' 片没传完（缺第 ' +
      missing.slice(0, 10).join('、') + (missing.length > 10 ? ' …' : '') + ' 片），请续传后再完成');
  }

  const file = meta.base + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + '.mp4';
  ensureDir(ROOT);
  // rename 是同卷原子操作：要么整份出现，要么不出现
  fs.renameSync(tmpPath(uploadId), path.join(ROOT, file));
  meta.completedAt = Date.now();
  writeMeta(uploadId, meta);
  // 成品已落位，清掉会话目录（含 meta.json 与各 p<index>.ok 标记）
  try {
    fs.rmSync(sessionDir(uploadId), { recursive: true, force: true });
  } catch (e) {}
  return { url: '/uploads/' + file, bytes: meta.totalBytes };
}

/** 主动作废会话（前端「取消上传」时调用，别让 .chunks 留垃圾） */
function abort(input) {
  const uploadId = assertSafeToken(input && input.uploadId);
  try {
    fs.rmSync(sessionDir(uploadId), { recursive: true, force: true });
  } catch (e) {}
  return { ok: true };
}

/**
 * 只读盘点 .chunks（不删任何东西）。
 *
 * 与 sweep() 分开是刻意的：`/usage` 是可观测性接口，**绝不能有副作用** ——
 * 运维每看一眼就把会话清了，等于把正在传的文件删掉。
 */
function measure(now) {
  const t = now || Date.now();
  /*
   * 必须带上 maxBytes / sessionTtlMs：ops_monitor 的容量告警靠
   * `totalBytes / maxBytes` 算水位，缺 maxBytes 会让 `maxBytes > 0` 恒假，
   * 80%/95% 告警变成永不触发的死代码（审计实测发现）。
   */
  const stat = {
    sessions: 0,
    totalBytes: 0,
    expiredSessions: 0,
    activeSessions: 0,
    maxBytes: MAX_CHUNKS_BYTES,
    sessionTtlMs: SESSION_TTL_MS,
  };
  let entries = [];
  try {
    entries = fs.readdirSync(CHUNK_ROOT);
  } catch (e) {
    return stat;
  }
  entries.forEach(function (name) {
    const dir = path.join(CHUNK_ROOT, name);
    try {
      const st = fs.statSync(dir);
      if (!st.isDirectory()) return;
      let bytes = 0;
      try {
        bytes = fs.statSync(path.join(dir, 'data.tmp')).size;
      } catch (e) {}
      stat.sessions += 1;
      stat.totalBytes += bytes;
      if (t - st.mtimeMs > SESSION_TTL_MS) stat.expiredSessions += 1;
      else if (t - st.mtimeMs < ACTIVE_GUARD_MS) stat.activeSessions += 1;
    } catch (e) {}
  });
  return stat;
}

/**
 * 清理 `.chunks`：先按 TTL 扫过期会话，再按容量上限淘汰最旧的。
 *
 * 两条规则：
 *   ① TTL：mtime 超过 SESSION_TTL_MS 的直接删（用户早就不在传了）；
 *   ② 容量：总占用超过 MAX_CHUNKS_BYTES 时按 mtime 最旧优先删；
 *      mtime 在 ACTIVE_GUARD_MS 内的视为「正在传」优先保留 ——
 *      活跃会话每收一片都会刷 mtime，正常情况轮不到它们。
 *
 * @returns {{removedByTtl:number, removedByCap:number, bytesFreed:number, totalBytes:number, sessions:number}}
 */
function sweep(now) {
  const t = now || Date.now();
  const stat = { removedByTtl: 0, removedByCap: 0, bytesFreed: 0, totalBytes: 0, sessions: 0 };

  let entries = [];
  try {
    entries = fs.readdirSync(CHUNK_ROOT);
  } catch (e) {
    return stat;
  }

  /** @type {{name:string, dir:string, mtime:number, bytes:number}[]} */
  const rows = [];
  entries.forEach(function (name) {
    const dir = path.join(CHUNK_ROOT, name);
    try {
      const st = fs.statSync(dir);
      if (!st.isDirectory()) return;
      // 会话体积 = .tmp（预分配到目标长度）+ meta.json
      let bytes = 0;
      try {
        bytes = fs.statSync(path.join(dir, 'data.tmp')).size;
      } catch (e) {}
      rows.push({ name: name, dir: dir, mtime: st.mtimeMs, bytes: bytes });
    } catch (e) {}
  });

  // ① TTL：过期的无条件删
  const alive = [];
  rows.forEach(function (r) {
    if (t - r.mtime > SESSION_TTL_MS) {
      try {
        fs.rmSync(r.dir, { recursive: true, force: true });
      } catch (e) {}
      stat.removedByTtl += 1;
      stat.bytesFreed += r.bytes;
    } else {
      alive.push(r);
    }
  });

  // ② 容量：总占用超限时最旧优先删
  let total = alive.reduce(function (s, r) { return s + r.bytes; }, 0);
  if (total > MAX_CHUNKS_BYTES) {
    // 最旧在前；同样 mtime 的按名字排，保证淘汰顺序确定（可重放、可测试）
    alive.sort(function (a, b) {
      return a.mtime - b.mtime || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    });
    const active = [];
    const idle = [];
    alive.forEach(function (r) {
      (t - r.mtime < ACTIVE_GUARD_MS ? active : idle).push(r);
    });
    // 先删不活跃的，再不够就删最旧的活跃会话（实在没别的可删）
    const order = idle.concat(active);
    for (let i = 0; i < order.length && total > MAX_CHUNKS_BYTES; i += 1) {
      const r = order[i];
      try {
        fs.rmSync(r.dir, { recursive: true, force: true });
      } catch (e) {}
      total -= r.bytes;
      stat.removedByCap += 1;
      stat.bytesFreed += r.bytes;
    }
  }

  stat.totalBytes = total;
  stat.sessions = Math.max(0, alive.length - stat.removedByCap);
  return stat;
}

/** 当前 .chunks 占用（**只读**，供容量守卫 / 监控读取，不删任何东西） */
function usage() {
  return measure(Date.now());
}

module.exports = {
  CHUNK_SIZE: CHUNK_SIZE,
  MAX_VIDEO_BYTES: MAX_VIDEO_BYTES,
  SESSION_TTL_MS: SESSION_TTL_MS,
  MAX_CHUNKS_BYTES: MAX_CHUNKS_BYTES,
  ACTIVE_GUARD_MS: ACTIVE_GUARD_MS,
  CHUNK_ROOT: CHUNK_ROOT,
  sessionDir: sessionDir,
  init: init,
  putPart: putPart,
  complete: complete,
  abort: abort,
  sweep: sweep,
  measure: measure,
  usage: usage,
  /** @deprecated 旧名，等价 sweep()，保留给既有调用点 */
  sweepExpired: sweep,
};

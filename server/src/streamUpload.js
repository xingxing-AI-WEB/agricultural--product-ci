/**
 * 流式请求体落盘（2026-11-26 引入，P1）
 *
 * 为什么需要它：
 *   原来的 readRawBody 把整个请求体收进一个 Buffer（按 Content-Length 一次
 *   Buffer.allocUnsafe，或 Buffer.concat）。96MB 的上限意味着单个上传请求
 *   常驻 96MB 堆内存，2 路并发就是 192MB；叠加 OSS PUT 与 ffprobe 期间的
 *   持有，node 进程 RSS 会被瞬间推高，GC 抖动、其它请求变慢，外部表现为"卡死"。
 *
 * 现在：边收边写临时文件，内存恒定在一个 chunk（约 64KB）。
 *   - 仍做体积上限保护（超过即中断并删除半成品）
 *   - 仍做 Content-Length 一致性校验（防止截断写入被当成完整文件）
 *   - 返回 { path, bytes }，由调用方决定后续（转 OSS / 建草稿 / 转码）
 */

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const { bizError } = require('./http');

/** 临时文件目录：与最终产物分开，避免半成品被静态服务扫到 */
function tempRoot(uploadRoot) {
  return path.join(uploadRoot, '.incoming');
}

function newTempPath(uploadRoot, ext) {
  const dir = tempRoot(uploadRoot);
  const safeExt = String(ext || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
  const name = Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex') + '.' + safeExt;
  return { dir: dir, file: path.join(dir, name) };
}

/**
 * 把请求体流式写入临时文件。
 *
 * @param {import('http').IncomingMessage} req
 * @param {object} opts
 * @param {string} opts.uploadRoot 上传根目录（临时目录建在其下的 .incoming）
 * @param {number} opts.limitBytes 体积上限
 * @param {string} [opts.ext] 临时文件扩展名（仅影响命名，便于排障）
 * @returns {Promise<{path:string, bytes:number, sha256:string, cleanup:Function}>}
 */
async function receiveToFile(req, opts) {
  const uploadRoot = opts.uploadRoot;
  const limit = Number(opts.limitBytes) > 0 ? Number(opts.limitBytes) : 1024 * 1024;

  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    req.resume(); // 丢弃剩余数据，避免连接挂住
    throw bizError(
      41300,
      '请求体过大（上限 ' + Math.floor(limit / 1024 / 1024) + 'MB）'
    );
  }

  const target = newTempPath(uploadRoot, opts.ext);
  await fsp.mkdir(target.dir, { recursive: true });

  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(target.file);
  let bytes = 0;
  let settled = false;

  const cleanup = async function () {
    try { await fsp.unlink(target.file); } catch (e) { /* 已删或不存在 */ }
  };

  return new Promise(function (resolve, reject) {
    const fail = function (err) {
      if (settled) return;
      settled = true;
      try { req.unpipe(out); } catch (e) {}
      if (out) { try { out.destroy(); } catch (e) {} }
      /*
       * 2026-11-26（code-review 修复）：先 reject 让 app.js 写出 413/400 响应。
       * 原来先 req.destroy() 再 reject，socket 被销毁后业务错误码写不出去，
       * 客户端只看到「连接重置/网络异常」，拿不到 41300/40008。
       * 不 destroy socket；剩余请求体由 data 处理器静默丢弃（settled 已置位）。
       * 临时文件等 out 的 'close' 后再删（Windows 上句柄未关会删不掉）。
       */
      reject(err);
      const done = function () { cleanup().catch(function () {}); };
      if (out && !out.closed) out.once('close', done);
      else done();
    };

    req.on('data', function (chunk) {
      // 失败后不再处理后续数据（socket 不销毁，剩余字节会继续到达）
      if (settled) return;
      bytes += chunk.length;
      if (bytes > limit) {
        fail(bizError(41300, '请求体过大（上限 ' + Math.floor(limit / 1024 / 1024) + 'MB）'));
        return;
      }
      hash.update(chunk);
    });

    req.on('error', fail);
    out.on('error', fail);

    out.on('finish', function () {
      if (settled) return;
      settled = true;
      // Content-Length 与实际字节数不一致：截断或伪造，必须拒绝
      if (Number.isFinite(declared) && declared > 0 && bytes !== declared) {
        cleanup().then(function () {
          reject(bizError(40007, '请求体长度与 Content-Length 不一致'));
        }, function () {
          reject(bizError(40007, '请求体长度与 Content-Length 不一致'));
        });
        return;
      }
      resolve({
        path: target.file,
        bytes: bytes,
        sha256: hash.digest('hex'),
        cleanup: cleanup,
      });
    });

    req.pipe(out);
  });
}

/**
 * 兼容旧调用点：仍需要 Buffer 的地方（例如小程序 multipart 解析需要随机访问）。
 * 明确标注：仅用于小文件或必须随机访问的场景；视频上传请用 receiveToFile。
 */
async function receiveToBuffer(req, limitBytes) {
  const received = await receiveToFile(req, {
    uploadRoot: path.join(require('os').tmpdir(), 'xz-buffer'),
    limitBytes: limitBytes,
    ext: 'buf',
  });
  try {
    return await fsp.readFile(received.path);
  } finally {
    await received.cleanup();
  }
}

module.exports = { receiveToFile: receiveToFile, receiveToBuffer: receiveToBuffer, tempRoot: tempRoot };

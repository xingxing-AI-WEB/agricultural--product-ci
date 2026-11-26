/**
 * 流式 multipart/form-data 解析（2026-11-26，待办 ①）
 *
 * 背景：
 *   商家端小程序用 `wx.uploadFile` 上传商品视频，Content-Type 是 multipart/form-data。
 *   原来的 `multipartFile()` 需要在**完整 Buffer** 上做 `indexOf` 找边界（随机访问），
 *   所以 `POST /api/mp/upload/goods-video` 一直是「整包进内存」：96MB 视频 -> 96MB Buffer，
 *   再 `body.slice()` 取文件段又复制一份，峰值约 2x。这是 P1 唯一没覆盖的上传路径。
 *
 * 为什么不能简单流式切：
 *   HTTP 分块到达时 boundary 可能被切在两个 chunk 之间（`\r\n--` 在上块、
 *   `------WebKitFormBoundary` 在下块）。天真的 `chunk.indexOf(boundary)` 会漏判，
 *   把边界字节写进文件，导致视频尾部损坏（播放器表现为「能播但结尾花屏/时长不对」）。
 *
 * 做法：
 *   维护「回看缓冲」carry，保证每次扫描后至少留 `marker.length + 2` 字节不被写出；
 *   只有确认不是边界前缀的字节才落盘。内存 = marker 长度 + 单 chunk，与文件大小无关。
 *
 * 状态机：
 *   PREAMBLE  —— 定位首个 `--boundary`（之前可能有 preamble，丢弃）
 *   HEADER    —— 累积 part header 直到 `\r\n\r\n`
 *   BODY      —— 扫描 `\r\n--boundary`；命中后看尾部是 `--`（结束）还是 `\r\n`（下一 part）
 *   DONE
 *
 * 只支持本项目实际用到的形态：单文件字段（可带 filename）+ 少量文本字段。
 * 不支持嵌套 multipart / transfer-encoding: base64 —— 遇到明确报错，不静默出错。
 */

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const { bizError } = require('./http');

/** 头部区最大长度：正常 multipart 头只有几百字节，超过必是异常输入 */
const MAX_HEADER_BYTES = 16 * 1024;

const S_PREAMBLE = 0;
const S_HEADER = 1;
const S_BODY = 2;
const S_DONE = 3;

/** 从 Content-Type 取 boundary（不含前导 --） */
function boundaryOf(contentType) {
  const matched = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(contentType || ''));
  if (!matched) throw bizError(40008, '视频上传需使用 multipart/form-data');
  const b = String(matched[1] || matched[2] || '').trim();
  if (!b) throw bizError(40008, 'multipart boundary 为空');
  return b;
}

/** 解析 part header 文本，取出 name / filename */
function parsePartHeader(headerText) {
  const disposition = /content-disposition:([^\r\n]*)/i.exec(headerText);
  const line = disposition ? disposition[1] : headerText;
  const nameMatch = /name="([^"]*)"/i.exec(line);
  const fileMatch = /filename="([^"]*)"/i.exec(line);
  return {
    name: nameMatch ? nameMatch[1] : '',
    filename: fileMatch ? fileMatch[1] : '',
    isFile: !!fileMatch,
  };
}

/**
 * 把请求体流式解析为「文本字段表 + 一个落盘文件」。
 *
 * @param {import('http').IncomingMessage} req
 * @param {object} opts
 * @param {string} opts.uploadRoot 上传根目录（临时文件建在 .incoming 下）
 * @param {number} opts.limitBytes 整个请求体的体积上限
 * @param {string} [opts.defaultName] 没有 filename 时的兜底名
 * @returns {Promise<{fields:Object, file:{path:string,name:string,bytes:number,sha256:string,cleanup:Function}|null}>}
 */
function receiveMultipart(req, opts) {
  const uploadRoot = opts.uploadRoot;
  const limit = Number(opts.limitBytes) > 0 ? Number(opts.limitBytes) : 1024 * 1024;
  const boundary = boundaryOf(req.headers['content-type']);

  // 首部标记：`--boundary`（可能在流最开始，也可能紧跟 preamble）
  // 之后每个 part 的分隔标记统一是 `\r\n--boundary`
  const firstMarker = Buffer.from('--' + boundary);
  const partMarker = Buffer.from('\r\n--' + boundary);
  const headerEnd = Buffer.from('\r\n\r\n');

  const tmpDir = path.join(uploadRoot, '.incoming');
  const tmpName = Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex') + '.part';
  const tmpPath = path.join(tmpDir, tmpName);

  /*
   * 目录必须在建写流之前同步就绪。
   * fs.createWriteStream 不会自动创建父目录，缺目录时是异步 error 事件——
   * 那时业务已经进入流式解析，报错信息会变成难懂的 ENOENT。
   */
  try {
    fs.mkdirSync(tmpDir, { recursive: true });
  } catch (e) {
    throw bizError(50000, '无法创建上传临时目录：' + String(e && e.message || e));
  }

  const fields = {};
  let filePart = null;   // { name, bytes }
  let out = null;        // 文件写入流
  let outDone = null;    // endCurrentPart 关流后的完成信号（供 succeed 等待）
  let currentField = ''; // 当前正在解析的 part 字段名（非文件 part 用）
  let paused = false;    // 背压：写流未 drain 时暂停上游
  let hash = null;
  let carry = Buffer.alloc(0);
  let headerBuf = Buffer.alloc(0);
  let state = S_PREAMBLE;
  let totalBytes = 0;
  let settled = false;

  const cleanup = function () {
    return fsp.unlink(tmpPath).catch(function () { return false; });
  };

  return new Promise(function (resolve, reject) {
    const fail = function (err) {
      if (settled) return;
      settled = true;
      state = S_DONE;
      /*
       * 2026-11-26（code-review 修复）：先 reject 让 app.js 写出 413/400 响应，
       * 不 destroy socket（否则客户端只见「连接重置」，拿不到业务错误码）。
       * 剩余字节由各 data 处理器在 settled 时静默丢弃。
       */
      if (out) { try { out.destroy(); } catch (e) {} }
      reject(err);
      const done = function () { cleanup().catch(function () {}); };
      if (out && !out.closed) out.once('close', done);
      else done();
    };

    const succeed = function () {
      if (settled) return;
      settled = true;
      state = S_DONE;

      const build = function () {
        resolve({
          fields: fields,
          file: filePart
            ? {
                path: tmpPath,
                name: filePart.name,
                bytes: filePart.bytes,
                sha256: hash ? hash.digest('hex') : '',
                cleanup: cleanup,
              }
            : null,
        });
      };

      /*
       * 收尾必须等所有写流真正 flush 落盘，否则调用方立刻 ffprobe 会读到截断文件。
       * 两条路径都要处理：最后一 part 直接结束（out 还在），
       * 或之前已经 endCurrentPart 过（out 为 null，但 outDone 待完成）。
       */
      const pending = [];
      if (out) {
        const stream = out;
        out = null;
        pending.push(new Promise(function (res) {
          stream.end(function () { res(); });
        }));
      }
      if (outDone) pending.push(outDone);

      Promise.all(pending).then(build, build);
    };

    /**
     * 写出当前 part 的字节。
     *
     * 只有 file part 才落盘；文本字段累积在内存（本项目文本字段都很小，
     * 且只在 multipart 头部区，不存在大文本风险）。
     *
     * 背压：out.write() 返回 false 时暂停上游 req，等 drain 再恢复。
     * 不做背压的话，磁盘/写流跟不上网络时，写流内部缓冲会一直涨，
     * 内存又变成 O(文件大小)——那等于白做流式。
     */
    const writeFileBytes = function (buf) {
      if (!buf || !buf.length) return;
      if (out) {
        const flushed = out.write(buf);
        filePart.bytes += buf.length;
        hash.update(buf);
        if (!flushed && !paused) {
          paused = true;
          try { req.pause(); } catch (e) {}
          out.once('drain', function () {
            paused = false;
            try { req.resume(); } catch (e) {}
          });
        }
        return;
      }
      /*
       * 非文件 part：累积到当前字段。
       * 2026-11-26（code-review 修复）：单个文本字段加 64KB 上限。
       * 原来只受总请求体限制，恶意请求可用一个超大文本字段把内存吃回 O(96MB)，
       * 背离流式解析"内存恒定"的初衷。本项目文本字段只有 name 等短字段。
       */
      if (currentField) {
        const prev = fields[currentField] || '';
        const next = prev + buf.toString('utf8');
        if (Buffer.byteLength(next, 'utf8') > 64 * 1024) {
          fail(bizError(40008, '表单字段「' + currentField + '」内容过长'));
          return;
        }
        fields[currentField] = next;
      }
    };

    /**
     * 结束当前 part 的写入。
     *
     * 必须在切换到下一个 part 时调用：否则上一个 file part 的写流仍然挂着，
     * 后续 part（文本字段、或另一个文件）的字节会被继续写进同一个文件。
     * 这是穷举测试抓到的第二个真实 bug —— 表现为「视频尾部多了几个字节」，
     * 播放器上就是结尾花屏。
     *
     * 关流是异步的（要等 flush 落盘），这里把「完成信号」存进 outDone，
     * 由 succeed() 等待，避免调用方 probe 时文件还没写完。
     */
    const endCurrentPart = function () {
      /*
       * 若此前因背压暂停了上游，必须在关流前恢复。
       * 否则：out 被 end 之后不会再 emit 'drain'，暂停永远解除不了，
       * 请求体剩余字节永不投递 → 解析 Promise 永久 pending（真 hang）。
       * 这是穷举切分测试抓到的第三个 bug，且只在「切分点恰好落在
       * 下一个 part header 中间 + 前一块足够大触发背压」时复现，
       * 靠人工测试几乎不可能撞到。
       */
      if (paused) {
        paused = false;
        try { req.resume(); } catch (e) {}
      }
      if (!out) return;
      const stream = out;
      out = null;
      outDone = new Promise(function (res) {
        stream.end(function () { res(); });
      });
    };

    /**
     * BODY 状态处理：扫描 partMarker。
     * 命中则把 marker 前的内容落盘，然后按尾部决定「下一 part」还是「结束」。
     */
    const handleBody = function (chunk) {
      carry = carry.length ? Buffer.concat([carry, chunk]) : chunk;

      while (state === S_BODY) {
        const idx = carry.indexOf(partMarker);
        if (idx === -1) {
          // 没命中：保留可能构成 marker 前缀的尾部（marker 长度 + 2 足够覆盖尾部情况）
          const keep = partMarker.length + 2;
          if (carry.length > keep) {
            writeFileBytes(carry.subarray(0, carry.length - keep));
            carry = carry.subarray(carry.length - keep);
          }
          return;
        }

        // 命中 marker：先写出 marker 之前的内容
        writeFileBytes(carry.subarray(0, idx));
        const after = carry.subarray(idx + partMarker.length);

        if (after.length < 2) {
          // 还看不出是 `--`（结束）还是 `\r\n`（继续），保留 marker 等更多数据
          carry = carry.subarray(idx);
          return;
        }

        const two = after.subarray(0, 2).toString('latin1');
        if (two === '--') {
          // 整体结束：丢弃 epilogue
          carry = Buffer.alloc(0);
          endCurrentPart();
          succeed();
          return;
        }

        // 下一 part：先把当前 part 的写流关掉，否则后续字节会继续写进这个文件
        endCurrentPart();
        carry = after.subarray(2);
        headerBuf = Buffer.alloc(0);
        state = S_HEADER;
        // 把 carry 里已有的字节交给 header 解析
        if (carry.length) {
          const rest = carry;
          carry = Buffer.alloc(0);
          handleHeader(rest);
        }
        return;
      }
    };

    /** HEADER 状态处理：累积到 `\r\n\r\n`，然后切到 BODY */
    const handleHeader = function (chunk) {
      headerBuf = headerBuf.length ? Buffer.concat([headerBuf, chunk]) : chunk;

      /*
       * 先找分隔符、再判长度。
       * 反过来的话，一个 chunk 里同时含「头部 + 大段 body」（HTTP 常见）时，
       * headerBuf 会被 body 撑到几十 MB 并误判「头部过长」——这是本解析器
       * 最早的一个真实 bug，被穷举切分测试当场抓出来。
       */
      const sep = headerBuf.indexOf(headerEnd);
      if (sep === -1) {
        // 还没见到头部结束：此时 headerBuf 全是标题区，才需要限额保护
        if (headerBuf.length > MAX_HEADER_BYTES) {
          fail(bizError(40008, 'multipart 头部过长'));
        }
        return;
      }
      if (sep > MAX_HEADER_BYTES) {
        fail(bizError(40008, 'multipart 头部过长'));
        return;
      }

      const headerText = headerBuf.subarray(0, sep).toString('utf8');
      const rest = headerBuf.subarray(sep + headerEnd.length);
      headerBuf = Buffer.alloc(0);

      const part = parsePartHeader(headerText);
      currentField = part.name || '';
      if (part.isFile) {
        // 只取第一个 file part（本项目只有一个视频字段）
        if (!filePart) {
          filePart = { name: part.filename || opts.defaultName || 'upload.bin', bytes: 0 };
          hash = crypto.createHash('sha256');
          out = fs.createWriteStream(tmpPath);
          out.on('error', function (e) { fail(e); });
        }
        currentField = '';
      }

      state = S_BODY;
      if (rest.length) handleBody(rest);
    };

    /** PREAMBLE：定位首个 `--boundary` */
    const handlePreamble = function (chunk) {
      carry = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const i = carry.indexOf(firstMarker);
      if (i === -1) {
        // preamble 可能很长：只保留尾部用于跨界匹配
        const keep = firstMarker.length + 2;
        if (carry.length > keep) carry = carry.subarray(carry.length - keep);
        return;
      }
      let rest = carry.subarray(i + firstMarker.length);
      carry = Buffer.alloc(0);

      // `--boundary--` 表示空表单（无任何 part）
      if (rest.length >= 2 && rest.subarray(0, 2).toString('latin1') === '--') {
        succeed();
        return;
      }
      // 正常情况紧跟 `\r\n`，之后是 part header
      if (rest.length >= 2 && rest.subarray(0, 2).toString('latin1') === '\r\n') {
        rest = rest.subarray(2);
      }
      headerBuf = Buffer.alloc(0);
      state = S_HEADER;
      if (rest.length) handleHeader(rest);
    };

    req.on('data', function (chunk) {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > limit) {
        fail(bizError(41300, '请求体过大（上限 ' + Math.floor(limit / 1024 / 1024) + 'MB）'));
        return;
      }
      if (state === S_PREAMBLE) handlePreamble(chunk);
      else if (state === S_HEADER) handleHeader(chunk);
      else if (state === S_BODY) handleBody(chunk);
    });

    req.on('error', fail);

    req.on('end', function () {
      if (settled) return;
      // 正常结束由 `--boundary--` 触发；到这里说明请求体被截断
      fail(bizError(
        40008,
        filePart && filePart.bytes > 0
          ? '视频上传内容不完整（未收到结束边界）'
          : '视频上传内容格式不正确'
      ));
    });
  });
}

module.exports = { receiveMultipart: receiveMultipart, boundaryOf: boundaryOf, parsePartHeader: parsePartHeader };

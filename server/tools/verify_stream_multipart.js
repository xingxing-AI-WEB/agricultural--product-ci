/**
 * 流式 multipart 解析器验证（待办 ①）
 *
 * 核心风险：HTTP chunk 边界可能正好切在 multipart boundary 中间。
 * 如果一个实现只在单个 chunk 内 indexOf，就会漏判并在文件尾部写入边界字节
 * → 视频「能播但结尾花屏 / 时长不对」，而且极难复现（取决于网络分包）。
 *
 * 本脚本用「穷举切分位置」的方式压这个风险：把同一份 multipart 报文
 * 在每一个字节位置切成两段、以及切成随机多段，逐次喂给解析器，
 * 断言每次解出的文件内容与原始二进制**逐字节相同**。
 *
 * 用法：node tools/verify_stream_multipart.js
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');

const UPLOAD_ROOT = path.join(os.tmpdir(), 'xz-multipart-test');

let pass = 0;
let fail = 0;
function check(ok, label, detail) {
  if (ok) { pass++; console.log('  [PASS] ' + label); }
  else { fail++; console.log('  [FAIL] ' + label + (detail ? ' → ' + detail : '')); }
}

/** 构造一个 multipart 报文（单文件字段） */
function buildMultipart(boundary, fileName, fileBytes) {
  const head = Buffer.from(
    '--' + boundary + '\r\n' +
    'Content-Disposition: form-data; name="file"; filename="' + fileName + '"\r\n' +
    'Content-Type: video/mp4\r\n\r\n',
    'utf8'
  );
  const mid = Buffer.from('\r\n--' + boundary + '\r\n' +
    'Content-Disposition: form-data; name="note"\r\n\r\n' +
    'hello\r\n--' + boundary + '--\r\n', 'utf8');
  return Buffer.concat([head, fileBytes, mid]);
}

/** 把报文按给定切分点切成多个 chunk，喂给解析器 */
function feedChunks(chunks, boundary) {
  const req = new Readable({ read() {} });
  req.headers = { 'content-type': 'multipart/form-data; boundary=' + boundary };
  /*
   * 必须挂 error 监听：
   * 解析器判定「报文不完整/超限」时会调用 req.destroy()，被 destroy 的
   * Readable 再 push 数据会 emit 'error'。没有 error 监听时 Node 会把它当
   * 未捕获异常直接结束进程 —— 表现为「测试跑到一半静默退出、exit 0」，
   * 看起来像卡死，实际是这个监听缺失。
   */
  req.on('error', function () { /* 由解析器的 reject 承载错误，这里只要不炸进程 */ });

  const parser = require('../src/streamMultipart').receiveMultipart(req, {
    uploadRoot: UPLOAD_ROOT,
    limitBytes: 256 * 1024 * 1024,
    defaultName: 'x.mp4',
  });
  // 逐个 push 并等待一小段，模拟真实到达节奏
  (async function () {
    for (const c of chunks) {
      if (req.destroyed) break;
      try {
        req.push(c);
      } catch (e) {
        break; // 已被解析器 destroy，停止投喂
      }
      await new Promise(function (r) { setImmediate(r); });
    }
    if (!req.destroyed) {
      try { req.push(null); } catch (e) { /* ignore */ }
    }
  })();
  return parser;
}

async function main() {
  await fs.promises.mkdir(path.join(UPLOAD_ROOT, '.incoming'), { recursive: true });

  const boundary = '----WebKitFormBoundaryTestBoundary123';
  // 用随机字节而不是可压缩文本：确保内容里也可能出现类似 boundary 的片段
  const fileBytes = crypto.randomBytes(48 * 1024);
  const expectedSha = crypto.createHash('sha256').update(fileBytes).digest('hex');
  const payload = buildMultipart(boundary, 'demo.mp4', fileBytes);

  console.log('① 单 chunk 投喂');
  {
    const r = await feedChunks([payload], boundary);
    check(!!r.file, '解出文件段');
    check(r.file && r.file.bytes === fileBytes.length, '文件长度一致',
      r.file && (r.file.bytes + ' vs ' + fileBytes.length));
    check(r.file && r.file.sha256 === expectedSha, 'sha256 与原始内容一致');
    check(r.fields && r.fields.note === 'hello', '文本字段解析正确', JSON.stringify(r.fields));
    if (r.file) await r.file.cleanup();
  }

  console.log('② 穷举两段切分（每个字节位置都试）');
  {
    let bad = 0;
    let firstBad = -1;
    let firstErr = '';
    // 只测关键区间：整个报文太长（48KB+），全量穷举太慢；
    // 重点覆盖「首部附近 / 文件头尾 / 结尾边界」这些真正容易出错的位置。
    const positions = new Set();
    for (let i = 1; i <= 260; i++) positions.add(i);
    for (let i = payload.length - 260; i < payload.length; i++) positions.add(i);
    for (let i = 0; i < 40; i++) positions.add(1 + Math.floor(Math.random() * (payload.length - 2)));

    for (const cut of positions) {
      if (cut <= 0 || cut >= payload.length) continue;
      /*
       * 必须捕获 reject：某些切分点会让解析器判定「报文不完整」而拒绝。
       * 早期这里没 try/catch，reject 变成未处理拒绝，Node 直接静默退出
       * （exit 0 但没有后续输出），看起来像「测试卡住」而不是「测试失败」。
       */
      try {
        const r = await feedChunks([payload.subarray(0, cut), payload.subarray(cut)], boundary);
        const okFile = r.file && r.file.bytes === fileBytes.length && r.file.sha256 === expectedSha;
        if (!okFile) { bad++; if (firstBad < 0) { firstBad = cut; firstErr = '内容/长度不一致'; } }
        if (r.file) await r.file.cleanup();
      } catch (e) {
        bad++;
        if (firstBad < 0) { firstBad = cut; firstErr = String(e && e.message || e); }
      }
    }
    check(bad === 0, '穷举 ' + positions.size + ' 个切分点，全部解析正确',
      bad ? (bad + ' 个失败，首个在字节 ' + firstBad + '：' + firstErr) : '');
  }

  console.log('③ 随机多段切分（模拟真实网络分包）');
  {
    let bad = 0;
    let firstErr = '';
    for (let round = 0; round < 40; round++) {
      const chunks = [];
      let off = 0;
      while (off < payload.length) {
        // 故意用 1..17 字节的极小块，最大化跨界概率
        const size = 1 + Math.floor(Math.random() * 17);
        chunks.push(payload.subarray(off, Math.min(off + size, payload.length)));
        off += size;
      }
      try {
        const r = await feedChunks(chunks, boundary);
        const okFile = r.file && r.file.bytes === fileBytes.length && r.file.sha256 === expectedSha;
        if (!okFile) { bad++; if (!firstErr) firstErr = '内容/长度不一致'; }
        if (r.file) await r.file.cleanup();
      } catch (e) {
        bad++;
        if (!firstErr) firstErr = String(e && e.message || e);
      }
    }
    check(bad === 0, '40 轮极小块随机切分全部正确', bad ? (bad + ' 轮失败：' + firstErr) : '');
  }

  console.log('④ 异常输入');
  {
    // 截断（没有结束边界）必须报错，而不是静默产出半个文件
    let threw = false;
    try {
      await feedChunks([payload.subarray(0, payload.length - 20)], boundary);
    } catch (e) { threw = true; }
    check(threw, '截断报文被拒绝（不静默产出半个文件）');

    // 缺少 boundary
    let threw2 = false;
    try {
      const req = new Readable({ read() {} });
      req.headers = { 'content-type': 'multipart/form-data' };
      req.push(Buffer.from('x'));
      req.push(null);
      await require('../src/streamMultipart').receiveMultipart(req, {
        uploadRoot: UPLOAD_ROOT, limitBytes: 1024,
      });
    } catch (e) { threw2 = true; }
    check(threw2, '缺 boundary 被拒绝');

    // 超过体积上限：必须被拒
    let threw4 = false;
    try {
      const req = new Readable({ read() {} });
      req.headers = { 'content-type': 'multipart/form-data; boundary=' + boundary };
      const p = require('../src/streamMultipart').receiveMultipart(req, {
        uploadRoot: UPLOAD_ROOT,
        limitBytes: 1024, // 故意给一个比报文小得多的上限
      });
      req.push(payload);
      req.push(null);
      await p;
    } catch (e) { threw4 = true; }
    check(threw4, '超体积上限被拒绝（41300）');
  }

  console.log('⑤ 临时文件不泄漏');
  {
    const left = (await fs.promises.readdir(path.join(UPLOAD_ROOT, '.incoming'))).length;
    check(left === 0, '解析结束后无残留临时文件', left + ' 个残留');
  }

  console.log('');
  console.log('========================================================');
  if (fail === 0) console.log('全部通过 ✅  共 ' + pass + ' 项');
  else console.log('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项');
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(function (e) { console.error('ERR', e && e.stack); process.exit(1); });

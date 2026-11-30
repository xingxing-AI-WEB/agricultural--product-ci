/**
 * verify_upload_chunked.js —— 分片上传并发 / 异常路径独立测试（从零编写，不复用 smoke_*）
 *
 * 覆盖：重复写同一片 / 越界 index / 长度不符 / 缺片 complete / abort 残留 /
 *       并发 init / 超大 totalBytes / 路径穿越 / rename 后成品完整性 /
 *       sweep TTL 与容量淘汰 / usage() 只读性 / 跨进程并发 putPart 的 meta 竞态。
 *
 * 独立运行：node tools/verify_upload_chunked.js（临时目录，不依赖 MySQL / 外网）
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'xz-verify-chunk-'));
process.env.XZ_UPLOAD_DIR = TMP;
process.env.XZ_CHUNKS_MAX_BYTES = '10485760'; // 10MB：容量淘汰用例需要小上限

const uc = require(path.join(__dirname, '..', 'src', 'uploadChunked'));

let passed = 0;
let failed = 0;
function ok(msg) { passed += 1; console.log('  [PASS] ' + msg); }
function bad(msg, e) { failed += 1; console.log('  [FAIL] ' + msg + (e ? ' → ' + e.message : '')); }
function step(msg) { console.log('--- ' + msg); }

function expectThrow(fn, wantMsg, label) {
  try {
    fn();
    bad(label + '（应抛错但没有）');
    return null;
  } catch (e) {
    if (wantMsg && String(e.message).indexOf(wantMsg) === -1) {
      bad(label + '（错误文案不符：' + e.message + '）');
    } else {
      ok(label + ' → ' + e.message);
    }
    return e;
  }
}

function chunkBuf(i, size) { return Buffer.alloc(size, 0x61 + (i % 26)); }

function dirEntries(p) {
  try { return fs.readdirSync(p).sort().join(','); } catch (e) { return '(none)'; }
}

(async function run() {
  step('① 基本流程 + 成品完整性（rename 原子落位）');
  const totalBytes = 4 * 1024 * 1024 + 1000; // 2 片：4MB + 1000B
  const init1 = uc.init({ name: 'story.mp4', totalBytes: totalBytes });
  assert.strictEqual(init1.chunkCount, 2);
  assert.strictEqual(init1.chunkSize, uc.CHUNK_SIZE);
  assert.ok(/^[a-z0-9]{6,40}$/.test(init1.uploadId), 'uploadId 应为路径安全 token');
  ok('init：chunkCount=2 / uploadId=' + init1.uploadId);

  // .tmp 已预分配到 totalBytes
  const tmpSize = fs.statSync(path.join(uc.sessionDir(init1.uploadId), 'data.tmp')).size;
  assert.strictEqual(tmpSize, totalBytes, '.tmp 应预分配到 totalBytes');
  ok('.tmp 预分配到 ' + tmpSize + ' 字节');

  const p0 = chunkBuf(0, uc.CHUNK_SIZE);
  const p1 = chunkBuf(1, 1000);
  let r = uc.putPart({ uploadId: init1.uploadId, index: 0 }, p0);
  assert.strictEqual(r.received.length, 1);
  assert.strictEqual(r.done, false);
  ok('putPart 0 → received=[0]，done=false');

  // 重复写同一片：幂等，不得报错、不得把 received 打乱
  r = uc.putPart({ uploadId: init1.uploadId, index: 0 }, p0);
  assert.deepStrictEqual(r.received, [0]);
  ok('重复写第 0 片幂等（received 仍为 [0]）');

  r = uc.putPart({ uploadId: init1.uploadId, index: 1 }, p1);
  assert.strictEqual(r.done, true, '两片到齐应 done');
  ok('putPart 1 → done=true');

  const done = uc.complete({ uploadId: init1.uploadId });
  const outPath = path.join(TMP, path.basename(done.url));
  assert.ok(fs.existsSync(outPath), '成品应出现在 /uploads 根目录');
  assert.strictEqual(fs.statSync(outPath).size, totalBytes);
  const fd = fs.openSync(outPath, 'r');
  const head = Buffer.alloc(uc.CHUNK_SIZE);
  fs.readSync(fd, head, 0, head.length, 0);
  fs.closeSync(fd);
  assert.ok(head.equals(p0), '成品首片内容应与上传一致（无串位）');
  assert.ok(!fs.existsSync(uc.sessionDir(init1.uploadId)), '完成后会话目录应被清掉');
  ok('complete → ' + done.url + '（' + done.bytes + 'B，内容核对一致，会话目录已清）');

  step('② 异常入参（长度不符 / 越界 index / 非法 uploadId）');
  const init2 = uc.init({ name: 'a.mp4', totalBytes: 800 });
  expectThrow(() => uc.putPart({ uploadId: init2.uploadId, index: 0 }, Buffer.alloc(799)), '分片长度不符', '非末片长度不符应拒');
  expectThrow(() => uc.putPart({ uploadId: init2.uploadId, index: 5 }, Buffer.alloc(800)), '分片序号非法', '越界 index 应拒');
  expectThrow(() => uc.putPart({ uploadId: init2.uploadId, index: -1 }, Buffer.alloc(800)), '分片序号非法', '负 index 应拒');
  expectThrow(() => uc.putPart({ uploadId: init2.uploadId, index: 1.5 }, Buffer.alloc(800)), '分片序号非法', '非整数 index 应拒');
  expectThrow(() => uc.putPart({ uploadId: init2.uploadId, index: 0 }, Buffer.alloc(0)), '缺少分片内容', '空分片应拒');
  expectThrow(() => uc.putPart({ uploadId: '../../evil', index: 0 }, Buffer.alloc(1)), '会话标识非法', '路径穿越 uploadId 应拒');
  expectThrow(() => uc.putPart({ uploadId: 'ABC123DEF', index: 0 }, Buffer.alloc(1)), '会话标识非法', '大写 uploadId 应拒');
  expectThrow(() => uc.putPart({ uploadId: 'x'.repeat(50), index: 0 }, Buffer.alloc(1)), '会话标识非法', '超长 uploadId 应拒');

  step('③ init 入参护栏（超大 totalBytes / 坏扩展名 / 0 字节 / 分片数超限）');
  expectThrow(() => uc.init({ name: 'big.mp4', totalBytes: uc.MAX_VIDEO_BYTES + 1 }), '不能超过', '超过 128MB 应拒（防磁盘撑爆）');
  expectThrow(() => uc.init({ name: 'evil.exe', totalBytes: 100 }), '不支持的视频格式', '非 mp4 应拒');
  expectThrow(() => uc.init({ name: 'x.mp4', totalBytes: 0 }), '缺少视频体积', '0 字节应拒');
  expectThrow(() => uc.init({ name: 'x.mp4', totalBytes: -5 }), '缺少视频体积', '负体积应拒');
  expectThrow(() => uc.init({ name: 'x.mp4', totalBytes: 100, uploadId: '../escape' }), '会话标识非法', 'init 续传 id 穿越应拒');
  ok('init 护栏全部生效');

  step('④ 缺片 complete / abort 后残留 / abort 后写入');
  // 2 片：4MB + 5000B
  const init3 = uc.init({ name: 'c.mp4', totalBytes: uc.CHUNK_SIZE + 5000 });
  uc.putPart({ uploadId: init3.uploadId, index: 0 }, chunkBuf(0, uc.CHUNK_SIZE));
  const e4 = expectThrow(() => uc.complete({ uploadId: init3.uploadId }), '没传完', '缺片 complete 应拒');
  if (e4) assert.ok(/缺第 2 片/.test(e4.message), '错误里应指出缺第 2 片：' + e4.message);
  // 只传第 0 片但 chunkCount=2（4096+4096）
  const dirBefore = dirEntries(uc.sessionDir(init3.uploadId));
  uc.abort({ uploadId: init3.uploadId });
  assert.ok(!fs.existsSync(uc.sessionDir(init3.uploadId)), 'abort 后会话目录应删净（无垃圾）');
  ok('abort 清掉会话目录（原内容：' + dirBefore + '）');
  expectThrow(() => uc.putPart({ uploadId: init3.uploadId, index: 0 }, chunkBuf(0, uc.CHUNK_SIZE)), '会话不存在', 'abort 后写入应 40404 而不是写坏文件');
  expectThrow(() => uc.complete({ uploadId: init3.uploadId }), '会话不存在', 'abort 后 complete 应拒');

  step('⑤ 恢复（断点续传）：同名同体积返回已收片');
  // 2 片：4MB + 777B；只传第 1 片（末片 777B）
  const init4 = uc.init({ name: 'r.mp4', totalBytes: uc.CHUNK_SIZE + 777 });
  uc.putPart({ uploadId: init4.uploadId, index: 1 }, chunkBuf(1, 777));
  const resume = uc.init({ name: 'r.mp4', totalBytes: uc.CHUNK_SIZE + 777, uploadId: init4.uploadId });
  assert.strictEqual(resume.resumed, true);
  assert.deepStrictEqual(resume.received, [1], '恢复应返回已收片 [1]');
  assert.strictEqual(resume.chunkCount, 2);
  ok('恢复会话：resumed=true，跳过已传片 [1]');
  // 同名不同体积：不能误续
  const fresh = uc.init({ name: 'r.mp4', totalBytes: uc.CHUNK_SIZE + 778, uploadId: init4.uploadId });
  assert.strictEqual(fresh.resumed, false, '同名不同体积应新开会话');
  ok('同名不同体积不误续（resumed=false，新 id=' + fresh.uploadId + '）');

  step('⑥ sweep：TTL 过期清理 + 容量淘汰 + usage() 只读');
  // 手工造 3 个假会话：一个过期、一个旧但未过期、一个活跃
  const CHUNK_ROOT = uc.CHUNK_ROOT;
  fs.mkdirSync(CHUNK_ROOT, { recursive: true });
  function fakeSession(name, bytes, ageMs) {
    const d = path.join(CHUNK_ROOT, name);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'data.tmp'), Buffer.alloc(bytes));
    fs.writeFileSync(path.join(d, 'meta.json'), '{}');
    const old = new Date(Date.now() - ageMs);
    fs.utimesSync(d, old, old);
    fs.utimesSync(path.join(d, 'data.tmp'), old, old);
  }
  fakeSession('aaaaaa', 2 * 1024 * 1024, 25 * 3600 * 1000);        // 过期（>24h）
  fakeSession('bbbbbb', 3 * 1024 * 1024, 2 * 3600 * 1000);         // 未过期但旧
  fakeSession('cccccc', 3 * 1024 * 1024, 1000);                    // 活跃

  const usageBefore = uc.usage();
  assert.ok(usageBefore.sessions >= 3, 'usage 应数到会话');
  // usage 只读：调用前后目录内容完全一致
  const snapBefore = fs.readdirSync(CHUNK_ROOT).map(function (n) {
    return n + ':' + dirEntries(path.join(CHUNK_ROOT, n));
  }).join('|');
  uc.usage();
  uc.measure(Date.now());
  const snapAfter = fs.readdirSync(CHUNK_ROOT).map(function (n) {
    return n + ':' + dirEntries(path.join(CHUNK_ROOT, n));
  }).join('|');
  assert.strictEqual(snapAfter, snapBefore, 'usage()/measure() 必须只读');
  ok('usage()/measure() 只读（前后目录快照一致，' + usageBefore.sessions + ' 会话 / ' + usageBefore.totalBytes + 'B）');

  const swept = uc.sweep();
  assert.ok(swept.removedByTtl >= 1, '过期会话应被 TTL 清理，实际 ' + swept.removedByTtl);
  assert.ok(!fs.existsSync(path.join(CHUNK_ROOT, 'aaaaaa')), 'aaaaaa（25h 前）应被清');
  ok('sweep TTL：清掉 ' + swept.removedByTtl + ' 个过期会话（释放 ' + swept.bytesFreed + 'B）');
  // 容量：bbb(3M)+ccc(3M)+其他会话（init1/2/4 残留）> 10MB 上限？
  // 此时总量可能超限，调一次 sweep 验证按最旧优先淘汰且不删活跃
  const swept2 = uc.sweep();
  const stat2 = uc.measure(Date.now());
  assert.ok(stat2.totalBytes <= uc.MAX_CHUNKS_BYTES, 'sweep 后占用应回到上限内，实际 ' + stat2.totalBytes);
  ok('sweep 容量淘汰：removedByCap=' + swept2.removedByCap + '，现存 ' + stat2.totalBytes + 'B ≤ ' + uc.MAX_CHUNKS_BYTES);

  step('⑦ 并发 init：同参并发不串会话');
  const inits = [];
  for (let i = 0; i < 8; i += 1) inits.push(uc.init({ name: 'conc.mp4', totalBytes: 2048 }));
  const ids = inits.map(function (x) { return x.uploadId; });
  assert.strictEqual(new Set(ids).size, 8, '并发 init 应各自独立会话');
  ok('并发 8 次 init → 8 个独立 uploadId');
  inits.forEach(function (x) { uc.abort({ uploadId: x.uploadId }); });

  step('⑧ 跨进程并发 putPart 的 meta 竞态（read-modify-write）');
  // 8 个子进程同时各写一片；完成后 received 应有 8 片。丢片 = meta 写入竞态。
  let raceLost = 0;
  const ROUNDS = 5;
  const worker = path.join(TMP, 'worker.js');
  fs.writeFileSync(worker, [
    "const path = require('path');",
    "process.env.XZ_UPLOAD_DIR = " + JSON.stringify(TMP) + ';',
    "const uc = require(" + JSON.stringify(path.join(__dirname, '..', 'src', 'uploadChunked.js')) + ');',
    "const [uploadId, index] = process.argv.slice(2);",
    "uc.putPart({ uploadId: uploadId, index: Number(index) }, Buffer.alloc(Number(process.argv[4]), 0x42));",
    "process.exit(0);",
  ].join('\n'));

  for (let round = 0; round < ROUNDS; round += 1) {
    const R = uc.init({ name: 'race.mp4', totalBytes: uc.CHUNK_SIZE * 8 });
    const procs = [];
    for (let i = 0; i < 8; i += 1) {
      procs.push(new Promise(function (resolve) {
        // 沙箱禁 IPC 管道（fork 会 EPERM）：用 spawn + stdio:'ignore' 起真子进程
        const p = spawn(process.execPath, [worker, R.uploadId, String(i), String(uc.CHUNK_SIZE)], { stdio: 'ignore' });
        p.on('exit', function () { resolve(); });
      }));
    }
    await Promise.all(procs);
    /*
     * 口径变更：received 不再存在 meta.json（那是读-改-写，并发会丢更新），
     * 改为**每片一个 p<index>.ok 标记文件**，由 readdir 派生。
     * 这里直接数标记文件 —— 若有丢片，就是标记方案本身漏了。
     */
    const marks = fs.readdirSync(uc.sessionDir(R.uploadId)).filter(function (n) { return /^p\d+\.ok$/.test(n); });
    const got = marks.length;
    if (got !== 8) raceLost += 1;
    console.log('    round ' + (round + 1) + ': received=' + got + '/8');
    uc.abort({ uploadId: R.uploadId });
  }
  if (raceLost > 0) {
    bad('跨进程并发 putPart 丢片：' + raceLost + '/' + ROUNDS + ' 轮标记文件不满 8（标记方案仍有竞态）');
  } else {
    ok('跨进程并发 putPart：' + ROUNDS + ' 轮全部收齐 8/8（标记文件方案无读-改-写竞态）');
  }

  step('⑨ 边界：会话目录/数据文件被外部删掉时是否 500');
  const init5 = uc.init({ name: 'edge.mp4', totalBytes: 100 });
  fs.unlinkSync(path.join(uc.sessionDir(init5.uploadId), 'data.tmp'));
  const e9 = expectThrow(() => uc.putPart({ uploadId: init5.uploadId, index: 0 }, Buffer.alloc(100)), null, 'data.tmp 缺失时 putPart 抛错');
  if (e9 && e9.code !== 40008 && e9.code !== 40404) {
    console.log('  [WARN] 抛出的是原始 fs 错误（code=' + e9.code + '），HTTP 层会落成 500 而非业务码');
  }
  uc.abort({ uploadId: init5.uploadId });

  console.log('========================================================');
  console.log('verify_upload_chunked: ' + passed + ' PASS / ' + failed + ' FAIL');
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch(function (e) {
  console.error('[FATAL] ' + (e && e.stack || e));
  process.exit(1);
});

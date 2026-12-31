/**
 * P2-37 双进程单实例锁回归：同目录冲突、不同目录独立、退出后重启。
 * 用法：node tools/verify_daemon_lock.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const SERVER = path.join(__dirname, '..');
const dirA = path.join(os.tmpdir(), 'xz-lock-a-' + process.pid);
const dirB = path.join(os.tmpdir(), 'xz-lock-b-' + process.pid);
fs.mkdirSync(dirA, { recursive: true });
fs.mkdirSync(dirB, { recursive: true });

function child(dir) {
  const p = spawn(process.execPath, ['-e',
    "process.env.XZ_DAEMON_LOCK_DIR=process.argv[1];" +
    "const l=require(process.argv[2]); const x=l.acquire('verify'); console.log('LOCKED'); setInterval(function(){},1000);",
    dir, path.join(SERVER, 'tools', 'daemon_lock.js'),
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  p.stdout.on('data', function (c) { out += c; });
  p.stderr.on('data', function (c) { err += c; });
  return { p: p, output: function () { return out + err; }, waitLocked: function () {
    return new Promise(function (resolve, reject) {
      const t = setTimeout(function () { reject(new Error('子进程未锁定：' + out + err)); }, 5000);
      p.stdout.on('data', function () { if (out.indexOf('LOCKED') > -1) { clearTimeout(t); resolve(); } });
      p.on('exit', function (code) { if (out.indexOf('LOCKED') <= -1) { clearTimeout(t); reject(new Error('子进程退出 code=' + code + ' ' + out + err)); } });
    });
  } };
}

(async function main() {
  const a = child(dirA);
  await a.waitLocked();
  const conflict = child(dirA);
  const conflictExit = await new Promise(function (resolve) {
    conflict.p.on('exit', function (code) { resolve(code); });
  });
  assert.strictEqual(conflictExit, 1, '同目录第二进程应拒绝退出 1');
  const b = child(dirB);
  await b.waitLocked();
  a.p.kill('SIGKILL');
  await new Promise(function (r) { a.p.on('exit', r); });
  // 子进程退出后 PID 已不存在，锁文件应被后续进程识别为陈旧并回收
  const again = child(dirA);
  await again.waitLocked();
  again.p.kill('SIGKILL');
  b.p.kill('SIGKILL');
  console.log('PASS 双进程单实例锁：同目录拒绝、不同目录独立、退出后可重启');
  try { fs.rmSync(dirA, { recursive: true, force: true }); fs.rmSync(dirB, { recursive: true, force: true }); } catch (e) {}
  process.exit(0);
})().catch(function (e) {
  console.error('FAIL ' + e.message);
  try { fs.rmSync(dirA, { recursive: true, force: true }); fs.rmSync(dirB, { recursive: true, force: true }); } catch (e2) {}
  process.exit(1);
});

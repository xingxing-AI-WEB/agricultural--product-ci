/**
 * 运维常驻进程单实例锁（文件锁 + PID 存活检查）。
 * 只用于 daemon 模式；一次性命令不抢锁。
 */
const fs = require('fs');
const path = require('path');

const DIR = process.env.XZ_DAEMON_LOCK_DIR || path.join(__dirname, '..', 'data', 'logs');

function readPid(file) {
  try { return Number(String(fs.readFileSync(file, 'utf8')).split(/\s+/)[0]) || 0; } catch (e) { return 0; }
}

function alive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
}

function acquire(name) {
  try { fs.mkdirSync(DIR, { recursive: true }); } catch (e) {}
  const file = path.join(DIR, name + '.lock');
  for (let i = 0; i < 2; i += 1) {
    try {
      const fd = fs.openSync(file, 'wx');
      fs.writeSync(fd, String(process.pid) + ' ' + new Date().toISOString() + '\n');
      fs.closeSync(fd);
      return {
        file: file,
        release: function () {
          try {
            if (readPid(file) === process.pid) fs.unlinkSync(file);
          } catch (e) {}
        },
      };
    } catch (e) {
      if (e && e.code !== 'EEXIST') throw e;
      const pid = readPid(file);
      if (alive(pid)) {
        console.error('已有同实例进程在运行：' + name + ' pid=' + pid + ' lock=' + file);
        process.exit(1);
      }
      try { fs.unlinkSync(file); } catch (e2) {}
    }
  }
  throw new Error('无法获取单实例锁：' + file);
}

module.exports = { acquire: acquire };

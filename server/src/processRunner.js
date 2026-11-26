/**
 * 外部进程执行器（ffmpeg / ffprobe）
 *
 * 为什么要单独一层（2026-11-26）：
 *
 * 1) 进程树清理。原来的 `execFile(..., { timeout })` 在超时后只向**直接子进程**
 *    发信号。ffmpeg 会派生出自己的线程/子进程，父进程被杀后它们可能继续吃 CPU，
 *    表现为「转码失败但机器一直满载」「重启后又跑一遍」。这里改成 spawn +
 *    detached（Windows 下 createProcessGroup 语义）+ 超时后对整组发 SIGKILL。
 *
 * 2) 真实错误信息。原来 `err.message = String(stderr || err.message).slice(-800)`
 *    把 stderr 覆盖到 err.message 上，`e.code`（ENOENT 等）虽然还在，但
 *    真实退出码/首行原因全丢了。这里保留 code、signal、exitCode，并把
 *    stderr 截尾单独挂到 `err.stderr`，降级判断与排障都不再靠猜。
 *
 * 3) 统一超时。ffprobe 30s、主转码 10min、封面 60s 由调用方传入。
 */

const { spawn } = require('child_process');

const IS_WINDOWS = process.platform === 'win32';

/** 可配置的二进制路径，方便没有全局 ffmpeg 的机器指定绝对路径 */
const FFMPEG = process.env.XZ_FFMPEG || 'ffmpeg';
const FFPROBE = process.env.XZ_FFPROBE || 'ffprobe';

/** 正在运行的子进程集合：进程退出时统一收尸，避免残留 */
const alive = new Set();

function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const pid = child.pid;
  if (!pid) return;
  try {
    if (IS_WINDOWS) {
      /*
       * 2026-11-26（code-review 修复）：Windows 没有 POSIX 进程组，
       * 用 taskkill /T 杀整棵树。这里必须用**同步**调用 ——
       * killAll 会在 process 的 'exit' 处理器里执行，而 exit 阶段只能可靠地
       * 跑同步代码；原来用异步 spawn，进程一退出回调根本来不及执行，
       * ffmpeg 子进程残留占 CPU、重启后重复转码。
       */
      try {
        require('child_process').execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
          timeout: 5000,
          stdio: 'ignore',
          windowsHide: true,
        });
      } catch (e2) { /* 进程已退出或 taskkill 不可用，忽略 */ }
    } else {
      // POSIX：detached 让子进程成为进程组组长，向 -pid 发信号即整组。
      process.kill(-pid, 'SIGKILL');
    }
  } catch (e) {
    // 进程可能刚好自己退出了：兜底直接杀单进程，再不行就算了
    try { child.kill('SIGKILL'); } catch (e2) {}
  }
}

/**
 * 执行一个外部命令。
 * @param {string} file 可执行文件（ffmpeg / ffprobe 或其绝对路径）
 * @param {string[]} args 参数
 * @param {number} [timeoutMs] 超时毫秒，超时后杀整棵进程树
 * @returns {Promise<{stdout:string, stderr:string}>}
 */
function run(file, args, timeoutMs) {
  const limit = Number(timeoutMs) > 0 ? Number(timeoutMs) : 10 * 60 * 1000;

  return new Promise(function (resolve, reject) {
    let settled = false;
    let stdout = '';
    let stderr = '';
    // 8MB 上限与原实现一致：ffmpeg 正常情况下几乎不写 stdout
    const MAX_OUTPUT = 8 * 1024 * 1024;

    const child = spawn(file, args, {
      windowsHide: true,
      // POSIX 下独立进程组，便于整组 kill；Windows 忽略该选项
      detached: !IS_WINDOWS,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    alive.add(child);

    const cleanup = function () {
      clearTimeout(timer);
      alive.delete(child);
    };

    const finish = function (err, out) {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err); else resolve(out);
    };

    const timer = setTimeout(function () {
      killTree(child);
      const err = new Error(
        '处理超时（' + Math.round(limit / 1000) + ' 秒），已终止 ffmpeg 进程树'
      );
      err.code = 'ETIMEDOUT';
      err.stderr = stderr.slice(-800);
      finish(err);
    }, limit);

    child.stdout.on('data', function (c) {
      if (stdout.length < MAX_OUTPUT) stdout += c.toString('utf8');
    });
    child.stderr.on('data', function (c) {
      stderr += c.toString('utf8');
      // 只保留尾部：ffmpeg 失败原因通常在最后几行
      if (stderr.length > MAX_OUTPUT) stderr = stderr.slice(-MAX_OUTPUT);
    });

    child.on('error', function (err) {
      // ENOENT（找不到 ffmpeg）会走到这里：保留 code 供调用方做降级判断
      err.stderr = stderr.slice(-800);
      finish(err);
    });

    child.on('close', function (code, signal) {
      if (code === 0) {
        finish(null, { stdout: stdout, stderr: stderr });
        return;
      }
      const err = new Error(
        (stderr || '').trim().split('\n').slice(-3).join(' ').slice(-800) ||
        ('进程退出码 ' + code + (signal ? '，信号 ' + signal : ''))
      );
      err.code = code;
      err.signal = signal;
      err.stderr = stderr.slice(-800);
      finish(err);
    });
  });
}

/** 进程退出前收尸：避免部署重启时留下一堆孤儿 ffmpeg */
function killAll() {
  alive.forEach(function (child) { killTree(child); });
  alive.clear();
}

process.on('exit', killAll);
/*
 * SIGINT/SIGTERM：只清理子进程，不强退 —— 交给 Node 默认的退出流程，
 * 或由其他模块（paymentWatch/sweep）的信号处理器完成优雅关闭。
 * 原来直接 process.exit(130/143) 会抢占/打断它们的清理逻辑。
 */
process.on('SIGINT', function () { killAll(); });
process.on('SIGTERM', function () { killAll(); });

module.exports = { run: run, killAll: killAll, FFMPEG: FFMPEG, FFPROBE: FFPROBE };

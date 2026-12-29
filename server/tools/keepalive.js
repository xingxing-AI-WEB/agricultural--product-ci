/**
 * 后端服务守护进程（keepalive）
 *
 * 为什么需要：后端是裸 `node src/app.js` 起的，没有任何守护。
 * 一次未捕获异常、一次被系统回收，服务就没了，而且没人知道——
 * 直到有人打开小程序发现接口全挂。这个脚本就是那个「有人」。
 *
 * 双重检测（缺一不可）：
 *   ① 子进程 exit 事件 —— 进程真退了，最快，秒级重启
 *   ② 定时 HTTP 探活 —— 进程还在但**卡死**（事件循环堵死 / 数据库假死），
 *      这种不会触发 exit，只能靠探活发现，然后杀掉重起
 *
 * 重启策略：指数退避（1s → 2s → 4s … 上限 30s），避免数据库没起来时疯狂重启
 *           把连接池打爆。连续跑满 RESTART_WINDOW_MS 才重置退避计数，
 *           否则「起来 3 秒又挂」这种抖动会被算成稳定。
 *
 * 用法：
 *   node tools/keepalive.js              # 前台跑，看得到日志
 *   node tools/keepalive.js > log 2>&1 & # 后台跑
 * 环境变量：
 *   KA_INTERVAL_MS   探活间隔（默认 5000）
 *   KA_MAX_RESTART   探活失败多少次后重启（默认 3）
 */

const path = require('path');
const http = require('http');
const fs = require('fs');
const { spawn } = require('child_process');
const daemonLock = require('./daemon_lock').acquire('keepalive');
process.on('exit', daemonLock.release);
try { require('../src/config'); } catch (e) {} // 加载 server/.env（只读配置，不连库）

const PORT = Number(process.env.PORT || 8080);
const HEALTH_TOKEN = String(process.env.XZ_HEALTH_TOKEN || '').trim();
const HEALTH_PATH = HEALTH_TOKEN ? '/api/health/detail' : '/api/health';
const APP = path.join(__dirname, '..', 'src', 'app.js');
const INTERVAL = Number(process.env.KA_INTERVAL_MS || 5000);
const MAX_FAIL = Number(process.env.KA_MAX_RESTART || 3);
const MAX_RSS_MB = Number(process.env.KA_MAX_RSS_MB || 900);
const RESTART_WINDOW_MS = 60 * 1000; // 稳定跑满 1 分钟才算「这次启动成功了」

const LOG_DIR = path.join(__dirname, '..', 'data', 'logs');
try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch (e) {}
const LOG_FILE = path.join(LOG_DIR, 'keepalive.log');

function log(msg) {
  const line = '[' + new Date().toISOString() + '] ' + msg;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch (e) {}
}

let child = null;
let stopping = false;
let failCount = 0;
let highMemoryCount = 0;
let backoff = 1000;
let lastStartAt = 0;

function start() {
  if (stopping) return;
  lastStartAt = Date.now();
  log('启动后端进程...');

  child = spawn(process.execPath, [APP], {
    cwd: path.join(__dirname, '..'),
    stdio: 'inherit',
    env: process.env,
  });

  child.on('exit', function (code, signal) {
    if (stopping) return;
    const aliveMs = Date.now() - lastStartAt;
    // 跑满窗口说明这次是真的起来了，退避重置；否则按「抖动」加重退避
    if (aliveMs >= RESTART_WINDOW_MS) backoff = 1000;
    log('后端进程退出（code=' + code + ' signal=' + signal + '，存活 ' +
      (aliveMs / 1000).toFixed(1) + 's），' + (backoff / 1000) + 's 后重启');
    setTimeout(start, backoff);
    backoff = Math.min(backoff * 2, 30000);
  });

  child.on('error', function (e) {
    log('无法启动后端进程：' + e.message);
  });
}

/** HTTP 探活：只认 200，且必须带 code=0 */
function probe() {
  return new Promise(function (resolve) {
    const req = http.request(
      {
        host: '127.0.0.1', port: PORT, path: HEALTH_PATH, method: 'GET', timeout: 3000,
        headers: HEALTH_TOKEN ? { 'x-health-token': HEALTH_TOKEN } : {},
      },
      function (res) {
        let body = '';
        res.on('data', function (c) { body += c; });
        res.on('end', function () {
          let ok = false;
          let memoryMB = 0;
          try {
            const json = JSON.parse(body);
            ok = res.statusCode === 200 && json.code === 0;
            memoryMB = Number(json.data && json.data.memoryMB || 0);
          } catch (e) {}
          resolve({ ok: ok, memoryMB: memoryMB });
        });
      }
    );
    req.on('error', function () { resolve({ ok: false, memoryMB: 0 }); });
    req.on('timeout', function () { req.destroy(); resolve({ ok: false, memoryMB: 0 }); });
    req.end();
  });
}

(async function watch() {
  while (!stopping) {
    await new Promise(function (r) { setTimeout(r, INTERVAL); });
    const result = await probe();
    if (result.ok) {
      if (failCount) log('服务已恢复正常');
      failCount = 0;
      if (result.memoryMB > MAX_RSS_MB) {
        highMemoryCount += 1;
        log('RSS 过高 ' + result.memoryMB + 'MB / ' + MAX_RSS_MB + 'MB（' + highMemoryCount + '/3）');
        if (highMemoryCount >= 3 && child && !stopping) {
          highMemoryCount = 0;
          log('连续高内存，判定可能泄漏，杀掉进程重启');
          try { child.kill('SIGKILL'); } catch (e) {}
        }
      } else {
        highMemoryCount = 0;
      }
      continue;
    }
    failCount += 1;
    log('探活失败 ' + failCount + '/' + MAX_FAIL);
    if (failCount >= MAX_FAIL && child && !stopping) {
      log('连续 ' + MAX_FAIL + ' 次探活失败，判定为卡死，杀掉进程重启');
      failCount = 0;
      try { child.kill('SIGKILL'); } catch (e) {} // exit 事件里会自动重启
    }
  }
})();

function stop() {
  log('守护进程收到退出信号，停止守护（后端进程将随父进程退出）');
  stopping = true;
  if (child) { try { child.kill('SIGINT'); } catch (e) {} }
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

log('========================================================');
log('后端守护已启动：探活 ' + INTERVAL + 'ms，连续 ' + MAX_FAIL +
  ' 次失败或 RSS 连续 3 次超过 ' + MAX_RSS_MB + 'MB 即重启');
log('日志文件：' + LOG_FILE);
log('========================================================');
probe().then(function (existing) {
  if (existing.ok) {
    log('端口 ' + PORT + ' 已有健康后端，本次不再重复启动');
    process.exit(0);
  }
  start();
});

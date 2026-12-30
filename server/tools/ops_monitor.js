/**
 * 运维监控 · 探活 + 指标 + 告警（P0-7）
 *
 * 数据源：GET /api/health/detail（本项目已暴露 status / capacity / memoryMB / wxLogin / uptimeSec；
 *         HEAD 起该端点必须带 x-health-token，见 server/.env.example 的 XZ_HEALTH_TOKEN）
 * 告警渠道：企业微信群机器人 / 钉钉自定义机器人 / 任意兼容 webhook（XZ_ALERT_WEBHOOK）
 * 去重：同一标题在 XZ_ALERT_COOLDOWN_MS（默认 5 分钟）内只发一次，避免刷屏
 *
 * 用法：
 *   node tools/ops_monitor.js --once              # 单次检查，critical 时退出码 1（可接 CI / 计划任务）
 *   node tools/ops_monitor.js --daemon            # 常驻，每 XZ_MONITOR_INTERVAL_MS 检查一次
 *   XZ_MONITOR_URL=http://app:8080/api/health/detail node tools/ops_monitor.js --daemon
 *
 * 环境变量：
 *   XZ_MONITOR_URL          默认 http://127.0.0.1:8080/api/health
 *   XZ_MONITOR_INTERVAL_MS  默认 30000
 *   XZ_MEM_WARN_MB          默认 512（RSS 超过即告警）
 *   XZ_ALERT_WEBHOOK        不设则只打印不发送（本地联调安全）
 *   XZ_ALERT_COOLDOWN_MS    默认 300000
 *   XZ_ALERT_FORMAT         wecom（默认）| dingtalk | generic
 *   XZ_MONITOR_LOG          指标文件，默认 server/logs/monitor.jsonl
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const TARGET_URL = process.env.XZ_MONITOR_URL || 'http://127.0.0.1:8080/api/health/detail';
const INTERVAL = Number(process.env.XZ_MONITOR_INTERVAL_MS || 30000);
const MEM_WARN_MB = Number(process.env.XZ_MEM_WARN_MB || 512);
const { sendAlert, WEBHOOK } = require('../src/alert');
/*
 * .chunks（分片上传目录）容量告警阈值：
 * 用百分比而不是绝对值 —— 服务器磁盘大小差很多，百分比能跨环境复用。
 * 超过 80% 推预警，超过 95% 推严重；实际还有 uploadChunked.sweep 的容量淘汰兜底，
 * 告警的意义是「让你在被迫淘汰用户正在传的文件之前先知道」。
 */
const CHUNKS_WARN_PCT = Number(process.env.XZ_CHUNKS_WARN_PCT || 80);
const CHUNKS_CRIT_PCT = Number(process.env.XZ_CHUNKS_CRIT_PCT || 95);
const LOG_FILE = process.env.XZ_MONITOR_LOG || path.join(__dirname, '..', 'logs', 'monitor.jsonl');

let lastUptime = null;
let lastGateRejected = 0;
let lastGateExceptions = 0;

function logLine(obj) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, JSON.stringify(obj) + '\n');
  } catch (e) {}
}

function probe() {
  return new Promise(function (resolve) {
    const u = new URL(TARGET_URL);
    const mod = u.protocol === 'https:' ? https : http;
    const t0 = Date.now();
    const req = mod.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search, method: 'GET', family: 4, timeout: 5000,
      /* 2026-11-20：明细字段已搬到 /api/health/detail，需要这个头才能拿到 capacity */
      headers: { 'x-health-token': String(process.env.XZ_HEALTH_TOKEN || '') },
    }, function (res) {
      let b = '';
      res.on('data', function (c) { b += c; });
      res.on('end', function () {
        let j = null;
        try { j = JSON.parse(b); } catch (e) {}
        resolve({ okHttp: res.statusCode === 200, latencyMs: Date.now() - t0, body: j });
      });
    });
    req.on('error', function (e) { resolve({ okHttp: false, error: e.message, latencyMs: Date.now() - t0 }); });
    req.on('timeout', function () { req.destroy(); resolve({ okHttp: false, error: 'timeout', latencyMs: Date.now() - t0 }); });
    req.end();
  });
}

/** 返回 { level, issues[] }；level: ok | warning | critical */
async function checkOnce() {
  const r = await probe();
  const issues = [];
  let level = 'ok';
  const data = (r.body && r.body.data) || {};
  let gateObs = null;

  function raise(lv, title, msg) {
    issues.push({ level: lv, title: title, message: msg });
    if (lv === 'critical') level = 'critical';
    else if (lv === 'warning' && level === 'ok') level = 'warning';
  }

  if (!r.okHttp || !r.body || r.body.code !== 0) {
    raise('critical', '健康检查失败', (r.error || ('HTTP ' + (r.body && r.body.code)) ||
      '无响应') + ' · ' + TARGET_URL + ' · ' + r.latencyMs + 'ms');
  } else {
    const cap = data.capacity || {};
    if (cap.level === 'critical') {
      raise('critical', '数据量越过严重红线',
        (cap.warnings || []).join('；') || ('每请求载入 ' + cap.snapshotRowsPerRequest + ' 行'));
    } else if (cap.level === 'warn') {
      raise('warning', '数据量接近架构上限',
        (cap.warnings || []).join('；') || ('每请求载入 ' + cap.snapshotRowsPerRequest + ' 行'));
    }
    const rss = Number(data.memoryMB || 0);
    if (rss > MEM_WARN_MB) {
      raise('warning', '进程内存偏高', 'RSS ' + rss + 'MB > 阈值 ' + MEM_WARN_MB + 'MB');
    }
    /*
     * .chunks（视频分片上传目录）容量水位。
     *
     * 为什么值得单独告警：续传窗口 24h，中途弃单的 .tmp 会占磁盘；
     * 虽然 uploadChunked.sweep 有容量淘汰兜底，但那会**删掉用户正在传的文件**。
     * 告警的意义是让你在被迫淘汰之前先知道，主动清或调大 XZ_CHUNKS_MAX_BYTES。
     */
    const ch = data.uploadChunks || {};
    const maxBytes = Number(ch.maxBytes || 0);
    const usedBytes = Number(ch.totalBytes || 0);
    if (maxBytes > 0 && usedBytes > 0) {
      const pct = Math.round((usedBytes / maxBytes) * 100);
      const detail = '分片上传目录已用 ' + (usedBytes / 1048576).toFixed(1) + 'MB / ' +
        (maxBytes / 1048576).toFixed(0) + 'MB（' + pct + '%），' +
        (ch.sessions || 0) + ' 个会话（活跃 ' + (ch.activeSessions || 0) +
        ' / 待清理 ' + (ch.expiredSessions || 0) + '）';
      if (pct >= CHUNKS_CRIT_PCT) {
        raise('critical', '分片上传目录快满', detail +
          '。再涨会被容量淘汰删掉正在传的文件，请立刻清理或调大 XZ_CHUNKS_MAX_BYTES');
      } else if (pct >= CHUNKS_WARN_PCT) {
        raise('warning', '分片上传目录偏满', detail + '。建议清理过期会话或调大 XZ_CHUNKS_MAX_BYTES');
      }
    }
    /*
     * 请求/上传闸门与写锁/资金锁：区分排队、拒绝、异常。
     * - queued/waiting 是当前深度；
     * - rejected 是累计拒绝（requestGate/uploadGate 排队超时、staticGate 拒绝、锁超时）；
     * - exceptions 是累计非业务异常（非 biz 异常/gate 内部错误）。
     * 拒绝/异常只在新增长时告警，避免累计值每个周期重复刷屏；当前排队则实时告警。
     */
    const rg = data.requestGate || {};
    const ug = data.uploadGate || {};
    const ugUpload = ug.upload || {};
    const ugTranscode = ug.transcode || {};
    const sg = data.staticGate || {};
    const wl = data.writeLock || {};
    const fl = data.fundLock || {};
    const gateQueued = [rg.queued, ugUpload.queued, ugTranscode.queued, wl.waiting, fl.waiting]
      .reduce(function (a, b) { return a + Number(b || 0); }, 0);
    const gateRejected = [rg.rejected, ugUpload.rejected, ugTranscode.rejected, sg.rejected, wl.timeouts, fl.timeouts]
      .reduce(function (a, b) { return a + Number(b || 0); }, 0);
    const gateExceptions = [rg.exceptions, ugUpload.exceptions, ugTranscode.exceptions, wl.exceptions, fl.exceptions]
      .reduce(function (a, b) { return a + Number(b || 0); }, 0);
    if (gateQueued > 0) {
      raise('warning', '请求/上传闸门排队',
        'queued=' + gateQueued + '（request=' + Number(rg.queued || 0) +
        ' upload=' + Number(ugUpload.queued || 0) + ' transcode=' + Number(ugTranscode.queued || 0) +
        ' writeLock=' + Number(wl.waiting || 0) + ' fundLock=' + Number(fl.waiting || 0) + '）');
    }
    if (gateRejected > lastGateRejected) {
      raise('warning', '请求/上传闸门发生拒绝',
        '累计 rejected=' + gateRejected + '（request=' + Number(rg.rejected || 0) +
        ' upload=' + Number(ugUpload.rejected || 0) + ' transcode=' + Number(ugTranscode.rejected || 0) +
        ' static=' + Number(sg.rejected || 0) + ' writeLockTimeout=' + Number(wl.timeouts || 0) +
        ' fundLockTimeout=' + Number(fl.timeouts || 0) + '）');
    }
    if (gateExceptions > lastGateExceptions) {
      raise('warning', '请求/上传闸门发生异常',
        '累计 exceptions=' + gateExceptions + '（request=' + Number(rg.exceptions || 0) +
        ' upload=' + Number(ugUpload.exceptions || 0) + ' transcode=' + Number(ugTranscode.exceptions || 0) +
        ' writeLock=' + Number(wl.exceptions || 0) + ' fundLock=' + Number(fl.exceptions || 0) + '）');
    }
    lastGateRejected = gateRejected;
    lastGateExceptions = gateExceptions;
    gateObs = { queued: gateQueued, rejected: gateRejected, exceptions: gateExceptions };

    if (process.env.NODE_ENV === 'production' && data.wxLogin === 'demo-openid') {
      raise('critical', '生产仍在用演示登录', '微信 appid/secret 未配置，用户身份可伪造');
    }
    const up = Number(data.uptimeSec || 0);
    if (lastUptime !== null && up < lastUptime - 5) {
      raise('warning', '服务发生重启', 'uptime 从 ' + lastUptime + 's 降到 ' + up + 's');
    }
    lastUptime = up;
  }

  const record = {
    at: new Date().toISOString(), level: level, latencyMs: r.latencyMs,
    rssMB: data.memoryMB, heapMB: data.heapUsedMB,
    uploadChunks: data.uploadChunks,
    gates: gateObs,
    capacityLevel: (data.capacity || {}).level,
    snapshotRows: (data.capacity || {}).snapshotRowsPerRequest,
    uptimeSec: data.uptimeSec, issues: issues.map(function (i) { return i.title; }),
  };
  logLine(record);

  console.log('[' + new Date().toLocaleString('zh-CN') + '] 探活 ' + r.latencyMs + 'ms · ' +
    level + ' · RSS ' + (data.memoryMB || '-') + 'MB · 快照 ' +
    ((data.capacity || {}).snapshotRowsPerRequest || '-') + ' 行');
  for (let i = 0; i < issues.length; i++) {
    await sendAlert(issues[i].title, issues[i].message, issues[i].level);
  }
  return { level: level, issues: issues, record: record };
}

async function main() {
  if (TARGET_URL.indexOf('/api/health/detail') > -1 && !String(process.env.XZ_HEALTH_TOKEN || '').trim()) {
    console.warn('[ops_monitor] 目标是 /api/health/detail，但未配置 XZ_HEALTH_TOKEN；服务端会返回 401');
  }
  const once = process.argv.indexOf('--once') > -1;
  const daemon = process.argv.indexOf('--daemon') > -1;
  if (!once && !daemon) {
    console.log('用法：node tools/ops_monitor.js --once | --daemon');
    console.log('监控目标：' + TARGET_URL + '；告警：' + (WEBHOOK ? '已配置' : '未配置（只打印）'));
    const r = await checkOnce();
    process.exitCode = r.level === 'critical' ? 1 : 0;
    return;
  }
  if (once) {
    const r = await checkOnce();
    process.exitCode = r.level === 'critical' ? 1 : 0;
    return;
  }
  console.log('监控常驻启动：间隔 ' + INTERVAL + 'ms · 目标 ' + TARGET_URL +
    ' · 告警 ' + (WEBHOOK ? '已配置' : '未配置（只打印）'));
  const daemonLock = require('./daemon_lock').acquire('ops_monitor.daemon');
  process.on('exit', daemonLock.release);
  (async function loop() {
    while (true) {
      try { await checkOnce(); } catch (e) { console.error('[monitor] 检查异常：' + e.message); }
      await new Promise(function (res) { setTimeout(res, INTERVAL); });
    }
  })();
}

if (require.main === module) main().catch(function (e) {
  console.error('监控启动失败：' + e.message);
  process.exitCode = 1;
});

module.exports = { sendAlert: sendAlert, checkOnce: checkOnce };

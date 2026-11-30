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
const WEBHOOK = process.env.XZ_ALERT_WEBHOOK || '';
const COOLDOWN = Number(process.env.XZ_ALERT_COOLDOWN_MS || 300000);
const FORMAT = process.env.XZ_ALERT_FORMAT || 'wecom';
/*
 * .chunks（分片上传目录）容量告警阈值：
 * 用百分比而不是绝对值 —— 服务器磁盘大小差很多，百分比能跨环境复用。
 * 超过 80% 推预警，超过 95% 推严重；实际还有 uploadChunked.sweep 的容量淘汰兜底，
 * 告警的意义是「让你在被迫淘汰用户正在传的文件之前先知道」。
 */
const CHUNKS_WARN_PCT = Number(process.env.XZ_CHUNKS_WARN_PCT || 80);
const CHUNKS_CRIT_PCT = Number(process.env.XZ_CHUNKS_CRIT_PCT || 95);
const LOG_FILE = process.env.XZ_MONITOR_LOG || path.join(__dirname, '..', 'logs', 'monitor.jsonl');

const lastAlertAt = {};

/**
 * 级别 → 中文标签（给人看的告警文案用中文，机器可读的 `level` 字段仍是原值）。
 * 钉钉/企微里「CRITICAL」不如「严重」一眼可辨。
 */
const LEVEL_ZH = { critical: '严重', warning: '预警', info: '提示' };
function levelLabel(level) {
  return LEVEL_ZH[String(level || '').toLowerCase()] || String(level || '').toUpperCase();
}
let lastUptime = null;

function logLine(obj) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, JSON.stringify(obj) + '\n');
  } catch (e) {}
}

function post(url, payload) {
  return new Promise(function (resolve) {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const body = JSON.stringify(payload);
    const req = mod.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search, method: 'POST', family: 4, timeout: 5000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, function (res) {
      res.on('data', function () {});
      res.on('end', function () { resolve(res.statusCode >= 200 && res.statusCode < 300); });
    });
    req.on('error', function () { resolve(false); });
    req.on('timeout', function () { req.destroy(); resolve(false); });
    req.write(body);
    req.end();
  });
}

/** 导出给 ops_backup.js 复用：带冷却的告警发送 */
function sendAlert(title, message, level) {
  level = level || 'warning';
  const now = Date.now();
  const line = '[' + levelLabel(level) + '] ' + title + '：' + message;
  console.log(line);
  if (!WEBHOOK) return Promise.resolve(false);
  if (lastAlertAt[title] && now - lastAlertAt[title] < COOLDOWN) {
    console.log('  （冷却中，跳过发送）');
    return Promise.resolve(false);
  }
  lastAlertAt[title] = now;
  const text = '【乡助优选·' + levelLabel(level) + '】' + title + '\n' + message +
    '\n时间：' + new Date().toLocaleString('zh-CN');
  /*
   * 三种格式：
   *   wecom    企业微信群机器人（默认）—— msgtype:text
   *   dingtalk 钉钉自定义机器人 —— msgtype:markdown（钉钉渲染更好看，标题进卡片标题）
   *   generic  自建系统 / 其它 webhook —— 三个字段平铺
   * 钉钉其实也吃 wecom 那种 text 结构（两者 text 载荷同形），
   * 单独给 markdown 是为了让告警在钉钉里有标题加粗、换行不丢。
   */
  const payload = FORMAT === 'generic'
    ? { title: title, text: text, level: level }
    : FORMAT === 'dingtalk'
      ? {
          msgtype: 'markdown',
          markdown: {
            title: title,
            text: '### 【乡助优选·' + levelLabel(level) + '】' + title + '\n\n' +
              message + '\n\n> 时间：' + new Date().toLocaleString('zh-CN'),
          },
        }
      : { msgtype: 'text', text: { content: text } };
  return post(WEBHOOK, payload).then(function (okFlag) {
    console.log('  告警' + (okFlag ? '已发送' : '发送失败（检查 webhook）'));
    return okFlag;
  });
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

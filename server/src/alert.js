/**
 * 带冷却的告警发送（运维监控/清理任务共用）。
 *
 * 从 tools/ops_monitor.js 抽出，避免 src 业务代码反向依赖 tools。
 */
const http = require('http');
const https = require('https');

const WEBHOOK = process.env.XZ_ALERT_WEBHOOK || '';
const COOLDOWN = Number(process.env.XZ_ALERT_COOLDOWN_MS || 300000);
const FORMAT = process.env.XZ_ALERT_FORMAT || 'wecom';
const lastAlertAt = {};

const LEVEL_ZH = { critical: '严重', warning: '预警', info: '提示' };
function levelLabel(level) {
  return LEVEL_ZH[String(level || '').toLowerCase()] || String(level || '').toUpperCase();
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

module.exports = { sendAlert: sendAlert, WEBHOOK: WEBHOOK };

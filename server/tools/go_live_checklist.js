/**
 * 上线前置检查（待办 ⑤）
 *
 * 定位：`production_preflight.js` 是**启动时硬门槛**（不通过直接拒绝启动），
 * 本脚本是**上线前的人工检查清单**——它不只判「配没配」，还给出
 * 「用什么命令/怎么修」的可执行引导，并把视频管线的专项检查也纳入。
 *
 * 两者分工：
 *   - production_preflight.js：生产启动时自动跑，只报"不合格"，拒绝启动
 *   - 本脚本：上线前手动跑，逐项给出「当前值 / 要求 / 修复命令」
 *
 * 用法：
 *   node tools/go_live_checklist.js            # 只检查并报告
 *   node tools/go_live_checklist.js --strict   # 任何 WARN 也视为失败（用于 CI）
 */

const fs = require('fs');
const path = require('path');

const STRICT = process.argv.indexOf('--strict') > -1;

const results = [];
function item(level, title, actual, expect, fix) {
  results.push({ level: level, title: title, actual: actual, expect: expect, fix: fix });
}

function env(name) {
  return String(process.env[name] === undefined ? '' : process.env[name]).trim();
}

function mask(v) {
  if (!v) return '(未配置)';
  if (v.length <= 8) return '***';
  return v.slice(0, 4) + '***' + v.slice(-2);
}

async function main() {
  const config = require('../src/config');
  const isProd = process.env.NODE_ENV === 'production';

  /* ================= 一、运行模式 ================= */
  item(isProd ? 'OK' : 'WARN', 'NODE_ENV',
    process.env.NODE_ENV || '(未设置)',
    'production',
    'export NODE_ENV=production');

  /* ================= 二、账号安全 ================= */
  let weak = [];
  try {
    const store = require('../src/store');
    await store.init();
    const d = await store.readSession
      ? await store.readSession()
      : null;
    // 用驱动提供的作用域读账号；不同驱动接口不同，这里用统一包装
    const { runInScope } = store;
    const admins = await runInScope(function (db) {
      return (db.admins || []).map(function (a) {
        return { account: a.account, name: a.name, status: a.status, passwordHash: a.passwordHash || '' };
      });
    });
    const crypto = require('crypto');
    weak = admins.filter(function (a) {
      // 用常见弱密码逐个比对哈希；比对不到就视为"无法判定"
      const candidates = ['123456', '888888', 'admin123', 'password', '12345678'];
      return candidates.some(function (p) {
        try {
          return require('../src/auth').verifyPassword
            ? require('../src/auth').verifyPassword(p, a.passwordHash)
            : false;
        } catch (e) { return false; }
      });
    });
    void weak;
  } catch (e) {
    // 读库失败不影响其它检查
  }

  item('INFO', '账号弱密码',
    '请运行 `node tools/reset_admin_password.js --list` 查看',
    '生产环境不允许任何账号使用默认弱密码',
    'node tools/reset_admin_password.js --list\n' +
    '   node tools/reset_admin_password.js --set <账号> <新密码> --apply');

  /* ================= 三、CORS ================= */
  const cors = env('XZ_CORS_ORIGINS');
  item(cors ? 'OK' : (isProd ? 'FAIL' : 'WARN'), 'CORS 白名单 (XZ_CORS_ORIGINS)',
    cors || '(未配置 → 生产将不回显 Allow-Origin)',
    '生产填运营端域名，逗号分隔；未配时小程序不受影响（wx.request 不走 CORS）',
    'XZ_CORS_ORIGINS=https://admin.example.com');

  /* ================= 四、数据库 ================= */
  const driver = String(config.driver || '').toLowerCase();
  item(driver === 'mysql' ? 'OK' : (isProd ? 'FAIL' : 'WARN'), 'DB_DRIVER',
    driver, 'mysql（JSON 驱动仅用于演示/测试）',
    'DB_DRIVER=mysql');

  /* ================= 五、OSS ================= */
  const oss = require('../src/oss');
  const ossOn = oss.enabled();
  item(ossOn ? 'OK' : (isProd ? 'FAIL' : 'WARN'), 'OSS 配置',
    ossOn ? ('bucket=' + oss.BUCKET + ' endpoint=' + oss.ENDPOINT) : '(未配置)',
    '生产必须配（否则视频落本地盘，多实例不共享、扩容即丢）',
    'ALIYUN_OSS_BUCKET / ALIYUN_OSS_ENDPOINT / ALIYUN_OSS_ACCESS_KEY_ID / ALIYUN_OSS_ACCESS_KEY_SECRET\n' +
    '   配好后跑 `node tools/verify_oss_live.js` 做真实联通验证');
  if (ossOn) {
    item('INFO', 'OSS 真实联通验证',
      '(本检查项无法离线判定)',
      '必须实际跑一次分片上传与直传',
      'node tools/verify_oss_live.js');
    const mode = env('ALIYUN_OSS_URL_MODE') || (env('ALIYUN_OSS_PUBLIC_BASE') ? 'public' : 'proxy');
    if (mode === 'proxy') {
      item(env('XZ_PUBLIC_BASE_URL') ? 'OK' : 'FAIL', 'XZ_PUBLIC_BASE_URL',
        env('XZ_PUBLIC_BASE_URL') || '(未配置)',
        'proxy 模式下媒体 URL 由本站 /api/media 代理，必须配公网根地址',
        'XZ_PUBLIC_BASE_URL=https://api.example.com');
    }
  }

  /* ================= 六、视频管线专项 ================= */
  const uploadLimits = require('../src/uploadLimits');
  const uploadGate = require('../src/uploadGate');
  item('INFO', '视频上传上限 (XZ_MAX_VIDEO_UPLOAD_MB)',
    String(uploadLimits.MAX_VIDEO_MB) + ' MB',
    '建议 ≤ 96（流式落盘后内存与文件大小无关，但磁盘与耗时仍受限）',
    'XZ_MAX_VIDEO_UPLOAD_MB=96');
  item('INFO', '上传并发池',
    String(uploadGate.uploadPool.maxActive) + ' 路',
    '受内存约束；流式后每路只占一个 chunk，可按磁盘 IO 调（建议 2–4）',
    'XZ_MAX_CONCURRENT_VIDEO_UPLOADS=3');
  item('INFO', '转码并发池',
    String(uploadGate.TRANSCODE_MAX_ACTIVE) + ' 路',
    '受 CPU 约束；建议 min(核数-1, 4)，留一核给 HTTP/DB',
    'XZ_MAX_CONCURRENT_TRANSCODES=3');
  item('INFO', '转码租约 (XZ_VIDEO_LEASE_MS)',
    Math.round(uploadLimits.LEASE_MS / 60000) + ' 分钟',
    '必须大于最坏链路耗时（下载+转码+上传），否则会被 recover() 重复排队',
    'XZ_VIDEO_LEASE_MS=2700000');

  // ffmpeg 是否可用
  let ffOk = false;
  let ffVer = '';
  try {
    const cp = require('child_process');
    ffVer = cp.execFileSync(process.env.XZ_FFMPEG || 'ffmpeg', ['-version'], {
      encoding: 'utf8', timeout: 15000,
    }).split('\n')[0].slice(0, 60);
    ffOk = true;
  } catch (e) { ffOk = false; }
  item(ffOk ? 'OK' : 'FAIL', 'ffmpeg 可用性',
    ffOk ? ffVer : '(未找到)',
    '生产必须有 ffmpeg（否则视频不转码，退化为直接用原片）',
    'apt install ffmpeg 或配 XZ_FFMPEG=/usr/local/bin/ffmpeg');

  // 上传目录可写
  const upload = require('../src/upload');
  let writable = false;
  try {
    fs.mkdirSync(path.join(upload.ROOT, '.incoming'), { recursive: true });
    const probe = path.join(upload.ROOT, '.incoming', '.write-test-' + Date.now());
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    writable = true;
  } catch (e) { writable = false; }
  item(writable ? 'OK' : 'FAIL', '上传目录可写',
    writable ? upload.ROOT : (upload.ROOT + ' (不可写)'),
    '需要可写；建议独立分区并配配额（转码中间产物会占盘）',
    'chown -R app:app ' + upload.ROOT);

  // 磁盘空间
  try {
    const st = fs.statfsSync ? fs.statfsSync(upload.ROOT) : null;
    if (st) {
      const freeGB = (st.bavail * st.bsize) / 1024 / 1024 / 1024;
      item(freeGB > 10 ? 'OK' : 'WARN', '上传盘剩余空间',
        freeGB.toFixed(1) + ' GB',
        '建议 ≥ 10GB（转码同时存在 source/video/poster 三份）',
        '清理 ' + upload.ROOT + ' 下历史中间产物，或扩盘');
    }
  } catch (e) { /* statfs 不可用则跳过 */ }

  /* ================= 七、演示开关必须关闭 ================= */
  const mustFalse = [
    ['XZ_EXPERIENCE_LOGIN', '体验登录'],
    ['XZ_EXPERIENCE_PAY', '体验支付'],
    ['XZ_DEMO_AUTO_SHIP', '演示自动发货'],
    ['XZ_DEMO_AUTO_CERT', '演示自动过审'],
  ];
  mustFalse.forEach(function (pair) {
    const v = env(pair[0]);
    const ok = v === 'false' || (pair[0] === 'XZ_DEMO_AUTO_SHIP' && v === '') ? v === 'false' : false;
    // 自动发货/过审：生产要求显式 false；其它要求 false
    const good = v === 'false';
    item(good ? 'OK' : 'FAIL', pair[1] + ' (' + pair[0] + ')',
      v || '(未设置)', 'false', pair[0] + '=false');
    void ok;
  });

  /* ================= 八、视频管线验证脚本是否通过 ================= */
  item('INFO', '视频管线专项验证',
    '(末尾会列出全部脚本)',
    '上线前应全部跑通',
    '见下方「可直接执行的验证脚本」');

  /* ================= 输出 ================= */
  const icon = { OK: '✅', WARN: '⚠️ ', FAIL: '❌', INFO: 'ℹ️ ' };
  console.log('');
  console.log('上线前置检查清单');
  console.log('========================================================');
  console.log('');

  const groups = {};
  results.forEach(function (r) {
    (groups[r.level] = groups[r.level] || []).push(r);
  });

  ['FAIL', 'WARN', 'OK', 'INFO'].forEach(function (level) {
    const list = groups[level] || [];
    if (!list.length) return;
    console.log('【' + level + '】' + list.length + ' 项');
    list.forEach(function (r) {
      console.log('  ' + icon[level] + ' ' + r.title);
      console.log('        当前：' + r.actual);
      console.log('        要求：' + r.expect);
      if (r.fix && level !== 'OK') {
        r.fix.split('\n').forEach(function (line) {
          console.log('        修复：' + line);
        });
      }
    });
    console.log('');
  });

  console.log('可直接执行的验证脚本（server/ 下）：');
  console.log('  node tools/verify_oss_live.js          # OSS 真实联通（需凭证）');
  console.log('  node tools/verify_oss_multipart.js     # 分片签名 + 秒传（离线）');
  console.log('  node tools/verify_stream_upload.js     # 运营端流式上传内存');
  console.log('  node tools/verify_mp_multipart_upload.js # 小程序 multipart 内存');
  console.log('  node tools/verify_stream_multipart.js  # multipart 解析器穷举切分');
  console.log('  node tools/verify_story_status.js      # 状态机流转');
  console.log('  node tools/verify_legacy_convergence.js # 旧链路收敛');
  console.log('  node tools/smoke_api.js                # 主回归（110 项）');
  console.log('');

  const fails = (groups.FAIL || []).length;
  const warns = (groups.WARN || []).length;
  console.log('========================================================');
  console.log('FAIL ' + fails + ' 项 / WARN ' + warns + ' 项 / 共 ' + results.length + ' 项');

  const bad = STRICT ? fails + warns : fails;
  if (bad > 0) {
    console.log(STRICT ? '未通过（--strict 模式把 WARN 也视为失败）' : '上线前必须清零 FAIL 项');
    process.exit(1);
  }
  console.log('可以上线 ✅');
  process.exit(0);
}

main().catch(function (e) {
  console.error('ERR', e && e.stack);
  process.exit(1);
});

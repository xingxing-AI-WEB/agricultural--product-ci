/**
 * 媒体存储配置诊断（上线前 / 改配置后跑一次）
 *
 *   node tools/check_media_config.js
 *   node tools/check_media_config.js --key=story-videos/7/video.mp4
 *   node tools/check_media_config.js --curl            # 顺带实测本机 /api/media 是否 302
 *
 * 只读，不改任何配置与数据。
 *
 * 背景：私有桶（URL_MODE=proxy）下媒体地址是
 *   {XZ_PUBLIC_BASE_URL}/api/media?key=xxx
 * 这是后端代理接口，不是 OSS 地址。填成 OSS Endpoint 或 CDN 域名不会报错，
 * 只会在小程序端白屏 —— 本脚本就是把这种错误在部署前摆到明面上。
 */

const http = require('http');
const https = require('https');

function env(name) {
  return String(process.env[name] || '').trim();
}

const args = process.argv.slice(2).filter(function (a) { return a.indexOf('--') === 0; });
const wantCurl = args.indexOf('--curl') > -1;
const keyArg = (function () {
  const hit = args.find(function (a) { return a.indexOf('--key=') === 0; });
  return hit ? hit.slice('--key='.length) : 'story-videos/7/video.mp4';
})();

let pass = 0;
let fail = 0;

function ok(msg) { pass++; console.log('  [OK]   ' + msg); }
function bad(msg) { fail++; console.log('  [FAIL] ' + msg); }
function warn(msg) { console.log('  [WARN] ' + msg); }
function info(msg) { console.log('         ' + msg); }

function line(title) {
  console.log('\n' + title);
  console.log('-'.repeat(66));
}

// 必须先 require config：它负责把 .env 注入 process.env。
// oss.js 在模块加载时就读取环境变量，顺序反了会读到空值。
try {
  require('../src/config');
} catch (e) {
  console.error('加载配置失败：' + e.message);
  process.exit(1);
}

// 需要 .env 生效：尽量按项目的加载方式读
let oss;
try {
  oss = require('../src/oss');
} catch (e) {
  console.error('加载 src/oss.js 失败：' + e.message);
  process.exit(1);
}

const BUCKET = env('ALIYUN_OSS_BUCKET');
const ENDPOINT = env('ALIYUN_OSS_ENDPOINT');
const PUBLIC_BASE = env('ALIYUN_OSS_PUBLIC_BASE');
const APP_ORIGIN = env('XZ_PUBLIC_BASE_URL');
const URL_MODE = (env('ALIYUN_OSS_URL_MODE') || (PUBLIC_BASE ? 'public' : 'proxy')).toLowerCase();

console.log('========================================================');
console.log(' 乡善集 · 媒体存储配置诊断');
console.log('========================================================');

// ---------------- 1. 基础配置 ----------------
line('1. 基础配置');
info('ALIYUN_OSS_BUCKET          = ' + (BUCKET || '(空)'));
info('ALIYUN_OSS_ENDPOINT        = ' + (ENDPOINT || '(空)'));
info('ALIYUN_OSS_URL_MODE        = ' + URL_MODE);
info('ALIYUN_OSS_PUBLIC_BASE     = ' + (PUBLIC_BASE || '(空)'));
info('XZ_PUBLIC_BASE_URL         = ' + (APP_ORIGIN || '(空)'));

if (oss.enabled()) {
  ok('OSS 已启用（Bucket/Endpoint/AccessKey 齐全），上传将走对象存储');
} else {
  warn('OSS 未启用 → 上传会回退本地 /uploads，媒体地址是相对路径');
  info('若生产本该用 OSS，请检查 ALIYUN_OSS_BUCKET / ENDPOINT / ACCESS_KEY_ID / ACCESS_KEY_SECRET');
}

// ---------------- 2. 关键校验 ----------------
line('2. 配置校验');

if (URL_MODE === 'public') {
  const base = PUBLIC_BASE || ('https://' + BUCKET + '.' + ENDPOINT);
  ok('public 模式：媒体直接走公开域名 ' + base);
  if (!PUBLIC_BASE) {
    warn('未配置 ALIYUN_OSS_PUBLIC_BASE，将直连 OSS 原生域名');
    info('该域名需加入小程序 downloadFile 合法域名，且 Bucket 必须公共读');
  } else {
    ok('公开域名（CDN）已配置，Bucket 可为私有桶 + CDN 回源鉴权');
  }
  if (APP_ORIGIN && PUBLIC_BASE && APP_ORIGIN !== PUBLIC_BASE.replace(/\/+$/, '')) {
    warn('XZ_PUBLIC_BASE_URL 与公开域名不一致；public 模式下它只用于解析相对地址，一般不参与拼接');
  }
} else {
  // proxy 模式：XZ_PUBLIC_BASE_URL 是硬依赖（OSS 未启用时只是本地兜底，降级为提示）
  const ossOn = oss.enabled();
  if (!APP_ORIGIN) {
    if (ossOn) {
      bad('XZ_PUBLIC_BASE_URL 未配置');
      info('后果：媒体地址变成 /api/media?key=... 相对路径');
      info('      · 运营端（与后端同域）能显示');
      info('      · 小程序正式版无法解析 → 图片视频全部加载失败');
      info('应填：后端 API 公网域名，例如 https://xsj.xingxingjob.com');
    } else {
      warn('XZ_PUBLIC_BASE_URL 未配置（当前 OSS 未启用，媒体走本地 /uploads 相对路径）');
      info('本地开发可接受：小程序 utils/util.absoluteUrl 会自动补 config.baseUrl');
      info('一旦启用 OSS 私有桶，必须填后端 API 公网域名');
    }
  } else if (/aliyuncs\.com|myqcloud\.com/i.test(APP_ORIGIN)) {
    bad('XZ_PUBLIC_BASE_URL 填成了存储域名：' + APP_ORIGIN);
    info('该变量拼的是后端代理接口 {域名}/api/media?key=...');
    info('OSS 上不存在 /api/media 路径 → 全部 404');
    info('要 CDN 直链请改填 ALIYUN_OSS_PUBLIC_BASE 并设 ALIYUN_OSS_URL_MODE=public');
  } else if (!/^https:\/\//i.test(APP_ORIGIN)) {
    bad('XZ_PUBLIC_BASE_URL 不是 HTTPS：' + APP_ORIGIN);
    info('小程序正式版禁止 HTTP 资源，图片视频会被拦截');
  } else {
    try {
      const u = new URL(APP_ORIGIN);
      if (u.pathname !== '/' || u.search || u.hash || u.username || u.password) {
        bad('XZ_PUBLIC_BASE_URL 必须是站点根域名（不含路径、查询或账号信息）：' + APP_ORIGIN);
        info('实际会拼成 ' + APP_ORIGIN + '/api/media?key=...');
      } else {
        ok('XZ_PUBLIC_BASE_URL 形态正确（后端公网域名）：' + APP_ORIGIN);
      }
    } catch (e) {
      bad('XZ_PUBLIC_BASE_URL 不是合法 URL：' + APP_ORIGIN);
    }
  }

  if (oss.enabled() && !APP_ORIGIN) {
    info('补充：小程序端 utils/util.absoluteUrl 有 http 判断，相对路径会自动补 config.baseUrl，');
    info('      看似能兜住，但运营端若部署在独立域名就会打到错误的域名上，仍应显式配置。');
  }
}

// ---------------- 3. 实际生成的地址 ----------------
line('3. 实际生成的媒体地址');
let mediaUrl = '';
try {
  mediaUrl = oss.urlFor(keyArg);
  info('对象 Key : ' + keyArg);
  info('媒体 URL : ' + mediaUrl);
  info('对象直链 : ' + oss.objectUrl(keyArg));
  if (URL_MODE !== 'public') {
    info('访问链路 : 客户端 → ' + (APP_ORIGIN || '(相对路径)') + '/api/media → 302 → OSS 签名直链（有效期 6 小时）');
  }
} catch (e) {
  bad('生成媒体地址失败：' + e.message);
}

try {
  const signed = oss.signedGetUrl(keyArg, 60);
  ok('签名地址可生成（说明 AccessKey/Secret 可用于签发）');
  info('签名样例（60 秒有效）：' + signed.slice(0, 120) + '...');
} catch (e) {
  warn('签名地址生成失败：' + e.message);
}

// ---------------- 4. 实测 /api/media（可选） ----------------
line('4. 实测本机 /api/media（发送 HEAD 请求）');
if (!wantCurl) {
  info('加 --curl 参数可实测。服务器上建议：');
  info('  curl -sI "' + (APP_ORIGIN || 'https://你的域名') + '/api/media?key=' + encodeURIComponent(keyArg) + '"');
  info('期望：302 + Location 指向 oss-*.aliyuncs.com；若 404 说明 key 不存在或 OSS 未启用');
} else {
  const port = Number(env('PORT') || 8080);
  const path = '/api/media?key=' + encodeURIComponent(keyArg);
  info('请求 http://127.0.0.1:' + port + path);
  const req = http.request({ host: '127.0.0.1', port: port, path: path, method: 'HEAD', timeout: 5000 }, function (res) {
    info('HTTP ' + res.statusCode + (res.headers.location ? '  → ' + res.headers.location.slice(0, 110) + '...' : ''));
    if (res.statusCode === 302 && /aliyuncs\.com|myqcloud\.com/i.test(String(res.headers.location || ''))) {
      ok('代理链路正常：后端 302 到 OSS 签名直链');
    } else if (res.statusCode === 404) {
      warn('404：对象不存在或 OSS 未启用（本地开发常见，不代表配置错）');
    } else if (res.statusCode === 200) {
      ok('直接返回 200（可能是本地静态文件或 CDN 直连）');
    } else {
      bad('非预期状态码 ' + res.statusCode);
    }
    finish();
  });
  req.on('error', function (e) {
    warn('本机服务未启动或无响应（' + e.code + '），跳过实测');
    finish();
  });
  req.on('timeout', function () { req.destroy(); });
  req.end();
}

function finish() {
  line('结论');
  if (fail === 0) {
    console.log('  配置检查通过：' + pass + ' 项 OK');
    console.log('  仍需真机验证：小程序 image / video 是否正常渲染（见 docs 说明）');
  } else {
    console.log('  发现 ' + fail + ' 处必须修正的配置错误，修正后重新运行本脚本');
  }
  console.log('');
  process.exit(fail === 0 ? 0 : 1);
}

if (!wantCurl) finish();

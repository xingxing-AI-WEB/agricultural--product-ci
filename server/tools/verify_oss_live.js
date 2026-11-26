/**
 * OSS 真实联通性验证（待办 ④）
 *
 * 为什么需要这个脚本：
 *   P2 的分片上传、直传凭证、秒传都已经写完，但本机没有 ALIYUN_OSS_* 凭证，
 *   只做了「签名串构造」的离线单测。**签名串正确 ≠ OSS 接受**：
 *   V1 签名的坑（子资源没参与 CanonicalizedResource、Content-Type 参与签名、
 *   x-oss- 头的大小写、bucket 与 endpoint 的 region 不匹配）只有真正打到 OSS
 *   才会暴露。上线前必须跑一次这个脚本。
 *
 * 它做什么（每一步独立报告，失败即停并给出可操作提示）：
 *   1) 检查环境变量是否齐全
 *   2) 单 PUT 小对象（走 oss.putFile 的流式体）
 *   3) 分片上传 > 5MB 对象（走 ossMultipart.putFileMultipart，验证
 *      InitiateMultipartUpload / UploadPart / CompleteMultipartUpload 三个签名）
 *   4) HEAD 校验对象存在与大小（秒传与直传回执依赖它）
 *   5) 生成直传凭证（policy + signature）并用它真实上传一次，
 *      证明客户端直传路径可用
 *   6) 删除全部测试对象（不留垃圾计费）
 *
 * 用法：
 *   # 在 server/ 下，先配好环境变量（或在 .env 里）
 *   ALIYUN_OSS_BUCKET=xxx ALIYUN_OSS_ENDPOINT=oss-cn-hangzhou.aliyuncs.com \
 *   ALIYUN_OSS_ACCESS_KEY_ID=xxx ALIYUN_OSS_ACCESS_KEY_SECRET=xxx \
 *   node tools/verify_oss_live.js
 *
 *   可选：ALIYUN_OSS_PUBLIC_BASE（公有读时配）、ALIYUN_OSS_URL_MODE=public|proxy
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const oss = require('../src/oss');
const ossMultipart = require('../src/ossMultipart');

const PREFIX = '__verify__/' + Date.now().toString(36) + '/';
const created = [];   // 记录创建过的 key，最后统一清理
let pass = 0;
let fail = 0;

function check(ok, label, detail) {
  if (ok) { pass++; console.log('  [PASS] ' + label); }
  else { fail++; console.log('  [FAIL] ' + label + (detail ? ' → ' + detail : '')); }
}

function say(msg) { console.log(msg); }

/** 生成指定大小的随机文件（不可压缩，避免被 OSS 压缩影响大小校验） */
function makeFile(sizeBytes) {
  const p = path.join(os.tmpdir(), 'xz-oss-verify-' + sizeBytes + '.bin');
  if (!fs.existsSync(p) || fs.statSync(p).size !== sizeBytes) {
    fs.writeFileSync(p, crypto.randomBytes(sizeBytes));
  }
  return p;
}

/** 用直传 policy 真实上传一次（模拟浏览器/小程序表单直传） */
async function uploadWithPolicy(policyInfo, filePath) {
  const buf = fs.readFileSync(filePath);
  const form = new FormData();
  // 字段顺序不敏感，但 key / policy / signature / OSSAccessKeyId 必须齐
  form.append('key', policyInfo.key);
  form.append('policy', policyInfo.policy);
  form.append('OSSAccessKeyId', policyInfo.accessKeyId);
  form.append('signature', policyInfo.signature);
  form.append('success_action_status', String(policyInfo.successActionStatus || 204));
  form.append('Content-Type', policyInfo.contentType);
  form.append('file', new Blob([buf], { type: policyInfo.contentType }), path.basename(filePath));

  const res = await fetch(policyInfo.host, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(5 * 60 * 1000),
  });
  const text = await res.text().catch(function () { return ''; });
  if (!res.ok) {
    throw new Error('直传失败(' + res.status + '): ' + String(text).replace(/\s+/g, ' ').slice(0, 400));
  }
  return true;
}

async function main() {
  say('');
  say('OSS 联通性验证');
  say('========================================================');

  /* ---------- 1) 环境检查 ---------- */
  say('① 环境变量');
  const missing = [];
  if (!oss.BUCKET) missing.push('ALIYUN_OSS_BUCKET');
  if (!oss.ACCESS_KEY_ID) missing.push('ALIYUN_OSS_ACCESS_KEY_ID');
  if (!oss.ACCESS_KEY_SECRET) missing.push('ALIYUN_OSS_ACCESS_KEY_SECRET');
  if (!process.env.ALIYUN_OSS_ENDPOINT) missing.push('ALIYUN_OSS_ENDPOINT（不配会默认 oss-cn-beijing，易与 bucket 区域不符）');

  if (!oss.enabled()) {
    say('');
    say('  未配置 OSS，脚本退出。');
    say('  需要在 server/.env 或环境变量里提供：');
    missing.forEach(function (m) { say('    - ' + m); });
    say('');
    say('  这是**预期行为**：本项目默认走本地 /uploads，只有生产才配 OSS。');
    say('  配好凭证后重跑本脚本即可完成上线前的真实联通验证。');
    process.exit(2);
  }
  check(true, 'OSS 已配置（bucket=' + oss.BUCKET + ' endpoint=' + oss.ENDPOINT + '）');
  if (missing.length) say('  提示：' + missing.join('；'));

  // 检查 endpoint 与 bucket 的 region 是否可能不匹配（最常见的 403 原因之一）
  if (oss.BUCKET && /\./.test(oss.BUCKET) && oss.ENDPOINT.indexOf('oss-') === 0) {
    say('  注意：bucket 名含点号，HTTPS 下可能有证书通配问题；如失败可换内网 endpoint 或改用 CNAME。');
  }

  /* ---------- 2) 单 PUT ---------- */
  say('② 单 PUT（小对象，验证基础签名）');
  const small = makeFile(64 * 1024);
  const smallKey = PREFIX + 'small.bin';
  try {
    const url = await ossMultipart.putFileMultipart(smallKey, small, 'application/octet-stream');
    created.push(smallKey);
    check(!!url, '小对象上传成功', url);
  } catch (e) {
    check(false, '小对象上传失败', String(e.message).slice(0, 400));
    say('');
    say('  常见原因：');
    say('   - AccessKey 无该 bucket 的写权限 / RAM 策略未授权');
    say('   - endpoint 与 bucket 所在 region 不一致（这是最常见的 403 SignatureDoesNotMatch）');
    say('   - 系统时间偏差超过 15 分钟（签名里的 Date 会失效）');
    process.exit(1);
  }

  /* ---------- 3) 分片上传 ---------- */
  say('③ 分片上传（> 5MB，验证三个 multipart 签名）');
  const bigSize = ossMultipart.PART_SIZE + 3 * 1024 * 1024; // 1 片 + 3MB，确保走 2 片
  const big = makeFile(bigSize);
  const bigKey = PREFIX + 'big.bin';
  let progressSeen = 0;
  try {
    const url = await ossMultipart.putFileMultipart(bigKey, big, 'application/octet-stream', {
      onProgress: function (p) { progressSeen = Math.max(progressSeen, p); },
    });
    created.push(bigKey);
    check(!!url, '分片上传成功（' + (bigSize / 1024 / 1024).toFixed(1) + 'MB，' +
      Math.ceil(bigSize / ossMultipart.PART_SIZE) + ' 片）', url);
    check(progressSeen === 100, '进度回调到 100%', String(progressSeen));
  } catch (e) {
    check(false, '分片上传失败', String(e.message).slice(0, 500));
    say('');
    say('  分片失败通常意味着：');
    say('   - CanonicalizedResource 没把 ?uploads / ?partNumber&uploadId 拼进去（签名 403）');
    say('   - bucket 未开启分片上传（极少见）或 AccessKey 缺 oss:AbortMultipartUpload');
    await cleanup();
    process.exit(1);
  }

  /* ---------- 4) HEAD 校验 ---------- */
  say('④ HEAD 校验（秒传与直传回执依赖）');
  try {
    const head = await ossMultipart.headObject(smallKey);
    check(head.exists, 'HEAD 能查到刚上传的小对象');
    check(head.size === fs.statSync(small).size, 'HEAD 返回大小与源文件一致',
      head.size + ' vs ' + fs.statSync(small).size);
    const missingHead = await ossMultipart.headObject(PREFIX + 'definitely-not-exists.bin');
    check(!missingHead.exists, '不存在的对象返回 exists=false（秒传不会误命中）');
  } catch (e) {
    check(false, 'HEAD 失败', String(e.message).slice(0, 300));
  }

  /* ---------- 5) 直传凭证 ---------- */
  say('⑤ 直传凭证（policy + signature，模拟客户端直传）');
  const directKey = PREFIX + 'direct.bin';
  const directFile = makeFile(128 * 1024);
  try {
    const policy = ossMultipart.createUploadPolicy(directKey, {
      maxBytes: 10 * 1024 * 1024,
      contentType: 'application/octet-stream',
      expireSeconds: 900,
    });
    check(!!policy.policy && !!policy.signature, 'policy / signature 已生成');
    await uploadWithPolicy(policy, directFile);
    created.push(directKey);
    check(true, '用直传凭证真实上传成功（字节不经过 Node）');
    const head = await ossMultipart.headObject(directKey);
    check(head.exists && head.size === fs.statSync(directFile).size,
      '直传后 HEAD 校验大小一致', head.size + ' vs ' + fs.statSync(directFile).size);
  } catch (e) {
    check(false, '直传失败', String(e.message).slice(0, 400));
    say('  提示：POST 表单直传要求 policy 里的 conditions 与实际字段严格匹配；');
    say('  若报 InvalidPolicyDocument，检查 content-length-range 与 $key 条件。');
  }

  /* ---------- 6) 清理 ---------- */
  await cleanup();

  say('');
  say('========================================================');
  if (fail === 0) {
    say('全部通过 ✅  共 ' + pass + ' 项——OSS 链路可用于生产');
  } else {
    say('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项——修好后再上线');
  }
  process.exit(fail === 0 ? 0 : 1);
}

async function cleanup() {
  say('⑥ 清理测试对象');
  let n = 0;
  for (const key of created) {
    try { await oss.remove(key); n++; } catch (e) { /* 尽力而为 */ }
  }
  say('  已清理 ' + n + '/' + created.length + ' 个对象（前缀 ' + PREFIX + '）');
}

main().catch(function (e) {
  console.error('ERR', e && e.stack);
  cleanup().finally(function () { process.exit(1); });
});

#!/usr/bin/env node
/**
 * 403 段错误码纪律检查（纯静态扫描，不起服务，毫秒级）。
 *
 * 背景：`40310` 曾同时表示「仅超管」「平台专属」「没确认店铺设置」等 12 种含义。
 * 小程序 `goods-list` 对 40310 做了「去设置店铺」的弹窗分支，只要再有第二个接口
 * 复用这个码，商家就会看到文不对题的提示。所以把「码的语义唯一」变成门禁，而不是纪律。
 *
 * 检查四件事：
 *   1. 源码里出现的 403 段码必须在本脚本登记表里（新码先登记再写）
 *   2. 40310 只允许出现在 routes/mp.merchant.js（语义 = 店铺设置未确认）
 *   3. 40308 / 40309 必须真实存在（防止有人「清理」时把权限码也删了）
 *   4. 每个用到的码都要在 docs/错误码表.md 里有字面量，文档不能腐化
 *
 * 用法：node server/tools/smoke_error_code_policy.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const SRC = path.join(ROOT, 'server/src');
const DOC = path.join(ROOT, 'docs/错误码表.md');

/** 403 段登记表：码 -> 语义（改这里必须同步 docs/错误码表.md） */
const REGISTERED = {
  40300: '媒体访问链接已失效',
  40301: '内置角色不可修改',
  40302: '通用无权限 / 业务上限',
  40303: '缺少代改权限',
  40304: '账号未绑定主体',
  40305: '商家专用接口被平台账号调用',
  40306: '店铺已停业',
  40307: '平台运营不得代商家发货',
  40308: '仅限超级管理员',
  40309: '平台运营专属操作',
  40310: '上架前需确认店铺设置',
  40311: '商家不得自行声明主体豁免 / 证照提交不合规',
  // 2026-11-30 P0：商家自捐拦截（loveValue.assertNotSelfDonation）。
  // 刻意不开 40310 的第二语义（遵守 2026-11-20 的收敛决策）：捐赠页只透传 message，
  // 不按码分支；40312 保持单一语义，将来 B 端复核页按码统计拦截事件不受干扰。
  40312: '主体风控拦截-禁止自捐（爱心捐赠）',
  40313: '爱心捐赠协议未同意',
};

/** 语义独占的码：只允许出现在这些文件里 */
const EXCLUSIVE = {
  40310: ['routes/mp.merchant.js'],
  40311: ['shopLicense.js'],
  40312: ['loveValue.js'],
};

let failed = 0;
function bad(msg) {
  failed += 1;
  console.error('[FAIL] ' + msg);
}

if (!fs.existsSync(DOC)) {
  bad('找不到 docs/错误码表.md，403 段码没有权威解释来源');
}

const docText = fs.existsSync(DOC) ? fs.readFileSync(DOC, 'utf8') : '';

function walk(dir, out) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach(function (e) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules') return;
      walk(p, out);
    } else if (/\.js$/.test(e.name)) {
      out.push(p);
    }
  });
  return out;
}

const files = walk(SRC, []);
/** 码 -> 出现位置列表 */
const hits = {};
const RE = /(?:bizError|fail)\(\s*(?:res\s*,\s*)?(\d{5})\b/g;

files.forEach(function (file) {
  const rel = path.relative(SRC, file).replace(/\\/g, '/');
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/);
  lines.forEach(function (line, i) {
    RE.lastIndex = 0;
    let m;
    while ((m = RE.exec(line)) !== null) {
      const code = Number(m[1]);
      if (code < 40300 || code > 40399) continue;
      (hits[code] = hits[code] || []).push(rel + ':' + (i + 1));
    }
  });
});

const used = Object.keys(hits).map(Number).sort();

used.forEach(function (code) {
  if (!REGISTERED[code]) {
    bad(code + ' 未登记：' + hits[code].join('、') +
      '\n        新增 403 段码请在 smoke_error_code_policy.js 的 REGISTERED 与 docs/错误码表.md 同时登记');
  }
  const exclusive = EXCLUSIVE[code];
  if (exclusive) {
    hits[code].forEach(function (loc) {
      const file = loc.split(':')[0];
      if (exclusive.indexOf(file) === -1) {
        bad(code + '（' + REGISTERED[code] + '）不允许出现在 ' + loc +
          '\n        该码语义被前端按码分支消费，只允许在 ' + exclusive.join('、') + ' 使用；' +
          '权限类请用 40308 / 40309');
      }
    });
  }
  if (docText && docText.indexOf(String(code)) === -1) {
    bad(code + ' 已在使用，但 docs/错误码表.md 里没有该码的字面量');
  }
});

[40308, 40309].forEach(function (code) {
  if (!hits[code]) bad('登记了 ' + code + '（' + REGISTERED[code] + '），但源码里没有任何一处使用');
});

if (failed) {
  console.error('\n403 段错误码纪律检查未通过（' + failed + ' 项）');
  process.exit(1);
}

console.log('OK: 403 段 ' + used.length + ' 个码全部登记且语义独占约束满足（' +
  used.join(', ') + '）');
process.exit(0);

#!/usr/bin/env node
/**
 * 回归门禁漏跑检测。
 *
 * 背景：`run_regression.sh` 是仓库唯一的「一条命令验证整个系统」入口，但长期只串了
 * 一部分 `smoke_*.js`。新增脚本忘了接进门禁 → 门禁全绿变成一个不可信的信号。
 *
 * 本脚本做一件事：把 `server/tools/smoke_*.js` 全量文件 与 `run_regression.sh` 里
 * 实际引用的脚本做差集，差集里的脚本必须出现在 `gate_allowlist.txt` 并写明理由，
 * 否则退出码 1。
 *
 * 用法：
 *   node server/tools/gate_coverage.js        # 全部覆盖时输出 OK 并退出 0
 *
 * 约定：
 *   - 「不进门禁」是一个必须显式登记的决定，不是默认状态。
 *   - allowlist 每行 `文件名  # 理由`；只有文件名没有理由视为格式错误。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const TOOLS_DIR = __dirname;
const GATE_FILE = path.join(ROOT, 'run_regression.sh');
const ALLOW_FILE = path.join(TOOLS_DIR, 'gate_allowlist.txt');

/* 只认 `run_test <名字> server tools/smoke_x.js` 与 `run_test_mysql <名字> server tools/smoke_x.js`
 * 这种引用。
 * 不能只匹配 `tools/smoke_*.js`：wx-app/tools 与 admin/tools 下也有同名脚本，
 * 会把「server 侧没接进门禁」误判成已覆盖。 */
const GATE_REF_RE = /run_test(?:_mysql)?\s+"[^"]*"\s+server\s+(tools\/smoke_[A-Za-z0-9_]+\.js)/g;
/* MySQL 全量段单独统计：JSON 段绿只证明「JSON 驱动没坏」，线上跑的是 MySQL。 */
const MYSQL_REF_RE = /run_test_mysql\s+"[^"]*"\s+server\s+(tools\/smoke_[A-Za-z0-9_]+\.js)/g;
const SKIP_ALLOW_FILE = path.join(TOOLS_DIR, 'mysql_skip_allowlist.txt');

function fatal(msg) {
  console.error(msg);
  process.exit(1);
}

if (!fs.existsSync(GATE_FILE)) fatal('找不到 run_regression.sh：' + GATE_FILE);

/** @returns {Map<string, string>} 文件名 -> 理由 */
function readAllowlist() {
  const map = new Map();
  if (!fs.existsSync(ALLOW_FILE)) return map;
  const lines = fs.readFileSync(ALLOW_FILE, 'utf8').split(/\r?\n/);
  lines.forEach(function (line, i) {
    const raw = line.trim();
    if (!raw || raw.charAt(0) === '#') return;
    const hash = raw.indexOf('#');
    const name = (hash >= 0 ? raw.slice(0, hash) : raw).trim();
    const reason = hash >= 0 ? raw.slice(hash + 1).trim() : '';
    if (!name) return;
    if (!reason) {
      fatal('gate_allowlist.txt 第 ' + (i + 1) + ' 行缺少理由：' + name +
        '\n  「不进门禁」必须写明原因，不能只写文件名。');
    }
    map.set(name, reason);
  });
  return map;
}

const allow = readAllowlist();

const scripts = fs.readdirSync(TOOLS_DIR)
  .filter(function (f) { return /^smoke_[A-Za-z0-9_]+\.js$/.test(f); })
  .sort();

const gateText = fs.readFileSync(GATE_FILE, 'utf8');
const referenced = new Set();
const mysqlReferenced = new Set();
let m;
GATE_REF_RE.lastIndex = 0;
while ((m = GATE_REF_RE.exec(gateText)) !== null) {
  referenced.add(path.basename(m[1]));
}
MYSQL_REF_RE.lastIndex = 0;
while ((m = MYSQL_REF_RE.exec(gateText)) !== null) {
  mysqlReferenced.add(path.basename(m[1]));
}

/*
 * 第二维：mysql_skip_allowlist.txt
 *
 * MySQL 段里 `  [SKIP]` 即 FAIL，只有登记过的脚本可以例外。这里校验三件事：
 *   1. 格式：`文件名 <条数> # 理由`，条数必须是正整数、理由必填；
 *   2. 引用的脚本必须真的出现在 run_test_mysql 段里 —— 登记了却没接进段，
 *      等于「以为自己被验证过」，比没登记更危险；
 *   3. 条数不能是 0（0 就别登记了，直接让哨兵报红）。
 */
const skipProblems = [];
const skipRegistered = new Map();
if (fs.existsSync(SKIP_ALLOW_FILE)) {
  fs.readFileSync(SKIP_ALLOW_FILE, 'utf8').split(/\r?\n/).forEach(function (line, i) {
    const raw = line.trim();
    if (!raw || raw.charAt(0) === '#') return;
    const hash = raw.indexOf('#');
    const head = (hash >= 0 ? raw.slice(0, hash) : raw).trim();
    const reason = hash >= 0 ? raw.slice(hash + 1).trim() : '';
    const parts = head.split(/\s+/);
    const name = parts[0];
    const budget = Number(parts[1]);
    if (parts.length !== 2 || !Number.isInteger(budget) || budget < 1) {
      skipProblems.push('第 ' + (i + 1) + ' 行格式错误（应为「文件名 条数 # 理由」）：' + raw);
      return;
    }
    if (!reason) {
      skipProblems.push('第 ' + (i + 1) + ' 行缺少理由：' + name);
      return;
    }
    if (!mysqlReferenced.has(name)) {
      skipProblems.push(name + ' 已登记 SKIP 豁免，但没有出现在 run_regression.sh 的 MySQL 全量段（run_test_mysql）里');
      return;
    }
    skipRegistered.set(name, budget);
  });
}

/* allowlist 里登记了但文件已不存在的条目：脚本删了、名单没跟着删，
 * 会让「为什么这个脚本不跑」的答案永远悬空。 */
const stale = [];
allow.forEach(function (_reason, name) {
  if (!fs.existsSync(path.join(TOOLS_DIR, name))) stale.push(name);
});

const missing = [];
const allowedMissing = [];
scripts.forEach(function (name) {
  if (referenced.has(name)) return;
  if (allow.has(name)) allowedMissing.push(name);
  else missing.push(name);
});

allowedMissing.forEach(function (name) {
  console.log('ALLOWED: ' + name + '  — ' + allow.get(name));
});
stale.forEach(function (name) {
  console.log('STALE: ' + name + '  — 文件已不存在，请从 gate_allowlist.txt 删除该行');
});

if (missing.length) {
  missing.forEach(function (name) { console.log('MISSING: ' + name); });
}

if (missing.length || stale.length || skipProblems.length) {
  console.error('');
  if (missing.length) {
    console.error('有 ' + missing.length + ' 个冒烟脚本既没进门禁、也没在 gate_allowlist.txt 登记理由。');
    console.error('处理方式二选一：接进 run_regression.sh，或在 gate_allowlist.txt 写一行「文件名  # 理由」。');
  }
  if (stale.length) {
    console.error('allowlist 里有 ' + stale.length + ' 条过期条目（对应脚本已不存在）。');
  }
  if (skipProblems.length) {
    skipProblems.forEach(function (p) { console.error('SKIP-ALLOW: ' + p); });
  }
  process.exit(1);
}

const total = scripts.length;
const gated = total - allowedMissing.length;
skipRegistered.forEach(function (budget, name) {
  console.log('MYSQL-SKIP: ' + name + '  — 允许跳过 ' + budget + ' 条');
});
console.log('OK: ' + gated + '/' + total + ' smoke scripts referenced' +
  '（MySQL 全量段 ' + mysqlReferenced.size + ' 个）' +
  (allowedMissing.length ? '（另有 ' + allowedMissing.length + ' 个在 allowlist 中登记豁免）' : ''));
process.exit(0);

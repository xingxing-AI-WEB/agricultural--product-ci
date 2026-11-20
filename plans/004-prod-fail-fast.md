# Plan 004: 生产环境遇到"测试开关"和"缺密钥"必须启动即失败，并且默认值改成安全的

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result. If a "STOP conditions" item occurs, stop and report.
>
> **Drift check (run first)**: `git diff --stat 46c0b99..HEAD -- server/src/sweep.js server/src/payment.js server/src/auth.js server/src/app.js server/.env.example server/tools/production_preflight.js`
> On mismatch with "Current state", STOP.

## Status

- **Priority**: P0
- **Effort**: S
- **Risk**: LOW
- **Depends on**: plans/001-regression-gate-completeness.md
- **Category**: security
- **Planned at**: commit `46c0b99`, 2026-11-20

## Why this matters

三处"默认不安全"叠加起来，让一次配置疏漏直接变成事故，而且**服务不会拒绝启动**：

1. `XZ_DEMO_AUTO_CERT` / `XZ_DEMO_AUTO_SHIP` 的判断是 `!== 'false'`——**不配就是开启**。开着 `AUTO_CERT` 意味着残疾人认证提交 20 秒后自动通过，绕过人工核验（这是助残资质，不是普通商品）；开着 `AUTO_SHIP` 意味着已付款订单自动标记发货，凭空产生履约记录。
2. `XZ_JWT_SECRET` 缺省时回落成仓库里的固定常量。漏配一次，任何读过源码的人都能伪造 `scope: 'admin'` 的 token，后台完全失守。
3. `XZ_EXPERIENCE_PAY=true` 时，`mockPay` 的两道生产拦截会**同时失效**——任何登录用户对自己的待付款订单调一次支付接口，就能零成本变成"已支付"，后面连带发货、结算、佣金、爱心值。

现在的防线只有一个手动脚本 `tools/production_preflight.js`（它检查得挺全），但它要人记得跑。本计划把这条防线搬进进程启动路径：**生产环境命中这些条件，直接退出并说清原因**。

## Current state

```js
// server/src/sweep.js:31-32
const DEMO_AUTO_SHIP = process.env.XZ_DEMO_AUTO_SHIP !== 'false';
const DEMO_AUTO_CERT = process.env.XZ_DEMO_AUTO_CERT !== 'false';
```

```js
// server/src/auth.js:15
const SECRET = process.env.XZ_JWT_SECRET || 'xz-dev-secret-...';   // 仓库内固定常量
```

```js
// server/src/payment.js:483-489
async function mockPay(ctx, order) {
  const experiencePay = process.env.XZ_EXPERIENCE_PAY === 'true';
  if ((paymentMode() !== 'mock' && !experiencePay) ||
      (process.env.NODE_ENV === 'production' && !experiencePay)) {
    throw bizError(50301, '真实支付请先调用支付准备接口，禁止直接标记已支付');
  }
```

```js
// server/src/app.js:429-441  —— 只告警，不拦截（注释写明「不做拦截」）
/**
 * 启动安全自检：把「能跑但上线就是事故」的配置摆到明面上。
 *
 * 不做拦截（避免本地联调被挡），只在控制台大声告警 —— 运维一眼能看到。
 */
function securitySelfCheck() {
  const auth = require('./auth');
  const passwordLib = require('./password');
  const warnings = [];
  const flush = function () {
    if (!warnings.length) return;
    console.log('\n⚠️  安全自检告警（上线前必须处理）');
```

`flush()` 只 `console.log`，没有任何 `process.exit`。

已有但需手动运行的守卫（口径要与之对齐，避免两套标准）：

```js
// server/tools/production_preflight.js:62-80
if (auth.demoLoginEnabled) failures.push('XZ_ALLOW_DEMO_LOGIN must be false in production');
if (String(process.env.XZ_EXPERIENCE_PAY || '').toLowerCase() === 'true') { ... }
if (String(process.env.XZ_DEMO_AUTO_SHIP || '').toLowerCase() !== 'false') { ... }
if (String(process.env.XZ_DEMO_AUTO_CERT || '').toLowerCase() !== 'false') { ... }
if (String(pay.mode || '').toLowerCase() !== 'wechat') { ... }
if (String(config.driver || '').toLowerCase() !== 'mysql') { ... }
```

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| 语法 | `node --check server/src/xxx.js` | exit 0 |
| 正常启动（非生产） | `cd server && PORT=18099 XZ_DATA_DIR=/tmp/xz-test NODE_ENV=test node src/app.js` | 打印启动横幅，不退出 |
| 生产缺密钥启动（应失败） | 见 Step 5 | 退出码 1，打印中文原因 |
| 预检脚本 | `cd server && NODE_ENV=production node tools/production_preflight.js` | 与改动前一致（本机缺 MySQL 时会报 `DB_DRIVER must be mysql`，属已知项） |
| 全量门禁 | `bash run_regression.sh` | `failed=0` |

## Scope

**In scope**
- `server/src/sweep.js`（两个开关默认值 + 生产守卫）
- `server/src/payment.js`（`mockPay` 生产绝对否决）
- `server/src/auth.js`（缺 secret 在生产直接抛）
- `server/src/app.js`（`securitySelfCheck` 增加 fatal 分级并 exit）
- `server/.env.example`（默认值改安全）
- `server/tools/check_prod_guards.js`（新建，验证"配置错了就起不来"）

**Out of scope**
- 不改 `production_preflight.js` 的判定口径（只允许同步默认值文案）。
- 不改支付/退款业务逻辑。
- 不动 `docker-compose.yml`、部署脚本（本机没有该文件；部署侧取值由运维负责）。

## Git workflow

- 提交信息：`fix(config): 生产环境测试开关与缺密钥改为启动即失败，演示自动化默认关闭`
- 不 push。

## Steps

### Step 1: 演示自动化开关默认关闭，并加生产守卫

`server/src/sweep.js:31-32` 改为：

```js
/*
 * 演示自动化：只有显式写 'true' 才开，且生产环境一律关。
 * 原来是 `!== 'false'`（不配即开），配合 .env.example 出厂 true，
 * 复制模板上线就会「20 秒自动过审残疾人认证 + 付款后自动标记发货」。
 */
const IS_PROD = process.env.NODE_ENV === 'production';
const DEMO_AUTO_SHIP = !IS_PROD && process.env.XZ_DEMO_AUTO_SHIP === 'true';
const DEMO_AUTO_CERT = !IS_PROD && process.env.XZ_DEMO_AUTO_CERT === 'true';
```

**Verify**: `node --check server/src/sweep.js` → exit 0；`grep -n "DEMO_AUTO_CERT =" server/src/sweep.js` → 新写法。

### Step 2: 体验支付开关在生产彻底失效

`server/src/payment.js:483-489` 改为（生产先判、直接否决，任何开关都救不回来）：

```js
async function mockPay(ctx, order) {
  // 生产环境一律不允许"直接标记已支付"，不看任何体验开关：
  // 体验版需要模拟支付时用 XZ_PAY_MODE=mock 的独立环境，不要在正式环境开后门。
  if (process.env.NODE_ENV === 'production') {
    throw bizError(50301, '真实支付请先调用支付准备接口，禁止直接标记已支付');
  }
  const experiencePay = process.env.XZ_EXPERIENCE_PAY === 'true';
  if (paymentMode() !== 'mock' && !experiencePay) {
    throw bizError(50301, '真实支付请先调用支付准备接口，禁止直接标记已支付');
  }
```

**Verify**: `node --check server/src/payment.js` → exit 0；`grep -n "NODE_ENV === 'production'" server/src/payment.js` → 命中（在 `mockPay` 内）。

### Step 3: JWT 密钥缺失时生产直接拒绝启动

`server/src/auth.js:15` 改为：

```js
const rawSecret = String(process.env.XZ_JWT_SECRET || '').trim();
/*
 * 生产环境绝不接受"兜底密钥"：仓库里的常量是公开的，
 * 一旦漏配就等于任何人都能签发 scope:'admin' 的 token。
 * 开发/测试环境保留兜底，方便本地跑冒烟脚本。
 */
if (process.env.NODE_ENV === 'production' && rawSecret.length < 32) {
  console.error('[fatal] XZ_JWT_SECRET 缺失或长度不足 32 位，生产环境拒绝启动。');
  console.error('        请在服务器 .env 中配置一个 32 位以上随机串（例：openssl rand -hex 32 的输出）。');
  process.exit(1);
}
const SECRET = rawSecret || '<保留原有兜底常量，逐字原样保留>';
```

注意：兜底常量的**字面值必须原样保留**，不要改动（已有 token 依赖它，改会导致本地环境全员重新登录）。

**Verify**: `node --check server/src/auth.js` → exit 0。

### Step 4: 启动自检分级：生产 fatal，非生产 warning

`server/src/app.js` 的 `securitySelfCheck()` 内，把下列条件收集到 `fatals` 数组（而不是原来的 `warnings`），并在 `flush()` 后处理：

生产 fatal 清单（`NODE_ENV === 'production'` 时才升级为 fatal）：

1. `auth.demoLoginEnabled`
2. `XZ_EXPERIENCE_PAY === 'true'`
3. `XZ_EXPERIENCE_LOGIN === 'true'`
4. `XZ_DEMO_AUTO_SHIP === 'true'` 或 `XZ_DEMO_AUTO_CERT === 'true'`
5. 缺 `WX_APPID` / `WX_SECRET`
6. `payCfg.mode !== 'wechat'` 或 `wechatPay.credentialsReady()` 为 false
7. 缺 `XZ_JWT_SECRET`（Step 3 已在 auth.js 拦截，这里只是兜底再报一次）

实现形状：

```js
  const warnings = [];
  const fatals = [];
  const isProd = process.env.NODE_ENV === 'production';
  const flag = function (text, isFatal) {
    if (isProd && isFatal) fatals.push(text);
    else warnings.push(text);
  };
  const flush = function () {
    if (warnings.length) {
      console.log('\n⚠️  安全自检告警');
      warnings.forEach(function (w) { console.log('   · ' + w); });
    }
    if (fatals.length) {
      console.error('\n❌ 生产环境配置不合规，拒绝启动：');
      fatals.forEach(function (f) { console.error('   · ' + f); });
      console.error('\n修好 .env 后重启；本地联调请用 NODE_ENV=test。\n');
      process.exit(1);
    }
    if (warnings.length || fatals.length) console.log('');
  };
```

把现有 `warnings.push(...)` 按上面清单改成 `flag('...', true)`（其余保持 `warnings.push`）。

**Verify**: `node --check server/src/app.js` → exit 0。

### Step 5: 写一个"配置错了就起不来"的验证脚本

新建 `server/tools/check_prod_guards.js`：用 `child_process.spawnSync` 起 `node src/app.js`，注入不同 env，断言退出码与输出关键字。至少 4 个场景：

| 场景 | env | 期望 |
|---|---|---|
| 生产 + 演示过审开 | `NODE_ENV=production XZ_DEMO_AUTO_CERT=true` + 其它必需项齐全 | 退出码 1，输出含 `拒绝启动` |
| 生产 + 缺 JWT | `NODE_ENV=production` 且 `XZ_JWT_SECRET=` | 退出码 1，输出含 `XZ_JWT_SECRET` |
| 生产 + 体验支付 | `NODE_ENV=production XZ_EXPERIENCE_PAY=true` | 退出码 1 |
| 测试环境 + 同样开关 | `NODE_ENV=test XZ_DEMO_AUTO_CERT=true` | **能起来**（用 `PORT=0` + 3 秒后 SIGTERM 判定），退出码 0 |

为避免脚本自己卡住：每个场景加 `timeout: 15000`，第 4 个场景用 `setTimeout` 杀进程并断言"启动横幅已打印"。

**Verify**: `cd server && node tools/check_prod_guards.js` → 打印 `4/4 PASS`，退出码 0。

### Step 6: `.env.example` 的默认值改安全

把 `server/.env.example` 里 `XZ_DEMO_AUTO_SHIP` / `XZ_DEMO_AUTO_CERT` 的出厂值由 `true` 改成 `false`，并把注释从"生产必须关闭"改成"默认关闭；仅本地演示需要时显式打开"。

**Verify**: `grep -n "XZ_DEMO_AUTO" server/.env.example` → 两行都是 `false`。

### Step 7: 全量门禁

**Verify**: `bash run_regression.sh; echo "exit=$?"` → `exit=0`（注意：门禁里大量脚本以 `NODE_ENV=test` 运行，Step 1/2 的收紧不应影响它们；若失败，先看是不是某个脚本依赖"未配置即开启"的旧默认）。

## Test plan

- 新增 `server/tools/check_prod_guards.js`：4 个场景覆盖 fatal 与"非生产仍可跑"。
- 既有回归：`bash run_regression.sh` 全绿，重点观察 `smoke_payment_refund`、`smoke_merchant_app`、`smoke_farmer_onboard`（这三者用 mock 支付与演示登录）。

## Done criteria

- [ ] `grep -n "!== 'false'" server/src/sweep.js` → 无输出
- [ ] `grep -n "NODE_ENV === 'production'" server/src/payment.js` → 命中且在 `mockPay` 内
- [ ] `grep -n "XZ_DEMO_AUTO" server/.env.example` → 均为 `false`
- [ ] `node server/tools/check_prod_guards.js` → 4/4 PASS
- [ ] `bash run_regression.sh` exit 0
- [ ] `plans/README.md` 状态行更新

## STOP conditions

- 收紧后 `bash run_regression.sh` 出现大面积失败，且原因是某个脚本依赖"不配即开"的默认（这时不要回退开关，改为在脚本里显式写 `XZ_DEMO_AUTO_*=true`，并把这个改动写进提交信息）。
- 生产服务器上已配置 `XZ_JWT_SECRET` 但长度 < 32（Step 3 会让线上起不来）——上线前先确认，报回来决定是"放宽到 24 位"还是"换密钥"。
- `securitySelfCheck()` 在生产环境的 exit 会与 keepalive 脚本的重启策略打架（`tools/keepalive.js` 无限重启）——若发现重启风暴，改为 `process.exit(78)`（配置错误码）并在 keepalive 里识别该码不再重启。

## Maintenance notes

- `.env` 不在版本库里，所以本计划只保证"配错就起不来"，不能保证"配对了"。上线时仍必须跑 `NODE_ENV=production node tools/production_preflight.js`（它校验的是同一批开关 + 支付证书路径）。
- 以后新增"仅测试用"的开关，一律：默认值取安全侧 + 生产 fatal 拦截 + 写进 `check_prod_guards.js`。

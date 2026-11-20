# Plan 003: 售后窗口 / 自动确认天数统一取运营配置，且 0 天不再被当成"没配"

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result. If a "STOP conditions" item occurs, stop and report.
>
> **Drift check (run first)**: `git diff --stat 46c0b99..HEAD -- server/src/settlementConfig.js server/src/sweep.js server/src/rules.js server/src/fulfill.js server/src/routes/mp.trade.js server/src/config.js`
> On a mismatch with the "Current state" excerpts, STOP.

## Status

- **Priority**: P0
- **Effort**: M
- **Risk**: MED
- **Depends on**: plans/001-regression-gate-completeness.md
- **Category**: bug
- **Planned at**: commit `46c0b99`, 2026-11-20

## Why this matters

「售后窗口」和「自动确认收货天数」这两个参数有**两套来源**，而且用的人不一样：

| 消费方 | 读的是 | 说明 |
|---|---|---|
| 定时扫描 `sweep.js:93,95` | 运营配置 `settlementConfig.effective()` | 决定什么时候自动确认、什么时候算售后过期 |
| 服务端拦截 `mp.trade.js:971` | 运营配置 | 决定能不能发起退款 |
| **前端入口** `rules.js:347,352`、`fulfill.js:46` | **环境变量** `config.BIZ.order.afterSaleDays`（默认 7） | 决定 C 端是否渲染「申请售后」按钮 |
| 爱心值汇总 `loveValue.js:2132` | 运营配置 | 下发给 C 端展示 |

于是有两个独立缺陷叠在一起：

1. **改后台不生效**：运营把售后窗口从 7 天改成 30 天，用户在 7 天后就看不到「申请售后」入口（`rules.js` 读的是 env），但服务端其实是允许的——用户被自己的界面挡住。
2. **配 0 被静默改回默认值**：`settlementConfig.js:203-209` 明确允许 0（"0–30 天之间"），但所有消费点写的是 `Number(x) || 7` / `|| 15`，0 是 falsy，于是"关闭售后"变成"7 天售后"、"立即确认"变成"等 15 天"。后台显示 0、行为是 7，这是典型的配置口径事故。

修完后的行为：运营配多少就是多少（含 0），前端入口与服务端判定同源。

## Current state

配置校验允许 0（`server/src/settlementConfig.js:203-209`）：

```js
  const autoConfirmDays = intOf(src.autoConfirmDays, null);
  if (autoConfirmDays !== null && (autoConfirmDays < 0 || autoConfirmDays > MAX_SETTLE_DAYS)) {
    throw bizError(40065, '自动确认天数应在 0–' + MAX_SETTLE_DAYS + ' 之间');
  }
  const afterSaleDays = intOf(src.afterSaleDays, null);
  if (afterSaleDays !== null && (afterSaleDays < 0 || afterSaleDays > MAX_SETTLE_DAYS)) {
    throw bizError(40065, '售后窗口应在 0–' + MAX_SETTLE_DAYS + ' 天之间');
  }
```

四个消费点都把 0 吞掉：

```js
// server/src/sweep.js:90-95
  const effCfg = require('./settlementConfig').effective(d, {}).config;
  const autoConfirmDays = Number(effCfg.autoConfirmDays) || 15;
  ...
  const afterSaleDays = Number(effCfg.afterSaleDays) || 7;

// server/src/routes/mp.trade.js:971
        const afterSaleDays = Number(settlementConfig.effective(ctx.d, {}).config.afterSaleDays) || 7;

// server/src/loveValue.js:2132
    afterSaleDays: Number(cfg.afterSaleDays) || 7,
```

前端入口读的是另一套来源（`server/src/rules.js:343-355`）：

```js
    afterSaleDeadline: (function () {
      if (Number(o.status) !== 3) return 0;
      const base = Number(o.receiveTime || o.finishTime || 0);
      if (!base) return 0;
      return base + Number(config.BIZ.order.afterSaleDays || 7) * 24 * 3600 * 1000;
    })(),
```

```js
// server/src/fulfill.js:42-49
  if (st === 3) {
    // 7 天售后窗口：过期后不再下发 refund 动作，前端不渲染入口
    const days = Number(BIZ.order && BIZ.order.afterSaleDays) || 7;
    const base = Number(order.receiveTime || order.finishTime || 0);
    if (base && Date.now() > base + days * 24 * 3600 * 1000) return ['detail'];
    return ['detail', 'refund'];
  }
```

`config.BIZ.order` 的来源只有环境变量（`server/src/config.js:139,141`）：

```js
    autoConfirmDays: int(process.env.XZ_AUTO_CONFIRM_DAYS, 15),
    afterSaleDays: int(process.env.XZ_AFTER_SALE_DAYS, 7),
```

运营配置的保存入口：`server/src/routes/admin/settlementConfig.js:38` → `settlementConfig.save(ctx.d, ctx.admin, ctx.q)`。
`settlementConfig` 已导出 `effective` / `save`（`settlementConfig.js:691-695`）。

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| 语法 | `node --check server/src/settlementConfig.js` 等 | exit 0 |
| 结算配置回归 | `cd server && node tools/smoke_settlement_config.js` | 全部 PASS |
| 售后/退款回归 | `cd server && XZ_PAY_MODE=mock node tools/smoke_payment_refund.js` | 全部 PASS |
| 全量门禁 | `bash run_regression.sh` | `failed=0` |

## Scope

**In scope**
- `server/src/settlementConfig.js`（新增 `daysOf()` 与 `syncBizDays()`，加入导出）
- `server/src/sweep.js`、`server/src/routes/mp.trade.js`、`server/src/loveValue.js`、`server/src/fulfill.js`、`server/src/rules.js`（只改取值方式）
- `server/src/app.js`（启动时同步一次，1 行）
- `server/src/routes/admin/settlementConfig.js`（保存后同步，1 行）
- `server/tools/smoke_settlement_config.js`（补断言）

**Out of scope**
- 不改 `settlementConfig` 的校验区间与字段集合。
- 不改订单状态机、退款资金流。
- 不改 `config.js` 的 env 默认值（仍作为"没配过运营配置时"的兜底）。

## Git workflow

- 提交信息：`fix(settlement): 售后窗口/自动确认天数统一取运营配置并支持 0 天`
- 不 push。

## Steps

### Step 1: 增加两天的"合法取值"工具与"同步到 BIZ"的工具

`server/src/settlementConfig.js` 新增并导出：

```js
/**
 * 天数取值：0 是合法值（关闭售后 / 立即确认），不能被 `|| 默认值` 吞掉。
 * 只有 undefined / null / NaN / 负数才回落到 fallback。
 */
function daysOf(value, fallback) {
  const n = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

/**
 * 把运营配的「自动确认 / 售后窗口」同步进全局 BIZ.order。
 *
 * 为什么要同步而不是让 rules.js / fulfill.js 直接读运营配置：
 * 这两个模块是纯函数（只拿到 order，没有 d），改动签名会波及几十个调用点。
 * 这里在「启动」与「保存配置」两个时点把值写进 config.BIZ.order，
 * 让前端入口（渲染 refund 按钮、算售后剩余天数）与服务端判定同源。
 * 多实例部署时各进程需在保存后重启或各自调一次，见维护说明。
 */
function syncBizDays(d) {
  const cfg = effective(d, {}).config;
  const biz = require('./config').BIZ;
  biz.order.autoConfirmDays = daysOf(cfg.autoConfirmDays, 15);
  biz.order.afterSaleDays = daysOf(cfg.afterSaleDays, 7);
  return { autoConfirmDays: biz.order.autoConfirmDays, afterSaleDays: biz.order.afterSaleDays };
}
```

导出里追加 `daysOf, syncBizDays`。

**Verify**: `node --check server/src/settlementConfig.js` → exit 0；`node -e "const s=require('./server/src/settlementConfig');console.log(typeof s.daysOf, typeof s.syncBizDays)"` → `function function`。

### Step 2: 四个消费点改用 `daysOf`

```js
// server/src/sweep.js
const settlementConfig = require('./settlementConfig');
const autoConfirmDays = settlementConfig.daysOf(effCfg.autoConfirmDays, 15);
const afterSaleDays = settlementConfig.daysOf(effCfg.afterSaleDays, 7);

// server/src/routes/mp.trade.js:971
const afterSaleDays = settlementConfig.daysOf(
  settlementConfig.effective(ctx.d, {}).config.afterSaleDays, 7);

// server/src/loveValue.js:2132
afterSaleDays: require('./settlementConfig').daysOf(cfg.afterSaleDays, 7),

// server/src/fulfill.js:46 与 server/src/rules.js:347,352
// 保持读 config.BIZ.order，但换成 daysOf 以支持 0：
const days = require('./settlementConfig').daysOf(BIZ.order && BIZ.order.afterSaleDays, 7);
```

注意 `fulfill.js` 已有 `BIZ` 局部引用，直接在表达式里用 `daysOf` 即可，不要新增循环依赖：`fulfill.js` 顶部的 require 顺序需保持 `settlementConfig` 在 `config` 之后（`settlementConfig` 内部 require `config`，反向 require 会造成半初始化——若 `node -e "require('./server/src/fulfill')"` 报错，改为在函数内部 `require`）。

**Verify**:
```bash
cd server && for f in src/sweep.js src/routes/mp.trade.js src/loveValue.js src/fulfill.js src/rules.js; do node --check $f || echo "FAIL $f"; done
node -e "require('./src/fulfill');require('./src/rules');console.log('load ok')"
```
→ 无 FAIL，打印 `load ok`。

### Step 3: 在启动与保存时同步

- `server/src/app.js`：`securitySelfCheck()` 之前加一行 `require('./settlementConfig').syncBizDays(store.load());`（该处已有 `store` 引用；若 `store.load()` 开销大，改用 `store.readScope` 的同步等价物也可以，但**不要跳过**）。
- `server/src/routes/admin/settlementConfig.js:38` 之后加 `settlementConfig.syncBizDays(ctx.d);`。

**Verify**: `grep -n "syncBizDays" server/src/app.js server/src/routes/admin/settlementConfig.js` → 两处命中。

### Step 4: 补回归断言

在 `server/tools/smoke_settlement_config.js` 增加三条断言（照该文件既有 `ok(...)` 风格）：

1. 保存 `afterSaleDays: 0` → 再读 `effective().config.afterSaleDays === 0`（证明没被校验层改掉），且 `require('../src/config').BIZ.order.afterSaleDays === 0`（证明同步生效）。
2. 同上，`autoConfirmDays: 0` → `BIZ.order.autoConfirmDays === 0`。
3. `settlementConfig.daysOf(0, 7) === 0`、`daysOf(null, 7) === 7`、`daysOf(undefined, 7) === 7`、`daysOf('abc', 7) === 7`。

**Verify**: `cd server && node tools/smoke_settlement_config.js` → 全部 PASS，含新增 3 条。

### Step 5: 验证行为真的跟着变

在 `server/tools/smoke_payment_refund.js` 或新增小脚本里加一条端到端断言（任选其一，优先加进既有脚本）：

- 把 `afterSaleDays` 设为 0 → 对一笔「已完成」订单调 `POST /api/mp/order/refund` → 返回 `40006`（"已超过 0 天售后期限"）；同时 `GET /api/mp/order/detail` 的 `mpActions` 里**不含** `refund`。
- 恢复为 7 → 同一笔订单可以申请退款。

**Verify**: 该脚本全部 PASS。

### Step 6: 全量门禁

**Verify**: `bash run_regression.sh; echo "exit=$?"` → `exit=0`。

## Test plan

- 单元级：`smoke_settlement_config.js` 的 `daysOf` 四条 + 保存后同步两条。
- 端到端：0 天时退款被拒且前端无入口；恢复后可用。
- 结构照 `server/tools/smoke_settlement_config.js` 现有的 `ok(name, cond)` 写法。

## Done criteria

- [ ] `grep -rn "afterSaleDays) || 7\|afterSaleDays || 7\|autoConfirmDays) || 15" server/src` → 无输出
- [ ] `node tools/smoke_settlement_config.js` 全部 PASS（含新增断言）
- [ ] 0 天场景端到端断言通过
- [ ] `bash run_regression.sh` exit 0
- [ ] `git status` 只含 in-scope 文件
- [ ] `plans/README.md` 状态行更新

## STOP conditions

- 出现 require 循环（`require('./settlementConfig')` 在 `config.js` 加载期被触发）。
- 设置 0 天导致 `smoke_payment_refund` 或 `smoke_settlement_engine` 大面积失败（说明还有别处依赖"至少 N 天"的假设）。
- 发现 `config.BIZ.order.afterSaleDays` 还被别处赋过值（`grep -rn "BIZ.order.afterSaleDays ="` 有第二处写入）。

## Maintenance notes

- `syncBizDays` 是"进程内快照"，多实例部署时保存配置只影响处理该请求的进程；其余实例要等重启或下次 sweep。若将来上多实例，把 `effective()` 读到的两个天数放进请求上下文（`ctx.d` 派生）再传给 rules/fulfill 才是根治。
- 以后新增"按天"的配置项，一律用 `daysOf()`，不要写 `||`。

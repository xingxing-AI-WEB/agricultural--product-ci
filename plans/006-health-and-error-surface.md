# Plan 006: 收窄对外暴露面——health 只报存活、明细走内部令牌、500 不回传内部异常

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result. If a "STOP conditions" item occurs, stop and report.
>
> **Drift check (run first)**: `git diff --stat 46c0b99..HEAD -- server/src/app.js`
> On mismatch with "Current state", STOP.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: MED
- **Depends on**: plans/001-regression-gate-completeness.md
- **Category**: security
- **Planned at**: commit `46c0b99`, 2026-11-20

## Why this matters

两件事，同一个主题：**服务端把不该给外人的东西说出去了**。

1. `/api/health` 在路由鉴权之前直接返回，未登录就能读到 OSS bucket 名与 endpoint、支付模式与凭据是否齐、物流渠道、各表行数、内存占用；`?fresh=1` 还能让外部反复触发全表巡检（放大资源消耗）。bucket 名 + endpoint 是攻击者做越权枚举的第一步。
2. 500 响应把 `e.message` 直接拼给客户端，包含 SQL 片段、表名列名、文件绝对路径、微信 API 的 errcode/errmsg。

顺带解决"上线验收"缺的一半：`app.js:163` 的 `version: '1.0.0'` 是硬编码字符串，发十次版还是 1.0.0——**上线后没法确认线上跑的是不是新代码**。本计划让 health 带上 git sha。

## Current state

```js
// server/src/app.js:144-198（节选）
  // 健康检查：基础存活 + 数据量守卫 + 进程内存（keepalive / 监控告警的数据源）
  if (url.pathname === '/api/health') {
    return Promise.all([
      store.counts(),
      (url.searchParams.get('fresh') === '1'
        ? require('./capacityGuard').inspect(store)
        : require('./capacityGuard').cached(store)),
      ...
      ok(res, {
        status: 'ok',
        version: '1.0.0',
        store: store.driverName,
        ...
        payment: { mode: ..., providerMode: ..., configured: ... },
        logistics: { mode: ..., provider: ..., configured: ..., required: ... },
        storage: { driver: oss.enabled() ? 'oss' : 'local', bucket: oss.enabled() ? oss.BUCKET : '', endpoint: ... },
        capacity: { ... tables: cap.tables ... },
        requestGate: gate,
        uploadGate: uploadGate.stats(),
        time: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss'),
      });
    }).catch(function (e) {
      fail(res, 50000, '健康检查失败：' + e.message);
    });
  }
```

500 文案三处（`server/src/app.js:270`、`:355`、`:200`）：

```js
            fail(res, 50000, '服务器内部错误：' + (e.message || 'unknown'));
```

监控侧依赖：`server/tools/keepalive.js` 会请求 `/api/health` 判断存活（改动时保持 `status` 字段与 HTTP 200 语义不变）。

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| 语法 | `node --check server/src/app.js` | exit 0 |
| 起服务 | `cd server && PORT=18097 XZ_DATA_DIR=/tmp/xz-health NODE_ENV=test node src/app.js` | 打印横幅 |
| 公开 health | `curl -s localhost:18097/api/health` | 只含 status/version/time |
| 内部明细 | `curl -s -H "x-health-token: $XZ_HEALTH_TOKEN" localhost:18097/api/health/detail` | 含 tables/bucket 等 |
| 无令牌访问明细 | `curl -s -o /dev/null -w "%{http_code}" localhost:18097/api/health/detail` | `401` |
| 全量门禁 | `bash run_regression.sh` | `failed=0` |

## Scope

**In scope**
- `server/src/app.js`（health 拆分、版本号、500 文案）
- `server/.env.example`（新增 `XZ_HEALTH_TOKEN` 说明）
- `server/tools/smoke_health_exposure.js`（新建）

**Out of scope**
- 不改 `capacityGuard.js` 的巡检逻辑与阈值。
- 不改 keepalive 的重启策略（只在发现兼容问题时改为读取新字段）。
- 不做 CORS 白名单与安全响应头（另一条发现，单独排期）。

## Git workflow

- 提交信息：`fix(security): health 拆分公开/内部端点，500 不再回传内部异常`
- 不 push。

## Steps

### Step 1: 版本号改为可追溯

在 `server/src/app.js` 顶部（`const START_AT = Date.now();` 附近）加：

```js
/**
 * 构建版本号：优先取部署注入的 XZ_BUILD_SHA，其次读 git，最后回落 1.0.0。
 * 硬编码的 '1.0.0' 让「上线后是否跑的是新代码」无法验证——这是上线验收的硬需求。
 */
const BUILD_VERSION = (function () {
  const env = String(process.env.XZ_BUILD_SHA || '').trim();
  if (env) return env.slice(0, 12);
  try {
    return require('child_process').execSync('git rev-parse --short HEAD', {
      cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000,
    }).toString().trim() || '1.0.0';
  } catch (e) {
    return '1.0.0';
  }
})();
```

health 返回体里把 `version: '1.0.0'` 换成 `version: BUILD_VERSION`。

**Verify**: 起服务后 `curl -s localhost:18097/api/health` → `data.version` 是 7 位左右 hex（当前仓库是 `46c0b99` 一类），不是 `1.0.0`。

### Step 2: 公开 health 只报存活

把现有 `/api/health` 的处理体改成最小响应：

```js
  if (url.pathname === '/api/health') {
    // 公开端点只报存活：bucket/endpoint/各表行数/支付配置属于基础设施情报，
    // 未鉴权暴露等于把攻击者的侦察清单送到手上。明细见 /api/health/detail。
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      code: 0,
      message: 'ok',
      data: { status: 'ok', version: BUILD_VERSION, time: util.formatTime(Date.now(), 'YYYY-MM-DD HH:mm:ss') },
    }));
    return;
  }
```

### Step 3: 明细搬到带令牌的内部端点

新增 `GET /api/health/detail`，放在同一位置（路由表之前），要求请求头 `x-health-token` 与 `process.env.XZ_HEALTH_TOKEN` 相等；`XZ_HEALTH_TOKEN` 未配置时该端点**一律 401**（不要因为没配就放开）：

```js
  if (url.pathname === '/api/health/detail') {
    const expect = String(process.env.XZ_HEALTH_TOKEN || '').trim();
    const got = String(req.headers['x-health-token'] || '').trim();
    if (!expect || got !== expect) {
      fail(res, 40102, '未授权', 401);
      return;
    }
    // 原来的 Promise.all([...]) 整段搬到这里，去掉 ?fresh=1 的外部触发能力
    // （fresh 只允许在令牌正确时生效，保持原有语义）
    return Promise.all([...]).then(function (r) { ok(res, { ...原字段..., version: BUILD_VERSION }); })
      .catch(function (e) { fail(res, 50000, '健康检查失败'); });
  }
```

注意：**错误文案不再拼 `e.message`**（见 Step 4）。

**Verify**:
```bash
curl -s -o /dev/null -w "public=%{http_code}\n" localhost:18097/api/health      # 200
curl -s -o /dev/null -w "detail-none=%{http_code}\n" localhost:18097/api/health/detail  # 401
curl -s -H "x-health-token: $XZ_HEALTH_TOKEN" localhost:18097/api/health/detail | head -c 120  # 含 tables/bucket
```

### Step 4: 500 不再回传内部异常

`server/src/app.js` 三处（`:200`、`:270`、`:355`）改为：

```js
// 生产：固定文案 + traceId（客户端只用来报障，细节去日志里查）
// 非生产：保留 e.message，方便本地排障
function internalErrorText(traceId) {
  if (process.env.NODE_ENV === 'production') return '服务器内部错误，请稍后重试（编号 ' + traceId + '）';
  return '服务器内部错误：' + (arguments[1] || 'unknown');
}
```

实际落地时用更直白的写法（避免 `arguments` 争议）：

```js
function internalErrorText(traceId, detail) {
  if (process.env.NODE_ENV === 'production') return '服务器内部错误，请稍后重试（编号 ' + traceId + '）';
  return '服务器内部错误：' + (detail || 'unknown');
}
```

`traceId` 取 `String(Date.now()).slice(-8) + Math.random().toString(36).slice(2, 6)`，并在 `logger.error` 里带上同一 traceId（`:269` 处已有 `logger.error` 调用，把 traceId 加进 meta）。

**Verify**: 生产模式起服务，`curl` 一个必然 500 的路径（例如临时把某依赖置空），响应体不含 `SQL`、`/` 路径、`at ` 堆栈字样；`NODE_ENV=test` 下仍能看到细节。

### Step 5: 写暴露面回归

新建 `server/tools/smoke_health_exposure.js`：

1. 公开 `/api/health` 的响应体键集合严格等于 `['code','message','data']`，`data` 键集合严格等于 `['status','version','time']`（用 `Object.keys().sort()` 比较）。
2. 不带令牌访问 `/api/health/detail` → 401。
3. 带正确令牌 → 200 且含 `storage` / `capacity`。
4. 生产模式下触发一次 500（可用不存在的路由不行，404 不是 500；改为构造非法请求体打某个已知会抛的接口，或在测试里直接把 `internalErrorText` 作为纯函数断言）——**推荐后者**：把 `internalErrorText` 导出（`module.exports` 追加），断言 `NODE_ENV=production` 时返回值不含传入的 detail 字符串。

**Verify**: `cd server && node tools/smoke_health_exposure.js` → 全部 PASS。

### Step 6: `.env.example` 补 `XZ_HEALTH_TOKEN` 说明

```bash
# 健康检查明细端点令牌（/api/health/detail 需要，请求头 x-health-token）
# 未配置时该端点一律 401；监控脚本 / 运维探针需要配置
XZ_HEALTH_TOKEN=
```

**Verify**: `grep -n "XZ_HEALTH_TOKEN" server/.env.example` → 命中。

### Step 7: 全量门禁

**Verify**: `bash run_regression.sh; echo "exit=$?"` → `exit=0`。特别确认 `smoke_api.js` / `smoke_dashboard_stats.js` 里若有断言 health 字段的地方（`grep -rn "api/health" server/tools`）是否需要改为 detail 端点。

## Test plan

- 新增 `smoke_health_exposure.js`（4 条），覆盖"多一个字段就算失败"的严格断言。
- 纯函数断言 `internalErrorText` 的生产/非生产两种行为。

## Done criteria

- [ ] `curl /api/health` 只返回 `status/version/time`
- [ ] `curl /api/health/detail`（无令牌）→ 401
- [ ] `grep -n "健康检查失败：" server/src/app.js` → 无 `+ e.message`
- [ ] `grep -n "e.message || 'unknown'" server/src/app.js` → 只在非生产分支出现
- [ ] `node server/tools/smoke_health_exposure.js` 全部 PASS
- [ ] `bash run_regression.sh` exit 0
- [ ] `plans/README.md` 状态行更新

## STOP conditions

- `server/tools/keepalive.js` 或外部监控依赖 `/api/health` 的具体字段（如 `capacity.level`）做告警——先报回来，改成 detail 端点 + 令牌，不要直接删字段。
- 生产环境无法注入 `XZ_HEALTH_TOKEN`（部署侧不改 .env）→ 明细端点会一直 401，此时先用本机 curl 验证再决定是否延后上线该项。

## Maintenance notes

- 上线后的验收脚本应该用 `/api/health` 的 `version` 与待发布 commit 比对（这正是加 `XZ_BUILD_SHA` 的目的）。部署脚本里建议 `export XZ_BUILD_SHA=$(git rev-parse --short HEAD)`。
- 若将来接入 Prometheus 之类监控，走 `/api/health/detail` + 令牌，不要重新往公开端点加字段。

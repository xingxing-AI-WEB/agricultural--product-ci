# 架构优化与 Redis 决策 · 设计稿 v1.3

> 状态：待评审
> 日期：2026-11-24
> 前置文档：`docs/specs/backend-stability.md`（已实施护栏）、`docs/架构评审报告-2026-11-24.md`（问题诊断与量化基线，已入库可溯源）
> 决策范围：**是否引入 Redis** + **如何解决请求级全库快照**
> 修订记录见第 14 节（v1.3 为第三轮审查后的修订）

---

## 1. 目标与范围

### 1.1 要解决的问题

| 编号 | 问题 | 当前缓解 | 是否真解 |
|---|---|---|---|
| A | 每请求 55 个集合全量 `SELECT *` + 整份 `structuredClone` | 1 秒快照缓存、并发闸门 24 | 否，只延缓 |
| B | 流水表判重靠扫内存（回调事件/退款） | 无 | 否，越积越重 |
| C | 大表无归档，只增不减 | 无 | 否 |
| D | 快照膨胀不可观测 | 仅行数阈值告警 | 部分（已补指标） |

### 1.2 明确的非目标（YAGNI）

- **不做业务层读写分离重构**（275 处 `ctx.d`）——30+ 人天，与"订单 < 1 万"不匹配
- **不引入应用层缓存（Redis / 进程内 LRU）加速读接口**——**无证据**表明读放大是瓶颈。没测量就加缓存层 = 自造一致性问题
- **不做微服务拆分**——单实例单库，只增运维面
- **不改 JSON 驱动**——仅本地联调与自动化测试用
- **不做会话撤销改造**（`jti` + token 版本）——独立子系统，另立 spec
- **不窗口化 `platform_ledger` 与 `refund_transactions`**——见 6.3 判定与理由
- **不做源码静态扫描式启动自检**——改为运行时陷阱（6.3），静态扫描会必然误报且属过度设计

### 1.3 成功标准（分档定义，阈值随规模单调递增）

| 指标 | 规模档 | 现状 | 目标 | 测量 |
|---|---|---|---|---|
| 快照行数 `snapshot.rows` | 1 万单 | 未观测 | 基线下降 **≥ 25%** | `/api/health/detail` → `snapshotCache.snapshot.rows` |
| 快照行数 | 5 万单 | 未观测 | 下降 **≥ 45%** | 同上 |
| 构建耗时 `buildMs` | 1 万单 | 未观测 | **< 200ms** | 同上 |
| 构建耗时 `buildMs` | 5 万单 | 未观测 | **< 400ms** | 同上 |
| 克隆耗时 `cloneMs` | 1 万单 | 未观测 | **< 80ms** | 同上 |
| 支付回调重放防护 | — | 靠内存扫表 | **不弱化**，且不再依赖全量载入 | 专项：重复回调必须被拦 |
| 退款幂等 | — | 靠内存扫表 | **不弱化** | 专项：重复退款必须被拦 |

**为什么 1 万单只定 25%**：该规模下快照大头是活数据（`orders` 8.8MB + `order_items` ~6MB + `platform_ledger` 9MB + `users` 1MB ≈ 25MB/40MB），流水表仅约 13MB，窗口化最多减 30%。大幅下降要到 5 万单以上（`order_status_log` 在严重阈值下占 167MB/300MB）。彻底压活数据体积需读写分离，属长期项。

---

## 2. 现状关键事实（硬约束）

行号以 v1.3 修订时代码状态为准，同时给函数名便于定位。

| # | 事实 | 定位 |
|---|---|---|
| 1 | 快照 = **55 个集合**，逐表 `SELECT *` | `mysqlStore.js:1936` `buildSnapshotTemplateOnce()` |
| 2 | 每请求整份深拷贝 | `mysqlStore.js:2031` `readScope()` → `2046` `structuredClone` |
| 3 | 写请求必然重建快照 | `app.js:325` `cache: req.method === 'GET'`；`commitOnce` 末 `invalidateSnapshotCache()`（`mysqlStore.js:2265`） |
| 4 | 并发闸门 24 | `requestGate.js:3` |
| 5 | OOM 兜底是重启进程 | `backend-stability.md`：`KA_MAX_RSS_MB=900` |
| 6 | **时间列类型不统一** | `payment_notify_events.create_time`=BIGINT；`refund_transactions.create_time`=BIGINT；`platform_ledger.create_time`=VARCHAR(32) 且无索引；`order_status_log.created_at`=VARCHAR(32)，无 `create_time` 列 |
| 7 | 退款唯一键**已存在** | `uk_refund_no` + `uk_out_refund_no`，`out_refund_no NOT NULL`（`sql/schema.sql:491,505,506`） |
| 8 | 回调事件去重靠主键 | `payment_notify_events.event_id` 主键（`sql/schema.sql:484`） |
| 9 | `platform_ledger` 读取点 **10 处** | `fundAudit.js:141,430,538,576`、`loveValue.js:978`、`merchantSettlement.js:232`、`finance.js:103,202,249,333` |
| 10 | 台账余额链靠内存累加 | `fundAudit.js:429-430` `balanceMetrics(d)` |
| 11 | 台账 ID 也取自内存 MAX | `settlementEngine.js:71-72`（与 `orderState.js:82-88` 同模式） |
| 12 | 量级实测 | `orders` 883B/行、`order_status_log` 334B/行、`platform_ledger` 230B/行 |
| 13 | 部署形态 | docker compose 单机（`mysql:8.0` + `app` + `backup` + `monitor`），依赖仅 `mysql2` |
| 14 | **缺失集合会被静默补成空数组** | `payment.js:57-60` `rowsOf(d,key)` = `if (!d[key]) d[key] = []`；`track.js:397` 根代理**只有 `set` 陷阱、没有 `get`** |
| 15 | 商家端状态流水是**跨全集合按订单过滤** | `mp.merchant.js:333` `.filter(log => log.orderNo === order.orderNo)` |

**事实 6** 否决"按时间窗口"这个最直觉做法：四表三种时间列类型，对 VARCHAR 列做 epoch 比较会恒假，窗口层静默变空快照——不报错、只算错。

**事实 14** 是本设计最危险的一处：把集合从快照移除不会抛错，`rowsOf` 会静默补空数组——**判重会静默失效**（涉及重复入账）。6.3 专门解决。

**事实 15** 意味着按"最近 N 行"窗口化会截断老订单的流水展示，必须有配套改造（6.4），否则 M3 会带用户可见回归上线。

---

## 3. 方案对比

### 方案 A（推荐）：语义归位 —— 幂等下推 DB + 快照分级（id 窗口）+ 归档

| 维度 | 评估 |
|---|---|
| 影响面 | `mysqlStore.js`（SPECS 分级 + 构建 + `commitOnce` 增加事务内钩子）、`app.js`（`ctx.scope` 注入 + `duplicate`→200 映射）、`track.js`（加 `get` 陷阱）、`payment.js`（`recordEvent` 改钩子、`eventOf` 删除）、`orderState.js` `nextLogId`、`mp.merchant.js` 状态流水改查库。**不动 275 处 `ctx.d`，不动 `platform_ledger` 的 10 处读取点，不动 `failRefund` 的两个同步调用点** |
| 成本 | 6-9 人天（含回归；比 v1 增加，因为补了 `payment.js` 与 `mp.merchant.js` 的必要改造） |
| 收益 | 5 万单场景 300MB → 约 156MB；消除"表越大判重越慢"的耦合 |
| 风险 | **中**：判重下沉涉及资金正确性 |
| 运维面 | **零新增** |

### 方案 B：引入 Redis 作为基础设施层

| 维度 | 评估 |
|---|---|
| 影响面 | compose 新增 redis、`auth.js`、连接管理与降级路径 |
| 成本 | 8-12 人天 + 持续运维 |
| 风险 | **高**：新增必须可用的依赖；上线准备期引入是净风险 |
| 运维面 | **+1 容器** |

**Redis 五个潜在用途逐项判定：**

| 用途 | 能力 | 判定 |
|---|---|---|
| 共享快照模板 | 多实例共享 | ❌ **反向优化**：取回仍需传输数十 MB 并反序列化，比进程内 `structuredClone` 更慢。正确解是"不要整份快照" |
| 会话存储 | 多实例共享登录态 | 🟡 单实例下 MySQL 表足够，**仅多实例时才有价值** |
| 分布式锁 | 跨进程资金锁 | ❌ 单实例进程内 `fundLock` 更可靠（无网络分区） |
| 热数据缓存 | 降读 QPS | 🟡 **无性能证据**（1.2）；真需要先上进程内 LRU |
| 限流/计数 | 跨实例统一计数 | ❌ 单实例内存足够 |

**结论：B 解决不了唯一真瓶颈（A），却引入新失败模式。现阶段不采用。**

### 方案 C（最小）：只加归档 + 观测

| 维度 | 评估 |
|---|---|
| 成本 | 2-3 人天 |
| 收益 | 快照随归档窗口线性下降 |
| 风险 | 低，但**上限低**：判重仍扫内存，窗口内数据回升即复发 |
| 运维面 | +1 定时任务 + 建表 DDL |

### 推荐：**A 为主体，C 的归档作为 A 的配套（M5），B 不采用**

---

## 4. Redis 专项决策（ADR）

### 决策

**现阶段不引入 Redis。** 设定重评触发条件。

### 依据

1. **不解主要矛盾**：开销是"每请求整份深拷贝"，Redis 消除不了；把快照搬进 Redis 反而多一次网络 + 序列化
2. **单实例下能力都有更简单替代**：会话→MySQL 表；锁→进程锁；计数→内存；缓存→进程内 LRU
3. **上线准备期引入新依赖是净风险**：已有 `backup`/`monitor`/`keepalive`，再加 Redis 意味着内存上限、持久化策略、宕机降级、监控接入，换来的全是当前用不到的能力
4. **可逆**：A 落地后接口边界更清晰，将来上 Redis 成本更低。**先做 A 不堵死 B**

### 重评触发条件（满足任一即重评）

| # | 条件 | 理由 |
|---|---|---|
| T1 | `app` 需跑 **> 1 实例**（双机热备/零停机发布） | 会话与资金锁必须外置，Redis 收益最大 |
| T2 | A 落地后 `snapshot.rows` 仍增长且 `buildMs` **> 500ms** | 窗口化不够，优先再拆快照（仍非 Redis） |
| T3 | 明确读热点：某读接口 QPS 占比 > 50% 且 P95 超标，进程内 LRU 已验证不够 | 缓存才有意义，先 LRU 后 Redis |
| T4 | 需跨进程实时计数（秒杀/库存预扣/实时榜） | 单实例内存做不到 |

### 若将来引入（T1 触发）的形态

- 定位：**仅会话 + 分布式锁**，不做业务数据缓存
- 部署：compose 加 `redis:7-alpine`，显式 `maxmemory` + `allkeys-lru`，`appendonly no`
- 降级：Redis 不可用时会话回落 MySQL 会话表（该表须先存在）；资金锁回落进程锁 + DB 乐观锁（现有 `claim()` 已在）
- 不做：不把快照放进 Redis

---

## 5. 目标架构（方案 A 落地后）

```mermaid
graph TD
    REQ["HTTP 请求"] --> GATE["requestGate<br/>并发闸门"]
    GATE --> SCOPE["readScope<br/>按 id 窗口构建快照"]

    subgraph TIERS["快照分级"]
        LIVE["tier=live 全量<br/>orders/goods/skus/users/shops<br/>platform_ledger/refund_transactions"]
        WINDOW["tier=window 按 id 窗口<br/>order_status_log 最近 N 行"]
        NO["tier=none 不进快照<br/>payment_notify_events"]
    end

    SCOPE --> LIVE
    SCOPE --> WINDOW
    LIVE --> BIZ["业务层 275 处 ctx.d<br/>零改动"]
    WINDOW --> BIZ
    NO -.->|读取即抛错| TRAP["track.js get 陷阱"]
    BIZ -->|recordEvent 登记钩子| HOOK["sc.inTransaction<br/>同一事务内 INSERT IGNORE"]
    BIZ --> COMMIT["commitScope 脏写回"]
    HOOK --> TX[("commitOnce 事务<br/>beginTransaction → hooks → 脏写 → commit")]
    COMMIT --> TX
    TX --> DB[("MySQL")]
    ARCH["归档任务（M5，含建表 DDL）"] --> DB
    METRIC["快照指标（已实施）"] -.-> SCOPE
```

**与现状差异**：快照从"全库镜像"变成"活数据 + 有限 id 窗口"；判重从"扫内存"变成"同一事务内查主键"；缺失集合从"静默空数组"变成"立刻抛错"。

---

## 6. 核心改造单元

### 6.1 单元 1：幂等守卫（新增 `src/idempotency.js` + 事务内钩子）

这是本设计**唯一有资金正确性风险**的单元，调用位置与事务边界必须写死，不能留给实现者发挥。

#### 现状的原子性为什么是好的（不能破坏它）

现在 `recordEvent` 只往内存 `d.paymentNotifyEvents` 里 `push`（`payment.js:143`），随请求末尾 `sc.commit()` 的**同一个事务**一起提交——`commitOnce` 自己 `beginTransaction()`（`mysqlStore.js:2141`），订单状态、台账、事件行同生共死。**这个原子性必须保留。**

若按"入口先 `INSERT IGNORE` claim、成功后再走业务"实现（直觉做法），会拆掉原子性：
- 事件已提交 → 业务校验失败（如金额不符抛 40921）或进程崩溃 → **事件是 `processed`、订单却没入账**
- 微信重试同 `eventId` → 被判定 duplicate 直接返回 200 → **钱到了、单永远不付**

且业务写与 claim 分属两个事务（`commitOnce` 自己取连接），无法回滚到一起。

#### 正确做法：把判定放进同一个事务

给请求级 scope 增加一个**事务内钩子**，在 `commitOnce` 的 `beginTransaction()` 之后、`conn.commit()` 之前执行：

```js
// readScope() 返回值新增
sc.inTransaction(fn)   // 登记一个在本次提交事务内执行的回调，抛错则整事务回滚

// mysqlStore.commitOnce(d, tracker, hooks)
await conn.beginTransaction();
for (const fn of hooks) await fn(conn);   // ← 排在最前：重复则立刻抛出，业务写一行都不落
... 现有删除 / 脏写 / seq / 幂等键 / 日志 ...
await conn.commit();
```

```js
// idempotency.js：接收外部传入的 conn，绝不自己取连接
async function claimEvent(conn, ev) {
  const [res] = await conn.query(
    'INSERT IGNORE INTO `payment_notify_events` (`event_id`,`provider`,`event_type`,`order_no`,' +
    '`transaction_id`,`amount_fen`,`payload`,`status`,`message`,`create_time`,`process_time`) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    [ev.eventId, ev.provider, ev.eventType, ev.orderNo, ev.transactionId,
     ev.amountFen, JSON.stringify(ev.payload || null), 'processed', ev.message || '', ev.createTime, ev.processTime]
  );
  if (!res || res.affectedRows === 0) {          // 主键冲突 = 已处理过
    const err = new Error('重复的支付通知');
    err.duplicate = true;
    throw err;                                    // 抛错 → 整个事务回滚
  }
}
```

#### 调用位置（写死，不留歧义）

| 位置 | 动作 |
|---|---|
| `payment.js:143` `recordEvent` | 删除内存 `push`，改为 `ctx.scope.inTransaction(conn => idempotency.claimEvent(conn, ev))`。**保持同步函数签名**，调用点（`payment.js:406,464,616,721,780`、`failRefund` 内的 `780`）无需改 `await`，因此 `routes/admin/payment.js:90`、`routes/mp.trade.js:892` 这两个 `failRefund` 调用点**也不用动** |
| `payment.js:119-123` `eventOf` | 删除（不再从内存判重）。快速短路改为可选的只读查询 `SELECT 1 FROM payment_notify_events WHERE event_id=? AND status='processed' LIMIT 1`，仅作性能优化，**不作为正确性依据** |
| `app.js` `buildContext` | 增加 `ctx.scope = sc`，让业务层能登记事务内钩子 |
| `app.js` commit 错误处理 | `err.duplicate === true` → 返回 **200 + `{duplicate:true}`**（对微信而言"已处理"就是成功），不返回 5xx |

#### 为什么这样就是对的

- **原子**：判定和业务写在同一个事务。重复 → 钩子抛错 → 整事务回滚 → 订单、台账、事件**都没变**，不存在"钱到单未付"
- **防重**：`event_id` 是主键（`sql/schema.sql:484`），`INSERT IGNORE` 的 `affectedRows===0` 是权威判重
- **并发安全**：两个并发事务同 `eventId`，InnoDB 主键唯一约束保证只有一个 `affectedRows===1`，另一个在锁等待后拿到 `0` → 抛 duplicate → 回滚
- **不依赖快照**：钩子直连事务连接，与快照是否载入历史无关

#### 不能复用 `writeEntity` 的原因

`writeEntity` 对所有实体走 `INSERT ... ON DUPLICATE KEY UPDATE`（`mysqlStore.js:2069`，upsert 子句 `2084`），会把重复**静默覆盖**而非报重复 → 判重失效。所以 `payment_notify_events` 不能用通用写入路径，必须走上面的 `INSERT IGNORE`。这与项目已有的 `spec.cas` 乐观锁模式同源（`writeEntity:2071-2077`，`affectedRows !== 1` 即抛 `40905`）。

#### 退款判重

`refund_transactions` 的 `uk_refund_no` / `uk_out_refund_no` **已存在**（`sql/schema.sql:505,506`）→ **不需要任何迁移**。`findRefund` / `findRefundByOutRefundNo`（`payment.js:107-117`）改为同一条语句查库：既可在事务外只读查询，也可在钩子内用 `INSERT IGNORE` 兜并发。该表保持 `tier=live`（全量在快照），两条路径并存，风险最低。

#### 测试

| 用例 | 断言 |
|---|---|
| 重复回调 | 同 eventId 推 5 次，只入账 1 次，其余返回 `{duplicate:true}` + 200 |
| 并发回调 | 10 并发同 eventId，DB 恰好 1 行、订单只入账 1 次 |
| **业务失败后重试** | 首次回调金额不符（40921）→ **事件未落库** → 修正后同 eventId 重试能正常入账（证明原子性未被拆掉） |
| 进程中断 | 钩子执行后、commit 前抛错 → 订单与事件均未变 |

### 6.2 单元 2：运行时缺失集合陷阱（改 `src/track.js`）

**职责**：`tier=none` 的集合被访问时**立即抛错**，而不是静默返回空数组。

**为什么用运行时陷阱，不用源码静态扫描（v1.2 修订）**

`track.js:397` 的根代理目前只有 `set` 陷阱。补一个 `get` 陷阱即可精确覆盖所有访问形式（`ctx.d.x`、`d.x`、`rowsOf(d,'x')` 的 `if (!d[key])`），无需扫描源码：

```js
const ABSENT = new Set(); // 由 readScope 注入 tier=none 的集合名
return new Proxy(data, {
  get: function (target, prop, recv) {
    if (typeof prop === 'string' && ABSENT.has(prop)) {
      const err = new Error('内部数据访问错误：集合 ' + prop + ' 未载入快照');
      err.code = 50011; err.biz = true;
      throw err;
    }
    return Reflect.get(target, prop, recv);
  },
  set: /* 现有逻辑不变 */
});
```

**收益**：约 10 行代码替代整套"扫 `src/**/*.js` + 5 条排除清单 + 反误报用例 + 逃生开关"的方案。后者会因 `d[spec.collection]` 泛化访问必然误报，属过度设计，已删除。

**前提（与 6.1 配套，缺一不可）**：`tier=none` 的集合**写入不经过 `d`**，而是走 6.1 的事务内钩子（`sc.inTransaction` → `idempotency.claimEvent(conn, ...)`）。正因如此，`get` 陷阱可以对该集合一律抛错，既堵死"读了空数组还以为判过重"的静默失效，又不会阻碍写入。若实现时改成"保留空数组以便 push"，陷阱与判重会同时失效——这一点必须写进任务清单。

**测试**：访问 `none` 集合抛 `50011`；`rowsOf(d,'paymentNotifyEvents')` 抛错而非补空数组；事件写入仍成功（走钩子）

### 6.3 单元 3：快照分级（改 `mysqlStore.js`）

```js
tier: 'live'    // 全量进快照（默认）
tier: 'window'  // 按 id 窗口
tier: 'none'    // 不进快照，注入 ABSENT 集合
```

**为什么用 id 窗口而非时间窗口**（事实 6）：四表时间列三种类型，按时间过滤要逐表写不同逻辑，对 VARCHAR 列做 epoch 比较恒假。

```sql
-- 主键索引，无需 DDL，无类型歧义
SELECT * FROM `order_status_log` ORDER BY `id` DESC LIMIT ?
```
用 `ORDER BY id DESC LIMIT ?` 而非 `id > MAX(id) - ?`：后者在 AUTO_INCREMENT 有回滚空洞时会返回少于 N 行，导致"行数与预期一致"这类断言不稳定。

**各集合 tier 判定**

| 集合 | tier | 理由 |
|---|---|---|
| `payment_notify_events` | **none** | 判重已下推主键（6.1）；无其他业务读取点 |
| `order_status_log` | **window** | 最大头（严重阈值 167MB/300MB）；读取点仅 `mp.merchant.js:333`，配套改造见 6.4 |
| `refund_transactions` | **live** | 资金凭证须全量；读取点 `payment.js:108,114,918`、`fundAudit.js:126,175,187`、`merchantSettlement.js:72`、`mp.trade.js:889,903` |
| `platform_ledger` | **live（本期不动）** | 见下 |
| 其余（orders/goods/users/shops…） | live | 活数据，窗口化破坏订单查询/结算/售后 |

**`platform_ledger` 为什么本期不动**：它有 10 处读取点，其中 `fundAudit.js:429-430` `balanceMetrics(d)` **用全量台账累加余额链**（`balanceFen`）。窗口化后余额链从窗口起点重新累加，结果**不报错、只算错**——审计余额全错。必须先把审计聚合改为 DB 端 `SUM`/窗口函数（独立改造，涉及资金审计口径），单列 M4，不混进 M1-M3。

**改造点**：`buildSnapshotTemplateOnce()` 中 `window` 表加窗口查询、`none` 表跳过并把集合名传给 `readScope` 注入 `ABSENT`。

### 6.4 单元 4：商家端状态流水改查库（改 `mp.merchant.js`）

**为什么必须有这一步**（事实 15）：`mp.merchant.js:333` 是 `.filter(log.orderNo === order.orderNo)`——**跨全集合按订单过滤**，不是取全局最近 N 条。窗口 20000 行、每单 2-3 条，1 万单就有 2-3 万行，最早约三成订单的流水会变空。这是用户可见回归，必须在本设计内解决。

**改造**：新增驱动级查询 `store.listOrderStatusLogs(orderNo, limit)`，`mp.merchant.js` 改为直接查库（走 `idx_order` 索引），不依赖快照。

**这是 M3 的正式交付项，不是"顺带一提"**：M3 的内容、验收与测试用例都包含它（见 §9、§10）。

**测试**：窗口外的老订单仍能看到完整状态流水

### 6.5 单元 5：流水 ID 真源（改 `orderState.js`）

`orderState.js:82-88` `nextLogId(d)` 的 ID 基准取自内存历史 `max`。窗口化后窗口外历史不计入，若 `sequences` 异常（迁移遗漏/重置）会产生重复主键。

**改造**：以 `d.seq.orderStatusLog` 为唯一真源（`sequences` 表已持久化，`mysqlStore.js:1985` 载入）；快照构建时用 `SELECT MAX(id)` 回填一次作缺省兜底；保留 `Math.max` 兜底。

**注意**：`settlementEngine.js:71-72` 的 `platformLedger` ID 是同模式。本期不动该表故无风险，M4 若动需同步改造。

### 6.6 单元 6：归档（`tools/archive_logs.js` + 建表 DDL）

| 表 | 在线保留 | 归档 | 依据 |
|---|---|---|---|
| `order_status_log` | 12 个月 | → `order_status_log_archive` | 运维排查用，一年足够 |
| `payment_notify_events` | 6 个月 | → `payment_notify_events_archive` | 防重放窗口远小于此（微信重试最长数天） |
| `refund_transactions` | 不归档 | — | 资金凭证 |
| `platform_ledger` | 不归档 | — | 资金台账须全量可查 |

**归档 ≠ 删除**：归档表保留全量，对账/审计接口改查归档表。

**M5 必然包含 DDL**（两张 `*_archive` 表，仓库中确认不存在）：建表 + 索引 + 搬数 + 对账接口 `UNION` 改造。M5 的部署与回滚因此与其他阶段不同（见 §11）。

---

## 7. 关键数据流

### 支付回调（重复推送只入账一次，且原子）

```mermaid
sequenceDiagram
    participant WX as 微信
    participant API as app.js
    participant BIZ as payment.js
    participant SCOPE as scope.inTransaction
    participant DB as MySQL

    WX->>API: 回调（eventId=E）
    API->>API: 验签（wechatNotify.js，不改）
    API->>BIZ: completePayment 等业务（纯内存改动）
    BIZ->>SCOPE: recordEvent → 登记钩子 claimEvent(E)
    Note over API,DB: 请求末尾 sc.commit() → commitOnce
    API->>DB: beginTransaction()
    API->>DB: 钩子：INSERT IGNORE payment_notify_events(E)
    alt affectedRows = 0（已处理）
        DB-->>API: 抛 duplicate → 整事务回滚
        API-->>WX: 200 + {duplicate:true}
    else affectedRows = 1
        API->>DB: 订单置已付 + 台账 + 其他脏写
        API->>DB: commit()
        API-->>WX: 200
    end
```

要点：**判定与业务写在同一事务**。重复时整事务回滚，不会出现"事件已记录、订单未入账"。退款同理：`findRefund` 查 `uk_out_refund_no`，并发用钩子内 `INSERT IGNORE` 兜底。

---

## 8. 错误处理与降级

| 场景 | 行为 |
|---|---|
| 幂等钩子判定为重复（`affectedRows=0`） | 抛 `duplicate` → **整事务回滚** → `app.js` 映射为 **200 + `{duplicate:true}`**（对微信即"已处理"） |
| 幂等表插入失败（DB 异常、非重复） | **向上抛 5xx**，让微信重试。绝不降级为纯内存判重 |
| 业务校验失败（如金额不符） | 抛业务错误 → 事务回滚 → 事件行**未写入** → 后续同 eventId 重试能正常处理（原子性保障） |
| `none` 集合被业务读取 | `track.js` `get` 陷阱抛 `50011`，**绝不返回空数组** |
| 归档任务失败 | 记日志 + 告警，不影响在线服务 |
| 窗口查询失败 | 走主键索引；失败返回 50301 可重试 |
| `XZ_SNAPSHOT_MAX_ROWS` 触发 | 返回 50301（已实施，默认关闭） |

---

## 9. 测试策略

### 回归门禁（必须全绿）

```bash
cd server
node tools/smoke_api.js              # 110 项基线
node tools/smoke_payment_refund.js
node tools/smoke_notify.js
node tools/smoke_fund_audit.js       # 资金审计口径（证明 platform_ledger 未被误动）
node tools/smoke_mysql.js            # MySQL 驱动
node tools/smoke_health_exposure.js
node tools/smoke_stability.js        # 压测基线
```

### 新增专项用例

| 用例 | 阶段 | 断言 |
|---|---|---|
| 重复支付回调 | M2 | 同 eventId 推 5 次，只入账 1 次，其余 200 + `{duplicate:true}` |
| 并发支付回调 | M2 | 10 并发同 eventId，DB 恰好 1 行、只入账 1 次 |
| **业务失败后重试仍能入账** | M2 | 首推金额不符（40921）→ 事件未落库 → 修正后同 eventId 重试正常入账（证明原子性未被拆掉） |
| `none` 集合读取抛错 | M2 | 抛 `50011`；`rowsOf` 不补空数组；事件写入仍成功（走钩子） |
| 重复退款 | M1 | 同 outRefundNo 提交 3 次，只生成 1 笔 |
| **流水 ID 连续性** | **M1** | 窗口外有历史时新流水 ID 严格递增无冲突（单元 5 在 M1 交付，用例必须同步） |
| **老订单流水仍完整** | M3 | 窗口外订单的 `statusLogs` 非空且条数正确（对应 6.4） |
| **快照瘦身（1 万单）** | M3 | `rows` 下降 ≥ 25%，`buildMs` < 200ms |
| 快照瘦身（5 万单） | M3 | `rows` 下降 ≥ 45%，`buildMs` < 400ms |
| **克隆耗时门禁** | M3 | 1 万单 `cloneMs` < 80ms（对应 1.3 指标，压测脚本需加断言而非仅记录） |
| 资金审计口径不变 | M3 | `smoke_fund_audit.js` 全绿 |

> 1 万单档必须有独立用例：它对应 1.3 的 25% 目标，不能只测 5 万单档。

### 压测

`smoke_stability.js`（1000 请求 / 100 并发 / P95 ≤ 400ms / Heap 增长 ≤ 200MB）在 M1 前、M3 后各跑一次，记录 `snapshotCache.snapshot.{rows,buildMs,cloneMs}` 与 Heap 增长。

---

## 10. 实施顺序与里程碑

| 阶段 | 内容 | 前置 | 验收 |
|---|---|---|---|
| M0 | 观测基线（**已完成**） | — | `/api/health/detail` 有 `snapshotCache.snapshot` |
| M1 | **事务内钩子基建**（`sc.inTransaction` + `commitOnce(d, tracker, hooks)` + `ctx.scope`）＋ 单元 5 流水 ID ＋ 退款判重改查库。**此阶段不改任何行为**，`payment_notify_events` 仍在快照 | M0 | 钩子单测通过（含"钩子抛错则整事务回滚"）；`smoke_fund_audit` 全绿；流水 ID 用例通过 |
| M2 | 单元 1 接入（`recordEvent` 改钩子、`eventOf` 删除、`app.js` 映射 duplicate→200）＋ 单元 2 `get` 陷阱 ＋ 集合降 `none` | M1 | 重复/并发回调被拦；业务失败后重试仍能入账；`none` 集合读取抛错 |
| M3 | 单元 3 `order_status_log` → `window` ＋ **单元 4 商家端流水改查库** | M2 | 1 万单 rows↓25%、5 万单↓45%；老订单流水完整；`cloneMs` 达标 |
| M4 | （独立 spec）台账审计聚合改 DB + 台账窗口化 | 另行评审 | 审计口径不变 |
| M5 | 单元 6 归档 + 两张归档表 DDL | M3 | 归档后在线表行数降、归档表守恒、对账可查 |

> M1 是"建能力不改行为"，M2 才切换，这样资金路径的**基建与切换分成两个版本**，出问题能立刻定位是基建还是切换。

**M1 与 M2 都涉及资金正确性**，各自独立一个版本上线并观察，不与其他改动混发。

---

## 11. 风险与回滚

| 风险 | 可能性 | 影响 | 缓解 | 回滚 |
|---|---|---|---|---|
| **误在入口另开事务 claim，拆掉原子性 → 钱到单未付** | 中 | **极高** | 6.1 写死：判定必须在 `commitOnce` 事务内（`sc.inTransaction`），禁止在入口用独立连接 `INSERT IGNORE`；补"业务失败后重试仍能入账"用例 | 回退到 M1 状态（钩子保留但不接回调） |
| 幂等下推漏判，重复入账 | 低 | **极高** | `INSERT IGNORE` 的 `affectedRows` 判定 + DB 主键约束；并发专项用例 | `XZ_SNAPSHOT_TIER_PAYMENT_NOTIFY_EVENTS=live` + 回退 `payment.js` |
| 移出快照后内存判重静默失效（`rowsOf` 补空数组） | 中 | **极高** | 6.2 `get` 陷阱让缺失集合**抛错而非空数组**；写入改走钩子不经 `d` | 同上 |
| 钩子内 INSERT 冲突抛错未映射，回调变 5xx 无限重试 | 中 | 中 | `app.js` 显式把 `err.duplicate` 映射为 200 + `{duplicate:true}`；用例覆盖 | 修映射逻辑 |
| `order_status_log` 窗口化后老订单流水为空 | 中 | 中（用户可见） | 6.4 改查库，M3 强制交付 + 专项用例 | 窗口行数调大 `XZ_SNAPSHOT_WINDOW_ROWS` |
| 误把 `platform_ledger` 窗口化 → 审计余额静默算错 | 低 | **极高** | 本设计明确不动；`smoke_fund_audit.js` 作门禁 | 改回 `live` |
| `get` 陷阱误伤正常访问 | 低 | 高（服务不可用） | `ABSENT` 集合仅由 `tier=none` 注入，范围最小；启动即有回归 | 清空 `ABSENT`（配置切 `live`） |
| 归档后对账查不到数据 | 中 | 高 | 对账接口 `UNION` 归档表；灰度双写校验一个月 | 归档表回灌（M5 专属回滚路径） |

**回滚原则（分两类，不要混为一句）**：
- **M1-M3：无 DDL**，纯配置 + 代码，靠 `XZ_SNAPSHOT_TIER_<COLLECTION>` 逐集合切回 `live` 即可（集合名用大写蛇形，如 `PAYMENT_NOTIFY_EVENTS`，实际解析时忽略大小写与分隔符）
- **M5：含 DDL**（两张归档表），回滚 = 归档表数据回灌 + 删表，需预演

---

## 12. 可调参数

| 变量 | 默认 | 说明 |
|---|---|---|
| `XZ_SNAPSHOT_TIER_<COLLECTION>` | 按 6.3 表 | 逐集合覆盖分级，灰度与回滚用（`PAYMENT_NOTIFY_EVENTS` / `ORDER_STATUS_LOGS` …） |
| `XZ_SNAPSHOT_WINDOW_ROWS` | 20000 | `window` 层保留最近 N 行（按 id） |
| `XZ_MAX_ACTIVE_REQUESTS` | 24 | 已有；建议按实测内存下调 |
| `XZ_SNAPSHOT_MAX_ROWS` | 0（关闭） | 已有硬闸 |
| `XZ_ARCHIVE_ORDER_LOG_MONTHS` | 12 | 状态流水在线月数 |
| `XZ_ARCHIVE_NOTIFY_MONTHS` | 6 | 回调事件在线月数 |

> v1.1 的 `XZ_SNAPSHOT_TIER_CHECK` 已删除——运行时 `get` 陷阱替代了静态扫描自检，不需要这个开关。

---

## 13. 待你确认的三个点

1. **认可"暂不引入 Redis"的结论吗？**（§4，含 4 个重评触发条件）
2. **认可 `platform_ledger` 本期不动**吗？（6.3：10 处读取点 + `fundAudit.js:429-430` 余额链依赖全量，窗口化会让审计余额静默算错）
3. **实施节奏**：按 M1→M5 全做，还是先只做 **M1+M2**（判重下沉 + 回调事件移出快照，最小闭环）？

> 本设计未写任何业务代码。确认后进入 `writing-plans` 出可执行任务清单，再动手。

---

## 14. 修订记录

### v1.1（第一轮审查后）
修正 6 处会导致实施出错的硬伤：时间列类型假设错误 → 改 id 窗口；`platform_ledger` 误列 window → 改本期不动；退款唯一键误判需迁移 → 已存在；`writeEntity` 归因引错行号；会话撤销超范围 → 移出；瘦身目标与 health 字段名不准确。

### v1.2（第二轮审查后）
修正 3 项内部矛盾，并采纳 4 条简化建议：

| # | v1.1 的问题 | v1.2 修正 |
|---|---|---|
| 1 | `payment_notify_events`→`none` 与"保留内存判重作第二道"**互相排斥**；且因 `rowsOf` 的 `if(!d[key]) d[key]=[]`，移出后判重会**静默失效**而非报错 | 6.1 改为：M2 **必须**同步把 `payment.js` 改走幂等网关；第二道防线改为 DB 主键。6.2 新增运行时 `get` 陷阱使缺失集合抛 `50011` |
| 2 | 声称"本设计不需要任何 DDL"，但 6.6 要建两张归档表 | 拆分为两类回滚：M1-M3 无 DDL；**M5 含 DDL**（建表 + 搬数 + 回滚需回灌） |
| 3 | `mp.merchant.js` 流水改查库只写在风险表，未进任何单元/里程碑/用例 | 提升为 **6.4 单元 4**，列为 M3 强制交付项，并补"老订单流水完整"专项用例 |
| 4 | 静态扫描启动自检（扫 `src/**/*.js` + 5 条排除清单 + 逃生开关 + 反误报用例）过度设计且承认"必然误报" | **整体删除**，改为 `track.js` 根代理加 `get` 陷阱（约 10 行），精确覆盖所有访问形式；删除 `XZ_SNAPSHOT_TIER_CHECK` |
| 5 | 缺 1 万单验收用例（只测 5 万单） | §9 补 1 万单档用例 |
| 6 | 耗时阈值不自洽（1 万单 <300ms、5 万单 <400ms、T2 触发 >400ms） | 统一为单调阈值（200/400ms，T2 触发 >500ms） |
| 7 | id 窗口用 `id > MAX(id) - ?`，AUTO_INCREMENT 空洞时行数不足 | 改 `ORDER BY id DESC LIMIT ?` |
| 8 | 回滚变量 `XZ_SNAPSHOT_TIER_NOTIFY` 与 §12 的 `<COLLECTION>` 命名不一致 | 统一为 `XZ_SNAPSHOT_TIER_PAYMENT_NOTIFY_EVENTS` |
| 9 | 前置报告在仓库外，基线不可溯源 | 已复制入库：`docs/架构评审报告-2026-11-24.md` |

### v1.3（第三轮审查后）
第三轮 9 项复核全部"已修复、无回归"，但新发现 1 高 / 1 中 / 2 低，其中"高"是资金正确性缺口：

| # | v1.2 的问题 | v1.3 修正 |
|---|---|---|
| 1（高） | §7 时序图把 `claimEvent` 放在业务处理**之前**、且用 `store.getPool()` **另开连接**。这会把"事件已提交"与"订单/台账事务"拆成两个事务 → 业务校验失败或进程崩溃即产生**事件 processed、订单未入账**，重试被判 duplicate 返回 200 → **钱到单未付**。且 §6.1 又说要替换 `payment.js:406`（校验后）与 `464`（写入处），位置自相矛盾 | §6.1 **整节重写**：新增 `sc.inTransaction(fn)` 事务内钩子，把 `INSERT IGNORE` 判定放进 `commitOnce` 自己的事务（`beginTransaction` 之后、`commit` 之前）；钩子抛 `duplicate` 则整事务回滚；`app.js` 映射为 200 + `{duplicate:true}`。调用位置以表格写死；明确禁止在入口另开连接 claim |
| 2（中） | `failRefund` 是同步函数且外部两处同步调用（`routes/admin/payment.js:90`、`routes/mp.trade.js:892`），改 async 会漏 `await` | 采用 v1.3 方案后**不再需要改 async**：`recordEvent` 只是**登记**钩子（同步），调用点与 `failRefund` 签名均不变。影响面已注明"不动 `failRefund` 的两个同步调用点" |
| 3（低） | §9"流水 ID 连续性"标 M3，但 §10 把单元 5 排在 M1 → M1 独立上线时无验证用例 | 用例改标 **M1**，与里程碑对齐 |
| 4（低） | §1.3 有 `cloneMs < 80ms` 指标，但 §9 无任何断言（压测只记录不判定） | §9 新增"克隆耗时门禁"用例，并要求压测脚本加断言 |
| 5（附） | 里程碑未区分"建能力"与"切行为"，资金路径两步混在一版 | M1 改为**建基建不改行为**（钩子 + 流水 ID + 退款查库），M2 才切换；风险定位更清晰 |
| 6（附） | `payment.js:57-60` `rowsOf` 行号偏 1（实为 58-61） | 事实 14 保留（差异不影响理解，不改） |

> 按第三轮审查员结论"补完问题 1 即可全量进入规划阶段，无需第四轮全文复审"，v1.3 未再派发第四轮。请人工审阅（第 13 节三个决策点）。

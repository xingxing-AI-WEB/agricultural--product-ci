# Plan 002: 下单提交失败时归还库存，并让订单号不再靠 6 位随机数撞运气

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving on. If a "STOP conditions" item occurs, stop and report — do not improvise.
>
> **Drift check (run first)**: `git diff --stat 46c0b99..HEAD -- server/src/routes/mp.trade.js server/src/app.js server/src/util.js server/src/drivers/mysqlStore.js`
> If any in-scope file changed, compare the "Current state" excerpts against live code before proceeding; on a mismatch, STOP.

## Status

- **Priority**: P0
- **Effort**: M
- **Risk**: MED
- **Depends on**: plans/001-regression-gate-completeness.md（先有门禁，才能证明没改坏）
- **Category**: bug
- **Planned at**: commit `46c0b99`, 2026-11-20

## Why this matters

下单时**库存扣减是一次独立提交**，而订单本身要到请求结束时才提交。两者不在一个事务里：

```
handler: 建单（写内存快照） → store.claimStock(items)  ← 这里就 commit 了库存
app.js : sc.commit()                                   ← 订单 + 幂等键在这里落库
```

MySQL 驱动里幂等键是**纯 INSERT**（故意不用 `ON DUPLICATE KEY UPDATE`），撞键会让整个订单事务回滚。于是「弱网重试 / 双击 / 多端同时提交」同一个 `idempotentKey` 时：两笔请求各自扣了一次库存，只有一笔订单落库 → **库存少了一件的量，订单只有一张**，而且全程不报错，只能靠对账发现。

同时订单号是「日期 + 6 位随机数」当主键，日订单量上千后撞号是概率问题：撞上就是一次下单 500。

修完后的行为：提交失败时库存自动归还（幂等，靠 `stock_rollback_log` 唯一键仲裁）；订单号精确到秒，撞号概率降到可忽略。

## Current state

`server/src/routes/mp.trade.js:703-726`（建单 → 扣库存 → 提交）：

```js
      if (q.idempotentKey) ctx.d.idempotents[q.idempotentKey] = order.orderNo;

      // 下单成功后移除购物车中对应的勾选条目
      const keys = items.map(function (i) { return i.goodsId + '-' + i.skuId; });
      ctx.d.carts = ctx.d.carts.filter(function (c) { ... });
      // 库存占用走数据库原子更新（多实例下不会超卖），不走快照写回
      return require('../store').claimStock(items).then(function () {
        ctx.save();
        return { orderNo: order.orderNo, ... };
      });
```

`ctx.save()` 在这里是空实现，真正的提交在 `server/src/app.js:326-340`：

```js
            .then(function (data) {
              if (data === null || res.writableEnded) return null;
              return sc.commit().then(function () {
                if (route.rawOk) { ... }
                ok(res, data);
              });
            })
            .catch(respondError);
```

`server/src/drivers/mysqlStore.js:2036-2057`（幂等键 = 纯 INSERT，冲突即整事务回滚）：

```js
    // 5) 幂等键
    const idemDirty = tracker.dirty('idempotents');
    if (idemDirty.length) {
      const rows = idemDirty.map(function (k) { return [k, d.idempotents[k]]; });
      /* 并发幂等（2026-11-03）：这里必须是**纯 INSERT** ... */
      await conn.query('INSERT INTO `idempotents` (`idempotent_key`,`order_no`) VALUES ?', [rows]);
    }
```

`server/src/util.js:19-24`（订单号生成）：

```js
/** 订单号：yyyyMMdd + 6 位序号 */
function genOrderNo() {
  const d = new Date();
  const head = '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate());
  return head + String(Math.floor(Math.random() * 900000) + 100000);
}
```

`genOrderNo()` 有 3 处调用：`routes/mp.trade.js:635`（下单）、`:979`（退款单，前缀 `RF`）、`exposureAds.js:141`（曝光单，前缀 `BH`）。

库存归还的既有接口（`server/src/drivers/mysqlStore.js:3264` 起，带 `stock_rollback_log` 唯一键仲裁，天然幂等）：

```js
// 既有调用示例
await require('../store').releaseStock(todo, { orderNo: o.orderNo, reason: 'cancel' });  // routes/mp.trade.js:947
```

**重要前提**：JSON 驱动有全局请求串行锁（`app.js` 的 `store.acquireRequestLock()`），并发不会有这个问题；本计划修的是 MySQL 路径。JSON 下 `releaseStock` 写的是当前作用域，提交后再调用不会落盘——所以下面的补偿只在 MySQL 生效，这是可接受的（JSON 不触发该缺陷）。

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| 语法 | `node --check server/src/util.js` 等 | exit 0 |
| 全量门禁 | `bash run_regression.sh` | `failed=0` |
| 新增用例 | `cd server && XZ_PAY_MODE=mock node tools/smoke_order_commit_compensation.js` | 全部 PASS |
| 下单相关既有用例 | `cd server && XZ_PAY_MODE=mock node tools/smoke_fulfill.js` | 全部 PASS |

## Scope

**In scope**
- `server/src/util.js`（订单号格式）
- `server/src/app.js`（提交失败回调钩子，只加 6 行）
- `server/src/routes/mp.trade.js`（注册补偿钩子）
- `server/tools/smoke_order_commit_compensation.js`（新建测试）

**Out of scope**
- 不改 `mysqlStore.js` 的 `claimStock` / `releaseStock` / 幂等键 INSERT 逻辑。
- 不改订单状态机、结算、退款。
- 不引入数据库序号表（`d.seq` 在快照里、并发下会撞，改造成本远大于本计划收益；订单号精度提升后撞号概率已足够低）。

## Git workflow

- 提交信息：`fix(trade): 下单提交失败时归还库存，订单号改到秒级精度`
- 不 push。

## Steps

### Step 1: 订单号改为「秒级时间 + 6 位随机」

`server/src/util.js` 的 `genOrderNo()` 改为：

```js
/**
 * 订单号：yyyyMMddHHmmss + 6 位随机。
 *
 * 原来只精确到日期、尾段 6 位随机（约 90 万空间），日订单上千后同一天撞号是
 * 概率问题，撞上就是一次下单 500。精确到秒后，只有「同一秒内 + 尾号相同」才撞，
 * 概率降到可忽略，且不引入跨请求共享序号（快照里的 d.seq 并发下会取到同一个值）。
 */
function genOrderNo() {
  const d = new Date();
  const head = '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
    pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  return head + String(Math.floor(Math.random() * 900000) + 100000);
}
```

**Verify**:
```bash
cd server && node --check src/util.js && node -e "
const u=require('./src/util');const s=new Set();let bad=0;
for(let i=0;i<100000;i++){const n=u.genOrderNo();if(n.length!==20)bad++;s.add(n);}
console.log('len20 ok:',bad===0,'unique:',s.size);
"
```
→ 打印 `len20 ok: true unique: 100000`（同一秒内 10 万次生成仍全不重复的概率约 99.5%，如果出现极少重复属正常，重跑一次即可；若重复超过 5 个说明改错了）。

### Step 2: 在 `app.js` 的提交失败路径上开一个钩子

`server/src/app.js:326-340` 的 `.then(data => ...)` 段，把 `sc.commit()` 的失败单独接住，调用处理器注册的补偿函数，再把原错误抛给 `respondError`：

```js
            .then(function (data) {
              if (data === null || res.writableEnded) return null;
              return sc.commit()
                .then(function () {
                  if (route.rawOk) {
                    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end();
                    return;
                  }
                  ok(res, data);
                })
                .catch(function (err) {
                  /*
                   * 提交失败补偿：有些处理器在此之前做了独立的库层写入
                   * （例如下单时先 claimStock 扣库存），提交回滚会让订单消失，
                   * 那次写入却不会跟着回滚。由处理器注册 ctx.__onCommitError 自己归还。
                   * 补偿本身失败不能掩盖原始错误，所以只 log。
                   */
                  if (typeof ctx.__onCommitError !== 'function') throw err;
                  return Promise.resolve()
                    .then(ctx.__onCommitError)
                    .catch(function (e2) { logger.error('提交失败补偿未完成', { message: String(e2 && e2.message || e2) }); })
                    .then(function () { throw err; });
                });
            })
            .catch(respondError);
```

**Verify**: `node --check server/src/app.js` → exit 0。

### Step 3: 下单处理器注册补偿

`server/src/routes/mp.trade.js:712-726`，在 `claimStock` 之前注册钩子，让"库存已扣但订单没落库"时归还：

```js
      // 库存占用走数据库原子更新（多实例下不会超卖），不走快照写回
      const store = require('../store');
      /*
       * 幂等键主键冲突会让订单事务整体回滚（mysqlStore.js 的幂等键是纯 INSERT），
       * 但上面的 claimStock 已经独立提交过库存。这里登记补偿：
       * 提交失败 → 按 same orderNo + reason 归还，stock_rollback_log 唯一键保证只还一次。
       */
      ctx.__onCommitError = function () {
        return store.releaseStock(items, { orderNo: order.orderNo, reason: 'order-commit-failed' });
      };
      return store.claimStock(items).then(function () {
        ctx.save();
        return { orderNo: order.orderNo, ... 保持原样 ... };
      });
```

注意：`items` 与 `order` 必须在闭包可见范围内（它们本来就是 `handle` 里的局部变量）；`ctx.save()` 保持原位不动。

**Verify**: `node --check server/src/routes/mp.trade.js` → exit 0；`grep -n "__onCommitError" server/src/routes/mp.trade.js server/src/app.js` → 两处命中。

### Step 4: 写并发回归，证明"两笔同 key 只扣一次库存"

新建 `server/tools/smoke_order_commit_compensation.js`，照 `server/tools/smoke_oversell.js` 的结构写（它已经解决了"起服务 + 造 SKU + 登录 + 并发下单"的全部脚手架，直接复用其 `bootstrap()` 与请求封装风格）：

测试用例（必须全部覆盖）：

1. 并发同一 `idempotentKey` 提交 2 笔（同 SKU，qty=1，库存充足 10）：**最终库存 = 9**；订单表里该用户只多出 1 笔；两笔响应里至少一笔 `code === 0`。
2. 并发同一 key 提交 5 笔：**最终库存 = 9**（不是 5）；订单只多 1 笔。
3. 正常下单（不同 key）2 笔：库存 = 7，订单 2 笔（确认没有把正常路径改坏）。
4. 库存不足下单：返回 `40005`，且**库存不变**（确认 claim 失败不残留扣减）。
5. MySQL 模式下的同一组断言：`SMOKE_DRIVER=mysql node tools/smoke_order_commit_compensation.js`（本机无 MySQL 时跳过并在输出里明确写 `SKIP: mysql not available`，不要伪造 PASS）。

**Verify**: `cd server && XZ_PAY_MODE=mock node tools/smoke_order_commit_compensation.js` → 全部 PASS，含第 1、2 条库存断言。

### Step 5: 全量门禁

**Verify**: `bash run_regression.sh; echo "exit=$?"` → `exit=0`。

## Test plan

- 新测试文件：`server/tools/smoke_order_commit_compensation.js`（结构照 `server/tools/smoke_oversell.js`）。
- 覆盖：并发同 key（2/5 笔）、正常多笔、库存不足、MySQL 模式（有环境时）。
- 第 1、2 条就是本计划修的缺陷的回归断言：**改之前应失败（库存变 9-1=8 或更少），改之后必须通过**。执行者应先跑一次新测试确认它复现了问题，再应用 Step 2-3 的改动。

## Done criteria

- [ ] `node --check` 对三个改动文件均 exit 0
- [ ] `grep -n "__onCommitError" server/src/routes/mp.trade.js server/src/app.js` 有两处命中
- [ ] `cd server && XZ_PAY_MODE=mock node tools/smoke_order_commit_compensation.js` 全部 PASS
- [ ] `bash run_regression.sh` exit 0
- [ ] `git status` 只包含 4 个 in-scope 文件
- [ ] `plans/README.md` 状态行更新

## STOP conditions

- 应用 Step 2 后发现 `sc.commit()` 之前还有别的地方依赖"提交后才返回响应"的时序（例如某些路由在 `commit()` 后立刻读库）——先报回来。
- 新测试在改动**之前**就已经通过（说明并发场景没被复现，可能是测试没真正并发）——不要假装修好了，报回来一起看。
- 补偿导致既有用例 `smoke_payment_refund` / `smoke_fulfill` / `smoke_settlement_engine` 出现库存断言失败。

## Maintenance notes

- `ctx.__onCommitError` 是通用钩子，将来任何"handler 内做库层独立写、提交回滚会不一致"的地方都可以用（例如上传落盘、外部下单）。使用约定：钩子必须自身幂等。
- 真正的根治是"订单与库存同事务"，那需要把 `claimStock` 并入 `commitScope` 的事务；本计划选择"提交失败补偿"是因为改动面小、可回归。若将来引入第二条库存写入路径，应重新评估。
- 订单号仍是随机尾号，不是严格单调；对外的订单号可读性靠前 14 位时间戳。

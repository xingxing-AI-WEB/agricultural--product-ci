# Plan 001: 把最关键的冒烟脚本全部纳入回归门禁，并给门禁本身加"漏跑检测"

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving on. If a "STOP conditions" item occurs, stop and report — do not improvise.
>
> **Drift check (run first)**: `git diff --stat 46c0b99..HEAD -- run_regression.sh server/tools/`
> If `run_regression.sh` or `server/tools/smoke_*.js` changed since this plan was written, compare against the "Current state" excerpts before proceeding; on a mismatch, treat it as a STOP condition.

## Status

- **Priority**: P0
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none
- **Category**: tests
- **Planned at**: commit `46c0b99`, 2026-11-20

## Why this matters

`run_regression.sh` 是仓库唯一的"一条命令验证整个系统"入口，但它只串了 56 个冒烟脚本里的 33 个。漏掉的正是在钱和孩子上最要命的几个：`smoke_oversell.js`（并发超卖）、`smoke_prod_order_flow.js`（生产下单全链路）、`smoke_fund_audit.js`（资金对账）、`smoke_wechat_shipping.js`（发货同步），以及本仓库最近新写的 `smoke_shop_setup_gate.js`、`smoke_store_name.js`。

后果是"门禁全绿"这个信号本身不可信——最该跑的用例恰好不在门禁里。补上之后，后续所有修复（下单事务、配置口径、物流验签）才有"改完能证明没坏"的验证前提，所以这条必须排第一。

## Current state

`run_regression.sh`（仓库根目录）用一个 `run_test` 帮助函数按顺序跑用例：

```bash
# run_regression.sh:16-34
run_test() {
  local name="$1"
  local dir="$2"
  local script="$3"
  ...
  ( cd "$ROOT/$dir"; timeout 240 node "$script" 2>&1 ) | tee -a "$LOG"
  local rc=${PIPESTATUS[0]}
  ...
}
```

用例清单（`run_regression.sh:36-78`），格式为 `run_test <显示名> <目录> <脚本路径>`：

```bash
# run_regression.sh:45-53
run_test "..." server tools/smoke_api.js
run_test "..." server tools/smoke_admin.js
run_test "..." server tools/smoke_notify.js
run_test "..." server tools/smoke_account_security.js
run_test "..." server tools/smoke_security.js
run_test "..." server tools/smoke_farmer_onboard.js
run_test "..." server tools/smoke_merchant_onboard.js
run_test "..." server tools/smoke_merchant_scope.js
run_test "..." server tools/smoke_batch1.js
```

脚本结尾跑 MySQL 专项、小程序静态校验、运营端构建与生产守卫，最后 `exit "$FAILED"`：

```bash
# run_regression.sh 尾部
echo ">>> admin build" | tee -a "$LOG"
(cd "$ROOT/admin" && npm run build) | tee -a "$LOG"
BUILD_RC=${PIPESTATUS[0]}

echo ">>> admin production guard" | tee -a "$LOG"
(cd "$ROOT/admin" && node tools/verify_production_build.js) | tee -a "$LOG"

echo "=== REGRESSION DONE $(date) failed=$FAILED ===" | tee -a "$LOG"
exit "$FAILED"
```

**未被门禁引用**的 23 个脚本（用 `grep` 逐个对照得到，当前状态）：

```
smoke_admin_fixes.js  smoke_audit_redaction.js  smoke_care.js  smoke_community_repair.js
smoke_consistency.js  smoke_database_guard.js  smoke_distribute.js  smoke_donate.js
smoke_duration.js  smoke_fund_audit.js  smoke_goods_l3_cleanup.js  smoke_message.js
smoke_mp_settlement_params.js  smoke_oss.js  smoke_oversell.js  smoke_prod_order_flow.js
smoke_purge_legacy.js  smoke_recent_views.js  smoke_settlement_realtime.js
smoke_shop_setup_gate.js  smoke_stability.js  smoke_store_name.js  smoke_wechat_shipping.js
```

仓库约定：冒烟脚本自己起进程、自己准备临时数据目录，`NODE_ENV=test`，真实支付必须显式 `XZ_PAY_MODE=mock`（见 `run_regression.sh:5-8` 与 `server/tools/smoke_oversell.js:1-37` 的写法）。提交信息用中文约定式，例如 `fix(store): ...`、`feat(merchant): ...`。

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| 全量门禁 | `bash run_regression.sh`（仓库根目录） | 末尾 `=== REGRESSION DONE ... failed=0 ===`，退出码 0 |
| 单跑一个冒烟 | `cd server && XZ_PAY_MODE=mock node tools/<x>.js` | 退出码 0 |
| 语法检查 | `node --check server/tools/<x>.js` | 退出码 0 |
| 漏跑检测（本计划新增） | `node server/tools/gate_coverage.js` | 输出 `OK` 且退出码 0 |

## Scope

**In scope**
- `run_regression.sh`（只新增用例与漏跑检测调用，不改动已有用例）
- `server/tools/gate_coverage.js`（新建）
- `server/tools/gate_allowlist.txt`（新建，记录"确认不进门的脚本 + 理由"）

**Out of scope**
- 不改任何 `server/tools/smoke_*.js` 的断言与逻辑。发现脚本本身有问题时，记录在 `plans/README.md`，不要顺手改。
- 不改 `server/src`、`admin/src`、`wx-app`。
- 不动 MySQL 专项段落（`run_regression.sh:100-140`）。

## Git workflow

- 分支：可直接在当前分支提交（仓库历史就是直提 master）。
- 提交信息：`test(gate): 回归门禁补入超卖/资金/生产下单等 8 个冒烟并加漏跑检测`
- 不 push。

## Steps

### Step 1: 建立基线

在仓库根目录跑一次全量门禁，记下结果与日志路径（脚本会写 `server/logs/regression_<时间戳>.log`）。

**Verify**: `bash run_regression.sh; echo "exit=$?"` → 打印 `exit=0`。
若已失败：**STOP**，把失败的用例名与日志尾部报回来，不要继续（否则后面分不清是谁弄坏的）。

### Step 2: 逐个单跑候选脚本，只收通过的

对下列 8 个脚本逐个执行，记录退出码：

```bash
cd server
for s in smoke_oversell smoke_prod_order_flow smoke_fund_audit smoke_wechat_shipping \
         smoke_settlement_realtime smoke_distribute smoke_oss smoke_donate; do
  echo "== $s"; XZ_PAY_MODE=mock timeout 240 node tools/$s.js >/tmp/$s.log 2>&1; echo "rc=$?";
done
```

**Verify**: 每个脚本都打印 `rc=0`。
任何 `rc!=0` 的脚本**不要**加进门禁，先把它写进 Step 4 的 allowlist 并在提交信息里注明"待修"；如果失败信息指向真实业务缺陷（例如断言库存不符），**STOP** 并报回来——那可能是新发现的 bug，不是脚本问题。

### Step 3: 把通过的用例接进门禁

在 `run_regression.sh` 第 78 行（`smoke_bootstrap_real_data.js` 那一行）之后、MySQL 专项段之前，新增一段，风格与既有行完全一致：

```bash
echo "" | tee -a "$LOG"
echo ">>> 上线前审计补入（2026-11-20）" | tee -a "$LOG"
run_test "oversell" server tools/smoke_oversell.js
run_test "prod order flow" server tools/smoke_prod_order_flow.js
run_test "fund audit" server tools/smoke_fund_audit.js
run_test "wechat shipping" server tools/smoke_wechat_shipping.js
run_test "settlement realtime" server tools/smoke_settlement_realtime.js
run_test "distribute" server tools/smoke_distribute.js
run_test "oss" server tools/smoke_oss.js
run_test "shop setup gate" server tools/smoke_shop_setup_gate.js
run_test "store name" server tools/smoke_store_name.js
```

只写 Step 2 里 `rc=0` 的那些；`smoke_shop_setup_gate.js` 与 `smoke_store_name.js` 是纯函数级脚本（不起服务、无副作用），无论 Step 2 如何都应加入，若它们失败说明代码真的坏了，**STOP**。

**Verify**: `grep -c "run_test " run_regression.sh` → 数字比改动前多出实际加入的条数。

### Step 4: 给门禁本身加漏跑检测

新建 `server/tools/gate_coverage.js`：扫描 `server/tools/smoke_*.js` 全量文件，逐个检查是否在 `run_regression.sh` 里被引用；未被引用且不在 allowlist 的脚本列为"漏跑"，有漏跑则退出码 1。

关键实现要求（照抄即可）：

- 仓库根目录用 `path.resolve(__dirname, '../..')` 定位，不要写死绝对路径。
- 正则用 `/tools\/smoke_[A-Za-z0-9_]+\.js/` 从 `run_regression.sh` 文本里提取已引用集合。
- allowlist 文件 `server/tools/gate_allowlist.txt`：一行一个文件名 + ` # 理由`，`#` 开头为注释。
- 输出示例：`MISSING: smoke_care.js`，全部覆盖时输出 `OK: 56/56 smoke scripts referenced`。

新建 `server/tools/gate_allowlist.txt`，把 Step 2 中 `rc!=0` 的脚本按下面格式登记（每个都要有理由，不许留空理由）：

```
smoke_care.js  # 待修：当前断言依赖种子数据，先在 P2 修
```

**Verify**: `node server/tools/gate_coverage.js; echo "exit=$?"` → 退出码 0（若还有漏跑，按输出补进 run_regression.sh 或 allowlist，不要放宽检测）。

然后在 `run_regression.sh` 尾部（`admin production guard` 之后、`echo "=== REGRESSION DONE"` 之前）接入：

```bash
echo ">>> gate coverage" | tee -a "$LOG"
node "$ROOT/server/tools/gate_coverage.js" | tee -a "$LOG"
GATE_RC=${PIPESTATUS[0]}
[ "$GATE_RC" -eq 0 ] || FAILED=1
```

### Step 5: 全量复跑

**Verify**: `bash run_regression.sh; echo "exit=$?"` → `exit=0`，且日志里能看到新增用例的 `[PASS]` 行与 `gate coverage` 行。

## Test plan

- 本计划不改业务代码，测试即门禁本身。
- 新增用例的验证就是 Step 5 的全量通过，以及"人为制造漏跑"的自检：临时把一个已引用脚本从 `run_regression.sh` 注释掉，`node server/tools/gate_coverage.js` 必须退出码 1 并打印该文件名；确认后恢复。

## Done criteria

- [ ] `bash run_regression.sh` 退出码 0，日志含新增用例的 `[PASS]`
- [ ] `node server/tools/gate_coverage.js` 退出码 0
- [ ] `grep -c "run_test " run_regression.sh` 比改动前多出实际加入的条数
- [ ] `git status` 只包含 `run_regression.sh`、`server/tools/gate_coverage.js`、`server/tools/gate_allowlist.txt`
- [ ] `plans/README.md` 状态行更新

## STOP conditions

- Step 1 的基线门禁本来就失败。
- Step 2 中某个脚本因**业务断言不符**失败（不是环境/依赖问题）。
- 为了让门禁变绿而想放宽 `gate_coverage.js` 的判定（例如把漏跑当警告）——不允许，改为补 allowlist 并写理由。

## Maintenance notes

- 以后每新增一个 `smoke_*.js`，要么接进门禁，要么在 `gate_allowlist.txt` 写一行理由，否则门禁会红。这是刻意的：让"漏跑"变成显式决定。
- 门禁总时长目前约 10 分钟量级，新增 9 个用例后会进一步变长；若超过 20 分钟，优先考虑把 `smoke_oversell` / `smoke_prod_order_flow` 之外的重脚本改成并行执行，而不是删用例。

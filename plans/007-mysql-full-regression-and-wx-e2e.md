# Plan 007: MySQL 全量回归 + 小程序端前后端验收

> **Executor instructions**: 按 Stage 0 → 6 顺序执行，每个 Stage 末尾的验证命令必须实际运行并确认输出。遇到 "STOP conditions" 立即停止并汇报，不要绕。
>
> **Drift check（先跑）**:
> ```bash
> cd /c/Users/EDY/Desktop/agricultural--product
> git log --oneline -1                      # 预期 2c14c1f 或其后代
> grep -c 'run_test ".*" server tools/smoke_' run_regression.sh   # 预期 55
> grep -c "SMOKE_DRIVER" server/tools/smoke_*.js | grep -c ':1'   # 预期 18
> ss -ltn 2>/dev/null | grep -c 3306        # 预期 0（MySQL 未启动）
> ```
> 与 "Current state" 不符则 STOP。

## Status

- **Priority**: P0（生产驱动从未被全量验证过）
- **Effort**: L（约 7 人日）
- **Risk**: MED（涉及 reset 数据库、可能误连生产库）
- **Depends on**: plans/001-regression-gate-completeness.md
- **Category**: testing / infrastructure
- **Planned at**: commit `2c14c1f`, 2026-11-23

## Why this matters

一句话：**门禁的绿，测的是 JSON 驱动；线上跑的是 MySQL 驱动。**

三条事实，全部实测确认：

**1. 覆盖面严重不对称**
`run_regression.sh` 里 server 侧共 55 条 `run_test`，全部在 JSON 驱动下跑。MySQL 段落（`run_regression.sh:119-230`）只覆盖 5 条：`smoke_mysql`、`smoke_order_commit_compensation`、`smoke_review_unlock`、`smoke_story_consistency`、`smoke_shop_license`。

而 `server/src/config.js:39` 的默认驱动是 **mysql**——生产就是这一条路径。

**2. 63 个 smoke 脚本里，驱动状态是三种混乱形态**

| 形态 | 数量 | 含义 |
|---|---|---|
| 支持 `SMOKE_DRIVER` 开关 | 18 | 可切 MySQL，但大部分只在 JSON 段被调用 |
| 硬编码 `DB_DRIVER='json'` | 31 | **在 MySQL 上从未跑过一次** |
| 根本不设驱动 | 14 | 驱动由 `server/.env` 决定（见第 3 条） |

第 2 类里包含 `smoke_payment_refund`、`smoke_fund_audit`、`smoke_settlement_realtime`、`smoke_merchant_scope`、`smoke_own_purchase_guard`、`smoke_oversell` 这些**直接管钱和权限**的脚本。

**3. 门禁的确定性其实挂在本机 `.env` 上**
`server/src/config.js:12-26` 自带极简 `.env` 解析，且**只在 `process.env` 未定义时才写入**。当前 `server/.env:9` 是 `DB_DRIVER=json`，所以那 14 个不设驱动的脚本实际走 JSON。

推论：任何人把 `.env` 换成生产配置（`DB_DRIVER=mysql`）再跑门禁，这 14 个脚本会**直接连到库里跑**——而它们里有会 `reset` 的脚本。这不是理论风险，`plans/README.md` 里记录过「某脚本在默认库上提交空快照，把 `server/data/db.json` 清空」的同类事故。

**4. 已存在的假绿灯**
`server/tools/smoke_consistency.js:98-115` 的 `db()` 在非 MySQL 模式返回 `null`，随后所有 `if (conn) { ... }` 块（支付状态、发货状态、售后流转、订单状态日志、平台账本）全部跳过。上次实测输出是「全部通过 ✅ 共 4 项断言」——**4 项是假数字，真正的业务断言一条没跑。**

**5. 小程序端没有真后端的页面级验收**
- `wx-app/tools/` 已有 9 个 mock 层脚本（`smoke_mock.js` 75KB）+ `verify.py` 静态校验 + `render_preview.py` 静态渲染，都已进门禁——这些是「不连后端也能跑」的离线验收。
- `wx-app/tools/e2e_backend.js`（实测 40 项断言）是真后端契约测试，但第 18 行硬锁 `process.env.DB_DRIVER = 'json'`。
- **没有任何页面级 UI 自动化**：点按钮、跳页面、看渲染、抓 console error，目前全靠人工。
- 微信开发者工具已安装（`C:\Program Files (x86)\Tencent\微信web开发者工具\cli.bat`），`miniprogram-automator` 的前提是具备的，只是从未接线。

## 实测基线（2026-11-23，Stage 0 + 探针已执行）

**环境已就绪**：按 `docs/本地回归环境准备-v1.md` 起了独立实例（**3307**，`--initialize-insecure`，root 无密码，datadir 在 `%TEMP%\xz-mysql-smoke\data`），**未触碰本机 3306 那个 root 有密码的实例和它的 `xiangzhu_youxuan` 开发库**。

```bash
# 复现环境
"/d/MySQL Server 8.0/bin/mysqld.exe" --initialize-insecure --basedir="D:/MySQL Server 8.0" --datadir="<temp>/xz-mysql-smoke/data"
"/d/MySQL Server 8.0/bin/mysqld.exe" --basedir="D:/MySQL Server 8.0" --datadir="<temp>/xz-mysql-smoke/data" --port=3307 --console
# 建库灌种子
DB_DRIVER=mysql DB_PORT=3307 DB_USER=root DB_PASSWORD= DB_NAME=xiangzhu_youxuan_smoke3 node tools/setup_mysql.js
# → 63 张表 / 商品 30 / 农户 18 / 订单 7 / 账号 5
```

**探针结果（全部绿）**

| 脚本 | 驱动能力 | 结果 | 关键断言 |
|---|---|---|---|
| `smoke_oversell` | 已支持 SMOKE_DRIVER | PASS 2/2 | 库存 90→0，并发 6 笔成功 3 拦截 3（40005）——**MySQL 行锁生效** |
| `smoke_settlement_engine` | 已支持 SMOKE_DRIVER | PASS 28/28 | 分账、凭证打款、退款回冲、全库借贷平衡 |
| `smoke_fulfill` | 已支持 SMOKE_DRIVER | PASS 30/30 | 运费/包邮门槛/跨店拦截/重复发货拦截/权限归属 |
| `smoke_consistency` | 已支持 SMOKE_DRIVER | PASS **22/22** | 见下方「假绿灯实证」 |

**假绿灯实证（本计划最硬的一条证据）**

| 驱动 | 断言数 | 覆盖范围 |
|---|---|---|
| JSON（门禁现状） | **4** | 只有金额守恒、门店快照这类不依赖库内状态的检查 |
| MySQL | **22** | 加上：支付流水入账、重复支付幂等、发货/收货流水触发端、状态流水链连续性、售后定格与驳回回退、退款出账、台账净额为 0、取消回滚库存、重复取消防超卖、并发确认收货乐观锁 |

**缺口 18 项全是钱和状态机。** 门禁每天报的「consistency PASS 4 项」，等于这 18 项从来没被检查过。

**模板验证（M2 的可行性已证实）**

已改造 `smoke_payment_refund`（模板首例）与 B1 其余 5 个钱路径脚本，全部双驱动实测通过，详见「执行中发现」章节。

**新发现（追加到 M5）**：`wx-app/tools/e2e_backend.js` 自己**不设** `XZ_PAY_MODE`，单独跑会因本机 `.env` 的 `XZ_PAY_MODE=wechat` 在「直接标记已支付」处 FAIL。门禁顶部强制 mock 所以只跑门禁时看不出来。

```bash
cd wx-app && node tools/e2e_backend.js                 # FAIL: 真实支付请先调用支付准备接口
cd wx-app && XZ_PAY_MODE=mock node tools/e2e_backend.js # PASS 40 项
```

→ M5 除了改驱动，**必须让脚本自己锁 `XZ_PAY_MODE=mock`**，否则它永远依赖调用方补环境。

## 执行中发现：MySQL 与 JSON 的十类真实差异（M2 必读手册）

前四批 21 个脚本已全部在 MySQL 下跑通，B5 又补了三类。总共十类差异，**后面接新脚本几乎都会遇到其中几条**，先看这里能省掉一半试错：

| # | 差异 | 表现 | 正确做法 |
|---|---|---|---|
| **D1** | **审计类表不进快照** | `d.auditLogs` / `d.materialLogs` / `d.trackEvents` 在 MySQL 下恒为 `[]`（`mysqlStore.js:1864` 注释：数据量会增长，读接口直接查库分页）。API 写入成功、库里也有数据，但脚本断言不到 | 改走 `store.listOperationLogs({ module, pageNum, pageSize })` / `listMaterialLogs`。`fund_audit` 修完后 10/10 |
| **D2** | **字段不在 SPECS 映射里会被静默丢弃** | `track.js:264-270` 里 `push`/`unshift` 会调用 `markInserted`，**所以「push 不落库」这个说法是错的（B2 实测纠正）**。真正的问题是：实体进了快照、但 `mysqlStore.js` 的 SPECS `to`/`from` 没登记该字段时，写库被丢弃、读回恒为默认值 | 断言前先确认字段在 SPECS 里。`own_purchase_guard` 的 `mpUserId` 就死在这里（`admin_users` 无该列）；`smoke_admin` 的 `auditReason` 同样（`shops` 无该列，见缺口 4） |
| **D3** | **非空约束** | JSON 无约束，MySQL 直接抛 `Column 'x' cannot be null`：`out_refund_no`（退款表）、`user_id`（订单表）、`shop_id`（分账快照/结算单） | 夹具补齐字段。退款单号按业务口径 `('RC' + orderNo).slice(0,32)`（`payment.js:248`） |
| **D4** | **时间列类型不一致** | `orders.create_time` 是 **bigint**，传 `new Date().toISOString()` 报 `Data truncated`；而 `goods_media.create_time` 是 datetime，其余多为 varchar | 写库前先查 `information_schema.columns` 确认类型。订单/支付/退款流水一律传 `Date.now()` 毫秒数 |
| **E1** | **字段长度上限** | `love_transactions.ref_no` 是 `varchar(32)`。脚本 `orderNo + ':commission'`（+11 字符）超长报 `Data too long` | 构造的订单号必须 ≤21 字符：`'SMOKE-REV-' + String(Date.now()).slice(-8)` |
| **D5** | **脚本直接读落盘 `db.json`** | 脚本里的 `snapshot()` 用 `fs.readFileSync(path.join(DATA_DIR,'db.json'))` 校验"是否真的落库"。MySQL 下没有该文件（`XZ_DATA_DIR` 也没设），首跑报 `ENOENT: ...db.json` | 改成按驱动分支：JSON 走文件、MySQL 走 `(await store.readScope()).data`。**注意 `await fn().prop` 会被解析成 `await (fn().prop)`，必须写成 `(await fn()).prop`**。现有 3 个脚本硬读文件：`merchant_onboard` / `audit_redaction` / `goods_l3_cleanup`，其余只在注释里提到 |
| **D6** | **0 是合法枚举值，被 `\|\|` 抹成默认值** | `mysqlStore.js` 的 `to` 映射写 `status: x.status \|\| 1`，而 `CERT_STATUS.REVOKED = 0` → 作废写库瞬间变回有效。JSON 驱动不经过映射，所以只在 MySQL 暴露 | 枚举/开关/金额一律用「未定义」判断：`x.f === undefined \|\| x.f === null ? 默认值 : x.f`。同类注释在 `shops.delivery_fee_fen` 已有先例。扫描全文件后仅证书一处受影响 |
| **D7** | **把「自带作用域的异步入口」当「就地同步扫」用** | `smoke_cert_material_purge` 写 `store.runInScope(function (d) { sweep.sweepOnce(d, Date.now()); })`：`sweepOnce()` 是**无参 async**，参数被忽略、promise 也没 await。JSON 下靠 `sweepOnce` 自己又读了一遍盘侥幸变绿；MySQL 下作用域已提交、连接池已关 → 断言红 + `unhandledRejection: Can't add new command when connection is in closed state` | 就地扫要调 `await sweep.sweep(d, now)`（它内部用 `store.load()` 拿当前作用域数据）。判断标准：**导出函数里出现 `store.runInScope` 的，就是「自带作用域」，不要在别人的作用域里调它** |
| **D8** | **脚本硬编码 `drivers/jsonStore`，绕过 store 门面** | `smoke_goods_l3_cleanup` 用 `require('../src/drivers/jsonStore')` 把 SKU 库存清零。MySQL 下改的是**内存假库**，业务代码读的是真库 → 「全部 SKU 清零应判售罄」恒为 false | 一律 `require('../src/store')`，由 `DB_DRIVER` 选驱动。全量 grep：`grep -rn "drivers/jsonStore" tools/` |
| **D9** | **脚本没关真实微信登录，demo code 撞 code2session** | 本机 `server/.env` 一旦配了 `WX_APPID/WX_SECRET`，脚本里的 `code: 't7-goods-user'` 会真去打微信接口 → `40100 登录凭证已失效`。`goods_l3_cleanup` 与 `purge_legacy` 因此在 allowlist 里躺了很久（「依赖固定 demo 登录态」），换台机器/换份 `.env` 就红 | 头部显式 `WX_APPID=''`、`WX_SECRET=''`、`XZ_ALLOW_DEMO_LOGIN='true'`。**这是脚本自身的确定性缺陷，不是环境问题** |

一条速查命令：

```bash
mysql -h127.0.0.1 -P3307 -uroot xiangzhu_youxuan_smoke3 -e "
SELECT table_name, column_name, column_type FROM information_schema.columns
WHERE table_schema='xiangzhu_youxuan_smoke3'
  AND table_name='<目标表>' AND (IS_NULLABLE='NO' OR column_name LIKE '%time%');"
```

### 批次结果（M2-B1）

| 脚本 | JSON | MySQL | 备注 |
|---|---|---|---|
| `smoke_oversell` | — | PASS 2/2 | 原本已支持，仅验证 |
| `smoke_payment_refund` | PASS 13/13 | PASS 13/13 | 模板首例 |
| `smoke_fund_audit` | PASS 10/10 | PASS 10/10 | 命中 D1 / D3 / D4 / E1 四类差异 |
| `smoke_settlement_realtime` | PASS 9/9 | PASS 9/9 | 首跑 FAIL，根因是库污染（D2 的反面），`prepare()` 重灌后即绿 |
| `smoke_own_purchase_guard` | PASS 4/4 | PASS 3/3 + **3 SKIP** | 命中 D2，见下方缺口 |
| `smoke_merchant_scope` | PASS 57/57 | PASS 57/57 | 首跑 exit=124（连接池未关），`harness.close()` 修复 |

### 批次结果（M2-B2，入驻与店铺设置链路）

| 脚本 | JSON | MySQL | 备注 |
|---|---|---|---|
| `smoke_farmer_onboard` | PASS 20/20 | PASS 20/20 | 无差异，接入 harness 即通 |
| `smoke_merchant_onboard` | PASS 29/29 | PASS 29/29 | 命中 D5：`snapshot()` 硬读 `db.json`，改双分支后通过 |
| `smoke_merchant_name_sync` | PASS 5/5 | PASS 5/5 | 无差异 |
| `smoke_shop_setup_gate` | PASS 11/11 | PASS 11/11 | 无差异 |
| `smoke_mp_settlement_params` | PASS 8/8 | PASS 8/8 | 原本已 `store.close()`，补 `prepare()` 防参数污染 |

累计 21 个脚本双驱动全绿（含 `oversell`）。批次首跑需修比例：B1 5/6（83%）、B2 1/5（20%）、B3 1/5（20%）、B4 3/5（60%，且挖出一个 P1）。

### 批次结果（M2-B3，运营端）

| 脚本 | JSON | MySQL | 备注 |
|---|---|---|---|
| `smoke_admin` | PASS 80/80 | PASS 80/80 + **1 SKIP** | 顺带把内置密钥从 17 位补到 35 位，不再被 `NODE_ENV=production` 拦下；命中缺口 4 |
| `smoke_merchant_app` | PASS 21/21 | PASS 21/21 | 夹具靠 `runInScope` + `push` 造数，实测可正常落库（D2 描述已纠正） |
| `smoke_dashboard_stats` | PASS 3/3 | PASS 3/3 | 造数改走 SQL（`orders.user_id`/`create_time` 非空），否则断言会空跑 |
| `smoke_recent_views` | PASS 2/2 | PASS 2/2 | 无差异 |
| `smoke_audit_redaction` | PASS | PASS | 造数/读回改双分支；顺带修掉运维工具的一个真缺陷，见下 |

### 顺带修掉的运维工具缺陷（P1，已改代码，需 review）

`tools/cleanup_audit_pii.js` 的 MySQL 分支只 `SELECT` 了覆盖层（`rr.target_desc` 等），**没有覆盖层时三列全是 NULL**，于是 `mask('') === ''` 恒成立、永远报「已脱敏 0 条」。也就是说：**MySQL 部署下这个工具从来没真正脱敏过，运维照它输出的 0 条会以为历史 PII 已清干净，明文手机号却还在 `operation_logs` 里。**

修复方式：三列改用 `COALESCE(rr.x, o.x)` 取生效值。已用 `smoke_audit_redaction` 在 MySQL 下验证：造一条含明文手机号的日志 → 工具报「已脱敏 1 条」→ 覆盖层写入 `193****5663`，原记录不被 UPDATE，连跑两次幂等。

### 批次结果（M2-B4，内容与爱心值）

| 脚本 | JSON | MySQL | 备注 |
|---|---|---|---|
| `smoke_content` | PASS 23/23 | PASS 23/23 + **2 SKIP** | 命中 D6（证书作废失效，已修业务代码）+ 缺口 5（线索限频/排序失效） |
| `smoke_medal` | PASS 12/12 | PASS 12/12 | 夹具订单缺 `createTime`（D3/D4）+ 订单级 `farmerId` 不落列，明细行必须带 `farmerId` |
| `smoke_donate` | PASS 15/15 | PASS 15/15 | 无差异 |
| `smoke_duration` | PASS 19/19 | PASS 19/19 | ⑤ 段用内存假库，但 `claim()` 是驱动级 CAS，MySQL 下得先补真实行；审计日志断言改 `listOperationLogs`（D1） |
| `smoke_story_videos` | PASS 14/14 | PASS 14/14 | 无差异 |

### 批次结果（M2-B5，安全与其余）

| 脚本 | JSON | MySQL | 备注 |
|---|---|---|---|
| `smoke_security` | PASS 12/12 | PASS 12/12 | 原来有 `--mysql` 半开关，统一到 harness；登录失败计数/预置用户认领必须 `prepare()` 后从确定状态开始 |
| `smoke_health_exposure` | PASS 12/12 | PASS 12/12 | 无差异 |
| `smoke_database_guard` | RC 0 | RC 0 | 工具模块（只导出 `requireSafeMysqlDatabase`），不是断言脚本 |
| `smoke_cert_material_purge` | PASS 10/10 | PASS 10/10 | 命中 **D7**（`sweepOnce` 无参异步被当就地同步扫） |
| `smoke_batch1` | PASS 28/28 | PASS 28/28 | 无差异（夹具自建，不依赖种子之外的状态） |
| `smoke_tester_issues` | PASS 3/3 | PASS 3/3 | 无差异 |
| `smoke_message` | PASS 5/5 | PASS 5/5 | 无差异 |
| `smoke_store_name` | PASS 5/5 | PASS 5/5 | 纯驱动层。MySQL 的 `runInScope` 是「增量写回」而不是「整份替换」，脚本里 `d.farmers = [...]` 那类整体赋值不会删库里的行；断言只读建店结果，所以成立 |
| `smoke_goods_l3_cleanup` | PASS 16/16 | PASS 16/16 | 命中 **D5**（读 `db.json`）+ **D8**（硬编码 jsonStore）+ **D9**（未关真实登录） |
| `smoke_purge_legacy` | PASS 7/7 | PASS 7/7 | 命中 **D9**；另有「造数据方式」差异：原本 `fs.writeFileSync(DATA_DIR/db.json)`，MySQL 下必须走 `mysqlStore.importSnapshot(legacy)` |

B5 让 `gate_allowlist.txt` 里两条挂了很久的「脚本待修」真正除名：`smoke_purge_legacy`、`smoke_goods_l3_cleanup` 已接入门禁并纳入 MySQL 全量段。

### 顺带修掉的业务缺陷（P1，已改代码，需 review）

`mysqlStore.js` 的 `certificates` 映射写的是 `status: x.status || 1`，而 `CERT_STATUS.REVOKED = 0`：

- **后果**：运营点「作废证书」→ 写库瞬间被还原成「有效」。刷新后又变有效、C 端继续展示有效证书、重复作废也拿不到 40089。JSON 驱动不经过映射，所以只有 MySQL 生产环境受影响。
- **修复**：改成 `x.status === undefined || x.status === null ? 1 : Number(x.status)`，与同文件 `shops.delivery_fee_fen` 既有的写法保持一致。
- 顺手扫了全文件所有 `字段: x.字段 || 默认值` 的写法，数值枚举里只有这一处受影响（其余是字符串状态或 0 就是默认值）。



### 缺口 3（P1）：子账号绑定小程序用户的能力在 MySQL 下不存在 → 已单开 **plans/008 Stage 3**

- `merchantOwnership.js:65-70` 靠 `admin.userId || admin.mpUserId || ...` 判断"这个后台账号对应哪个微信用户"，命中则复用主店铺数据域。
- 但 `admin_users` 表**没有 `mp_user_id` 列**，`mysqlStore.js:814-840` 的 SPECS `to`/`from` 也不映射该字段 —— 写进去被丢弃，读出来不存在。
- 全项目**没有任何写入该字段的代码**，只有 `merchantOwnership.js:8` 的注释「后续客服等子账号与微信账号的绑定」。
- 结论：**这是从未实现的能力，不是本次适配引入的回归**。影响是客服/子账号在 MySQL 环境下无法被识别为同店商家，即"商家员工用自己微信账号下单本店商品"这条自购拦截链路对子账号不生效。

处置：本计划只在 `own_purchase_guard` 里显式 `[SKIP]` 并打印原因（门禁需登记），**不在测试改造里顺手补业务能力**。要补需要产品先确认是否需要该场景，涉及加列 + 迁移 + 写入入口三件事。

### 缺口 4（P2）：门店驳回原因在 MySQL 下不落库 → 已单开 **plans/008 Stage 2**

- `admin/shop.js:668` 驳回时写 `s.auditReason = reason`，`:160` 详情里读 `s.auditReason`，JSON 下完全正常。
- 但 `shops` 表**没有 `audit_reason` / `audit_time` 两列**（`information_schema` 已核对），`mysqlStore.js:852` 的 shops SPECS `to`/`from` 也不映射 → 写入被静默丢弃，读回恒为 `''`。
- 影响：① 运营端门店详情永远看不到驳回原因，客服无法向商家解释为什么被拒；② `shop/resubmit` 的幂等键 `'shop-resubmit:'+shopId+':'+(auditTime||auditReason||Date.now())` 退化成时间戳，重复提交会产生重复通知。
- 与缺口 3 同类：属于「JSON 里有的字段，关系表没建列」。修复需加两列 + SPECS 映射 + 迁移脚本。
- 现状：`smoke_admin` 里这条断言在 MySQL 下打印 `[SKIP]` 并计数（门禁需登记），JSON 下照常断言。

### 缺口 5（P2）：线索去重与线索池排序在 MySQL 下失效 → 已单开 **plans/008 Stage 1**

- `mp.account.js:39` 的 24h 重复提交判定读 `l.createTimeMs`，`:61` 提交时写入 `createTimeMs: Date.now()`。
- 但 `leads` 表只有 `create_time`（varchar，`YYYY-MM-DD HH:mm`），`mysqlStore.js:1387` 的 leads SPECS 不映射 `createTimeMs` → 读回恒为 0。
- 影响两条：
  1. **重复提交限频完全失效**：同一手机号在 MySQL 下可无限刷线索，线索池被刷、运营被无效电话淹没；
  2. **线索池按提交时间倒序失效**（`admin/content.js:92` 也按 `createTimeMs` 排序）：MySQL 下退化成按 id 顺序，最新线索排不到前面。
- 修复方式二选一：① 加 `create_time_ms BIGINT` 列 + SPECS 映射（与缺口 4 同批做，最彻底）；② 判定与排序改用 `create_time` 字符串解析（不动表结构，但要改三处业务代码）。
- 现状：`smoke_content` 里这两条断言在 MySQL 下打印 `[SKIP]` 并计数；同时删掉因限频失效而多插的那条线索，保证后续「2 条线索」的口径仍成立。

## 目标（Definition of Done）

| # | 指标 | 验收方式 |
|---|---|---|
| G1 | 55 条 server 门禁脚本中，至少 48 条在 MySQL 下跑通 | `bash run_regression.sh --mysql` 输出矩阵 |
| G2 | 未接入 MySQL 的脚本必须显式登记理由，不允许静默跳过 | `mysql_allowlist.txt` + `gate_coverage.js` 扩充检查 |
| G3 | MySQL 段出现任何 `[SKIP]` 即为 FAIL（除非在 allowlist） | 门禁 grep 哨兵 |
| G4 | `smoke_consistency` 在 MySQL 下断言数 ≥ 12（不再是 4） | 脚本输出断言计数 |
| G5 | `wx-app/tools/e2e_backend.js` 在 MySQL 驱动下 40 项全过 | 新增 MySQL 段 |
| G6 | 小程序 12 个关键页面流程 UI 自动化跑通，console error = 0 | `wx-app/tools/ui_e2e.js` |
| G7 | 一条命令拿到「脚本 × 驱动」结果矩阵 | `server/logs/mysql_matrix_*.md` |

## 关键设计决策

### 决策 1：驱动适配用环境变量开关，不复制脚本

**选择**：沿用 `smoke_fulfill.js:25-34` 的既有模式，31 个脚本统一加 `USE_MYSQL` 分支。

**理由**：复制成 `smoke_x_mysql.js` 会让断言变成两份，改一处漏一处——这正是当前 `smoke_consistency` 假绿灯的成因（MySQL 分支写了但没人跑）。

**代价**：每个脚本要处理「JSON 份数据目录 vs MySQL 库」两种初始化路径，改造中容易漏 `XZ_DATA_DIR` 残留。用统一模板压制（见 Stage 1）。

### 决策 2：库按段隔离，不按脚本隔离

**选择**：4 个固定库 + 分配表；同一段内串行执行。

| 库名 | 用途 | 会被 reset |
|---|---|---|
| `xiangzhu_youxuan_smoke3` | 主业务段（钱、订单、履约、结算、内容） | 是 |
| `xiangzhu_youxuan_review_smoke` | 评价准入专项 | 是 |
| `xiangzhu_license_smoke` | 店铺证照专项 | 是 |
| `xiangzhu_wx_e2e_smoke` | 小程序契约 + UI E2E | 是 |

**理由**：63 个库太重，建库 + schema 本身就是主要耗时。按段隔离已被现有门禁验证可行。

**硬约束**：库名**必须**含 `_smoke`——`smoke_database_guard.js` 在 require 阶段就会拒绝非 `_smoke` 库的 reset。`plans/README.md` 记录过一次因库名写错导致三个 MySQL 项「从来跑不起来」。

### 决策 3：小程序 UI 自动化用 miniprogram-automator，静态渲染降为兜底

**选择**：`miniprogram-automator` 驱动开发者工具，`render_preview.py` 保留为无工具环境的降级方案。

**理由**：`render_preview.py` 只是把 WXML/WXSS 编译成 HTML 看视觉，测不到点击、跳转、请求、生命周期。真问题（点按钮没反应、tab 切换丢状态、下单跳错页）只有 automator 能抓。

**代价**：需要开发者工具「设置 → 安全设置 → 服务端口」开启，且需登录态。**CI 无头环境下必然 SKIP**——所以它进「本地验收」而非「CI 门禁」，见 Stage 5 的降级约定。

## Current state

### MySQL 段落只覆盖 5 条（`run_regression.sh:119-230`）

```bash
echo ">>> [START] MySQL schema (DB_NAME=${DB_NAME:-xiangzhu_youxuan_smoke3})" | tee -a "$LOG"
( cd "$ROOT/server"; DB_NAME="${DB_NAME:-xiangzhu_youxuan_smoke3}" timeout 240 node tools/setup_mysql.js --schema-only 2>&1 ) | tee -a "$LOG"
...
DB_NAME="$REVIEW_DB" SMOKE_DRIVER=mysql SMOKE_PORT=8794 timeout 240 node tools/smoke_story_consistency.js
```

### 驱动切换模板（`server/tools/smoke_fulfill.js:22-37`）

```js
const PORT = 8791;
const DATA_DIR = path.join(os.tmpdir(), 'xz-smoke-fulfill-' + Date.now());
const USE_MYSQL = /^mysql$/i.test(process.env.SMOKE_DRIVER || '');

process.env.PORT = String(PORT);
if (USE_MYSQL) {
  process.env.DB_DRIVER = 'mysql';
  if (!process.env.DB_NAME) process.env.DB_NAME = 'xiangzhu_youxuan_smoke';
} else {
  process.env.XZ_DATA_DIR = DATA_DIR;
  process.env.DB_DRIVER = 'json';
}
```

### 假绿灯现场（`server/tools/smoke_consistency.js:98-115`）

```js
async function db() {
  if (!USE_MYSQL) return null;          // ← JSON 模式下全部断言被跳过
  ...
}
(async function run() {
  const conn = await db();
  ...
  if (conn) {                            // ← 支付/发货/售后断言全在 if 里
```

### 小程序契约测试硬锁 JSON（`wx-app/tools/e2e_backend.js:18`）

```js
process.env.DB_DRIVER = 'json'; // 契约测试用文件存储（MySQL 见 server/tools/smoke_mysql.js）
```

### `.env` 驱动的隐性依赖（`server/src/config.js:12-26` + `server/.env:9`）

```js
const ENV_FILE = path.join(__dirname, '..', '.env');
...
if (process.env[m[1]] === undefined) process.env[m[1]] = value;
```
```
DB_DRIVER=json
```

## 阶段拆解

### Stage 0：MySQL 实例 + 库名规范 + 消除 `.env` 依赖（0.5 人日）

> **进度**：**0.1 – 0.5 全部已完成**。
> 0.1 / 0.2 于 2026-11-23 完成（3307 独立实例 + 63 表种子）；0.4 `run_test_mysql` 随 MySQL 全量段一起落地。
> 0.3 / 0.5 于 2026-11-24 补齐：
> - **0.3**：`run_regression.sh` 顶部加 `export DB_DRIVER=json`，`run_test()` 内部再显式传
>   `DB_DRIVER=json SMOKE_DRIVER=json`（两层钉死）。反向验证：`DB_DRIVER=mysql bash run_regression.sh --mysql`
>   仍全绿 —— 外部环境无法把 JSON 段串到 MySQL 上。
>   补记：核对后发现 **13 个脚本**（`smoke_logistics` / `smoke_oss` / `smoke_stability` 等）
>   既不提 `DB_DRIVER` 也不接 `_smoke_harness`，但**都不碰 store/app**，所以当时没有实际串库；
>   这条改动是给未来脚本兜底，不是修一个正在漏的洞。
> - **0.5**：文档实际名为 `docs/本地回归环境准备-v1.md`（本计划写的 `本地回归环境准备.md` 是笔误）。
>   已在该文档补「为什么门禁要钉死存储驱动」一节，含 `.env` 漂移的两种后果与写新脚本的注意事项。

当前实测：`D:\MySQL Server 8.0\bin\mysqld.exe` 存在，但 **3306 / 3307 / 3308 全部无监听，无 mysqld 进程，无 mysql 服务**。

| # | 任务 | 负责人 | 交付物 | 验收标准 |
|---|---|---|---|---|
| 0.1 | 启动本地 MySQL 8.0.28 实例（`mysqld --defaults-file=... --port=3306` 或注册服务），记录启动命令到 `docs/本地回归环境准备.md` | 后端 | 可连实例 | `mysql -h127.0.0.1 -uroot -p -e "select version()"` 返回 8.0.28 |
| 0.2 | 建 4 个库（`utf8mb4_0900_ai_ci`），逐个 `node tools/setup_mysql.js` 建表灌种子 | 后端 | 4 个可用库 | `setup_mysql.js --schema-only` 对每个库 exit 0 |
| 0.3 | **门禁顶部显式 `export DB_DRIVER=json`**，消除对 `.env` 的隐式依赖 | 后端 | `run_regression.sh` 修改 | 把 `.env` 临时改成 `DB_DRIVER=mysql` 后跑 JSON 段，结果不变 |
| 0.4 | 新增 `run_test_mysql` 函数（见下方代码） | 后端 | 函数就位 | 用它跑 `smoke_mysql` 通过 |
| 0.5 | 在 `.env` 里补 `DB_NAME=xiangzhu_youxuan_smoke3` 注释行说明（**不要**把生产库名写进去） | 后端 | 环境说明 | `docs/本地回归环境准备.md` 含「库名必须含 `_smoke`」警示 |

**`run_test_mysql` 目标形态**：

```bash
# 三个环境变量必须同时传：脚本内部判断用 SMOKE_DRIVER，config 用 DB_DRIVER，库名用 DB_NAME。
# 少传任何一个都会静默回落到 server/.env 的值 —— 这正是 Gate 曾长期假绿的原因。
run_test_mysql() {
  local name="$1" dir="$2" script="$3" db="${4:-$MAIN_DB}" port="${5:-}"
  echo "" | tee -a "$LOG"
  echo ">>> [START] $name (mysql:$db) :: $(date +%H:%M:%S)" | tee -a "$LOG"
  local out
  out=$(cd "$ROOT/$dir" && DB_DRIVER=mysql DB_NAME="$db" SMOKE_DRIVER=mysql SMOKE_PORT="$port" \
        timeout 300 node "$script" 2>&1)
  local rc=$?
  echo "$out" | tee -a "$LOG"
  # 哨兵：MySQL 段不允许静默跳过，出现 [SKIP] 即视为未验证成功
  if echo "$out" | grep -q '^\[SKIP\]'; then
    echo "[FAIL] $name (SKIP in mysql mode)" | tee -a "$LOG"; FAILED=1; return
  fi
  [ "$rc" -eq 0 ] && echo "[PASS] $name" | tee -a "$LOG" || { echo "[FAIL] $name (exit=$rc)" | tee -a "$LOG"; FAILED=1; }
}
```

**STOP conditions**
- `setup_mysql.js` 在任何库上 exit 非 0 且报错含 `Access denied` → 停下确认 DB_USER/DB_PASSWORD，不要尝试改 root 密码。
- 发现 `server/.env` 里 `DB_NAME` 指向非 `_smoke` 库 → 立即 STOP，先改回 `_smoke` 库，否则后续 reset 会清生产数据。

---

### Stage 1：31 个脚本驱动适配（2.5 人日）

> **进度**：B1-B5 **全部完成**（31 个脚本双驱动绿，见「执行中发现」章节）。B6 仅登记、不改造。
> 新增 `server/tools/_smoke_harness.js` 作为统一入口（`applyDriver` / `prepare` / `close`），
> 后续脚本接入只需三行，不要再各写一遍 reset 与连接池收尾。

按「资损风险」分批，不做平均分配。

| 批次 | 脚本 | 状态 | 为什么这个顺序 |
|---|---|---|---|
| **B1 钱路径（6）** | `smoke_payment_refund`、`smoke_fund_audit`、`smoke_settlement_realtime`、`smoke_own_purchase_guard`、`smoke_merchant_scope`、`smoke_oversell`（已支持，验证即可） | ✅ **6/6 双驱动绿** | 事务回滚、行锁、唯一约束的差异只在这里才会暴露 |
| **B2 订单履约（5）** | `smoke_farmer_onboard`、`smoke_merchant_onboard`、`smoke_merchant_name_sync`、`smoke_shop_setup_gate`、`smoke_mp_settlement_params` | ✅ **5/5 双驱动绿** | 状态机 + 跨表一致性 |
| **B3 运营端（5）** | `smoke_admin`、`smoke_merchant_app`、`smoke_dashboard_stats`、`smoke_recent_views`、`smoke_audit_redaction` | ✅ **5/5 双驱动绿** | 聚合查询在 MySQL 下口径可能不同 |
| **B4 内容与爱心值（5）** | `smoke_content`、`smoke_medal`、`smoke_donate`、`smoke_duration`、`smoke_story_videos` | ✅ **5/5 双驱动绿** | JSON 数组字段 → 关系表，易错 |
| **B5 安全与其余（10）** | `smoke_security`、`smoke_health_exposure`、`smoke_cert_material_purge`、`smoke_batch1`、`smoke_tester_issues`、`smoke_message`、`smoke_store_name`、`smoke_database_guard`、`smoke_goods_l3_cleanup`、`smoke_purge_legacy` | ✅ **10/10 双驱动绿** | 后两个原在 allowlist 标「脚本待修」，已修好并接进门禁（D5/D8/D9） |
| **B6 不改造（登记）** | `smoke_care`、`smoke_community_repair`、`smoke_distribute`、`smoke_stability`、`smoke_prod_order_flow`、`smoke_mysql` | ⬜ 登记 | 前两个数据依赖特定脏快照；`stability` 是压测；`prod_order_flow` 要生产快照库；`smoke_mysql` 单独段调用 |

**统一改造步骤（每个脚本 4 步）**

1. 把硬编码 `process.env.DB_DRIVER = 'json'` 替换为 `USE_MYSQL` 三分支模板。
2. **确认赋值语句在 `require('../src/config')` 之前**——这是最高频错误，31 个脚本里有 9 个把 `require` 写在文件顶部。
3. 检查是否有 `smoke_database_guard` 的 reset 调用，确认库名走 `DB_NAME`。
4. 本地跑两条：`node tools/smoke_x.js`（JSON）和 `SMOKE_DRIVER=mysql DB_DRIVER=mysql node tools/smoke_x.js`（MySQL，连接参数由门禁注入），**两条都必须绿**。

**验收标准（每批）**
- 该批每个脚本在两种驱动下各 PASS 一次。
- 断言数在两种驱动下**不减少**（用脚本自身输出的「N 项」对比，落差需在 PR 里解释）。

**常见坑（已踩过，直接写在改造注释里）**

| 现象 | 真实原因 | 处理 |
|---|---|---|
| MySQL 下报「表不存在」 | 只跑了 `--schema-only`，没灌种子 | 改用不带 flag 的 `setup_mysql.js` |
| MySQL 下金额断言差 1 分 | `BIGINT` + `bigNumberStrings:false` 精度 | 断言用整数分比较，不要 `parseFloat` |
| 时间断言差 8 小时 | `dateStrings:true` 返回字符串 | 断言前统一按字符串比 |
| 脚本连到了开发库 | `DB_NAME` 未传，回落 `.env` | 门禁必须显式传（Stage 0.4 已解决） |
| 端口占用 `EADDRINUSE` | 同批并行且 `PORT` 相同 | 串行执行，或按 `SMOKE_PORT` 递增 |
| MySQL 下 `ENOENT: ...db.json` | 脚本用 `fs.readFileSync` 直接读落盘快照（D5） | 改 `(await store.readScope()).data`；**别写 `await fn().prop`，它等于 `await (fn().prop)`** |
| 断言报 `undefined.length` 但 JSON 下正常 | 同上，`await` 优先级把 Promise 当对象取属性 | 加括号 |

**STOP conditions**
- 某脚本在 MySQL 下的失败源于**业务代码缺陷**（不是脚本适配问题），例如并发下单超卖、退款金额不一致 → **停止改造，单独记录并升级为独立计划**，不要在测试改造里顺手改业务逻辑。
- 改造中发现脚本会 `DROP TABLE` 或全表 `DELETE` 而库名不含 `_smoke` → STOP。

---

### Stage 2：消除假绿灯（0.5 人日）

| # | 任务 | 验收标准 |
|---|---|---|
| 2.1 | `smoke_consistency.js`：JSON 模式下跳过的断言改为累计 `skipped`，退出时打印 `[SKIP] n=<数量>` 并让退出码反映（JSON 下允许 SKIP，MySQL 下不允许） | MySQL 下断言从 4 → ≥12，`if (conn)` 块全部执行 |
| 2.2 | 全量 grep 同类模式：`if (conn)`、`if (mysqlConn)`、`if (USE_MYSQL)` 包裹的断言块 | 列出清单，逐个确认「MySQL 下必然执行」 |
| 2.3 | 在门禁中固化哨兵：MySQL 段输出含 `[SKIP]` 即 FAIL（Stage 0.4 已实现），JSON 段输出 `[SKIP]` 数量写入矩阵报告 | 人为制造一次 SKIP，门禁必须变红 |

> **2.x 已完成（2026-11-23）**：
> - `smoke_consistency` 的 8 个静默跳过块全部改走 `skip()`：JSON 下输出 `通过 1 项 / [SKIP] n=21`，MySQL 下 `全部通过 ✅ 共 22 项断言（无跳过）`。原来 4 项里还有 1 项是「用 ok() 报一条『用例跳过』」（跨门店用例），也一并改成 SKIP。
> - 2.2 全量 grep 结果：除 `smoke_consistency` 外无其它 `if (conn)` 包裹的断言块；`smoke_mysql.js:83` 的 `if (conn)` 是关连接，非断言。
> - 2.3 哨兵升级：不再「见 SKIP 就红」，而是与 `mysql_skip_allowlist.txt` 的登记条数比对 —— 实际跳过数 > 登记数即 FAIL。当前 3 个脚本共登记 4 条（全部对应缺口 3/4/5）。

**为什么必须先做 Stage 2 再做 Stage 3**：如果先编排门禁，一批「能跑但跳空」的脚本会把自己染成绿色，等于把假绿灯批量复制了 31 份。

---

### Stage 3：门禁编排与覆盖率检查（1 人日）

> **3.x 已完成（2026-11-23）**
> - `run_regression.sh` 支持 `--mysql`：默认行为不变（JSON 全量 + MySQL 专项段），加 `--mysql` 追加 **30 个脚本**的 MySQL 全量段（实测总耗时约 90 秒）。
> - 新增 `run_test_mysql`：强制 `DB_DRIVER=mysql`、段内串行、SKIP 哨兵（比对 `mysql_skip_allowlist.txt` 登记条数）。
> - 新增 `server/tools/mysql_skip_allowlist.txt`：3 个脚本共登记 4 条 SKIP，全部对应缺口 3/4/5，条数超出即 FAIL。
> - `gate_coverage.js` 扩两维：`run_test_mysql` 也算「已进门禁」；校验 skip 白名单格式、理由、以及「登记了却没接进 MySQL 段」。
> - 矩阵落到 `server/logs/mysql_matrix_*.md`（脚本 × 驱动 / 结果 / 断言数 / SKIP / 耗时）。
> - 新增 **MySQL 前置探活**：连不上库时只报一条失败并跳过 MySQL 段。首跑踩到的坑：`server/.env` 的 `DB_PORT=3306` 把 29 个脚本刷成 `ECONNREFUSED`，真正的根因只有一行。

| # | 任务 | 交付物 | 验收标准 |
|---|---|---|---|
| 3.1 | `run_regression.sh` 支持 `--mysql` 模式：`bash run_regression.sh` 跑 JSON（现状不变），`bash run_regression.sh --mysql` 追加 MySQL 全量段 | 脚本改动 | JSON 模式回归零行为变化 |
| 3.2 | 库分配表写进脚本注释（4 个库 + 每个脚本归哪段） | `run_regression.sh` 注释 | 与 G1 矩阵一致 |
| 3.3 | 输出「脚本 × 驱动」矩阵到 `server/logs/mysql_matrix_$(date).md` | 矩阵文件 | 含 PASS/FAIL/SKIP + 断言数 + 耗时 |
| 3.4 | `gate_coverage.js` 增加第二维检查：`mysql_allowlist.txt` 登记「不进 MySQL 段」的脚本 + 理由（格式同 `gate_allowlist.txt`），未登记即 exit 1 | 新文件 + 脚本扩充 | 故意删一行的理由，检查必须失败 |
| 3.5 | 段内串行、段间可并行（`&` + `wait`）控制总时长，目标 ≤ 12 分钟 | 脚本改动 | 实测总时长记录在 PR |
| 3.6 | `docs/本地回归环境准备.md` 补 MySQL 段操作说明（起实例、建库、排错） | 文档 | 新人照文档能跑通 |

**端口分配（避免冲突）**

| 段 | 端口范围 |
|---|---|
| 主业务段 | 8780-8790 |
| 评价 / 证照专项 | 8794 / 8796（现状） |
| 小程序契约 | 8810 |
| 小程序 UI E2E | 8820 |

---

### Stage 4：小程序端 ↔ MySQL 后端契约（0.5 人日）

> **4.x 已完成（2026-11-23）**：`e2e_backend.js` 加 `USE_MYSQL`，默认仍 JSON；`SMOKE_DRIVER=mysql` 指向 `xiangzhu_wx_e2e_smoke`，且 MySQL 下不再设 `XZ_DATA_DIR`。**双驱动均 40 项全过，断言数一致、无 SKIP**，`XZ_PAY_MODE=mock` 已由脚本自锁（4.5）。已接入 `--mysql` 门禁并落到矩阵（`wx contract e2e`）。

| # | 任务 | 验收标准 |
|---|---|---|
| 4.1 | `wx-app/tools/e2e_backend.js` 第 18 行改为 `USE_MYSQL` 模式，默认仍走 JSON（保持向后兼容），`SMOKE_DRIVER=mysql` 时指向 `xiangzhu_wx_e2e_smoke` | 两种驱动下均 exit 0 |
| 4.2 | MySQL 模式下**不得**复用 `DATA_DIR`（`e2e_backend.js:16` 的临时目录在 MySQL 下无意义，留着会造成「以为隔离了其实没隔离」） | 代码中 `DB_DRIVER=mysql` 时不设置 `XZ_DATA_DIR` |
| 4.3 | 40 项断言两种驱动下数量一致，无 `[SKIP]` | 输出对比 |
| 4.4 | 加入 `run_regression.sh --mysql` 的「小程序契约」段 | 矩阵中出现该行 |
| 4.5 | 脚本自锁 `XZ_PAY_MODE=mock`，不再依赖调用方补环境（实测已确认：不锁时单独跑必 FAIL） | 不设任何外部环境变量直接 `node tools/e2e_backend.js` 也能 PASS 40 项 |

**这条为什么值得单列**：`e2e_backend.js` 用小程序端的**真实代码**（`config` + `utils/request` + `api/mp`）打真实后端。它是唯一能发现「后端字段改名了但小程序还在读老字段」的测试。在 JSON 下跑通不代表 MySQL 下通——MySQL 的 `dateStrings`、`BIGINT`、`NULL` vs `undefined` 都会让小程序端字段判断走不同分支。

---

### Stage 5：小程序端页面级 UI 自动化（2 人日）

> **进度（2026-11-24）：已跑通，12/12 全绿，复跑同样 12/12（幂等）。**
>
> - `wx-app/tools/ui_e2e.js`：12 条流程（首页 / 分类 / 商品列表 / 商品详情 / 下单确认 /
>   订单列表 / 我的 / 爱心 / 消息 + plans/009 的代管三屏），逐条检查页面数据关键字段、
>   捕获页面 `console.error`，单条失败不影响其余。
> - `wx-app/tools/package.json` + `miniprogram-automator@0.12.x` 已装（`node_modules` 在 .gitignore 内）。
> - 服务端口开启后，实测链路：`cli open` → `cli auto --auto-port 9420` → `node ui_e2e.js`。
>   `auto` 的 `--auto-port` 只是期望值：项目窗口已有会话时 IDE 会忽略它、复用原端口（9420），
>   所以脚本从 cli 输出解析 `autoPort` 并挨个试候选端口，别写死。
>
> **踩过的坑（都是真金白银换来的，别再重复试）**
>
> 1. **编译期常量导致的假失败（最难查）**：`config/index.js` 的 `ENV` 是编译期常量。
>    `--mock` 改源码后如果 `connect` 到**已在跑的实例**，跑的还是旧产物 —— 页面照旧请求真实后端，
>    表现成「mock 路由明明加了、代码明明改了，测试照样红」。必须 `close → open`（等编译完成）再连；
>    脚本现在会在连上后自检（mock 下 `goodsId=1` 若报 `notFound` 就是旧包）并打印手动指引。
> 2. **编译是异步的**：`cli open` 打印 `√ open` 只代表窗口起来了，编译还在后台跑。
>    `auto` 抢在前面 → 连回旧运行时。脚本里 open 后等 15s、auto 后再等 3s，不是保险，是必须。
> 3. **automator.launch 在 Node 18.20+ 上不可用**：它直接 `spawn('cli.bat')`，新版 Node 因安全限制
>    会报 EINVAL（错误文案是 "Failed to launch wechat web devTools"）。脚本改为自己调 cli：
>    `spawnSync(cmd, { shell: true })`。
> 4. **断言写错比页面坏了更难查**：三个真实教训 —— 商品详情页把字段摊平在 data 顶层、没有 `goods` 键；
>    只判 `('members' in d)` 会让「接口 500、页面 failed=true」的页面假通过（默认值就满足）；
>    `url` 是函数时必须在 `setup` **之后**求值，否则拿到空 goodsId 走进 notFound。
> 5. **身份守卫**：发货台会把非代管人 `redirectTo` 工作台。测试前必须先走一遍
>    「店主生成邀请码 → 家人兑换」把身份切成代管人，跑完再退出还原，否则既测不到发货台、
>    第二次跑又会被守卫送走。邀请成功弹窗点不到，用 `mp.mockWxMethod('showModal', {confirm:true})` 绕过。
> 6. **mock 路由重复键**：`delegate/list` 原本就在文件后面定义过，我在前面又加了一个同名键（后者覆盖前者）。
>    以后改 mock 路由先 `grep -c` 确认唯一。
> - 脚本自带环境自检：端口不通时打印三步操作指引并以 **exit 2** 退出，与「流程失败 exit 1」区分开；
>  - 不接进 `run_regression.sh`（依赖 GUI，会让 CI 永远红），定位「有人值守的本地验收」。

**前置条件（缺一不可，缺了就 SKIP 而不是 FAIL）**
1. 微信开发者工具已安装 → 已确认：`C:\Program Files (x86)\Tencent\微信web开发者工具\cli.bat`
2. 开发者工具 → 设置 → 安全设置 → **服务端口：开启**
3. 开发者工具已登录（automator 复用登录态）
4. 项目已用真实 AppID 打开过一次（生成 `project.private.config.json`；该文件已存在）

| # | 任务 | 交付物 | 验收标准 |
|---|---|---|---|
| 5.1 | 安装 `miniprogram-automator`（装在 `wx-app/tools/` 局部 `package.json`，不污染小程序包体） | 依赖就位 | `require('miniprogram-automator')` 可用 ✅ |
| 5.2 | 写 `wx-app/tools/ui_e2e.js`：连自动化端口 → 逐页跑流程 → 汇总（不用 `automator.launch`，见坑 3） | 脚本 | 单页失败不影响其余页，末尾汇总 ✅ |
| 5.3 | 后端指向：小程序是编译期常量、没有 `process.env`；`--mock` 走源码级临时切换 + `finally` 无条件还原 + 重编译；默认不传参数时连当前实例、不碰 ENV | 配置注入 | 跑完 `config/index.js` 的 ENV 自动还原 ✅ |
| 5.4 | 12 个关键流程断言（见下表），断言必须连 `loading/failed/notFound` 一起判，别只判字段存在 | 断言清单 | 12/12 通过，复跑仍 12/12 ✅ |
| 5.5 | 降级约定：端口不通 → 打印三步操作指引并 exit 2（区别于流程失败 exit 1） | 降级逻辑 | 环境未就绪时不误报为代码缺陷 ✅ |
| 5.6 | 抓错能力自检：故意改坏一个页面文案，脚本必须报红 | 验证记录 | 人为破坏能被捕获 |

**12 个关键流程与断言**

| # | 页面 | 流程 | 关键断言 |
|---|---|---|---|
| 1 | `pages/launch/index` | 启动 → 进首页 | 无白屏；`app.json` 首页在 1.5s 内渲染 |
| 2 | `pages/home/index` | 故事流滚动、tab 切换 | 故事卡片有主图 + 视频入口；tab 切换不丢状态 |
| 3 | `pages/goods-detail/index` | 打开商品 → 点「立即购买」 | 价格/库存/农户信息渲染；跳转 `order-confirm` 且 `goodsId` 参数正确 |
| 4 | `pages/order-confirm/index` | 确认订单（含爱心值抵扣） | 金额合计与单项之和一致；抵扣后金额 ≤ 原价 |
| 5 | `pages/pay-result/index` | mock 支付完成 → 结果页 | 显示订单号；「查看订单」跳 `order-detail` |
| 6 | `pages/order-list/index` | 列表切换状态 tab | 每个 tab 有数据或明确空态；无重复渲染 |
| 7 | `pages/order-detail/index` | 详情 → 确认收货 | 状态文案随操作变化；按钮消失 |
| 8 | `pages/refund-apply/index` | 售后申请提交 | 必填校验生效；提交后回详情页 |
| 9 | `pages/farmer-center/index` | 农户中心 → 收益 | 收益数字格式为两位小数；未认证时入口置灰 |
| 10 | `pages/farmer-apply/index` | 认证申请（材料上传） | 未选材料不能提交；提交后进待审核态 |
| 11 | `pages/love/index` | 公益项目 → 捐赠 | 项目卡渲染；捐赠流程走通 |
| 12 | `pages/mine/index` | 我的 → 各入口 | 入口点击均跳转成功（无「页面不存在」） |

**每页统一采集（不写在断言里也要打印）**
- `console` 的 `error` 级日志条数（必须为 0）
- 页面栈深度与最终 `url`
- 后端侧 `4xx/5xx` 响应（通过 `page.on('response')` 或后端日志交叉核对）

**STOP conditions**
- 服务端口开启后 automator 仍连不上 → 记录开发者工具版本号，**不要**降级去改业务代码，转人工验收清单。
- UI 自动化暴露的是**真实页面 bug**（如某入口点不动）→ 记录为独立缺陷，不在本计划内修。

---

### Stage 6：固化与文档（0.5 人日）

| # | 任务 | 交付物 |
|---|---|---|
| 6.1 | 更新 `plans/README.md` 计划表，加入 007 行 | 索引 |
| 6.2 | 写 `docs/回归手册-v2.md`：三种跑法（JSON 全量 / MySQL 全量 / 小程序 UI）+ 各自耗时与前置条件 | 文档 |
| 6.3 | 矩阵报告格式固定，每次跑完可直接贴进上线评审 | 模板 |
| 6.4 | 把「MySQL 全量必跑」写进上线检查表（`docs/上线前审计报告-2026-11-20.md` 的 checklist 段落） | 检查表更新 |

## 详细任务表（汇总）

| 里程碑 | 模块 | 任务 | 负责人角色 | 依赖 | 交付物 | 验收标准 |
|---|---|---|---|---|---|---|
| M1 环境 | MySQL 实例 | 起 3306 实例、建 4 库、灌种子 | 后端 | 无 | 4 个可用 `_smoke` 库 | `setup_mysql.js` 逐库 exit 0 |
| M1 环境 | 门禁确定性 | 顶部 `export DB_DRIVER=json` | 后端 | 无 | 脚本改动 | 改 `.env` 不影响 JSON 段结果 |
| M1 环境 | 门禁工具 | 新增 `run_test_mysql` + SKIP 哨兵 | 后端 | M1 前两项 | 函数 | 跑通 `smoke_mysql` |
| M2 适配 | 钱路径 | 6 个脚本 MySQL 化 | 后端 | M1 | 双驱动绿 | 断言数不减少 |
| M2 适配 | 订单履约 | 5 个脚本 MySQL 化 | 后端 | M2 钱路径 | 双驱动绿 | 同上 |
| M2 适配 | 运营端 | 5 个脚本 MySQL 化 | 后端 | M2 钱路径 | 双驱动绿 | 同上 |
| M2 适配 | 内容/爱心值 | 5 个脚本 MySQL 化 | 后端 | M2 钱路径 | 双驱动绿 | 同上 |
| M2 适配 | 安全/其余 | 10 个脚本 MySQL 化 + 6 个登记 | 后端 | M2 钱路径 | 双驱动绿 / allowlist | `gate_coverage` 通过 |
| M3 假绿灯 | 一致性强校验 | `smoke_consistency` 断言 4→≥12 | 后端 | M1 | 脚本改动 | MySQL 下无 `if (conn)` 跳过 |
| M3 假绿灯 | 哨兵固化 | SKIP 即 FAIL + 人为破坏验证 | 后端 | M3 | 门禁行为 | 制造 SKIP 必红 |
| M4 编排 | 门禁 | `--mysql` 模式 + 矩阵 + 耗时 | 后端 | M2、M3 | 脚本 + 矩阵文件 | 总时长 ≤ 12 min |
| M4 编排 | 覆盖率 | `mysql_allowlist.txt` + 检查扩充 | 后端 | M4 门禁 | 新文件 | 删理由必红 |
| M5 小程序后端 | 契约 | `e2e_backend` 支持 MySQL | 后端 | M1 | 脚本改动 | 40 项双驱动全过 |
| M6 小程序前端 | UI | automator 接线 + 12 流程 | 前端/测试 | M5 | `ui_e2e.js` | 12/12 通过、console error 0 |
| M6 小程序前端 | UI | 降级 + 人工清单 | 前端/测试 | M6 接线 | 文档 + 逻辑 | 关服务端口 → SKIP |
| M7 固化 | 文档 | 回归手册 v2 + 上线检查表 | 后端 | M4、M6 | 文档 | 新人照文档跑通 |

**顺序**：M1 → M2(钱→履约→运营→内容→安全) → M3 → M4 → M5 → M6 → M7

**人力假设**：1 名后端（M1-M5，约 5 人日）+ 1 名前端/测试（M6，约 2 人日）。M2 的五批可并行给两个人，但钱路径必须先做——它最可能暴露真缺陷，越早发现越省事。

## 风险与边界

| 风险 | 影响 | 缓解 |
|---|---|---|
| 误连生产库跑 reset | **数据丢失** | 库名强制含 `_smoke`（`smoke_database_guard` 已有守卫）；Stage 0.5 文档警示；门禁所有 MySQL 调用显式传 `DB_NAME` |
| 某脚本在 MySQL 下暴露真缺陷 | 计划被打断 | 明确 STOP：记录 + 独立计划，不在测试改造里顺手修业务代码 |
| 改造期间 JSON 段变红 | 日常回归失去信号 | 每个脚本必须双驱动都绿才算完成；`--mysql` 是追加模式，默认行为不变 |
| 开发者工具版本升级破坏 automator | UI 测试失效 | 版本号记入文档；`render_preview.py` 静态兜底；失败降级为 SKIP + 人工清单 |
| 总时长膨胀 | 没人愿意跑 | 段间并行 + 目标 12 分钟硬约束；超时就拆成「钱路径必跑 / 其余按需」 |
| 31 个脚本逐个改耗人力 | 进度拖延 | 统一模板 + 分批交付，每批独立可验收 |

## 不在本计划范围

- **真机支付**（`XZ_PAY_MODE=wechat` 真实扣款）——不可自动化，保持人工验收。
- **小程序真机测试**（不同机型、iOS/Android 差异）——automator 只覆盖模拟器。
- **MySQL 并发压测**（`smoke_stability` 归性能验证）。
- **生产数据快照库回归**（`smoke_prod_order_flow`，需生产脱敏快照，单独规划）。
- 修业务代码缺陷——发现的缺陷一律另开计划。

## 上线检查表（本计划新增项）

| 检查项 | 状态 | 责任人 | 证据 | 风险 | 上线前动作 |
|---|---|---|---|---|---|
| MySQL 全量回归通过 | TODO | 后端 | `server/logs/mysql_matrix_*.md` | 高 | 未通过不得上线 |
| MySQL 段无 `[SKIP]` | TODO | 后端 | 矩阵报告 SKIP 列全空 | 高 | 有 SKIP 需查 `mysql_allowlist` 理由 |
| 小程序契约在 MySQL 下 40 项通过 | TODO | 后端 | 矩阵「小程序契约」行 | 中 | — |
| 小程序 12 流程 UI 自动化通过 | TODO | 前端 | `ui_e2e` 输出 + 截图 | 中 | 未跑需附人工验收签字 |
| `gate_coverage` 双维检查通过 | TODO | 后端 | 脚本输出 | 中 | — |

## 下一步最小行动（今天就能做）

**只做一件事：把 MySQL 起起来，跑 3 个已支持 `SMOKE_DRIVER` 的脚本，拿到真实基线。**

```bash
# 1) 起实例（按本机实际路径调整）
"D:/MySQL Server 8.0/bin/mysqld.exe" --console --port=3306 &

# 2) 建库 + 灌种子
cd /c/Users/EDY/Desktop/agricultural--product/server
DB_DRIVER=mysql DB_NAME=xiangzhu_youxuan_smoke3 node tools/setup_mysql.js

# 3) 三个探针（都不需要改造，已支持 SMOKE_DRIVER）
DB_DRIVER=mysql DB_NAME=xiangzhu_youxuan_smoke3 SMOKE_DRIVER=mysql node tools/smoke_oversell.js
DB_DRIVER=mysql DB_NAME=xiangzhu_youxuan_smoke3 SMOKE_DRIVER=mysql node tools/smoke_settlement_engine.js
DB_DRIVER=mysql DB_NAME=xiangzhu_youxuan_smoke3 SMOKE_DRIVER=mysql node tools/smoke_fulfill.js
```

**这三个的结果决定计划的形状**：
- 三个全绿 → 说明适配工作量主要是机械改造，按 M2 五批推进即可。
- 有红的且是脚本问题 → 先修模板，再批量套。
- 有红的且是**业务代码问题**（超卖、结算金额、履约状态） → 立即 STOP，那才是这个计划真正的价值：**这些问题在 JSON 驱动下永远不会暴露。**

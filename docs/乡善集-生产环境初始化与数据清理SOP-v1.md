# 乡善集 · 上线前生产环境初始化与数据清理 SOP

**版本**：v1.0
**编制日期**：2026-11-18
**适用版本**：v1.0.0（双存储：JSON / MySQL）
**执行窗口建议**：停服维护窗口，30–60 分钟
**风险等级**：高（含不可逆删除）

---

## 0. 执行摘要

本 SOP 覆盖任务书四章全部要求，并在实际代码库上完成核验。**先读第 1 节**——那里有 6 处「任务书与代码现状不一致」，其中 1 处涉及安全决策，必须先拍板再动手。

### 已交付的产物

| 产物 | 路径 | 用途 |
|---|---|---|
| 清理 SQL | `server/sql/clean_business_data.sql` | MySQL 直接执行，含表清单与约束说明 |
| 双驱净化脚本 | `server/tools/purge_business_data.js` | JSON / MySQL 通用，默认预演 |
| 账号处置工具 | `server/tools/reset_admin_password.js` | 列账号 / 改密 / 停用演示号 |
| 本 SOP | `docs/乡善集-生产环境初始化与数据清理SOP-v1.md` | 作业指导 |

### 已完成的实测验证（JSON 空库）

在隔离副本上完整跑了一遍「净化 → 改密 → 停用 → 启动」，结论：

- 服务启动**无报错**，295 个路由全部注册，启动自检**零告警**
- 业务表全零：商品 0 / 订单 0 / 农户 0 / SKU 0 / 结算 0 / 支付流水 0
- 助残增收 `charityIncomeTotalFen = 0`、农户数 0、乡村数 0
- 资金台账 `withdrawableFen / cashBalanceFen / ledgerBalanceFen` 全 0，资金自检 `ok: true`
- 爱心值账户与流水为空
- 登录一步完成（无 MFA 二次校验），新密码立即生效
- 停用账号登录被拒（`40001 账号或密码错误`）
- 基础配置完整保留：类目 16 / 角色 4 / 账号 5 / 违禁词 34

MySQL 空库部分**未实跑**（本机无 MySQL 实例），第 7.1 节给了验收步骤，需在目标库执行后签字。

---

## 1. 前置必读：任务书与代码现状的 6 处不一致

这 6 条都是实际查代码得出的，不是推测。**其中 1.1 需要你做决策。**

### 1.1 ⚠️ MFA 已于 2026-11-17 整体下线，`XZ_MFA_DEMO_CODE` 不存在了

任务书要求「`XZ_MFA_DEMO_CODE` 必须置空，强制走真实 TOTP 动态码」。

**现状**：上一轮迭代已按「运营人员不会用」的反馈**彻底移除 MFA**——
- `server/src/totp.js` 已删除
- `/api/admin/auth/mfa`、`/mfa-setup`、`/mfa-recovery-codes`、`/mfa-binding` 四个接口返回 404
- `server/.env.example` 已注明「MFA 已下线，`XZ_MFA_DEMO_CODE` 不再生效」
- 登录是「账号 + 密码」一步完成
- 存储层强制 `mfaEnabled = false`，存量库无需迁移

**影响**：这条要求在当前代码上无法执行，也没有 TOTP 可以「强制走」。

**决策选项**（三选一，上线前必须定）：

| 选项 | 做法 | 代价 | 风险 |
|---|---|---|---|
| A. 接受现状（推荐） | 超管靠强密码 + 5 次失败锁 15 分钟 + 全量操作审计 | 0 | 公网暴露超管入口时，仅密码单因子 |
| B. 重新引入 MFA | 恢复 totp.js 与四个接口，运营端加绑定页 | 约 1–2 人日 + 回归 | 又回到「运营不会用」 |
| C. 网关层收口（与 A 组合） | 超管入口加 IP 白名单 / 仅内网可达 / 加一层 Basic Auth | 0.5 小时 | 运维需维护白名单 |

**建议 A + C**：不做 MFA，但把 `/api/admin/auth/login` 的访问面收窄。理由：MFA 的问题不是技术问题而是运营可用性问题，绕开它用网络层隔离更划算。

### 1.2 内置演示账号是 5 个，密码统一 `123456`

任务书提到 `superadmin / 123456`、`merchant9 / 123456`——**密码说对了**，账号名有一处偏差（`merchant9` 是历史上 `prune_demo_accounts.js` 保留的商家号，`seed.js` 里实际是 `merchant1` / `merchant2`）。

实际清单（启动自检会逐个告警）：

| adminId | 账号 | 角色 | 说明 |
|---|---|---|---|
| 1 | `superadmin` | SUPER_ADMIN | 超管，**必须改密** |
| 2 | `operator` | OPERATOR | 运营，建议停用 |
| 3 | `auditor` | AUDITOR | 审核，建议停用 |
| 4 | `merchant1` | AU | 商家，绑定店铺 1 |
| 5 | `merchant2` | AU | 商家，绑定店铺 2 |

### 1.3 Git 历史是干净的，**不需要 `filter-repo` / BFG**

任务书要求「若曾硬编码密钥，必须清理 Git 历史并强推」。

**核查结果**：
- `server/.env`、`server/certs/`（含 `apiclient_key.pem`）**从未被 Git 跟踪**，`.gitignore` 第 15/53 行已覆盖
- 全历史搜索 `WX_PAY_API_V3_KEY`，只命中占位符（`32位API...`）和空值，**零真实密钥**
- `git log --diff-filter=A` 扫描 `.pem/.p12/.key/apiclient`，无任何命中

**结论**：不做历史重写。强推是有破坏性的操作（所有协作者要重新 clone），在没有泄露事实的情况下不该做。

**但要做**：生产 `.env` 的密钥与本地 `.env` 不同（本地这套已在开发机存在多日），见 5.2。

### 1.4 当前 `.env` 是 `DB_DRIVER=json`，且有一行可疑配置

```
DB_DRIVER=json          ← 本地联调配置，生产必须改 mysql
DB_PASSWORD=            ← 空
DB_NAME=xiangzhu_youxuan ← ⚠ 拼写可疑，无代码引用，疑似误粘贴
```

`DB_VVIP` 在代码里**没有任何引用**（已全库 grep 确认），既不是密码也不是连接参数。它可能是某次误粘贴的密钥或口令残片。**生产 `.env` 里不应存在无法解释的键**——建议直接删掉，并确认这个值是否在别处用过；如果它其实是某个真实服务的凭据，应当视为已泄露并轮换。

### 1.5 JSON 模式删 `db.json` 会长回演示数据

这是最容易踩的坑。`jsonStore.loadFile()` 在文件缺失时调用 `buildSeed()` 并落盘——**删掉 `server/data/db.json` 再启动，30 个商品、7 个订单、22 条收益会全部回来**。

所以 JSON 驱动**不能**用「删文件」清理，必须用 `tools/purge_business_data.js`（只清业务集合、保留基础配置、写回文件）。

### 1.6 `farmers.income_total` 是独立于收益账单的静态字段

任务书要求「清理 `farmer_income` 中的演示基线数据，确保助残增收从 0 起算」。

- 平台级「助残增收」读的是 `farmer_income` 汇总 → 清表即归零 ✅
- **但助残专区的农户卡片读的是 `farmers.income_total` 静态字段**（`rules.js` 的 `farmerBrief`），种子值是 3865000（38.65 万）等，该字段「不会随真实订单更新」

**处理**：本 SOP 的清理方案整表清空 `farmers`，字段一并消失，所以无需额外处理。
**但如果你采用「保留真实农户、只清收益」的部分清理模式，必须补一条**：

```sql
UPDATE `farmers` SET `income_total` = 0;
```

否则农户卡片会挂着虚假的几十万累计收益——这是审核和对外宣传都会出事的口径错误。

---

## 2. 第 1 步：全量备份（不可跳过）

**以下所有删除操作不可逆**（`TRUNCATE` 隐式提交，无法回滚）。备份是唯一回滚手段。

### 2.1 MySQL 全量备份

```bash
# 停服务后再备份，避免备份过程中有写入
mysqldump -h 127.0.0.1 -u root -p \
  --single-transaction \
  --routines --triggers --events \
  --default-character-set=utf8mb4 \
  xiangzhu_youxuan \
  | gzip > /backup/xsj_prod_$(date +%Y%m%d_%H%M%S).sql.gz

# 立即校验：文件大小 + gzip 完整性 + 末尾有 Dump completed
ls -lh /backup/xsj_prod_*.sql.gz
gzip -t /backup/xsj_prod_*.sql.gz && echo "gzip OK"
gzip -dc /backup/xsj_prod_*.sql.gz | tail -2
```

**验收标准**：`gzip -t` 通过；解压后末尾出现 `-- Dump completed on ...`；文件大小非 0。

也可以用项目脚本（自带保留策略与清单）：

```bash
cd server
node tools/ops_backup.js --once
node tools/ops_backup.js --list
```

### 2.2 JSON 库备份

```bash
cd server
cp data/db.json /backup/xsj_json_$(date +%Y%m%d_%H%M%S).json
# 校验：能正常解析且键数正确
node -e "const d=require('/backup/xsj_json_XXX.json');console.log('keys',Object.keys(d).length)"
```

> `tools/purge_business_data.js --apply` 还会自动在 `server/backups/purge/` 再存一份净化前副本，是第二道保险。

### 2.3 媒体文件备份

当前 `server/data/uploads/` 为 **0 个文件**（已验证），无需备份。但如果生产已在收图，执行：

```bash
# 归档而不是删除：改名后重建空目录，回滚时改回来即可
cd server/data
tar -czf /backup/uploads_$(date +%Y%m%d_%H%M%S).tar.gz uploads/
mv uploads uploads_archived_$(date +%Y%m%d)
mkdir -p uploads/goods-videos
chmod 755 uploads

# 如果配了 OSS，确认 Bucket 未被清空
# 本项目未配置 ALIYUN_OSS_ACCESS_KEY_ID，当前走本地存储
```

**注意**：`XZ_UPLOAD_DIR` 默认 `./data/uploads`。若生产用 Nginx 直接托管该目录，归档后需 reload Nginx，否则旧 URL 全 404。

### 2.4 备份验收清单

- [ ] MySQL dump 文件存在且 `gzip -t` 通过
- [ ] dump 末尾有 `Dump completed`
- [ ] JSON 副本能 `JSON.parse` 且键数 ≥ 60
- [ ] uploads 归档包存在（如有文件）
- [ ] 备份文件**不在** Web 可访问目录下
- [ ] 备份已异地同步（`XZ_BACKUP_REMOTE_CMD`，或手工 scp）

---

## 3. 第 2 步：业务数据清理

### 3.1 为什么不能「全部 TRUNCATE 重建」

- **基础配置会丢**：`roles` / `role_permissions` / `admin_users` / `admin_roles` / `settlement_configs` / `categories` / `banned_words` 是运行时依赖，删了运营端直接白屏或全部 403
- **类目树重建成本极高**：`categories` 是三级类目，16 条种子只覆盖部分，生产还要加
- **`admin_roles` 有外键**：`fk_admin_role` 指向 `admin_users`，误 `TRUNCATE admin_users` 会级联删掉账号角色
- **JSON 模式删文件会自动重生**：见 1.5

### 3.2 全库真实约束（只有 3 个，但必须知道）

```
fk_sku_goods   : skus.goods_id        → goods.goods_id        ON DELETE CASCADE
fk_item_order  : order_items.order_no → orders.order_no       ON DELETE CASCADE
fk_admin_role  : admin_roles.admin_id → admin_users.admin_id  ON DELETE CASCADE
```

其余 60 张表**没有**数据库级外键，关联全靠应用层维护。这意味着：

- 清理顺序错了不会报错，但会留下「孤儿数据」（如指向已删订单的收益行）
- 所以脚本里用 `SET FOREIGN_KEY_CHECKS = 0` 绕过前两个约束，同时按「先子后主」排列以便审阅

### 3.3 MySQL 执行

```bash
cd server
# 1) 先预演，看清每张表要删多少行
node tools/purge_business_data.js

# 2) 确认无误后执行（等价于执行 sql/clean_business_data.sql）
node tools/purge_business_data.js --apply

# 或者直接用 SQL 文件（便于 DBA 审阅与留档）
mysql -h HOST -u USER -p DB_NAME < sql/clean_business_data.sql
```

脚本与 SQL 文件的语义一致，二者选一即可。**脚本多做了两件事**：

1. **重置号段**：`sequences` 清空后应用从 100 起号，首个真实订单号不会接着测试期编号（否则对账和客服排查都会被误导）
2. **修孤儿归属**：`shops` / `farmers` 清空后，把 `admin_users.shop_id` / `farmer_id` 置 0。不修的话，商家账号一旦重新启用会撞 `40304 账号未绑定门店`——「能登录但什么都点不动」，这类清理后才暴露的故障最难查

### 3.4 清理范围一览

**清空（业务数据，共 52 个集合 / 51 张表）**

| 域 | 表 |
|---|---|
| 交易 | `orders` `order_items` `order_status_log` `stock_rollback_log` `carts` `addresses` |
| 支付 | `payment_transactions` `payment_notify_events` `refund_transactions` `idempotents` |
| 商品 | `goods` `skus` `goods_media` `goods_qualification_bindings` `reviews` |
| 农户 | `farmers` `farmer_profiles` `farmer_qualifications` `farmer_cert_records` `farmer_stores` `farmer_income` |
| 店铺/分销 | `shops` `pickup_points` `distributors` `commission_records` |
| 结算/资金 | `settlements` `debts` `merchant_settlements` `platform_ledger` `settlement_snapshots` |
| 用户/爱心 | `mp_users` `follows` `love_accounts` `love_transactions` `love_exchanges` |
| 公益 | `donations` `duration_orders` `certificates` `care_log` `charity_projects` `medals` |
| 内容/投放 | `story_videos` `story_video_goods` `exposures` `leads` `shoot_tasks` |
| 消息 | `messages` `admin_messages` |
| 审计/埋点 | `operation_logs` `operation_log_redactions` `material_logs` `track_events` |
| 号段 | `sequences`（重置） |

**保留（基础配置，删了系统会坏）**

| 表 | 为什么保留 |
|---|---|
| `roles` / `role_permissions` | 权限体系，运营端靠它判 403 |
| `admin_users` / `admin_roles` | 账号与授权（密码在第 4 节单独重置） |
| `settlement_configs` | 分账参数，任务书明确要求保留 |
| `categories` | 三级类目树，重建成本极高 |
| `banned_words` | 违禁词库，风控基础数据 |
| `freight_templates` | 运费模板，运营配置（建议上线前复核） |
| `banners` / `contents` | 运营内容位，按需保留或重录 |

### 3.5 JSON 执行

```bash
cd server

# ⚠️ 前置：确认没有存活的后端进程（2026-11-18 实盘踩过）
# 只看默认端口会漏 —— 服务可能在 8099 / 其他端口跑着。
cat logs/*.pid 2>/dev/null            # 有内容就要核对进程是否还活着
netstat -ano | grep LISTENING | grep -E ":8080|:8099"

# 清理（必须先停服务：jsonStore 有进程内快照，服务在跑时清完会被写回）
node tools/purge_business_data.js          # 预演
node tools/purge_business_data.js --apply  # 执行

# 执行后立刻复核文件是否被改写：商品/订单/农户必须为 0
node -e "const d=require('./data/db.json');console.log(d.goods.length,d.orders.length,d.farmers.length)"
```

> **实盘教训（2026-11-18）**：清理脚本报告「已写入 52 个集合」，但 12 秒后 `db.json` 被覆盖回原样
> —— 有一个服务跑在 **8099** 端口，持有进程内快照并按请求提交写回磁盘。
> 默认端口 8080 上没有进程，容易误判成「没服务在跑」。
> **执行后必须复核文件内容，不能只看脚本输出。** 发现被覆盖就停掉进程重跑。

执行后 `db.json` 保留 64 个键的结构（清空的置 `[]`，**不删键**）。这点很关键：大量模块直接 `d.goods.forEach`，删键会让「空列表」变成「崩溃」。

### 3.6 清理后核验

```sql
-- 必须全部为 0
SELECT 'orders' t, COUNT(*) n FROM `orders`
UNION ALL SELECT 'order_items', COUNT(*) FROM `order_items`
UNION ALL SELECT 'goods', COUNT(*) FROM `goods`
UNION ALL SELECT 'skus', COUNT(*) FROM `skus`
UNION ALL SELECT 'farmers', COUNT(*) FROM `farmers`
UNION ALL SELECT 'farmer_income', COUNT(*) FROM `farmer_income`
UNION ALL SELECT 'payment_transactions', COUNT(*) FROM `payment_transactions`
UNION ALL SELECT 'merchant_settlements', COUNT(*) FROM `merchant_settlements`
UNION ALL SELECT 'platform_ledger', COUNT(*) FROM `platform_ledger`
UNION ALL SELECT 'love_accounts', COUNT(*) FROM `love_accounts`
UNION ALL SELECT 'love_transactions', COUNT(*) FROM `love_transactions`
UNION ALL SELECT 'mp_users', COUNT(*) FROM `mp_users`
UNION ALL SELECT 'operation_logs', COUNT(*) FROM `operation_logs`
UNION ALL SELECT 'material_logs', COUNT(*) FROM `material_logs`
UNION ALL SELECT 'shops', COUNT(*) FROM `shops`
UNION ALL SELECT 'sequences', COUNT(*) FROM `sequences`;

-- 必须保留
SELECT 'roles' t, COUNT(*) n FROM `roles`            -- >= 4
UNION ALL SELECT 'admin_users', COUNT(*) FROM `admin_users`    -- >= 1
UNION ALL SELECT 'categories', COUNT(*) FROM `categories`      -- >= 16
UNION ALL SELECT 'banned_words', COUNT(*) FROM `banned_words`; -- >= 34
```

---

## 4. 第 3 步：账号安全重置

### 4.1 改超管密码

```bash
cd server

# 先看清当前状态（会标出哪些仍是弱密码）
node tools/reset_admin_password.js --list

# 预演
read -rsp '新密码: ' XSJ_ADMIN_PASSWORD; echo
printf '%s' "$XSJ_ADMIN_PASSWORD" | node tools/reset_admin_password.js --account superadmin --password-stdin

# 执行
printf '%s' "$XSJ_ADMIN_PASSWORD" | node tools/reset_admin_password.js --account superadmin --password-stdin --apply
unset XSJ_ADMIN_PASSWORD
```

密码要求（`src/password.js` 的 `checkPolicy`，脚本强制校验）：

- 至少 8 位
- 必须同时含字母和数字
- 不能落在弱口令字典里（`123456` / `111111` / `admin` / `password` / `123456` 等）

改密同时会清空失败计数与锁定状态，避免历史锁定把新密码都挡住。CLI 改密、停用和删除账号都会写一条 `operation_logs`，操作人显示为 `CLI`，审计记录不包含明文或哈希密码。

### 4.2 停用内置演示账号

```bash
node tools/reset_admin_password.js --disable-demo --apply
```

行为：

- 保留 `superadmin`（`NEVER_TOUCH` 常量，防止手滑）
- `operator` / `auditor` / `merchant1` / `merchant2` → `status = 0`
- **同时把密码替换成随机值**（谁都不知道）。只置 `status=0` 不够——启动自检不区分启用状态，停用账号会继续在日志里刷「仍使用弱密码 → 必须修改」，上线当天很容易被误判为「没清理干净」

### 4.3 停用后必须补的两件事

**① 商家端会没人可用**

`merchant1` / `merchant2` 停了，商家端就登不进。上线前要么新建商家账号，要么给某个真实商家重设密码：

```bash
read -rsp '商家新密码: ' XSJ_ADMIN_PASSWORD; echo
printf '%s' "$XSJ_ADMIN_PASSWORD" | node tools/reset_admin_password.js --account merchant1 --password-stdin --apply
unset XSJ_ADMIN_PASSWORD
# 然后手工把 status 改回 1（脚本不提供启用动作，避免误开）
```

**② 商家账号的主体归属已被清零**

清理 `shops` / `farmers` 时，脚本把 `admin_users.shop_id` 和 `farmer_id` 都置 0。重新启用商家账号前，必须先建店铺或农户档案，再显式绑定归属；否则 `merchantScope` 会判为未绑定主体。

### 4.4 为什么可以接受「无 MFA」

替代性防护已在代码里：

- 连续失败 5 次锁定 15 分钟（`failCount` / `lockedUntil`）
- 全量操作审计（`operation_logs`，含 IP 与地点）
- 密码 scrypt 加盐哈希，`timingSafeEqual` 防时序侧信道
- 启动自检逐个告警弱口令

配合 1.1 的选项 C（网关收口），风险可接受。**但「无 MFA + 超管入口对公网开放 + 后台无访问日志」这个组合不行**，至少要有其一。

---

## 5. 第 4 步：环境变量核验清单

### 5.1 生产 `.env` 必须项

逐项打勾，任何一项不通过都不能切流量。

**服务与存储**

- [ ] `NODE_ENV=production` —— **当前 `.env` 里没有这一行，必须显式加上**
- [ ] `DB_DRIVER=mysql` —— 当前是 `json`，生产必须改
- [ ] `DB_HOST` / `DB_PORT` / `DB_USER` 指向生产库
- [ ] `DB_PASSWORD` 为强密码 —— **当前为空**
- [ ] `DB_NAME=xiangzhu_youxuan`
- [ ] `XZ_JWT_SECRET` ≥ 32 位随机串 —— **本地这套已存在多日，生产必须重新生成**：
      `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
- [ ] 删掉无法解释的键（`DB_VVIP` 等，见 1.4）

**支付（任务书核心要求）**

- [ ] `XZ_PAY_MODE=wechat` —— 当前已是
- [ ] `WX_PAY_MODE=direct` —— 当前已是
- [ ] `WX_PAY_MCHID` / `WX_PAY_APPID` 已填
- [ ] `WX_PAY_API_V3_KEY` 为 32 位
- [ ] `WX_PAY_MERCHANT_SERIAL_NO` 已填
- [ ] `WX_PAY_MERCHANT_PRIVATE_KEY` 指向的 `apiclient_key.pem` 存在
- [ ] `WX_PAY_PUBLIC_KEY_ID` / `WX_PAY_PUBLIC_KEY` 已填且匹配
- [ ] `WX_PAY_NOTIFY_URL` / `WX_PAY_REFUND_NOTIFY_URL` 为 HTTPS，且与商户平台配置一致
- [ ] `XZ_PAYMENT_WATCH=true`（建议开启，补偿丢失回调）

**演示开关（任务书核心要求）**

- [ ] `XZ_DEMO_AUTO_SHIP=false` —— 当前已是
- [ ] `XZ_DEMO_AUTO_CERT=false` —— 当前已是
- [ ] `XZ_EXPERIENCE_PAY=false` —— 当前已是
- [ ] `XZ_EXPERIENCE_LOGIN=false` —— 当前已是
- [ ] `XZ_ALLOW_DEMO_LOGIN` 未设置或为 `false`（生产开启等于任何人可换取他人身份）
- [ ] `XZ_MFA_DEMO_CODE` —— **该变量已随 MFA 下线作废，无需配置**（见 1.1）

**微信登录**

- [ ] `WX_APPID` 与小程序一致
- [ ] `WX_SECRET` 已填（当前已填，32 位）

**存储与域名**

- [ ] `ALIYUN_OSS_ACCESS_KEY_ID` / `_SECRET` —— **当前为空，走本地存储**
      → 单机部署可接受；**多实例 / 容器化必须配 OSS**，否则用户上传的图在不同实例间不可见
- [ ] `XZ_PUBLIC_BASE_URL=https://xsj.xingxingjob.com` —— **填后端 API 公网域名，不是 OSS Endpoint / CDN 域名**。私有桶 proxy 模式下媒体地址是 `{该值}/api/media?key=...`（后端代理接口）。填存储域名不会报错，只会线上 404。
      → 验证：`node tools/check_media_config.js --curl`；详见 `docs/媒体存储配置-XZ_PUBLIC_BASE_URL-说明-v1.md`
- [ ] `ALIYUN_OSS_PUBLIC_BASE` **私有桶场景必须留空** —— 一旦填了会自动切到 public 模式（`oss.js:28`），生成匿名直链，私有桶会返回 403
- [ ] `XZ_STATIC_DIR` 指向运营端构建产物（默认 `../admin/dist` 已生效）

**物流**

- [ ] `XZ_LOGISTICS_PROVIDER=kuaidi100` 但 `KD100_CUSTOMER` / `KD100_KEY` 为空
      → 当前 `XZ_LOGISTICS_PROVIDER_REQUIRED=false`，发货不会因查不到单号被阻断，可上线；但物流轨迹功能不可用
- [ ] 回调验签为 fail-closed：`KD100_KEY` 为空时快递100 回调会被 `40110` 拒绝（防止伪造签收轨迹）。
      本地联调确需无签名回调时临时设 `XZ_LOGISTICS_CALLBACK_ALLOW_UNSIGNED=true`，**生产禁止开启**

**运维**

- [ ] `XZ_BACKUP_DIR` 指向持久化盘（不在容器内）
- [ ] `XZ_BACKUP_REMOTE_CMD` 已配异地同步
- [ ] `XZ_ALERT_WEBHOOK` 已配（企业微信/钉钉）

### 5.2 一键预检

项目已有生产门禁，**必须跑通**：

```bash
cd server
NODE_ENV=production node tools/production_preflight.js
```

它强制校验：`DB_DRIVER=mysql`、`NODE_ENV`、`XZ_JWT_SECRET`（≥32）、`WX_APPID`/`WX_SECRET`、演示开关全 false、`XZ_PAY_MODE=wechat`、`WX_PAY_MODE=direct`、支付凭据完整且密钥文件存在、回调 URL 为 HTTPS、`wechatPay.credentialsReady()`；OSS 私有桶 proxy 模式还要求 `XZ_PUBLIC_BASE_URL` 为无路径、无参数的 HTTPS 站点根域名。

输出 `[production-preflight] PASS` 才可继续。任一 FAIL 会列出具体项并 `exit 1`。

### 5.3 文件权限

```bash
chmod 600 server/.env
chmod 600 server/certs/*.pem
chown -R app:app server/certs
```

证书目录当前权限是 `644`（已验证），同机其他用户可读——生产必须收紧。

---

## 6. 第 5 步：代码与日志清理

### 6.1 Git 历史

**结论：不需要操作。** 依据见 1.3：
- `.env` 与 `certs/` 从未被跟踪
- 历史里只有占位符，无真实密钥
- 强行 `filter-repo` + 强推有破坏性，无事实依据时不做

**但要做的**：确认远端仓库无 `server/.env`：

```bash
git ls-files | grep -E "\.env$|\.pem$|apiclient"   # 应无输出
git log --all --diff-filter=A --name-only --pretty=format: | grep -iE "\.pem$|\.key$" | sort -u
```

### 6.2 控制台敏感日志

已全量扫描 `console.log/info/warn/error` 中对 `token` / `secret` / `password` / `apiV3` / `privateKey` / `phone` / `openid` / `session_key` / `Authorization` 的引用：

**结果：零命中。** 唯一相关的一条是启动横幅里的状态提示，只输出「已配置/未配置」，不含值。

```js
// src/app.js:395 —— 输出的是布尔状态，不是密钥
console.log('  微信登录  : ' + (auth.wxConfigured ? '已配置...' : '未配置...'));
```

**结论**：无需改动。建议后续把 `console.*` 收敛到 `src/logger.js`（已存在），但这不是上线阻塞项。

### 6.3 确认无残留测试开关

```bash
cd server
grep -rn "XZ_MFA_DEMO_CODE" src/ tools/ .env.example   # 应无（MFA 已删）
grep -rn "123456" src/seed.js                          # 仅种子文件，属预期
```

`seed.js` 里的 `123456` 会一直存在——它是**新库初始化的种子**，不是生产数据。生产库的密码由第 4 节重置。若希望彻底消失，需改 `seed.js` 并同步 `ADMIN_USERS`，但那会让 `reset_db.js` 失去可复现性，不建议。

---

## 7. 第 6 步：上线前回归核验

### 7.1 双库空跑（JSON 已实测 ✅，MySQL 待执行）

**JSON（已完成）**

在隔离副本上执行「净化 → 改密 → 停用 → 启动」，结果：

```
存储驱动  : json
路由数量  : 295
数据概览  : 商品 0 / 农户 0 / 订单 0
安全自检  : 无告警
```

**MySQL（在目标库执行）**

```bash
cd server
export DB_DRIVER=mysql
node tools/purge_business_data.js --apply
node tools/reset_admin_password.js --list
NODE_ENV=production node tools/production_preflight.js
NODE_ENV=production node src/app.js
```

验收点：

- [ ] 启动无 `ERROR`，路由数 295
- [ ] 启动横幅 `数据概览：商品 0 / 农户 0 / 订单 0`
- [ ] **无安全自检告警**（弱口令全部消除）
- [ ] `社区数据自检` 正常（应为「门店 0/0 件商品有门店归属」，不报错）
- [ ] `GET /api/health` 返回 `code:0`

### 7.2 空状态接口核验

用超管 token 逐个确认（实测结果见下表，JSON 库已验证）：

| 接口 | 期望 | JSON 实测 |
|---|---|---|
| `GET /api/admin/goods/list` | `total: 0` | ✅ |
| `GET /api/admin/order/list` | `total: 0` | ✅ |
| `GET /api/admin/farmer/list` | `total: 0` | ✅ |
| `GET /api/admin/settlement/list` | `total: 0`，`summary` 全 0 | ✅ |
| `GET /api/admin/dashboard/kpi` | `todayOrder:0`、`charityIncomeTotalFen:0`、`farmerCount:0`、`villageCount:0` | ✅ |
| `GET /api/admin/dashboard/todo` | `[]` | ✅ |
| `GET /api/admin/dashboard/fund-alerts` | `ok:true`、`issueCount:0` | ✅ |
| `GET /api/admin/finance/ledger` | `total:0`、`withdrawableFen:0` | ✅ |
| `GET /api/admin/fund-audit/summary` | `ok:true`、`issueCount:0` | ✅ |
| `GET /api/admin/love/accounts` | `total: 0` | ✅ |
| `GET /api/admin/love/transactions` | `total: 0` | ✅ |

**资产核验（任务四第 3 项）已通过**：平台资金台账、商家可提现余额、用户爱心值余额全部归零。

### 7.3 真实支付沙箱验证（需在真实环境执行）

**这一项无法在本地代跑**，必须在能访问微信支付的环境完成。步骤：

1. 小程序下单 **0.01 元**商品
2. 确认拉起收银台（`EXPERIENCE_MODE` 已改 `false`，不会再走模拟支付）
3. 支付成功 → 检查 `payment_transactions` 落库、`payment_notify_events` 有回调记录
4. 运营端发货 → `orders.status` 流转、`order_status_log` 留痕
5. 用户确认收货 → 触发 `farmer_income` 收益行、`love_transactions`、`duration_orders` 公益时长
6. 生成结算快照 → `settlement_snapshots` + `merchant_settlements`
7. 打款 → `settlements.status=2`、`platform_ledger` 落账

**关键断言**：

- [ ] 全链路**没有**历史测试数据干扰（订单号从 `100` 段起、无重复订单号）
- [ ] `fund-audit/summary` 仍为 `ok:true`（资金链路自洽）
- [ ] `payment/statement` 与微信账单一致
- [ ] 退款链路单独跑一笔，确认 `refund_transactions` + 收益回冲（`entry_type=refund_reverse`）

### 7.4 日志与孤儿核验

- [ ] `operation_logs` 里有本次操作的审计行（证明审计链路活着）
- [ ] `material_logs` 无指向已删农户的行（清理后应为空）
- [ ] 运营端「农户审核 → 查看材料」不报 500（材料已清空，应提示「无材料」而非崩溃）
- [ ] `admin_users.shop_id` 无指向不存在店铺的值：
- [ ] `admin_users.farmer_id` 无指向不存在农户的值：

```sql
SELECT a.admin_id, a.account, a.shop_id
FROM `admin_users` a
LEFT JOIN `shops` s ON s.shop_id = a.shop_id
WHERE a.shop_id > 0 AND s.shop_id IS NULL;
SELECT a.admin_id, a.account, a.farmer_id
FROM `admin_users` a
LEFT JOIN `farmers` f ON f.farmer_id = a.farmer_id
WHERE a.farmer_id > 0 AND f.farmer_id IS NULL;
-- 两条都期望：0 行（脚本已自动清零，这里是二次确认）
```

---

## 8. 回滚方案

按「出问题的时间点」分三级，**先判断属哪一级，再动手**。

### 8.1 A 级：清理后尚未启动 / 刚启动就发现异常

**症状**：接口 500、启动报错、运营端白屏

**做法**：直接还原备份，回到清理前状态。

```bash
# 停服务
systemctl stop xiangshanji

# MySQL 还原
gunzip -c /backup/xsj_prod_YYYYMMDD_HHMMSS.sql.gz | mysql -h HOST -u USER -p DB_NAME

# JSON 还原
cp /backup/xsj_json_YYYYMMDD_HHMMSS.json server/data/db.json

# 媒体还原
cd server/data && rm -rf uploads && tar -xzf /backup/uploads_*.tar.gz

# 起服务并验证
systemctl start xiangshanji
curl -s localhost:8080/api/health
```

**耗时**：10 分钟内。**前提**：第 2 节备份真的做了。

### 8.2 B 级：已清理、已启动、已产生少量真实订单

**症状**：发现某个基础配置被误清（如 `settlement_configs` 空了导致分账算不出来）

**做法**：**不要**整库还原——那会把已产生的真实订单一起抹掉。改为定向补齐。

```sql
-- 示例：分账参数丢失，从备份库单独导出该表
-- 1) 在临时库还原备份
mysql -e "CREATE DATABASE xsj_restore_tmp"
gunzip -c /backup/xsj_prod_*.sql.gz | mysql xsj_restore_tmp

-- 2) 只导需要的表
mysqldump xsj_restore_tmp settlement_configs | mysql DB_NAME

-- 3) 校验
SELECT COUNT(*) FROM `settlement_configs`;
```

同类可定向补齐的：`roles`、`role_permissions`、`categories`、`banned_words`、`freight_templates`。

**注意**：`admin_users` 不要整表覆盖——会把手改的新密码冲掉。用 `UPDATE` 单条补。

### 8.3 C 级：已上线一段时间、已跑真实资金

**症状**：清理逻辑本身有缺陷（如把不该清的清了）

**做法**：**禁止整库还原**。逐项评估：

| 被误清的数据 | 能否恢复 | 做法 |
|---|---|---|
| 基础配置（角色/类目/分账） | 能 | 从备份库定向导入（B 级） |
| 测试期业务数据 | 不需要 | 本来就是该清的 |
| 真实订单 | **不能** | 备份里没有——备份是清理前的，只有测试数据 |
| 资金台账 | 不能凭空补 | 必须与微信账单对账后重建，**联系财务** |

**关键认知**：清理之后产生的真实数据，任何备份都救不回来。所以：

- 清理后**先别急着放开流量**，用小号跑一笔完整链路（7.3）
- 确认无误再切正式流量
- 切流量后 24 小时内保持高监控（`XZ_ALERT_WEBHOOK` + `fund-audit` 每日自检）

### 8.4 回滚后必查

- [ ] `/api/health` 返回 `code:0`
- [ ] `fund-audit/summary` 为 `ok:true`
- [ ] 超管能登录（还原后密码回到旧值，若已改过密需重设）
- [ ] 运营端首页数据不为空白（基础配置还在）
- [ ] `data/uploads` 可读（Nginx 权限）

### 8.5 回滚演练要求

`docs/运维手册.md` 规定：**生产环境至少每季度演练一次**。首次上线前建议在预发环境跑一遍 A 级回滚，确认：

- 备份文件能真正还原（不是只有文件、还原报错）
- 还原后服务能起来
- 耗时在可接受窗口内（记录实际用时）

---

## 9. 执行顺序速查

```
□ 1. 通知停服窗口，关闭入口流量
□ 2. 备份：MySQL dump + JSON 副本 + uploads 归档    → 校验通过
□ 3. 停服务（含非默认端口：检查 logs/*.pid 与所有 LISTENING）
□ 4. 清理：tools/purge_business_data.js --apply（或 SQL 文件）
□ 5. 核验：业务表全 0，基础配置保留（复核文件内容，不只看脚本输出）
□ 6. 账号：改超管密码 + 停用演示号
□ 7. 环境：改 .env（NODE_ENV / DB_DRIVER / 密码 / PUBLIC_BASE_URL）
□ 8. 预检：production_preflight.js 输出 PASS
□ 9. 权限：chmod 600 .env 与 certs
□ 10. 起服务：确认无报错、无安全告警、数据 0/0/0
□ 11. 空状态接口逐个核验（7.2 表）
□ 12. 真实支付沙箱跑通 0.01 元全链路
□ 13. 资产核验：台账/余额/爱心值全 0
□ 14. 孤儿核验：admin_users.shop_id / farmer_id 均无悬空
□ 15. 小流量放行，24 小时监控
```

---

## 10. 遗留与后续

| 项 | 说明 | 建议 |
|---|---|---|
| 无 MFA | 超管仅密码单因子 | 按 1.1 选 A+C，网关收口 |
| MySQL 空库未实跑 | 本机无实例 | 在目标库执行 7.1 并签字 |
| 支付沙箱未跑 | 需真实环境 | 上线前必须完成 7.3 |
| OSS 未配置 | 走本地存储 | 多实例前必须配 |
| `XZ_PUBLIC_BASE_URL` 缺失 | 私有桶代理 URL 依赖 | 已明确填 `https://xsj.xingxingjob.com`，用 `tools/check_media_config.js` 验证 |
| 物流查不到轨迹 | `KD100_KEY` 为空 | 发货不受阻，轨迹功能待接 |
| `mfa_secret` / `mfa_recovery_codes` 列残留 | MFA 下线后不再读写 | 可留，后续单独 DDL 清理 |
| 商家账号需重建 | 店铺被清、归属已清零 | 上线前建店 + 绑号 |

---

**编制**：DevOps / 架构
**审核**：待填
**执行**：待填
**执行日期**：待填

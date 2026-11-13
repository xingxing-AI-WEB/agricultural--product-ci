# 乡善集 · 后端服务（server）

残疾人农副产品销售平台的服务端。同时为小程序端与运营端提供接口，**MySQL 8 存储**（也保留零依赖的单文件 JSON 驱动用于离线演示与自动化测试）。

```bash
npm install                 # 只需一次（安装 mysql2）
# 1) 配置数据库连接：复制 .env.example → .env，填 DB_USER / DB_PASSWORD
# 2) 建库建表 + 灌种子（幂等，可重复执行）
node tools/setup_mysql.js
# 3) 启动
node src/app.js             # http://127.0.0.1:8080

node tools/smoke_api.js     # 小程序端链路自测（78 项断言，文件驱动，自洽）
node tools/smoke_admin.js   # 运营端接口契约自测（66 项断言，逐条对齐 admin/src/api/*.ts）
node tools/smoke_mysql.js   # MySQL 存储自测（含「重启后数据仍在」+ 直连 SQL 校验）
node tools/reset_db.js      # 数据重置为初始种子（按当前驱动）
```

启动后会同时**托管运营端构建产物**（`admin/dist`，若已构建）：浏览器打开 `http://127.0.0.1:8080/` 即是运营管理平台，
API 与页面同源，不需要 vite proxy。端口 8080 也与运营端 `vite.config.ts` 的 proxy target 一致；
小程序端 `config/index.js` 的 `dev` 环境同样指向它。

---

## 〇、数据库（MySQL 8）

### 0.1 配置与初始化

```bash
cd server
cp .env.example .env      # Windows: copy .env.example .env
# 编辑 .env：DB_USER / DB_PASSWORD 填你的 MySQL 账号（默认库名 xiangzhu_youxuan）
npm install               # 安装 mysql2
node tools/setup_mysql.js # 建库 + 建表（43 张）+ 灌种子数据；幂等可重复执行
node tools/setup_mysql.js --app-user   # 可选：额外创建低权限应用账号 xz_app（仅业务表 CRUD）
node tools/setup_mysql.js --schema-only # 已有数据的库升级：只补结构（建缺的表 + 补缺的列），不灌种子、不清库
node src/app.js
```

> ⚠️ 不带参数会执行 `store.reset()` —— **清空并重灌**业务数据，这是给新库用的。
> 老库升级（例如 v0.5 的 4 张分账/爱心值表、v0.6 的 `love_exchanges` 兑换单表 + `commission_records.share_role` 列 +
> 故事流视频通道的 `farmers.video_url / video_poster / video_duration_sec`）请走
> `--schema-only`，先 `node tools/backup_db.js` 备份。
> 注意：`farmers` 那三列也已登记在 `src/drivers/mysqlStore.js` 的 `COLUMN_MIGRATIONS` 里，
> 服务启动时会自愈补齐；即便如此也建议先备份 —— 迁移逻辑能补列，补不了被改写的数据。

已有 JSON 演示数据想迁进来：`node tools/migrate_json_to_mysql.js`（默认读 `data/db.json`）。

### 0.2 表结构（38 张，见 `sql/schema.sql`）

| 分组 | 表 |
| --- | --- |
| 基础字典 | `categories`、`farmers`、`goods`、`skus` |
| 用户与地址 | `mp_users`、`addresses`、`carts` |
| 交易 | `orders`、`order_items`、`idempotents` |
| 消息 | `messages`（C 端）、`admin_messages`（运营端） |
| 专区内容 | `banners`、`contents` |
| 农户侧 | `farmer_profiles`、`farmer_cert_records`、`farmer_income`、`material_logs` |
| 结算 | `settlements`、`debts` |
| 分账配置 | `settlement_configs`（三层就近生效、只增不删的版本记录） |
| 结算快照 | `settlement_snapshots`（一单一快照：命中链 / 三科目金额 / T+N / 状态机） |
| 运营端账号 | `roles`、`role_permissions`、`admin_users`、`admin_roles`、`operation_logs` |
| 其它 | `track_events`、`sequences` |

设计要点：

- **金额一律 `BIGINT` 单位「分」**（与前后端一致，杜绝浮点误差）；
- 毫秒时间戳用 `BIGINT`，展示用字符串用 `VARCHAR`（避免时区/格式来回转换）；
- 结构化数据（轮播图、SKU 快照、物流轨迹、退款单、认证材料）用 `JSON` 列；
- 角色权限、账号角色、订单明细用**关联表**（`role_permissions` / `admin_roles` / `order_items`），可 SQL 直接统计；
- 敏感字段（`farmers.id_card_no` / `disability_card_no`）只落库，C 端接口不下发；
- `material_logs` / `operation_logs` 为审计表：**只增不删**，即使内存缓冲裁剪过，库内保留完整历史（合规 C-3）。

### 0.3 驱动与并发模型（**无内存镜像，可多实例**）

`DB_DRIVER=mysql`（默认）| `DB_DRIVER=json`（离线演示 / 自动化测试）。

**MySQL 驱动已去掉进程内长期内存镜像**，改为：

1. 每个请求调用 `store.readScope()`：从库里读出业务集合，组成**请求级快照**并装上变更追踪代理
   （`src/track.js`）；业务代码照旧用 `store.load().goods` 读，`routes/**`、`rules.js` 一行没改；
2. 请求处理完成后 `commit()`：**只把脏实体写回**（`INSERT ... ON DUPLICATE KEY UPDATE` / `DELETE`），
   只读请求直接跳过事务；子表（`order_items` / `skus` / `role_permissions` / `admin_roles`）随父实体重建；
3. 快照通过 `AsyncLocalStorage` 传递（`src/scope.js`），并发请求互不干扰。

因此**多实例共享同一数据库即可保持一致**，不再需要缓存失效机制。

并发与一致性处理：

| 场景 | 处理 |
| --- | --- |
| 库存扣减 / 释放 | 数据库**原子条件更新**（`stock >= qty` 才扣），并发下单不超卖；按 SKU 排序加锁避免交叉等待 |
| 提交死锁 | InnoDB 死锁/锁等待属瞬态错误，写事务统一**自动重试 3 次**（指数退避） |
| 定时任务 | 每个周期用 MySQL 命名锁 `GET_LOCK('xz_sweep')`，多实例下同一时刻只有一个实例执行（避免重复发货/重复过审） |
| 审计表 | 只 INSERT，请求只写「本次新增行」，历史行不回读、不删除（合规 C-3） |
| 大表查询 | 操作日志 / 材料访问记录走**驱动级 SQL 分页**，不进请求快照 |
| 其余写冲突 | 末次写入生效（last-write-wins）：运营端低频写可接受；若要更强一致性，可对具体实体加乐观锁版本号 |

> 代价：每个请求会多几条 SELECT（本项目约 20 条小查询，本地毫秒级）。
> 若某接口成为热点，可给该接口单独写「按需查询」而不用整份快照——`readScope` 是唯一入口，改起来是局部的。

### 0.4 备份与恢复

```bash
mysqldump -u root -p xiangzhu_youxuan > backup.sql          # 备份
mysql -u root -p xiangzhu_youxuan < backup.sql              # 恢复
node tools/reset_db.js                                      # 重置为种子数据（演示用）
```

---

## 一、接口覆盖

统一响应体（两端共用）：

```json
{ "code": 0, "message": "ok", "data": {}, "traceId": "req-xxx" }
```

业务错误一律 **HTTP 200 + 业务 code**（小程序端 `request.js` 只认 2xx 取数据，再按 `code` 分流）：

| code | 含义 | 前端行为 |
| --- | --- | --- |
| `0` | 成功 | 直接取 `data` |
| `40101` | C 端登录态失效 | 小程序静默重登后**重放一次** |
| `40102` / `40103` | B 端未登录 / 需要 MFA 动态码 | 跳登录页 |
| `40302` | 服务端权限校验不通过 | 提示无权限，同时落**告警日志** |
| `4040x` | 资源不存在 | 展示空态 |
| `400xx` | 业务规则不通过（库存/状态/校验） | Toast 文案 |

### 1.1 小程序端 `/api/mp/*`（38 个，全部实现；pickup-code 已随自提下线）

| 模块 | 接口 |
| --- | --- |
| 首页 | `home/banner`、`home/nav`、`home/platform-stat`、`home/charity-zone`、`home/recommend` |
| 分类 / 商品 | `category/list`、`goods/list`、`goods/detail`、`goods/batch`、`search/hot` |
| 购物车 | `cart/list`、`cart/add`、`cart/update`、`cart/check`、`cart/count` |
| 用户 | `auth/login`、`user/profile`（GET/POST） |
| 订单 | `order/list`、`order/detail`、`order/count`、`order/create`、`order/pay`、`order/cancel`、`order/confirm`、`order/refund` |
| 地址 | `address/list`、`address/save`、`address/delete`、`address/setDefault` |
| 消息 | `message/list`、`message/read` |
| 助残专区 | `farmer/list`、`farmer/detail` |
| 农户侧（M8） | `farmer/center`、`farmer/cert`、`farmer/cert/submit`、`farmer/income`、`farmer/material-log` |

### 1.2 运营端 `/api/admin/*`（**全部实现**，与 `admin/src/api/*.ts` 一一对应）

| 前端模块 | 已实现接口 |
| --- | --- |
| `api/auth.ts` | `auth/login`（返回 `mfaRequired` + `mfaToken`）、`auth/mfa`、`auth/logout`、`auth/profile` |
| `api/dashboard.ts` | `dashboard/kpi`、`dashboard/trend`、`dashboard/category-pie`、`dashboard/todo`、`dashboard/latest-orders` |
| `api/goods.ts` | `goods/list`、`goods/detail`、`goods/save`、`goods/status`、`goods/categories`、`goods/spec-templates`、`upload/image` |
| `api/order.ts` | `order/list`、`order/detail`、`order/ship`、`order/urge`、`order/aftersale/handle`、`express/companies`、`express/trace` |
| `api/farmer.ts` | `farmer/list`、`farmer/summary`、`farmer/detail`、`farmer/audit`、`farmer/material`、`farmer/export` |
| `api/charity.ts` | `charity/summary`、`charity/banner/list\|save\|status`、`charity/content/list\|save\|audit\|publish` |
| `api/stats.ts` | `stats/overview`、`stats/trend`、`stats/order-state`、`stats/category-pie`、`stats/farmer-top`、`stats/drill` |
| `api/settlement.ts` | `settlement/list`、`settlement/detail`、`settlement/generate`、`settlement/confirm`、`settlement/debt/list`、`settlement/export` |
| `api/message.ts` | `message/list`、`message/unread-count`、`message/read` |
| `api/system.ts` | `system/permission/tree`、`system/role/list\|save\|assign`、`system/admin/list\|save`、`audit/operation/list`、`audit/material/list` |

> 运营端 `VITE_USE_MOCK` 已默认置 `false`，两端（小程序 + 运营端）都可直接连本服务。

---

## 二、目录结构

```
server/
├─ src/
│  ├─ app.js              HTTP 服务入口：路由分发、鉴权闸门、错误 envelope、CORS
│  ├─ config.js           配置（极简 .env 读取；DB_DRIVER 切换存储）
│  ├─ drivers/
│  │  ├─ mysqlStore.js    MySQL 驱动（启动载入镜像 + 事务整表写回）
│  │  └─ jsonStore.js     单文件 JSON 驱动（离线演示 / 自动化测试）
│  ├─ store.js            存储门面（作用域 / 提交 / 驱动切换）
│  ├─ scope.js            请求作用域（AsyncLocalStorage）
│  ├─ track.js            快照变更追踪（脏实体标记）
│  ├─ hydrate.js          快照补链（SKU 同时挂到 d.skus 与 goods[].skus）
│  ├─ http.js             响应体 / 请求体 / 查询串 / 业务错误工具
│  ├─ seed.js             初始数据（7 分类 / 8 农户 / 16 商品 / 订单 / 账单 / 后台账号）
│  ├─ static.js           运营端构建产物托管（admin/dist，同源免 proxy）
│  ├─ auth.js             JWT(HS256 自签自验) + 微信 code2session + 权限判定
│  ├─ rules.js            业务规则唯一口径：订单状态机 / 运费 / 爱心值 / 助残增收 / 农户认证
│  ├─ adminRules.js       运营端视图组装 + 权限推导 + 审计写入
│  ├─ sweep.js            定时任务（命名锁互斥）：超时取消+原子释放库存、材料 24h 删除、演示自动发货/过审
│  └─ routes/
│     ├─ mp.home.js       首页 5 个
│     ├─ mp.goods.js      分类商品搜索 5 个
│     ├─ mp.trade.js      购物车 5 + 订单 8
│     ├─ mp.account.js    登录/用户/地址/消息 9 个
│     ├─ mp.farmer.js     助残专区 2 + 农户侧 5 个
│     ├─ mp.track.js      埋点批量上报
│     ├─ mp.settlement.js C 端分账展示参数 1 个（免登录，仅下发展示字段）
│     └─ admin/           运营端（按 admin/src/api/*.ts 拆分 10 个模块）
│        ├─ index.js     路由汇总      ├─ auth.js / dashboard.js
│        ├─ goods.js     order.js      ├─ farmer.js / charity.js
│        └─ stats.js     settlement.js ├─ message.js / system.js
├─ tools/
│  ├─ setup_mysql.js      建库建表 + 灌种子（--app-user 建低权限账号；--schema-only 老库只补结构不清数据）
│  ├─ migrate_json_to_mysql.js  JSON → MySQL 数据迁移
│  ├─ smoke_mysql.js      MySQL 存储自测（持久化 + 直连 SQL 校验）
│  ├─ smoke_security.js   账号安全自测（scrypt / 口令策略 / TOTP / 登录锁定）
│  ├─ backup_db.js        数据库备份（mysqldump 优先，JS 导出兜底，自动保留 14 份）
│  ├─ smoke_api.js        小程序端链路自测（真起服务 + 真发 HTTP）
│  ├─ smoke_admin.js      运营端接口契约自测（逐一核对页面读取字段）
│  ├─ smoke_settlement_config.js  分账配置自测（三层/校验/审计/回滚/试算）
│  ├─ smoke_settlement_snapshot.js 结算快照自测（成交定格/挂起/命中链）
│  ├─ smoke_mp_settlement_params.js C 端展示参数自测（免登录/字段最小集/未配置降级）
│  ├─ smoke_commission_split.js    佣金池拆分自测（支付即推广员/A→B→C→D/自购抵扣/试算与下单一致）
│  ├─ smoke_love_value.js         爱心值自测（10:1 换算/解冻计入/失效不计入/余额校验）
│  ├─ smoke_love_exchange.js      换零钱自测（整数元/起兑额/上限/拒绝退回/状态机/权限分离）
│  ├─ smoke_settlement_engine.js  自动分账自测（到期分账/补算/退款回冲/收款方恒 2）
│  ├─ smoke_goods_l3_cleanup.js   单品覆盖与清理自测（L3 就近命中/售罄停分发/硬编码清零）
│  ├─ ui_check.js         CDP 驱动无头 Chrome 的运营端 UI 冒烟（登录 + 逐页截图）
│  ├─ check_wx_login.js   真机登录多用户校验（只读：真实 openid ≥2、userId 不重复）
│  └─ reset_db.js         数据重置
├─ scripts/               运维脚本：start/stop-server、install/uninstall-service、nginx.conf.example
├─ sql/schema.sql         MySQL 表结构（38 张，含注释与合规说明）
├─ .env.example           连接与开关配置模板
└─ data/db.json           JSON 驱动的运行时数据（已 .gitignore）
```

---

## 三、环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DB_DRIVER` | `mysql` | 存储驱动：`mysql` / `json` |
| `DB_HOST` / `DB_PORT` | `127.0.0.1` / `3306` | MySQL 地址 |
| `DB_USER` / `DB_PASSWORD` | `root` / 空 | MySQL 账号（**必填**） |
| `DB_NAME` | `xiangzhu_youxuan` | 库名 |
| `DB_POOL_SIZE` | `10` | 连接池大小 |
| `PORT` | `8080` | 监听端口 |
| `XZ_DATA_DIR` | `server/data` | JSON 驱动的数据目录 |
| `XZ_JWT_SECRET` | 开发默认值 | **生产必须设置**，否则 token 可被伪造 |
| `WX_APPID` / `WX_SECRET` | 空 | 两个都配才走真实微信 `code2session`；只配 `WX_APPID` 或都不配 = 演示模式，使用固定 openid `demo_openid_devtools`（不要用一次性 code 推导，否则每次登录都会换人） |
| `XZ_DEMO_AUTO_SHIP` | `true` | 演示用「支付满 60s 自动发货」。**生产置 `false`**，发货只能由所属商家触发，平台运营只做协调 |
| `XZ_DEMO_AUTO_CERT` | `true` | 演示用「认证提交满 20s 自动过审」。**生产置 `false`**，只能由运营端一级审核 |
| `XZ_ORDER_TIMEOUT_MS` | 15 分钟 | 待付款超时，自动化测试可调小 |
| `XZ_STATIC_DIR` | `../admin/dist` | 运营端构建产物目录；不存在则纯 API 模式 |
| `XZ_MFA_DEMO_CODE` | `123456` | 演示 MFA 动态码（生产接 TOTP / 短信） |
| `ALIYUN_OSS_BUCKET` / `ALIYUN_OSS_ENDPOINT` | 空 / `oss-cn-beijing.aliyuncs.com` | OSS Bucket 与地域 Endpoint；与 AccessKey 一起配置后启用 |
| `ALIYUN_OSS_ACCESS_KEY_ID` / `ALIYUN_OSS_ACCESS_KEY_SECRET` | 空 | OSS 凭据；只放 `.env`，禁止提交 |
| `ALIYUN_OSS_OBJECT_ACL` | `public-read` | 上传对象访问权限；私有桶应改用 CDN 或签名访问 |
| `XZ_MAX_CONCURRENT_VIDEO_UPLOADS` | `1` | 同时读入内存的视频上传数；大文件禁止并发上传 |

```bash
# 生产化启动示例（PowerShell）
$env:DB_USER="xz_app"; $env:DB_PASSWORD="<强口令>"; $env:XZ_JWT_SECRET="<随机长串>";
$env:WX_APPID="wx..."; $env:WX_SECRET="..."; $env:XZ_DEMO_AUTO_SHIP="false"; $env:XZ_DEMO_AUTO_CERT="false";
node src/app.js
```

> 所有变量都可以写在 `server/.env` 里（未设置的才从 .env 读取），避免每次敲命令行。

---

## 四、端到端联调

1. 启动服务：`node src/app.js`（默认 8080）。
2. 小程序端：`wx-app/config/index.js` 的 `ENV = 'prod'`（`baseUrl` 指向 `https://xsj.xingxingjob.com`）；已配置微信合法域名后可直接真机联调。
3. 运营端（二选一）：
   - **免构建**：`npm.cmd run build --prefix admin` 后直接访问 `http://127.0.0.1:8080/`（后端托管 dist，同源无跨域）；
   - **开发热更新**：`npm.cmd run dev --prefix admin` → `http://localhost:5173`（vite proxy `/api` → `8080`）。
4. 演示账号：`superadmin / 123456`（动态码 `123456`，超管）、`merchant9 / 123456`（商家，赵大叔果园·社区直供点）。
   `operator` / `auditor` 为平台内部岗位号，仅用于权限回归脚本验证越权拦截，演示时无需使用。

跨端联动可验证：小程序提交农户认证 → 运营端（`auditor`）查看材料并审核 → 小程序端认证状态变「已认证」、证件材料删除、材料访问记录出现留痕。

---

## 四之二、上线运维（工程化）

### 4.2.1 常驻运行

```powershell
cd server
.\scripts\start-server.cmd          # 后台静默启动 + 健康检查（日志落 logs\）
.\scripts\stop-server.cmd           # 按 logs\server.pid 精确停止

# 无需管理员：把启动脚本放进「启动」文件夹即可开机自启（本机已配置）
#   %APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\XiangzhuServer.cmd

# 企业部署（需管理员 PowerShell，开机自启 + 崩溃重试；有 nssm 时注册为 Windows 服务）
.\scripts\install-service.ps1 -WithBackup        # 计划任务模式（默认）
.\scripts\install-service.ps1 -Mode Service      # NSSM 服务模式
.\scripts\uninstall-service.ps1                  # 卸载
```

> 注意：Windows PowerShell 5.1 默认禁止运行脚本，命令行执行时加 `-ExecutionPolicy Bypass`（脚本已做 UTF-8 BOM，中文注释正常显示）。

### 4.2.2 数据库备份

```bash
node tools/backup_db.js                # 备份到 server/backups/，保留最近 14 份
node tools/backup_db.js --keep 30 --out D:\bak
```

- 有 `mysqldump` 时导出**含建表语句的完整 SQL**，找不到则自动回退纯 JS 导出（`DELETE` + `INSERT`）；
- 恢复：`mysql -u xz_app -p xiangzhu_youxuan < backups\xiangzhu_youxuan-YYYYMMDD-HHmmss.sql`；
- 每日备份：`install-service.ps1 -WithBackup` 会注册 03:00 的计划任务。

### 4.2.3 日志

- 运行日志：`server/logs/app-YYYY-MM-DD.log`（按天切分，默认保留 14 天，`XZ_LOG_KEEP_DAYS` 可调）；
- 进程输出：`logs/server.out.log` / `logs/server.err.log`；
- 访问日志默认关闭，需要时设 `XZ_ACCESS_LOG=true`。

### 4.2.4 账号安全（已落地）

| 项 | 实现 |
| --- | --- |
| 密码存储 | **scrypt 加盐哈希**（`src/password.js`），历史明文登录时自动升级；接口从不回传密码 |
| 口令策略 | 新建/改密要求 ≥ 8 位且含字母+数字 |
| 登录锁定 | 连续 5 次失败锁定 15 分钟（`XZ_LOGIN_MAX_FAILS` / `XZ_LOGIN_LOCK_MINUTES` 可调） |
| MFA | **真实 TOTP（RFC 6238）**，兼容验证器 App；`GET /api/admin/auth/mfa-binding` 返回密钥与 otpauth 链接 |
| 演示码 | `XZ_MFA_DEMO_CODE`（默认 `123456`）；**生产置空即强制真实动态码** |
| 数据库账号 | 应用使用最小权限账号 `xz_app`（仅业务表 CRUD，无 DDL），已写入 `.env` |

> 建表/迁移需要 DDL 权限时临时用 root：`$env:DB_USER="root"; $env:DB_PASSWORD="…"; node tools/setup_mysql.js`

### 4.2.5 HTTPS 反代

见 `scripts/nginx.conf.example`：HTTPS 终结 + 转发到 `127.0.0.1:8080`，含强制跳转、安全响应头、上传体积与健康检查免日志配置。
微信小程序要求 request 合法域名必须是 HTTPS，上线前需在微信公众平台配置。

---

## 五、服务端承载的业务红线（不放在前端）

| 规则 | 实现位置 |
| --- | --- |
| 订单状态机（0–6）与流转校验 | `rules.ORDER_STATUS` + 各 `order/*` 路由（防重复支付/重复发货） |
| 待付款 15 分钟超时取消并**释放库存** | `sweep.js` |
| 满 ¥99 包邮、偏远未达门槛加收、**互斥不叠加** | `rules.calcFreight` |
| 库存占用 / 释放 | `rules.changeStock` |
| 助残增收累计、帮扶农户数、覆盖乡村数 | `rules.platformStat`（历史基线 + 库内累计） |
| 爱心值口径（= 已完成订单数） | `rules.profilePayload` |
| 农户认证状态机与材料 24h 删除 | `rules` + `sweep.js` + `routes/admin/farmer.js` |
| C 端**不下发**身份证号 / 残疾证号 | `rules.farmerCertPayload` / `farmerBrief` |
| 材料查看**必然留痕** | `routes/admin/farmer.js` 两个材料接口 + `adminRules.writeMaterialLog` |
| 权限二次校验 + 越权告警 | `app.js` 鉴权闸门 + `admin.js` 审计写入 |
| 角色-权限模型（角色并集推导权限码） | `adminRules.permissionsOf` |
| 提交人不可自审（内容一级审核） | `routes/admin/charity.js` |
| 结算生成时批量抵扣欠款（Q18/Q21） | `routes/admin/settlement.js` |
| 发货 / 催付幂等与限次（48h 超时、催付 ≤2 次） | `routes/admin/order.js` |
| 分账比例唯一来源（三科目 / 佣金池 / T+N / 汇率） | `settlementConfig.effective`（三层就近生效，**无硬编码比例**） |
| 成交即定格：配置事后改动不影响已成交订单 | `settlementSnapshot.record`（一单一快照，行级留痕） |
| 售罄商品停止推广分发（US29） | `rules.isSoldOut` + `goods/detail` 的 `promotion` 段（售罄不下发比例、不可下单） |
| 单品比例覆盖（L3） | `GET /api/admin/settlement-config/goods`（只回显生效值 + 覆盖项，不预置默认值） |
| 自动分账与退款回冲（借贷平衡） | `settlementEngine.runDue` / `reverse`（现金收款方恒 2：供货方 + 平台） |

---

## 六、尚未接入的真实能力（接入点已标注）

| 能力 | 现状 | 接入位置 |
| --- | --- | --- |
| 微信支付 | 演示支付（直接置为已支付） | `routes/mp.trade.js` → `order/pay` 注释处：换 prepay_id + 签名 + 支付回调 |
| 微信登录 | 未配 appid/secret 时用 demo openid | `auth.code2session`：配好环境变量即走真实接口 |
| 短信 / 订阅消息 | 仅站内信（消息中心） | `sweep.pushMessage` 处扩展 |
| 文件上传（商品图 / 认证材料 / 视频） | 已支持阿里云 OSS；未配置凭据时回退本地 `/uploads` | `src/oss.js` + `src/upload.js`；视频原始素材和转码产物均上传 OSS，本地只保留处理期临时文件 |
| 数据库 | **已切 MySQL 8**（38 张表）；JSON 驱动保留作离线演示 | 表结构 `sql/schema.sql`；多实例部署需去掉内存镜像（见 0.3） |
| 定时任务 | 进程内 `setInterval` | 多实例部署时换成独立调度（如 cron / 分布式锁） |

---

## 七、存储层演进路线

当前：**MySQL 8 直连查库 + 请求级快照**（无长期内存镜像，可水平扩容）。已完成：

1. 表结构与业务口径对齐（金额存分、状态机、角色权限关联表、审计只增不删）；
2. 请求级快照 + 脏数据回写，只读请求不开事务；子表随父实体重建；
3. 库存原子扣减 / 释放，并发不超卖；写事务死锁自动重试；
4. 定时任务命名锁互斥，多实例安全；
5. `tools/smoke_mysql.js` 覆盖：写入 → 新作用域读取 → 关连接池重启 → SQL 直查 → **并发下单不超卖**。

下一步（按需）：

1. 热点接口从「整份快照」改为「按需查询」（`readScope` 是唯一入口，可逐接口替换）；
2. `track_events` 写入数仓 / 消息队列，避免主库膨胀；
3. 历史基线（`adminRules.platformStat` 的 `PLATFORM_BASE`）迁到 `platform_baseline` 表；
4. 关键实体（结算单、商品）加乐观锁版本号，替代 last-write-wins；
5. 读多写少的接口加 Redis 缓存（当前规模没有必要）。

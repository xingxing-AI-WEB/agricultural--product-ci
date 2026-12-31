# 乡善集 · 后端服务（server）

## 目录

- [文档元信息与读者对象](#文档元信息与读者对象)
- [服务定位、模块划分与上下游依赖](#服务定位模块划分与上下游依赖)
- [技术栈与依赖版本](#技术栈与依赖版本)
- [目录结构](#目录结构)
- [环境准备](#环境准备)
- [配置说明](#配置说明)
- [数据库初始化与迁移](#数据库初始化与迁移)
- [本地启动、调试、构建与打包](#本地启动调试构建与打包)
- [API 文档入口与接口规范](#api-文档入口与接口规范)
- [鉴权、权限、登录态、跨域与限流](#鉴权权限登录态跨域与限流)
- [日志、监控、健康检查与错误码](#日志监控健康检查与错误码)
- [部署方式](#部署方式)
- [安全合规注意事项](#安全合规注意事项)
- [常见问题与排障](#常见问题与排障)
- [变更记录](#变更记录)
- [待补充事项](#待补充事项)

## 文档元信息与读者对象

| 项 | 内容 |
| --- | --- |
| 包名 / 版本 | `xiangzhu-youxuan-server@1.0.0`（private，入口 `src/app.js`） |
| 文档版本 | v1.0 |
| 维护人 | 待补充/需结合仓库确认 |
| 更新时间 | 2026-12-28 |
| 适用分支 | 待补充/需结合仓库确认 |
| 读者对象 | 后端研发、运维、DBA、测试 |

## 服务定位、模块划分与上下游依赖

单进程 Node HTTP 服务（`server/src/app.js`），同时服务小程序与运营端：

- **路由层**：`src/routes/mp.*.js`（20 个文件，`/api/mp/*`）与 `src/routes/admin/*.js`（37 个文件，`/api/admin/*`），由 `src/routes/admin/index.js` 统一汇总；另处理 `/api/health`、`/api/health/detail`、`/api/media`，以及 `/admin/*` → `/api/admin/*` 路径重写。
- **领域层**：`src/*.js` 覆盖鉴权、订单、履约、结算、爱心值、分红、农户认证、内容审核、支付、物流、OSS、媒体与上传、容量守卫、定时任务等。
- **存储层**：`src/store.js` + `src/drivers/mysqlStore.js` / `src/drivers/jsonStore.js`；请求级数据快照由 `src/scope.js` 管理，写操作按作用域提交。
- **上游**：微信小程序、运营管理平台、Nginx HTTPS 反代、微信支付/物流回调、快递100 回调、运维监控与备份调度。
- **下游**：MySQL 8.0、阿里云 OSS 或本地 `data/uploads`、微信 code2session / 支付 APIv3 / 发货信息管理、快递100、OpenAI 兼容 `/chat/completions`（可选，缺密钥自动降级为本地模板文案）。

## 技术栈与依赖版本

- Node.js：`engines.node >= 18`；Docker 镜像 `node:22-alpine`；CI 使用 Node 22。
- 运行依赖：仅 `mysql2 ^3.24.5`（`server/package.json`）；HTTP、JWT（HS256）、`.env` 解析、日志、文件日志均由 Node 内置模块实现。
- 数据库：MySQL 8.0（`utf8mb4` / `utf8mb4_0900_ai_ci`）；离线演示/自动化测试可切 `DB_DRIVER=json`。
- 容器与运维：Docker Compose、mysqldump（`mysql-client`）、PM2（远程部署脚本）、Nginx。

## 目录结构

```text
server/
├── .env.example            # 完整配置模板（复制为 .env）
├── package.json / package-lock.json
├── Dockerfile              # 两阶段构建，非 root，HEALTHCHECK
├── docker-compose.yml      # db/app/backup/monitor/init
├── src/
│   ├── app.js              # 服务入口、请求编排、启动安全自检
│   ├── config.js           # .env 读取、MySQL/JSON/支付配置、BIZ 业务常量
│   ├── auth.js / password.js / adminRules.js / merchantScope.js / delegateGuard.js
│   ├── http.js / store.js / scope.js / requestGate.js / uploadGate.js / fundLock.js
│   ├── drivers/            # mysqlStore.js、jsonStore.js
│   ├── routes/             # mp.*.js 与 admin/*.js
│   ├── logger.js / oss.js / upload*.js / video*.js / sweep.js / paymentWatch.js
│   └── static.js           # 运营端 dist、共享 assets、uploads 静态托管
├── sql/                    # schema.sql、migrate_*.sql、seed_*.sql、reconcile_daily.sql
├── tools/                  # setup_mysql.js、keepalive.js、ops_backup.js、ops_monitor.js、
│                           # production_preflight.js、smoke_*.js、reset_admin_password.js 等
├── scripts/                # start/stop-server.*、install/uninstall-service.ps1、nginx*.conf
├── backups/                # SQL 备份与 manifest.jsonl（.gitignore）
├── data/                   # JSON 驱动数据与 uploads（.gitignore）
└── logs/                   # app-YYYY-MM-DD.log、monitor.jsonl、PID 文件（.gitignore）
```

## 环境准备

| 组件 | 要求 | 备注 |
| --- | --- | --- |
| Node.js | `>=18`（推荐 22） | `package.json` `engines` |
| MySQL | 8.0，支持 `utf8mb4_0900_ai_ci` | 生产默认驱动；本地可 `DB_DRIVER=json` |
| 阿里云 OSS | Bucket、Endpoint、AK/SK | 未配置时自动回退本地 `/uploads` |
| 微信 | AppID/AppSecret、支付 APIv3 商户参数与证书 | 生产必须配置；仅 AppID 仍为演示登录 |
| 物流 | 快递100 客户号与密钥（如接入） | 回调验签 fail-closed |
| Docker / PM2 / Nginx | 可选 | 用于容器或裸机部署 |

## 配置说明

配置由 `server/src/config.js` 读取 `server/.env` 与进程环境变量，**环境变量优先于 .env 文件**。完整模板见 `server/.env.example`。下表为关键项（示例值均为占位符）：

| 配置项 | 环境变量 | 默认值 | 是否必填 | 说明 |
| --- | --- | --- | --- | --- |
| 存储驱动 | `DB_DRIVER` | `mysql` | 生产必填 | `mysql` 或 `json`（离线演示/测试） |
| 数据库连接 | `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | `127.0.0.1` / `3306` / `root` / 空 / `xiangzhu_youxuan` | 生产必填 | 使用 `<YOUR_DB_PASSWORD>` 等占位符；容器编排中 `DB_HOST=db` |
| 连接池 | `DB_POOL_SIZE` | `10` | 否 | MySQL 连接池大小 |
| 监听端口 | `PORT` | `8080` | 否 | 与运营端 Vite proxy 一致 |
| JWT 密钥 | `XZ_JWT_SECRET` | 开发兜底串；生产拒绝启动 | 生产必填 | 至少 32 位随机串 `<YOUR_JWT_SECRET_32CHARS_PLUS>` |
| 后端公网域名 | `XZ_PUBLIC_BASE_URL` | 空 | 启用 OSS proxy 时必填 | 后端 API HTTPS 根域名，不是 OSS/CDN 域名 |
| OSS | `ALIYUN_OSS_BUCKET` / `ALIYUN_OSS_ENDPOINT` / `ALIYUN_OSS_ACCESS_KEY_ID` / `ALIYUN_OSS_ACCESS_KEY_SECRET` | 空 | 否 | 填齐启用；`ALIYUN_OSS_URL_MODE` 默认 `proxy` |
| 静态与上传目录 | `XZ_STATIC_DIR` / `XZ_UPLOAD_DIR` / `XZ_ASSET_DIR` | `../admin/dist` / `./data/uploads` / `../wx-app/assets` | 否 | 静态目录不存在则纯 API 模式 |
| 微信登录 | `WX_APPID` / `WX_SECRET` | 空 | 生产必填 | 配置后走 `code2session`；否则演示 openid |
| 支付模式 | `XZ_PAY_MODE` | 非生产 `mock`，生产 `wechat` | 生产必填 | `mock` / `wechat` |
| 微信支付 | `WX_PAY_MODE`、`WX_PAY_MCHID`、`WX_PAY_APPID`、`WX_PAY_API_V3_KEY`、`WX_PAY_MERCHANT_SERIAL_NO`、`WX_PAY_MERCHANT_PRIVATE_KEY`、`WX_PAY_NOTIFY_URL`、`WX_PAY_REFUND_NOTIFY_URL` | 见 `.env.example` | 生产必填 | `WX_PAY_MODE=direct`；回调必须 HTTPS |
| 物流 | `XZ_LOGISTICS_PROVIDER`、`KD100_CUSTOMER`、`KD100_KEY`、`XZ_LOGISTICS_CALLBACK_ALLOW_UNSIGNED` | `kuaidi100` / 空 / 空 / `false` | 按接入情况 | 未配 `KD100_KEY` 时回调 fail-closed 拒收 |
| 大模型 | `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` | 空 | 否 | 不配则 `POST /api/admin/ai/story` 降级本地模板（`resp.degraded=true`） |
| 跨域 | `XZ_CORS_ORIGINS` | 空（非生产 `*`，生产不回显） | 生产建议 | 逗号分隔来源白名单 |
| 健康明细令牌 | `XZ_HEALTH_TOKEN` | 空（`/api/health/detail` 恒 401 除非配置） | 监控必填 | 请求头 `x-health-token` |
| 并发闸门 | `XZ_MAX_ACTIVE_REQUESTS` / `XZ_REQUEST_QUEUE_TIMEOUT_MS` | `24` / `5000` | 否 | 限制同时持有请求快照数 |
| 演示开关 | `XZ_DEMO_AUTO_SHIP` / `XZ_DEMO_AUTO_CERT` / `XZ_ALLOW_DEMO_LOGIN` / `XZ_ALLOW_OPENID_CLAIM` | 默认关闭 | 生产禁止开启 | 生产开启将被启动自检拒绝 |
| 体验开关 | `XZ_EXPERIENCE_PAY` / `XZ_EXPERIENCE_LOGIN` | 空 | 生产禁止开启 | 体验版模拟支付/登录，发布前必须关闭 |
| 备份与告警 | `XZ_BACKUP_DIR` / `XZ_BACKUP_CRON` / `XZ_BACKUP_KEEP` / `XZ_ALERT_WEBHOOK` / `XZ_ALERT_FORMAT` | `./backups` / `0 3 * * *` / `14` / 空 / `wecom` | 否 | 支持企业微信/钉钉/generic webhook |
| 监控阈值 | `XZ_MONITOR_URL` / `XZ_MONITOR_INTERVAL_MS` / `XZ_MEM_WARN_MB` / `XZ_CHUNKS_WARN_PCT` / `XZ_CHUNKS_CRIT_PCT` | 见 `.env.example` | 否 | `ops_monitor.js` 使用 |

## 数据库初始化与迁移

- 结构定义：`server/sql/schema.sql`（MySQL 8.0）；增量迁移脚本为 `server/sql/migrate_*.sql`。
- 初始化命令（在 `server/` 下执行）：
  ```bash
  node tools/setup_mysql.js --init        # 首次安装：空库才建表 + 灌种子；已有数据则跳过（可重复执行）
  node tools/setup_mysql.js               # 默认只补结构/补列（等同 --schema-only），不灌种子、不清库
  node tools/setup_mysql.js --reset --force # 显式清库重灌种子（破坏性；非空库必须 --force）
  node tools/setup_mysql.js --app-user    # 额外创建低权限应用账号（口令由 DB_APP_USER/DB_APP_PASSWORD 覆盖）
  ```
- `setup_mysql.js` 幂等可重入，会清理已废弃表（当前为 `pickup_records`），并执行 `store.init()` 补齐新增列。
- 已有数据的库升级、以及 `scripts/deploy-remote.sh` 发布流程中只需默认/`--schema-only`（不会重置业务数据）；不要对线上执行 `--reset`。
- Docker Compose 首次部署：`docker compose up -d db` → `docker compose --profile init run --rm init` → `docker compose up -d app backup`；后续重启/升级**不要**再跑 `init`。

## 本地启动、调试、构建与打包

```bash
cd server
npm install
cp .env.example .env      # 按需填写占位符对应的真实值
node tools/setup_mysql.js --init # 使用 MySQL 首次安装；DB_DRIVER=json 可跳过
npm run dev               # 等同 node src/app.js
```

守护与生产检查：

```bash
npm run start             # node tools/keepalive.js（退出事件 + HTTP 探活）
npm run start:direct      # node src/app.js
npm run preflight:prod    # 生产密钥与配置前置门禁
npm run check:pay         # 微信支付配置检查
npm run check:media       # 媒体配置检查
```

测试与回归：

```bash
npm run smoke             # 接口冒烟（默认 JSON 驱动零外部依赖）
npm run smoke:consistency # 跨端一致性冒烟
npm run smoke:mysql       # MySQL 驱动冒烟
cd .. && bash run_regression.sh          # 全量回归门禁
cd .. && bash run_regression.sh --mysql  # 追加 MySQL 全量段
```

镜像构建：

```bash
docker build -f server/Dockerfile -t xiangzhu-server:1.0.0 .
```

## API 文档入口与接口规范

- 接口文档入口（Swagger/OpenAPI）：待补充/需结合仓库确认；当前接口以 `server/src/routes/mp.*.js` 与 `server/src/routes/admin/*.js` 的路由键为准。
- 统一响应体（`server/src/http.js`）：
  ```json
  { "code": 0, "message": "ok", "data": {}, "traceId": "req-..." }
  ```
- 业务错误默认 HTTP 200 + 业务 `code`；HTTP 状态仅在鉴权失败、404、413、503 等场景显式指定。
- 路由声明包含 `auth: 'mp' | 'mp-optional' | 'admin'` 与 `perm`（字符串或数组，任一命中即放行）。
- 大文件：视频走 `application/octet-stream` 或 `multipart/form-data` 流式落盘（`src/streamUpload.js`、`src/streamMultipart.js`）；分片上传每片 8MB 上限（`POST /api/admin/upload/video/part`）。
- 常见错误码（来自代码）：`40001` 参数缺失、`40002` 请求参数编码非法、`40007` JSON 非法、`40100` 微信登录失败、`40101` 小程序登录态失效、`40102` 运营端登录态失效或健康明细未授权、`40302` 无权限访问、`40305` 代管人越权、`41300` 请求体过大、`50000` 服务器内部错误、`50011` 快照集合访问越界（对外「服务繁忙」）、`50301` 服务繁忙/支付凭据缺失。完整错误码清单：待补充/需结合仓库确认。

## 鉴权、权限、登录态、跨域与限流

- **JWT**（`server/src/auth.js`）：HS256 自签自验，MP token 有效期 7 天，admin token 12 小时；请求头 `Authorization: Bearer <token>`。
- **登录**：运营端 `POST /api/admin/auth/login`（账号密码 + 连续 5 次失败锁 15 分钟，可调 `XZ_LOGIN_MAX_FAILS` / `XZ_LOGIN_LOCK_MINUTES`）；商家账号激活 `POST /api/admin/auth/activate`；小程序 `POST /api/mp/auth/login`（`code2session`）。
- **权限**：角色 `SUPER_ADMIN`（`*`）、`OPERATOR`、`AUDITOR`、`AU` 定义于 `server/src/seed.js`；`server/src/app.js` 在 handler 前调用 `adminRules.hasPermission` 二次校验，越权返回 `40302` 并写告警操作日志。
- **数据域**：`merchantScope.js` 收窄商家可见数据；`delegateGuard.js` 默认拒绝代管人访问、仅白名单放行发货链路。
- **跨域**：`server/src/http.js` 按 `XZ_CORS_ORIGINS` 白名单回显；生产未配置时不回显 `Access-Control-Allow-Origin`。
- **限流与并发**：`requestGate.js` 限制同时持有请求快照数（默认 24，排队超时 5000ms 返回 `50301`）；`uploadGate.js` 限制并发视频上传数（默认 1）；`fundLock.js` 对资金写路径加全局锁；`src/capacityGuard.js` 做数据量守卫。

## 日志、监控、健康检查与错误码

- **日志**：`server/src/logger.js` 按天输出 `server/logs/app-YYYY-MM-DD.log`，默认保留 14 天，递归脱敏手机号/身份证/银行卡/姓名；`server/logs/server-<PORT>.pid` 记录进程 PID。
- **健康检查**：`GET /api/health`（公开，返回 `status/version/time`，版本取 `XZ_BUILD_SHA` 或 git 短 hash）；`GET /api/health/detail`（需 `x-health-token`，支持 `?fresh=1` 跳过缓存）。
- **监控告警**：`node tools/ops_monitor.js --once|--daemon` 轮询 `/api/health/detail`，指标写 `server/logs/monitor.jsonl`，按 `XZ_ALERT_WEBHOOK` 推送并去重冷却。
- **备份**：`node tools/ops_backup.js --once|--daemon|--list|--verify <文件>`，调用 `backup_db.js` 导出并写 `backups/manifest.jsonl`；`XZ_BACKUP_REDACT=true` 同时生成完整件与脱敏副本（完整件留本地作为恢复源，脱敏件不可作为整库恢复的唯一来源）。
- **守护与定时任务**：`keepalive.js` 指数退避重启；`sweep.js` 每 3 秒扫描订单超时与材料到期；`paymentWatch.js` 每 5 分钟主动查单；另有视频转码与上传临时文件清理。

## 部署方式

1. **Docker Compose（单机）**：按 `server/docker-compose.yml` 顶部注释顺序执行，复制 `.env.example` 为 `.env` 并填好 `DB_PASSWORD`/`XZ_JWT_SECRET`；`db` 不映射宿主端口；`backup` 常驻，`monitor` 使用 `--profile monitor`。
2. **Windows 脚本**：`server/scripts/start-server.ps1`（后台启动并探活）、`stop-server.ps1`、`install-service.ps1`（默认计划任务，`-Mode Service` 用 NSSM，`-WithBackup` 注册备份任务）。
3. **裸机 + PM2 + Nginx**：`scripts/deploy-remote.sh` 执行备份 → 解包 → `--schema-only` → 清失效权限码 → 原子切换 → `pm2 restart` → `/api/health` 探活 → 失败自动回滚。Nginx HTTPS 终结示例见 `server/scripts/nginx.conf.example`（`client_max_body_size 260m`）。
4. **CI**：`.github/workflows/ci.yml` 做语法检查、冒烟与镜像可构建验证，不推送镜像。

具体部署根路径与主机地址：待补充/需结合仓库确认（使用 `<DEPLOY_ROOT>`、`<YOUR_API_DOMAIN>` 等占位符）。

## 安全合规注意事项

- 生产启动自检（`src/app.js`）与 `npm run preflight:prod` 为硬性门禁：拒绝弱/缺失 `XZ_JWT_SECRET`、未配微信凭证、演示登录/openid 认领、体验版模拟支付/登录、非 `wechat` 支付、物流回调不验签、弱管理员密码。
- 响应头统一加 `X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN`、`Referrer-Policy`、`HSTS`（`src/http.js`）。
- 查询串非法百分号编码统一拒绝为 `40002`（`safeDecode`），避免代理与后端归一化不一致。
- 生产 500 只返回固定文案 + traceId，不回显 SQL/路径/上游响应（`internalErrorText`）。
- 农户认证材料按 24 小时删除/匿名化；审计日志只 INSERT；日志与备份脱敏后再外发。

## 常见问题与排障

| 现象 | 原因与处理 |
| --- | --- |
| 启动报 `ER_NO_SUCH_TABLE` | 执行 `node tools/setup_mysql.js` 补结构；空库首次用 `node tools/setup_mysql.js --init` |
| 生产拒绝启动 | 根据控制台「生产环境配置不合规」逐项修复 `.env`；账号弱口令用 `node tools/reset_admin_password.js --list` 查看并在核对后改密 |
| 快递100 回调全部 `40110` | 未配置 `KD100_KEY` 时 fail-closed 拒收；接入前可设 `XZ_LOGISTICS_PROVIDER=format`，生产必须配密钥且 `XZ_LOGISTICS_CALLBACK_ALLOW_UNSIGNED=false` |
| 小程序图片/视频加载失败 | 核对 `XZ_PUBLIC_BASE_URL` 为后端 API HTTPS 根域名、`ALIYUN_OSS_URL_MODE` 与 `ALIYUN_OSS_PUBLIC_BASE` 是否匹配 |
| `41300` 请求体过大 | 视频走流式/分片上传路由；普通 JSON 默认 1MB，头像/图片上传路由为 4MB |
| `50301` 服务繁忙 | 查 `/api/health/detail` 的 `requestGate`、`capacity` 与支付凭据配置 |

## 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-11-17 | MFA 整体下线，账号安全改由密码策略、失败锁定与操作审计保障 |
| 2026-11-20 | 启动安全自检分级，生产 fatal 项拒绝启动；500 文案策略收紧 |
| 2026-11-26 | 大视频上传改为流式落盘，故事视频状态归一为 `published` |
| 2026-12-10 | 协议同意状态/同意/撤回接口闭环 |
| 2026-12-14 | 运行时日志脱敏、定时备份与告警运维能力补齐 |

完整历史：待补充/需结合仓库确认。

## 待补充事项

- 维护人、适用分支、完整 CHANGELOG
- OpenAPI/Swagger 文档与完整错误码表同步
- 线上环境变量基线、证书与备份异地同步目标（占位符管理）
- 灰度发布与回滚演练记录

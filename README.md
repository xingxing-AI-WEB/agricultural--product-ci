# 乡善集（agricultural--product）

## 目录

- [文档元信息](#文档元信息)
- [读者对象](#读者对象)
- [项目简介与业务背景](#项目简介与业务背景)
- [仓库整体架构](#仓库整体架构)
- [子项目说明](#子项目说明)
- [技术栈总览](#技术栈总览)
- [根目录结构](#根目录结构)
- [环境准备](#环境准备)
- [快速开始](#快速开始)
- [环境变量与配置总览](#环境变量与配置总览)
- [构建与部署总览](#构建与部署总览)
- [开发规范](#开发规范)
- [权限与安全](#权限与安全)
- [日志、监控与健康检查](#日志监控与健康检查)
- [常见问题](#常见问题)
- [贡献指南](#贡献指南)
- [变更记录](#变更记录)
- [待补充事项](#待补充事项)

## 文档元信息

| 项 | 内容 |
| --- | --- |
| 项目名称 | 乡善集（仓库目录 `agricultural--product`） |
| 文档版本 | v1.0 |
| 维护人 | 待补充/需结合仓库确认 |
| 更新时间 | 2026-12-28 |
| 适用分支 | 待补充/需结合仓库确认；`.github/workflows/ci.yml` 触发分支为 `main`、`master`、`develop` |
| 许可证 | MIT，见根目录 [LICENSE](LICENSE) |

## 读者对象

全栈研发、测试、运维、DBA 及新成员入职导读。各子项目细节请分别阅读 `admin/`、`server/`、`wx-app/` 下独立 README。

## 项目简介与业务背景

乡善集是面向残疾人农副产品销售的助残电商平台，代码事实显示由三端构成：

- **微信小程序（`wx-app/`）**：消费者故事流、商品浏览与购买、订单与售后、爱心值与公益捐赠、助残农户认证与经营、商家工作台（`server/package.json` 描述为「残疾人农副产品销售平台」，`wx-app/project.config.json` 描述为「小程序端（原生微信小程序，零 npm 依赖）」）。
- **运营管理平台（`admin/`）**：Web 中后台，同一套代码按登录身份分流出运营端与商家端（`admin/package.json` 描述为「乡善集 · 运营管理平台（Web 中后台）」）。
- **后端服务（`server/`）**：单进程 Node HTTP 服务，同时提供小程序 `/api/mp/*` 与运营端 `/api/admin/*` 接口，并可选托管运营端静态产物（`server/src/app.js`、`server/src/static.js`）。

## 仓库整体架构

以下 Mermaid 图展示三端与后端、存储及外部依赖的边界（依据 `server/src/app.js`、`server/src/config.js`、`server/src/static.js`、`server/docker-compose.yml`）：

```mermaid
graph TD
    WX["微信小程序 wx-app<br/>原生 WXML/WXSS/JS"] -->|"HTTPS /api/mp/*<br/>Bearer JWT"| API["后端 server/src/app.js<br/>原生 Node HTTP 服务"]
    AD["运营管理平台 admin<br/>Vue3 + Vite + Element Plus"] -->|"开发期 vite proxy /api<br/>生产同源或 HTTPS"| API
    API --> R1["小程序路由 src/routes/mp.*.js<br/>共 20 个模块"]
    API --> R2["运营端路由 src/routes/admin/*.js<br/>共 37 个模块"]
    R1 --> DRV["存储抽象 src/store.js<br/>src/drivers/*"]
    R2 --> DRV
    DRV --> MYSQL[("MySQL 8.0<br/>sql/schema.sql + migrate_*.sql")]
    DRV --> JSON[("单文件 JSON<br/>DB_DRIVER=json 演示/测试")]
    API --> OSS["阿里云 OSS 或本地 uploads<br/>src/oss.js / src/static.js"]
    API --> WXAPI["微信接口<br/>code2session / 支付 / 发货信息"]
    API --> LOG["快递100 / OpenAI 兼容 LLM<br/>按配置启用"]
    API --> STATIC["运营端静态产物<br/>admin/dist（XZ_STATIC_DIR）"]
    NGINX["Nginx HTTPS 终结<br/>scripts/nginx.conf.example"] --> API
```

## 子项目说明

| 目录 | 定位 | 关键入口 |
| --- | --- | --- |
| `admin/` | 运营端 + 商家端 Web 中后台 | `admin/package.json`、`admin/vite.config.ts`、`admin/src/main.ts` |
| `server/` | 后端 API、数据库结构与运维脚本 | `server/package.json`、`server/src/app.js`、`server/sql/schema.sql` |
| `wx-app/` | 微信小程序（C 端与商家/农户端） | `wx-app/app.json`、`wx-app/app.js`、`wx-app/config/index.js` |
| `scripts/` | 远程部署脚本 | `scripts/deploy-remote.sh` |
| `tools/` | 根目录辅助校验脚本 | `tools/check_api.js`、`tools/check_imports.js` |
| `e2e/` | Playwright 依赖声明（未见用例源码） | `e2e/package.json` |
| `docs/` | 设计规格、运维手册、错误码表 | `docs/运维手册.md`、`docs/错误码表.md` |
| `start-all.bat` | Windows 本地一键启动器 | 启动后端 keepalive 与运营端 Vite |
| `run_regression.sh` | 本地全量回归门禁 | JSON 全量 + MySQL 专项/全量段 |

`设计稿/`、`页面重构/`、`视频/` 目录的内容组成与用途：待补充/需结合仓库确认。

## 技术栈总览

| 层 | 技术 | 依据 |
| --- | --- | --- |
| 后端运行时 | Node.js `>=18`（推荐 22，与 CI、Docker 镜像一致） | `server/package.json` `engines`、`server/Dockerfile`、`.github/workflows/ci.yml` |
| 后端框架与依赖 | 原生 `http` + `node:crypto` HS256 JWT；唯一运行依赖 `mysql2 ^3.24.5` | `server/package.json`、`server/src/auth.js` |
| 数据库 | MySQL 8.0（`utf8mb4` / `utf8mb4_0900_ai_ci`，金额 BIGINT「分」）；JSON 备用驱动 | `server/sql/schema.sql`、`server/docker-compose.yml`、`server/src/config.js` |
| 对象存储 | 阿里云 OSS（未配置时回退本地 `/uploads`） | `server/.env.example` |
| 运营端 | Vue 3、TypeScript、Vite 5、Element Plus、Pinia、Vue Router、Axios、ECharts、Sass、TailwindCSS | `admin/package.json` |
| 小程序 | 原生微信小程序，基础库 `3.17.3`，无 npm 运行依赖 | `wx-app/project.config.json` |
| 测试/运维 | Bash 回归门禁、GitHub Actions、Docker Compose、PM2、Nginx、Playwright（声明） | `run_regression.sh`、`.github/workflows/ci.yml`、`scripts/deploy-remote.sh` |

## 根目录结构

```text
agricultural--product/
├── admin/                # 运营端（Vue 3 + Vite）
├── server/               # 后端（Node HTTP + MySQL/JSON）
├── wx-app/               # 微信小程序（原生）
├── scripts/              # deploy-remote.sh 远程部署
├── tools/                # check_api.js / check_imports.js
├── e2e/                  # playwright 依赖声明
├── docs/                 # 设计规格与运维文档
├── start-all.bat         # Windows 本地一键启动
├── run_regression.sh     # 全量回归门禁
├── .github/workflows/ci.yml
├── .gitee/               # Issue / PR 模板
└── LICENSE               # MIT
```

## 环境准备

| 组件 | 版本要求 | 说明 |
| --- | --- | --- |
| Node.js / npm | `>=18`（推荐 22，与 CI、Docker 镜像一致） | `server/package.json` `engines`、`.github/workflows/ci.yml` |
| MySQL | 8.0，`utf8mb4` / `utf8mb4_0900_ai_ci` | `server/docker-compose.yml` 固定 `mysql:8.0`；仅本地演示可改用 `DB_DRIVER=json` 免数据库 |
| 微信开发者工具 | 基础库 `3.17.3`；隐私接口需 `2.32.3+` | `wx-app/project.config.json`、`wx-app/utils/privacy.js` |
| Docker / Compose | 可选，用于单机容器编排 | `server/Dockerfile`、`server/docker-compose.yml` |
| PM2 / Nginx | 可选，仅远程部署脚本使用 | `scripts/deploy-remote.sh` |

## 快速开始

### 1. 安装依赖

```bash
cd server
npm install

cd ../admin
npm install
```

### 2. 配置后端环境变量

```bash
cd ../server
cp .env.example .env
```

按需修改 `server/.env` 中的 `<YOUR_DB_PASSWORD>`、`<YOUR_JWT_SECRET>`（生产至少 32 位）等；完整配置见各子项目 README。

### 3. 初始化数据库（使用 MySQL 时）

```bash
cd server
node tools/setup_mysql.js --init
```

- **首次空库**：执行 `--init`（空库才建库、建表并灌种子；已有数据会跳过，可重复执行）。
- **已有数据的库只升级结构**：`node tools/setup_mysql.js`（默认即只补结构/补列，不灌种子、不清库）。
- **测试/显式清库重灌**：`node tools/setup_mysql.js --reset --force`（破坏性，非空库必须加 `--force`）。
- **不装 MySQL 的离线演示**：在 `server/.env` 设置 `DB_DRIVER=json`，跳过本步。

### 4. 启动后端与运营端

Windows 可直接双击根目录 `start-all.bat`；或分别打开两个终端：

```bash
cd server
npm run keepalive
```

```bash
cd admin
npm run dev
```

访问地址：

- 后端健康检查：`http://127.0.0.1:8080/api/health`
- 运营端开发服务：`http://localhost:5173/`（登录入口 `/#/adm`，商家入口 `/#/merch`）

### 5. 启动小程序并联调

1. 用微信开发者工具「导入项目」选择 `wx-app/` 目录。
2. 在 `wx-app/config/index.js` 中设置 `ENV`：
   - `'mock'`：包内数据层，离线演示；
   - `'dev'`：连接本机/局域网后端，需把 `DEV_LAN_HOST` 改为运行后端的电脑局域网 IP（占位符 `<YOUR_LAN_IP>`）；
   - `'prod'`：连接已配置合法域名的 HTTPS 环境（占位符 `<YOUR_API_DOMAIN>`）。
3. 模拟器与真机调试需在开发者工具「详情 → 本地设置」勾选「不校验合法域名、web-view、TLS 及 HTTPS 证书」。

### 6. 联调方式

- 运营端 `admin/vite.config.ts` 将 `/api`、`/assets`、`/uploads` 代理到 `http://localhost:8080`。
- 小程序经 `wx-app/utils/request.js` 拼 `config.baseUrl` 请求 `/api/mp/*`，统一附带 `Authorization: Bearer <token>`。
- 后端 `server/src/static.js` 在 `XZ_STATIC_DIR`（默认 `../admin/dist`）存在时于同一端口托管运营端静态产物，此时前后端同源、无跨域。

## 环境变量与配置总览

| 位置 | 配置/变量 | 用途 | 示例（占位符） |
| --- | --- | --- | --- |
| `server/.env` | `DB_DRIVER` | 存储驱动 `mysql` / `json` | `mysql` |
| `server/.env` | `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | MySQL 连接 | `<DB_HOST>` / `3306` / `<DB_USER>` / `<YOUR_DB_PASSWORD>` / `<DB_NAME>` |
| `server/.env` | `PORT` | 后端监听端口 | `8080` |
| `server/.env` | `XZ_JWT_SECRET` | HS256 JWT 密钥，生产 ≥32 位 | `<YOUR_JWT_SECRET_32CHARS_PLUS>` |
| `server/.env` | `XZ_PUBLIC_BASE_URL` | 后端 API 公网 HTTPS 根域名 | `https://<YOUR_API_DOMAIN>` |
| `server/.env` | `ALIYUN_OSS_*` | OSS Bucket / Endpoint / AK / SK | `<YOUR_OSS_BUCKET>` 等 |
| `server/.env` | `WX_APPID` / `WX_SECRET` | 微信登录 code2session | `<YOUR_WX_APPID>` / `<YOUR_WX_SECRET>` |
| `server/.env` | `XZ_PAY_MODE`、`WX_PAY_*` | 微信支付 APIv3 直连收银 | `wechat`、`<YOUR_MCHID>` 等 |
| `server/.env` | `XZ_CORS_ORIGINS` | 跨域来源白名单 | `https://<YOUR_ADMIN_DOMAIN>` |
| `server/.env` | `XZ_HEALTH_TOKEN` | `/api/health/detail` 访问令牌 | `<YOUR_HEALTH_TOKEN>` |
| `server/.env` | `XZ_STATIC_DIR` / `XZ_UPLOAD_DIR` | 静态产物与上传目录 | `<ADMIN_DIST_DIR>` / `<UPLOAD_DIR>` |
| `admin/.env.development` | `VITE_USE_MOCK` / `VITE_API_BASE` | Mock 开关与接口基地址 | `false` / `/api` |
| `admin/.env.production` | `VITE_USE_MOCK` / `VITE_API_BASE` | 生产接口基地址 | `false` / `https://<YOUR_API_DOMAIN>/api` |
| `wx-app/config/index.js` | `ENV` / `DEV_LAN_HOST` / `EXPERIENCE_MODE` | 环境切换与体验开关 | `'dev'` / `<YOUR_LAN_IP>` / `false` |

完整变量清单见 `server/.env.example`（215 行，含数据库、并发闸门、OSS、物流、支付、LLM、备份、监控、演示开关等分组）。

## 构建与部署总览

| 子项目 | 构建 | 部署 |
| --- | --- | --- |
| `admin/` | `cd admin && npm run build` → `admin/dist`；校验 `node tools/deploy_manifest.mjs`、`node tools/verify_production_build.js` | 由后端 `XZ_STATIC_DIR` 托管，或按 `scripts/deploy-remote.sh` 原子切换 `admin/dist`；Docker Compose 挂载 `../admin/dist:/app/admin/dist:ro` |
| `server/` | 在仓库根目录执行 `docker build -f server/Dockerfile -t xiangzhu-server:1.0.0 .`；生产前置检查 `npm run preflight:prod` | `server/docker-compose.yml`（`db`/`app`/`backup`/`monitor`/`init`）；`server/scripts/start-server.ps1`、`install-service.ps1`；`scripts/deploy-remote.sh`（PM2 + Nginx） |
| `wx-app/` | 微信开发者工具编译/上传，`wx-app/project.config.json` 的 `packOptions.ignore` 排除 `preview`、`tools`、`node_modules` 等 | 微信公众平台体验版/审核发布，流程见小程序 README |

CI：`.github/workflows/ci.yml` 在 `push`（`main`/`master`/`develop`）与 `pull_request` 上执行后端语法检查、`npm run smoke`、`npm run smoke:consistency`、关键产物存在性检查与 `docker build`。

## 开发规范

- **分支规范**：待补充/需结合仓库确认（CI 配置了 `main`/`master`/`develop`）。
- **提交规范**：待补充/需结合仓库确认（仓库未见 commitlint / Husky 配置；模板见 `.gitee/ISSUE_TEMPLATE.zh-CN.md` 与 `.gitee/PULL_REQUEST_TEMPLATE.zh-CN.md`）。
- **代码风格与口径**：
  - 业务常量坚持单一数据源：后端 `server/src/config.js`、运营端 `admin/src/config/constants.ts`、小程序 `wx-app/config/index.js`；
  - 金额一律用「分」（BIGINT），禁止浮点参与金额计算（`server/src/config.js`、`server/sql/schema.sql`）；
  - 后端使用 CommonJS + 原生模块；运营端使用 TypeScript + `<script setup>`；小程序使用原生 CommonJS 模块。
- **目录规范**：后端按 `src/routes/mp.*.js` 与 `src/routes/admin/*.js` 分域，并与 `admin/src/api/*.ts` 对应；领域逻辑沉在 `server/src/*.js`，数据访问经 `src/store.js` + `src/drivers/*`。
- **接口规范**：统一响应体 `{ code, message, data, traceId }`；业务错误通常以 HTTP 200 + 业务 `code` 返回（`server/src/http.js`）；鉴权使用 `Authorization: Bearer <token>`。

## 权限与安全

- **登录态**：JWT（HS256，Node 内置 crypto 自签自验），小程序 token 7 天、运营端 12 小时；MFA 已于 2026-11-17 下线（`server/src/auth.js`）。
- **角色与权限**：种子角色 `SUPER_ADMIN`、`OPERATOR`、`AUDITOR`、`AU`（`server/src/seed.js`）；运营端权限码集中在 `admin/src/config/constants.ts` 的 `PERM`；**服务端二次校验**由 `server/src/app.js` + `adminRules.hasPermission` 执行，前端隐藏按钮仅为体验。
- **数据域隔离**：商家数据边界由 `server/src/merchantScope.js` 在接口层收窄；代管人访问由 `server/src/delegateGuard.js` 默认拒绝、白名单放行。
- **生产红线**：`server/src/app.js` 启动自检与 `server/tools/production_preflight.js` 会在生产拒绝弱 JWT 密钥、演示登录、openid 认领、体验版模拟支付/登录、非 `wechat` 支付、物流回调不验签等配置；种子账号默认弱口令在生产禁止启动，必须通过 `node tools/reset_admin_password.js` 修改。
- **密钥与敏感数据**：`server/.env`、`server/.env.production*`、`server/certs/`、`server/data/`、`server/backups/` 已加入 `.gitignore`；`server/src/logger.js` 对手机号、身份证、银行卡、姓名做递归脱敏；农户认证材料按 24 小时保留口径清理。

## 日志、监控与健康检查

- **应用日志**：`server/src/logger.js` 按天写入 `server/logs/app-YYYY-MM-DD.log`，默认保留 14 天（`XZ_LOG_KEEP_DAYS`），访问日志需 `XZ_ACCESS_LOG=true`。
- **健康检查**：`GET /api/health` 公开，返回 `status/version/time`；`GET /api/health/detail` 需请求头 `x-health-token`（`XZ_HEALTH_TOKEN` 未配置则一律 401），返回表行数、容量守卫、内存、OSS、支付/物流配置、请求闸门与 `.chunks` 占用。
- **守护与巡检**：`server/tools/keepalive.js`（退出事件 + HTTP 探活 + 指数退避）、`server/tools/ops_monitor.js --once|--daemon`（告警 webhook、指标 `server/logs/monitor.jsonl`）、`server/tools/ops_backup.js --once|--daemon`（定时备份 + SHA256 清单 + 异地同步）。
- **定时任务**：`server/src/sweep.js`（订单超时取消与库存释放、认证材料到期删除等）、`paymentWatch.js`、`videoProcessor.js`、`goodsVideoProcessor.js`、`uploadCleanup.js`。
- **容器健康检查**：`server/Dockerfile` 内置 `HEALTHCHECK`，以 Node 内置 `http` 访问 `/api/health`。

## 常见问题

| 现象 | 排查方向 |
| --- | --- |
| 后端启动报 `ER_NO_SUCH_TABLE` | 新装库结构不完整，执行 `cd server && node tools/setup_mysql.js` 补结构；空库首次用 `node tools/setup_mysql.js --init` |
| 生产环境后端拒绝启动 | 查看启动日志中的「生产环境配置不合规」，按 `server/.env.example` 与 `npm run preflight:prod` 修复密钥/支付/演示开关 |
| 小程序图片视频白屏或 404 | 核对 `XZ_PUBLIC_BASE_URL` 必须是**后端 API 公网 HTTPS 根域名**，而非 OSS/CDN 域名；见 `server/.env.example` 注释 |
| 运营端本地上传图片断链 | 确认 `admin/vite.config.ts` 包含 `/uploads` 代理并已启动后端 |
| 接口返回 `40101` / `40102` | `40101` 为小程序登录失效，`40102` 为运营端会话失效或健康明细未授权，重新登录或核对 `XZ_HEALTH_TOKEN` |
| 接口返回 `50301` | 并发闸门排队超时或支付/服务不可用，检查 `XZ_MAX_ACTIVE_REQUESTS` 与上游状态 |

## 贡献指南

1. 从目标分支拉取，按子项目口径开发；新增接口时同步维护 `server/src/routes/`、`admin/src/api/` 与 `wx-app/api/mp.js`。
2. 本地验证：
   ```bash
   cd server && npm run smoke && npm run smoke:consistency
   cd .. && bash run_regression.sh
   cd admin && npm run typecheck && npm run build
   ```
3. 提交 PR 时按 `.gitee/PULL_REQUEST_TEMPLATE.zh-CN.md` 填写「相关 Issue / 原因 / 变更描述 / 测试用例」。
4. 禁止提交 `.env`、`server/certs/`、真实供货人名单、备份 SQL 与生产密钥（见 `.gitignore`）。

## 变更记录

以下条目来自代码注释可确认的时间点，完整历史：待补充/需结合仓库确认。

| 日期 | 变更 |
| --- | --- |
| 2026-11-11 | 代理概念下线，运营端页面/路由/API 与后端代理路由移除 |
| 2026-11-17 | MFA 动态口令下线，运营端改为账号密码一步登录 |
| 2026-11-26 | 故事视频大文件改为流式落盘，状态迁移为 `published` |
| 2026-12-10 | 小程序协议同意状态/同意/撤回闭环落地，运营端新增协议同意记录 |
| 2026-12-14 | 运行时日志脱敏、发布包完整性清单、远程部署脚本与日志/告警运维能力补齐 |

## 待补充事项

- 维护人、适用分支、分支与提交信息规范、发布审批流程
- 正式环境域名清单、合法域名与证书位置、线上环境变量基线（使用占位符管理）
- 后端完整接口文档/错误码表与代码同步校验机制
- `e2e/` 测试用例补齐与执行方式
- 监控告警看板、日志采集与备份恢复演练责任人

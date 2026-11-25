# 乡善集 · 助残农户短视频电商

乡善集通过短视频连接已认证的个体农户与消费者。首页只播放运营端上传、转码完成并发布的真实视频；每条视频必须绑定农户，可关联该农户的 0 到多个商品。商品由农户专属店铺销售并快递发货，平台提供认证审核、订单留痕、原路退款和售后协调。

完整的角色说明、业务链路、模块清单、当前开发进度和上线前待办见 [项目说明与开发进度.md](项目说明与开发进度.md)。

当前主链路：

```text
运营批量上传视频 -> 绑定农户/可选商品 -> FFprobe 校验 -> FFmpeg 转码/封面 -> 发布
-> 用户看视频进入商品或店铺 -> 下单支付 -> 商家发货/售后
-> 用户确认收货/退款 -> 平台结算
```

视频加热生效期间，该商家的全部视频获得 3 倍展示权重；旧图片曝光卡和图片招商卡已下线。

## 功能特性

- **短视频故事流首页**：上下滑切换、默认有声自动播放（右上角可手动静音）、播完自动下一条；视频失败只提供重试/下一条，不用图片兜底。
- **个体农户店铺**：农户认证通过后自动创建“联系人姓名的小店”，自提/发货点独立管理。
- **商品分类与资质**：商品性质强约束分类；加工食品自动复用农户有效资质，无资质时强制上传。
- **全局搜索**：顶部一个入口联合搜索订单号、商品名称、农户姓名，并按账号权限与商家数据域过滤。
- **单品直购**：无购物车，商品详情「立即购买」直达下单；待付款 15 分钟自动取消并释放库存。
- **小程序商家版**：工作台（待发货/售后待办/低库存/可结算金额）、订单、仅退款审核、结算摘要与店铺设置。
- **运营端中后台**：农户认证审核（材料查看留痕）、商品、订单履约、短视频管理、分账参数配置（三层就近生效 + 成交定格快照）、结算对账、爱心值台账与兑换单、公益时长台账（运营直接发放）、角色权限与操作审计。
- **公益时长**：购物确认收货后按商品实付每满 ¥10 自动发 1 小时（运费不计），退款收回；运营端可带原因直接发放；不再由爱心值兑换，后续用于公益服务兑换。
- **业务规则服务端承载**：订单状态机、运费（满 ¥99 包邮、互斥不叠加）、爱心值与公益时长口径、佣金池拆分、自动分账与退款回冲，均不下放前端。
- **双存储驱动**：MySQL 8（默认，生产/联调）+ 单文件 JSON（离线演示/自动化测试，零依赖，`DB_DRIVER=json` 切换）。
- **稳定性守护**：GET 快照单航班缓存、API 并发闸门、异步密码校验和 keepalive 自动重启。
- **数据合规红线**：金额全链路以「分」传输；身份证号、残疾证号只落库不下发；认证材料 24h 内删除并留痕。

## 目录

| 目录 | 内容 | 技术栈 | 默认端口 |
| --- | --- | --- | --- |
| `wx-app/` | 用户端、农户中心、小程序商家版 | 原生微信小程序（零 npm 依赖） | - |
| `admin/` | 运营、审核、视频、订单、退款、结算 | Vue 3 + Vite + TypeScript + Element Plus | 5173 |
| `server/` | API、短视频队列、支付退款、分账与数据导入 | Node.js + MySQL 8 / JSON 测试驱动 | 8080 |
| `docs/` | 评审、研究和数据导入说明 | Markdown | - |
| `e2e/` | Playwright 依赖（预留，暂无用例） | Playwright | - |

## 环境要求

- Node.js ≥ 18
- MySQL 8（生产/联调必需；纯离线演示可用 `DB_DRIVER=json` 免装）
- FFmpeg + FFprobe（短视频转码；不在 PATH 时用 `XZ_FFMPEG` / `XZ_FFPROBE` 指定路径）
- 微信开发者工具（导入 `wx-app/`）
- Python 3（运行 `wx-app/tools/` 下的静态校验与预览脚本）
- Git Bash 或 WSL（运行 `run_regression.sh`）

## 快速启动

Windows 一键启动（后端 MySQL + keepalive 守护进程 + 运营端热更新，各开一个窗口）：

```text
双击 start-all.bat
```

手动启动后端：

```powershell
cd server
npm install
Copy-Item .env.example .env
# 修改 .env 中的 DB_USER / DB_PASSWORD / XZ_JWT_SECRET
node tools/setup_mysql.js
npm run keepalive
```

已有数据库升级结构时不要重灌种子：

```powershell
cd server
$env:DB_NAME = 'xiangzhu_youxuan'
node tools/setup_mysql.js --schema-only
```

服务启动会幂等补齐专属店铺、发货点、历史视频商品关联和旧分类映射。

运营端（二选一）：

```powershell
cd admin
npm install
npm run build
# 构建产物由 server 静态托管，访问 http://127.0.0.1:8080/

# 或开发热更新（vite proxy /api -> 8080）：
npm run dev
```

微信开发者工具导入 `wx-app/`，本地联调时关闭合法域名校验。演示账号：

- 运营超管：`superadmin / 123456`（账号密码直接登录，**不再需要动态码**）
- 商家账号：`merchant9 / 123456`
- 另有 `operator`、`auditor` 用于权限回归

> ⚠️ 以上是**种子演示账号**。生产部署必须先改密：服务启动自检发现账号仍是这些默认密码会
> **直接拒绝启动**（逃生阀 `XZ_ALLOW_WEAK_ADMIN_PASSWORD=true` 只给升级中的老环境用）。
> 改密：`node tools/reset_admin_password.js --list` 查看，`--account <账号> --password-stdin --apply` 修改。

生产环境必须关闭演示支付、自动审核、自动发货，并配置微信登录、微信支付和 HTTPS 域名。

## 配置说明

服务端配置写在 `server/.env`（环境变量优先于文件），完整清单见 `.env.example` 与 [server/README.md](server/README.md)。常用项：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DB_DRIVER` | `mysql` | 存储驱动：`mysql` / `json`（离线演示与自动化测试） |
| `DB_USER` / `DB_PASSWORD` | - | MySQL 账号，必填 |
| `DB_NAME` | `xiangzhu_youxuan` | 库名 |
| `PORT` | `8080` | 监听端口 |
| `XZ_JWT_SECRET` | 开发默认值 | **生产必须设置**随机长串 |
| `WX_APPID` / `WX_SECRET` | 空 | 两个都配才走真实微信登录 |
| `XZ_PAY_MODE` | `mock` | `mock` / `wechat`；`NODE_ENV=production` 默认强制 `wechat` |
| `XZ_DEMO_AUTO_SHIP` / `XZ_DEMO_AUTO_CERT` | `true` | 演示自动发货/自动过审，**生产置 `false`** |
| `XZ_MFA_DEMO_CODE` | - | **已废弃**：运营端已下线 MFA，配置后不再生效，可安全删除 |
| `XZ_STATIC_DIR` | `../admin/dist` | 运营端构建产物目录，不存在则纯 API 模式 |
| `XZ_FFMPEG` / `XZ_FFPROBE` | `ffmpeg` / `ffprobe` | 转码工具路径 |
| `XZ_TRUST_PROXY` | 空 | 设为 `1` 才信任 `X-Forwarded-For` / `X-Real-IP` / 城市头；不设时仅本机/内网对端可信（公网直连一律用 socket IP） |

运营端：`VITE_USE_MOCK`（默认 `false`，走真实后端）、`VITE_API_BASE`（默认 `/api`）。
小程序端：`wx-app/config/index.js` 的 `ENV` 三选一（`mock` 离线演示 / `dev` 联调 / `prod` 生产）。当前 `dev/prod` 均指向 `https://xsj.xingxingjob.com`；本机联调可临时改回 `http://127.0.0.1:8080`。

## 真实数据导入

真实商家资料由项目方提供，导入器不会生成姓名、手机号或商品资料。

1. 按 [real-data-bootstrap.md](docs/specs/real-data-bootstrap.md) 准备 `server/data/inbox/bootstrap/real-data.json`。
2. 对独立的 smoke 库完成迁移、视频与订单回归。
3. 停止 `:8080` 服务。
4. 先跑 dry-run：

```powershell
cd server
node tools/bootstrap_real_data.js --manifest data/inbox/bootstrap/real-data.json --dry-run
```

5. 核对通过后显式写库：

```powershell
node tools/bootstrap_real_data.js `
  --manifest data/inbox/bootstrap/real-data.json `
  --apply `
  --confirm-database=xiangzhu_youxuan
```

`--apply` 会先备份数据库快照、SQL、`server/data/uploads` 和一次性认领码。导入失败会尝试恢复数据库和 uploads。manifest、备份和认领码均位于 Git 忽略目录，禁止提交真实个人信息。

## 视频规则

- 接受 MP4 / MOV，单文件最大 256MB，最长 300 秒（5 分钟）。
- FFprobe 校验真实视频流，超时/无视频流在接入阶段拒绝。
- 输出统一为 `720x1280`、H.264 Main、`yuv420p`、最高 30fps、AAC 128kbps、`+faststart`。
- 非 9:16 素材居中补边，不裁主体；自动取约 10% 位置画面作为封面。
- 状态：`uploaded -> queued -> processing -> ready -> disabled`，失败进入 `failed` 并可重试。
- 首页接口只返回已发布、商家认证、门店营业、商品在售且有库存的视频。
- `/uploads` 支持 Range、HEAD、206 和流式读取，不会把整段视频读入内存。

## 商家与售后

小程序商家版包含：

- 工作台：待发货、售后待办、在售商品、低库存、可结算金额。
- 订单：待发货、售后中、全部订单和订单详情。
- 售后：待收货/已完成订单的仅退款审核，复用平台退款状态机。
- 结算摘要与店铺基础设置；认证、费率、结算结果不可由商家自行修改。

同一门店多农户的订单在创建时禁止合并；历史合并单只能查看本商家商品行，不能由单一商家整单发货或退款。

## 微信支付

开发环境默认 `mock`；`NODE_ENV=production` 默认要求微信支付 API v3 参数。支付通知以 `eventId` 幂等，支付尝试以 `outTradeNo` 幂等，退款状态为：

```text
待审核 -> 审核通过 -> 退款中 -> 已退款
```

正式上线需准备：

- 已备案的 HTTPS 域名、业务域名和 request 合法域名
- 微信支付服务商或直连商户配置
- API v3 密钥、商户证书、平台公钥
- 支付通知与退款通知公网地址

## 回归测试

```bash
# Git Bash / WSL
./run_regression.sh
```

该脚本覆盖小程序 Mock、随机端口三端 E2E、服务端 API/权限、农户与商家入驻、商家隔离、售后退款、结算、短视频转码、Range 播放、真实数据导入预演、静态校验、页面渲染和运营端构建，日志落 `server/logs/`。

MySQL 专项必须使用独立测试库：

```bash
cd server
DB_NAME=xiangzhu_youxuan_smoke3 node tools/smoke_mysql.js
```

脚本会拒绝在非 `*_smoke` 库运行。

## 数据与合规边界

- 金额全链路使用“分”。交易、退款、结算明细统一通过 `money.fen2yuan()` 展示精确两位小数；工作台、统计和资金汇总 KPI 使用 `formatAmountCompact()` / `fen2compact()` 按「元/千/万」自适应展示。
- 身份证号、残疾证号等敏感字段只在服务端保存，用户端不下发。
- 认证材料只在审核所需范围内访问并留痕。
- 每笔订单是真实商品交易，不是募捐；爱心值不具有法定货币属性。
- 商家负责商品质量、库存和发货；平台负责认证、交易规则、留痕和售后协调。

## 常见问题

**小程序请求不通？**
微信开发者工具需勾选「不校验合法域名」；真机调试时 `127.0.0.1` 指向手机自身，需把 `wx-app/config/index.js` 的 `dev` 改成电脑局域网 IP；部署态 8080 未对公网开放，小程序须走 nginx 反代的 80/443 端口。

**视频上传报「视频不能超过 256MB」或转码失败？**
检查文件大小（上限 256MB）与时长（上限 300 秒）；确认 `ffmpeg` / `ffprobe` 已安装或在 PATH 中，否则用 `XZ_FFMPEG` / `XZ_FFPROBE` 指定路径。

**`node tools/setup_mysql.js` 会清数据吗？**
会。不带参数执行 `store.reset()`，清空并重灌业务数据，仅用于新库。已有数据的库升级用 `node tools/setup_mysql.js --schema-only`（只补结构不清数据），执行前先 `node tools/backup_db.js` 备份。

**访问 `http://127.0.0.1:8080/` 只有接口没有页面？**
运营端尚未构建。先在 `admin/` 下执行 `npm run build`，服务端检测到 `admin/dist` 后自动托管。

**登录还要输动态码吗？**
不用了。运营端的 MFA 动态口令已于 2026-11-17 整体下线，所有账号（含超级管理员）都是「账号 + 密码」一步登录，不需要验证器、不需要扫码、不需要恢复码。
账号安全由三件事保证：密码强度策略、连续 5 次失败锁定、全量操作审计（登录失败也会留痕）。忘记密码由管理员在「系统管理 → 账号管理」直接重置。

**支付没有拉起微信收银台？**
开发环境 `XZ_PAY_MODE=mock` 为演示支付，直接置为已支付；接入真实微信支付需配置 API v3 凭证并切 `wechat` 模式。

## 许可证

[MIT](LICENSE) © 2026 xing-web

# 乡善集 · 残疾人农副产品社区电商平台

> 乡村振兴公益项目 · 助残增收 · 农货直供 —— **购物即公益**。
> 帮残疾人农户把山货卖到全国，让愿意帮忙转发的人拿到「爱心值」。订单收益直达农户。

本仓库是「乡善集」的完整工程实现，包含**微信小程序端、运营管理 Web 端、商家端**三端，以及配套的 **Node.js 后端 + MySQL 8**。

- 生产域名：`https://xsj.xingxingjob.com`
- 品牌：2026-10-29 由旧名「乡助优选」更名为「乡善集」；内部技术标识（`xiangzhu_*`、库名 `xiangzhu_youxuan`、包名等）为历史遗留，**不是另一个产品**。
- 产品规则的唯一口径：[`docx/乡善集-项目主文档.md`](docx/乡善集-项目主文档.md)。早期 PRD 见同目录需求文档。

---

## 一、系统组成

| 端 | 目录 | 技术栈 | 面向 | 接口前缀 |
| --- | --- | --- | --- | --- |
| 微信小程序（消费者 / 农户 / 推广员 / 商家版） | [`wx-app/`](wx-app/) | 原生微信小程序，零 npm 依赖 | C 端买家、助残农户、推广员、商家 | `/api/mp/*` |
| 运营管理 Web 端 | [`admin/`](admin/) | Vue 3 + Vite + TypeScript + Element Plus + Pinia + ECharts | 平台运营、审核、财务 | `/api/admin/*` |
| 商家端 | `admin/`（`/merch` 门户）+ `wx-app/pages/merchant/*` | 同上 / 小程序原生 | 入驻商家（一店对应一助残农户直供点） | `/api/mp/*`、`/api/admin/*` |
| 后端服务 | [`server/`](server/) | 原生 Node.js `http` 模块（无框架），MySQL 8，仅依赖 `mysql2` | 三端共用 | 全部 |

后端同时托管 `admin/dist`，浏览器访问 `http://127.0.0.1:8080/` 即为运营管理平台，API 与页面同源。

---

## 二、技术栈与目录

```
.
├── wx-app/     原生微信小程序：故事流购物、订单、爱心值、农户端、商家版、一级分销
├── admin/      Vue3 运营 Web（/#/adm）+ 商家端门户（/#/merch）
├── server/     原生 Node.js 服务 + MySQL 8（sql/schema.sql）+ 运维/自测脚本
├── docs/       设计规格、QA 报告、上线/运维文档
├── docx/       项目主文档、需求文档、开发落地说明、测试用例
└── plans/      迭代计划与回归门禁
```

各端均有独立的详细 README，动手前先读它们：

- [后端 server/README.md](server/README.md) —— 配置、环境变量、接口清单、存储模型、并发与上线运维
- [运营端 admin/README.md](admin/README.md) —— 演示账号、功能路径、环境变量、界面核对
- [小程序 wx-app/README.md](wx-app/README.md) —— 导入开发者工具、Mock/后端切换、自检脚本

---

## 三、快速开始

环境要求：**Node.js ≥ 18**、**MySQL 8**（后端）。

### 1. 启动后端

```bash
cd server
npm install                       # 首次安装 mysql2
copy .env.example .env            # Windows；Linux/macOS 用 cp
# 编辑 .env：至少填 DB_USER / DB_PASSWORD / XZ_JWT_SECRET
node tools/setup_mysql.js         # 建库建表 + 灌种子（幂等；默认会清空重灌，老库升级用 --schema-only）
node src/app.js                   # http://127.0.0.1:8080
```

- 只想离线演示、不装 MySQL：`DB_DRIVER=json node src/app.js`（单文件 JSON 驱动）。
- 老库升级务必先 `node tools/backup_db.js` 备份，再用 `node tools/setup_mysql.js --schema-only` 只补结构。
- 启动后后端托管运营端构建产物；也可只跑纯 API（无 `admin/dist` 时）。

### 2. 运行运营 Web 端

```bash
cd admin
npm install
npm run dev        # http://localhost:5173，vite 代理 /api → 127.0.0.1:8080
npm run build      # 类型检查 + 生产构建，产物到 admin/dist
```

Windows 下若 `npm` 被执行策略拦截，改用 `npm.cmd`。构建后也可直接访问后端托管的 `http://127.0.0.1:8080/`。

### 3. 运行微信小程序

用**微信开发者工具**导入 `wx-app/` 目录 → AppID 选测试号或游客模式 → 详情/本地设置勾选「不校验合法域名…」→ 编译。

- `wx-app/config/index.js` 顶部 `ENV` 三选一：`mock`（离线 Mock，无需后端）/ `dev`（局域网联调）/ `prod`（生产，`https://xsj.xingxingjob.com`，当前默认）。
- 非 `mock` 时自动 `wx.login → /api/mp/auth/login` 换取 token；生产需在微信公众平台配置 request 合法域名（HTTPS）。

### 演示账号

| 账号 | 密码 | 角色 |
| --- | --- | --- |
| `superadmin` | `123456` | 超级管理员（一步登录，全部权限） |
| `merchant9` | `123456` | 商家（赵大叔果园·社区直供点，数据域仅本店） |

> `operator` / `auditor` 为平台内部岗位，仅用于越权回归验证。**生产部署前必须改掉默认密码**——服务端启动自检发现弱口令会拒绝启动。

---

## 四、核心业务

- **故事流购物**：首页即农户故事视频流（上下/左右切换、自动播放），「看故事 → 进她的店 → 立即购买 → 微信支付 → 收货 → 售后」。原型 v2 已下线购物车、分类、搜索、门店列表等入口，下单只走单品直购。
- **订单与履约**：订单状态机 `0 待付款 / 1 待发货 / 2 待收货 / 3 已完成 / 4 已取消 / 5 售后中 / 6 已退款`；待付款 15 分钟自动取消并释放库存；履约仅**全国快递**（自提已下线）；默认满 **¥49** 包邮，偏远地区（新疆/西藏/内蒙古/青海/宁夏/海南）加收附加费且不参与包邮，运费模板可在运营端配置。
- **农户端（助残农户）**：认证申请与状态（`0 待审核 / 1 已认证 / 2 已驳回`，未入驻 `-1`）、只读收益账单（T+1 人工结算，不支持自助提现）、材料访问记录；证件材料审核通过后 24h 内删除并留痕。
- **爱心值**：平台标志性机制。现行口径为佣金折算入账（**1 元 = 10 爱心值**），出口为「换零钱 / 助残捐赠 / 下单抵扣」；公益时长确认收货后自动授予；退款回收。**红线：不碰资金池**。资产分层（公益余额 / 公益积分 / 暖心值）与风控见 [`docs/specs/爱心值体系重构-资产分层与风控闭环-v1.md`](docs/specs/爱心值体系重构-资产分层与风控闭环-v1.md)。
- **结算与分账**：分账参数三层就近生效（全局/品类/单品），成交即定格（一单一快照），供货方/平台/推广员三方拆分，T+1 结算、佣金 T+7 解冻；结算对账、资金台账、欠款抵扣。**资金先入平台商户号再人工出款，二清合规需法务确认**。
- **分销（一级）**：邀请码绑定、佣金冻结 7 天后折算爱心值（不发现金）；C 端文案禁用「佣金/返利/代理/上级/下级/团队/层级/提现」等词。
- **内容运营**：短视频内容批量上传/绑定/转码/发布、视频加热订单（曝光位档位）、拍摄任务、助残项目、Banner/内容一级审核（提交人不可自审）。

---

## 五、合规与安全

- 金额全链路以**分**（整数）传输计算，杜绝浮点误差。
- 农户身份证号 / 残疾证号只落库、C 端不下发，列表详情一律脱敏；材料查看必然写审计日志（只增不删）。
- 运营端为「账号 + 密码」一步登录（**MFA 已于 2026-11-17 下线**）；密码 scrypt 加盐哈希，连续 5 次失败锁定 15 分钟。
- JWT HS256 自签自验；生产必须设置足够长的 `XZ_JWT_SECRET`。
- 上线硬门槛：微信支付真实接入、HTTPS + 备案域名、生产 MySQL、清理演示数据、弱口令/密钥整改、食品/生鲜资质、二清法务确认。详见 [`docs/go-live-checklist-v1.md`](docs/go-live-checklist-v1.md)。

---

## 六、自测与运维

```bash
# 后端（server/ 下）
node tools/smoke_api.js          # 小程序端链路自测
node tools/smoke_admin.js        # 运营端接口契约自测
node tools/smoke_mysql.js        # MySQL 存储与并发自测
node tools/backup_db.js          # 数据库备份（保留最近 14 份）

# 小程序（wx-app/ 下）
python tools/verify.py           # 静态校验
node tools/smoke_mock.js         # Mock 全链路自测
node tools/e2e_backend.js        # 真实后端契约自测（需先起 server）
python tools/render_preview.py   # 浏览器 HTML 预览
```

生产上线采用裸机 + PM2 + nginx + MySQL，分阶段灰度发布；记录见 [`docs/发布-20261214-灰度方案.md`](docs/发布-20261214-灰度方案.md)。运维手册见 [`docs/运维手册.md`](docs/运维手册.md)。

---

## 七、口径说明（避免误读）

以下为容易踩坑的点，以**代码/配置**为准，不要沿用旧文档里的过时数字：

- 包邮门槛是 **¥49（4900 分）**，不是 ¥99（`server/src/config.js`、`wx-app/config/index.js`）。
- 表结构数量以 [`server/sql/schema.sql`](server/sql/schema.sql) 为准，旧文档中的「38/43 张」已过时。
- 小程序页面数量以 `wx-app/app.json` 注册为准，旧 README 中「24/32 页」与实际不符。
- `XZ_DEMO_AUTO_SHIP` / `XZ_DEMO_AUTO_CERT` 默认关闭，生产不应开启演示自动发货/自动过审。
- 内部标识 `xiangzhu_*` 是历史命名，产品名以「乡善集」为准。

---

## 八、文档索引

- 产品/需求：[项目主文档](docx/乡善集-项目主文档.md)、[需求文档 v0.1](docx/残疾人农副产品销售小程序需求文档-v0.1.md)、[社区电商转型](docx/乡善集-社区电商转型产品修改文档.md)
- 设计规格：[docs/specs/](docs/specs/)、[架构评审](docs/架构评审报告-2026-11-24.md)、[视频管线改造](docs/specs/架构方案-统一视频管线改造-v2.md)
- 上线/运维：[go-live-checklist](docs/go-live-checklist-v1.md)、[运维手册](docs/运维手册.md)、[生产初始化 SOP](docs/乡善集-生产环境初始化与数据清理SOP-v1.md)
- QA 报告：[docs/qa/](docs/qa/)、[上线前审计](docs/上线前审计报告-2026-11-20.md)

## 九、贡献与许可

Fork → 建 `Feat_xxx` 分支 → 提交 → PR。详见 [.github/workflows/ci.yml](.github/workflows/ci.yml) 与模板。
许可见 [LICENSE](LICENSE)。

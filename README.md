# 乡善集 · 社区电商（乡村振兴助残）

乡村振兴公益项目：为残疾人农户提供零门槛线上销售通道；v0.4 起转型为**社区电商**——附近 1–2km 门店优先、到店自提 / 商家配送、一级分销返佣。仓库包含三端与全套需求/设计文档。

| 目录 | 内容 | 技术栈 | 默认端口 |
| --- | --- | --- | --- |
| [`wx-app/`](./wx-app) | 微信小程序端（买家侧 18 页 + 农户侧 4 页） | 原生小程序，零 npm 依赖 | — |
| [`admin/`](./admin) | 运营管理平台（Web 中后台） | Vue 3 + Vite + TS + Element Plus + Pinia + ECharts | 5173 |
| [`server/`](./server) | 后端服务（小程序端 + 运营端共用） | Node.js + **MySQL 8 直连查库**（38 张表，无内存镜像、可多实例；另留 JSON 驱动供离线演示） | 8080 |
| [`docx/`](./docx) | 需求与设计文档（项目主文档、两端开发文档、UI 原型、转型设计文档） | Markdown / HTML | — |

> 交付文档补充：[社区电商转型产品修改文档](<./docx/乡善集-社区电商转型产品修改文档.md>)、[修改设计文档](./docx/修改设计文档.md)、[测试用例](<./docx/乡善集-测试用例.md>)、[待确认项与评审说明](./wx-app/乡善集-小程序端-待确认项与评审说明.md)。

---

## 一、快速启动（联调模式）

```bash
# 1) 数据库（MySQL 8，只需一次）
cd server && npm install              # 安装 mysql2
copy .env.example .env                # 填 DB_USER / DB_PASSWORD
node tools/setup_mysql.js             # 建库 + 建表（38 张）+ 灌种子数据
node src/app.js                       # http://127.0.0.1:8080

# 1b) ⚠️ 老库升级到 v0.4（社区电商）必做，否则启动后登录会 500
#     前置：.env 里的 DB_USER 需具备 DDL 权限（CREATE / ALTER）。
#     setup_mysql.js 建的应用账号只授了 CRUD，跑迁移会报
#     「CREATE command denied」—— 临时换成 root 或有 DDL 权限的账号执行。
cd server
node tools/migrate_v04.js --dry-run   # 先看会执行什么（只读，不落库）
node tools/migrate_v04.js             # 实际执行：建 7 表 + 加 17 字段 + 加 5 索引
node tools/smoke_mysql.js             # 验证迁移结果

# 1c) ⚠️ 老库升级到 v0.5（分账 + 爱心值）必做，否则爱心值/结算接口会报「表不存在」
#     只补结构、不动数据：建 4 张新表（settlement_configs / settlement_snapshots /
#     love_accounts / love_transactions）+ 给 commission_records 补 share_role 列。
#     ⚠️ 不要用不带参数的 setup_mysql.js 升级老库——它会 store.reset() 清空并重灌种子。
node tools/backup_db.js                     # 先备份（写 server/backups/，保留 14 份）
node tools/setup_mysql.js --schema-only     # 只补结构：建缺的表 + 补缺的列，数据原样

# 1d) 改动表结构 / 表映射前后，跑一次一致性审计
node tools/audit_roundtrip.js               # schema 列 ↔ 映射列 ↔ 种子实体往返，抓「静默丢字段」

# 2) 运营端（二选一）
npm.cmd run build --prefix admin      # 免构建：构建后直接访问 http://127.0.0.1:8080/（后端托管 dist）
cd admin && npm install && npm run dev   # 或开发模式：http://localhost:5173（vite proxy /api → 8080）

# 3) 小程序端
#    微信开发者工具导入 wx-app/，勾选「不校验合法域名」，直接编译
```

演示账号（运营端）：`superadmin / 123456`（动态码 `123456`，超管）、`merchant9 / 123456`（商家，赵大叔果园·社区直供点）。
另有 `operator` / `auditor` 两个平台内部岗位号（同为 `123456`），只供权限回归脚本验证越权拦截，登录页不再展示。
库里若还残留多家门店的商家号（merchant10/11/12、shangjia 等），跑 `node server/tools/prune_demo_accounts.js --apply` 收敛成一个。
运营端 `VITE_USE_MOCK` 默认已为 `false`（走真实后端）；离线演示改回 `true` 即可。

---

## 二、离线演示（不启动后端也能跑）

- 小程序端：`wx-app/config/index.js` 把 `ENV` 改为 `'mock'` → 走包内 Mock 数据层，全链路可走通。
- 运营端：`admin/.env.development` 改回 `VITE_USE_MOCK=true`。

---

## 三、社区电商能力（v0.4）

| 能力 | 口径 | 说明 |
| --- | --- | --- |
| 附近优先 | ≤1km / 1–2km / >2km 三档 | 经纬度矩形粗筛 + Haversine 精排，坐标统一 GCJ-02 |
| 到店自提 | 自提免运费 | 6 位一次性自提码，商家接单才生成、核销即完成 |
| 商家配送 | 配送费 / 起送价 / 配送范围按门店配置 | 接单即发货，用户确认收货完成 |
| 一级分销 | 佣金 5%，计佣基数=商品金额（不含运费） | 订单完成计提 → 冻结 7 天 → 可提现；退款即失效 |
| 履约隔离 | `fulfillType` 1 自提 / 2 商家配送（快递路径已删除） | 复用原 0–6 状态机，门店履约只换文案 |

**本期分销只记账、不打款**：平台资质与微信支付服务商分账尚未落地，`withdrawEnabled=false`，
C 端与运营端均不下发提现 / 打款入口，仅保留完整台账与冻结状态推进。

---

## 四、自测套件（无需微信开发者工具）

```bash
cd server && node tools/smoke_api.js         # 小程序端链路 78 项（含鉴权 / 权限 / 合规 / 退款回收 / 助农凭证 / 结构往返守卫）
cd server && node tools/smoke_admin.js       # 运营端接口契约 66 项（逐条对齐 admin/src/api/*.ts）
cd server && node tools/smoke_security.js    # 安全合规 12 项（密码哈希 / 越权告警 / 材料删除）
cd server && node tools/smoke_fulfill.js     # v0.4 履约链路 38 项（自提 / 配送 / 跨店 / 核销台账 / 配送距离口径）
cd server && node tools/smoke_distribute.js  # v0.4 一级分销 40 项（邀请码 / 绑定 / 按快照佣金池计佣 / 冻结 / 退款 / 小摊口径与文案红线）
cd server && node tools/smoke_settlement_config.js  # 分账配置 30 项（三层就近生效 / 互补校验 / 池 ≤ 推广员科目 / 审计 / 回滚 / 试算）
cd server && node tools/smoke_settlement_snapshot.js  # 结算快照 9 项（成交定格 / 未配置挂起 / 命中链 / 一单一快照）
cd server && node tools/smoke_mp_settlement_params.js  # C 端展示参数 8 项（免登录 / 字段最小集 / 未配置降级 / 即时生效）
cd server && node tools/smoke_commission_split.js     # 佣金池拆分 21 项（支付即推广员 / A→B→C→D 拆分 / 自购抵扣 / 单轨）
cd server && node tools/smoke_love_value.js           # 爱心值账户 28 项（10:1 换算 / 解冻计入 / 到账提醒 / 退款回收 / C 端文案 / 余额校验）
cd server && node tools/smoke_settlement_engine.js    # 自动分账 20 项（到期分账 / 补算 / 退款回冲 / 收款方恒 2）
cd server && node tools/smoke_goods_l3_cleanup.js     # 单品覆盖与清理 16 项（L3 就近命中 / 售罄停分发 / 硬编码清零）
cd server && node tools/smoke_mysql.js       # MySQL 存储 20 项（无镜像 / 持久化 / SQL 直查 / 新表建出 / 高风险列就位 / 并发不超卖）
cd wx-app && node tools/smoke_mock.js        # Mock 层 84 项（离线链路回归，含故事流 / 助农凭证 / 我的小摊 / 爱心值 / 自购抵扣）
cd wx-app && python tools/verify.py          # 静态校验：语法 / 路由 / 组件 / 图标 / 接口与 Mock 对齐
cd wx-app && python tools/render_preview.py  # 23 页渲染自检（+6 个关键状态）+ 视觉预览
cd wx-app && python tools/shoot_preview.py   # 小程序端逐页截图（26 张，含故事流 / 助农凭证 / 爱心值页）
cd server && node tools/seed_ui_host.js      # 运营端 UI 演示数据宿主（自带服务 + 造数，保持运行）
cd server && node tools/ui_check.js          # 运营端 UI 冒烟（需先构建 admin/dist + 无头 Chrome 调试端口）
cd server && node tools/audit_roundtrip.js   # 驱动一致性审计：schema 列 / 映射列 / 种子实体往返，抓「静默丢字段」
```

> **后端合计 383 项断言**（78 + 66 + 30 + 9 + 20 + 21 + 28 + 8 + 40 + 16 + 38 + 12 + 10 + 7），小程序 Mock 层 84 项。
> `smoke_mysql.js` 另有 20 项，只在 MySQL 驱动下跑（JSON 驱动自动 SKIP）。
> 它会真的写数据（下单、扣库存到 0），**别指向开发库**：
> ```bash
> cd server
> DB_NAME=xiangzhu_youxuan_smoke node tools/setup_mysql.js   # 一次性：建独立测试库
> DB_NAME=xiangzhu_youxuan_smoke node tools/smoke_mysql.js   # 反复跑
> ```
>
> **同一批断言跑生产驱动**（json 与 mysql 的差异是真出过问题的：表缺列、整份替换集合的删除漏写库、
> 核销台账字段被静默丢弃）。加 `SMOKE_DRIVER=mysql` 即可，会先 `store.reset()` 重灌独立测试库：
> ```bash
> cd server
> for f in smoke_api smoke_fulfill smoke_settlement_config smoke_settlement_snapshot \
>          smoke_settlement_engine smoke_love_value smoke_commission_split; do
>   SMOKE_DRIVER=mysql DB_USER=root DB_PASSWORD=… node tools/$f.js
> done   # 7 套件合计 209 项，与 JSON 侧同口径
> ```
> `smoke_distribute.js` 暂无 MySQL 模式：⑥ 段夹具依赖 JSON 单用户模型，改造需先把 A/B 做成真实双用户。
> `tools/e2e_backend.js` 需独占 8080 端口；若本机已有后端在跑会主动 SKIP 并提示。
>
> **加字段的三处齐改**（少一处就静默丢数据，JSON 驱动还查不出来）：
> ① `sql/schema.sql` 建表语句里补列；② `drivers/mysqlStore.js` 对应 SPEC 的 `to()` / `from()` 都补；
> ③ 同文件 `COLUMN_MIGRATIONS` 登记该列（老库靠它自愈）。改完跑 `node tools/audit_roundtrip.js`。
> 2026-10-26 连撞两次：`pickup_records` 丢门店名/核销时间（运营端一片空白 + 提示出现 undefined）、
> `platform_ledger` 丢 `reverse_of`（重复冲正防护失效，账目可被重复调整）、`agents` 丢邀请码（查重形同虚设）。
>
> **运营端 UI 冒烟怎么跑**（`seed_ui_host` 会自己把后端拉起来并造好演示数据，
> 不用碰你的 MySQL 库）：
>
> ```bash
> cd admin && npm run build                                   # 先构建
> node tools/seed_ui_host.js                                  # 终端 A：造数并保持 :8099 运行
> # 终端 B：起无头 Chrome
> "C:/Program Files/Google/Chrome/Application/chrome.exe" \
>   --headless=new --disable-gpu --remote-debugging-port=9223 \
>   --user-data-dir="$TEMP/xz-cdp-profile" --window-size=1600,1000 about:blank
> CDP_URL=http://127.0.0.1:9223 APP_URL=http://127.0.0.1:8099/ node tools/ui_check.js
> ```
>
> 截图输出到 `admin/ui-shots/`，**按整页高度自适应**（不截首屏），
> 否则佣金页的「受益人 Top10」、履约页的「门店履约能力」会落在首屏之外核验不到。
> `ui_check.js` 还会反查 `admin/src/router/routes.ts`，新增路由没进截图清单会告警。

---

## 五、关键约定

- **存储**：MySQL 8 直连查库（`server/sql/schema.sql`，38 张表）；金额一律 `BIGINT` 存「分」；审计表只增不删；
  库存原子扣减、写事务死锁自动重试、定时任务命名锁互斥 —— 可多实例部署。
- **金额**：全链路以「分」传输，展示两位小数（`utils/money.js`）。
- **订单状态机**：0 待付款 / 1 待发货 / 2 待收货 / 3 已完成 / 4 已取消 / 5 售后中 / 6 已退款，**服务端唯一口径**；
  自提的「2」渲染为「待取货」、配送的「2」为「待收货」，靠 `fulfillType` 区分语义，不新建第二套状态机。
  C 端走 `fulfill.statusText`，运营端走 `rules.fulfillStatusText`（同一函数）——两边文案不一致会让运营误判进度。
- **配送距离以收货地址为准**：不采信前端传的 `lng/lat`（可被篡改，也可能与实际收货地址不是同一处）。
  地址缺坐标 / 门店缺坐标 / 定位退到兜底点时**一律拒绝配送**并提示改自提 ——
  兜底点是长沙市中心，拿它算距离会把几公里外的用户判成「在范围内」，商家照单配送必然超时。
  履约选项接口用 `distanceKnown` 明确告知距离是否可信，前端据此把配送置灰。
- **分销风控**：邀请关系一级永久绑定（不可改绑，防重复返佣）；下单时把 `inviterUserId` 快照写入订单；
  不能自绑、不能成环、自购不计佣；邀请码为时间戳派生（非 `Math.random`）且去除易混字符。
- **资金红线**：平台不设资金池，不碰代收代付；爱心值只展示不抵扣；农户端不支持自助提现（人工打款 + 系统记账）。
- **合规红线**：身份证号 / 残疾证号只在服务端留存，**C 端一律不下发**；认证材料仅审核期可看、每次查看留痕、通过后 24 小时内删除。

详细口径见 [`docx/乡善集-项目主文档.md`](./docx/乡善集-项目主文档.md) 与 [`docx/乡善集-社区电商转型产品修改文档.md`](./docx/乡善集-社区电商转型产品修改文档.md)。

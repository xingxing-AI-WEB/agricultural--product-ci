# 实施计划：爱心值 P2 批次（关联身份 L5 · 回捐闭环 · 风控大盘 · 出金双人复核 · 项目结项）

> 依据《docs/specs/爱心值体系重构-资产分层与风控闭环-v1.md》第四章 P2 批次
> 日期：2026-12-01 · 方式：计划 → 三子代理并行开发 → 主代理集成回归
> 前置：P0（自捐拦截/门槛）、P1（混合扣减/B端审计）已交付并通过全套 smoke

## 目标（P2 验收标准）

1. **L5 关联身份聚类**：同一收款账户（love_exchanges.payeeAccount）或同一手机号（users.phone / farmers.phone）的账号归为关联用户组，其经营归属的农户并入自捐拦截的 relatedFarmerIdsOf 集合（P0 的 L1~L3 之上叠加 L5）。
2. **回捐闭环检测**：捐赠成功后实时检测 7 日内"A→B 且 B→A"双向捐赠对，命中落 `riskEvents`（rule=DONATE_LOOP）+ 运营消息，不阻断捐赠。
3. **风控大盘**：B 端 `/api/admin/risk/board`（fund:risk:view）提供商户专项看板：CR3 集中度、自捐拦截数、回捐闭环数、出金率、捐赠-订单回流、新号捐赠占比。
4. **商户受赠余额出金限额 + 双人复核**：商户身份用户（merchantIdentity.resolve 非 none）的换零钱单，单笔 ≤ `merchantCashoutMaxFen`、窗口（默认 7 天）累计 ≤ 同额；超限单进"待复核"态，须第一人复核、第二人打款。
5. **项目结项流程**：charityProjects 增加受益农户字段（L4 落地）与结项状态；结项需勾稽通过（raisedFen ≥ Σoutcomes.costFen），结项后 C 端不再可见、不可捐赠。
6. 验证：`smoke_love_p2.js`（新增）、`smoke_love_guard.js`、`smoke_love_admin.js`、`smoke_api.js`、`smoke_error_code_policy.js`、`wx-app verify.py`、`admin vue-tsc` 全绿。

## 文件所有权（并行防冲突，违者返工）

| 子代理 | 独占文件 | 禁碰 |
|---|---|---|
| D1 server-risk（风控基建） | **仅新建** `server/src/riskBoard.js`、`server/tools/smoke_love_p2.js` | 所有既有文件（D3 负责接入） |
| D2 admin-front（B端前端） | `admin/src/**`（大盘页、兑换单列、结项按钮、路由/菜单/api/mock） | server/ |
| D3 server-biz（资金+项目） | `server/src/loveValue.js`、`settlementConfig.js`、`charityProject.js`、`routes/admin/love.js`、`routes/admin/charity.js`、`smoke_love_guard.js`、`smoke_love_admin.js`、`docs/错误码表.md` | wx-app/、admin/、riskBoard.js（D1 的） |

## T1 风控基建（D1，纯新文件）

### T1.1 `server/src/riskBoard.js`

**模块纪律**：纯查询 + 纯聚合，**不 require loveValue**（避免环依赖——loveValue 会反过来 require 它做 L5 接入）。所有函数容忍缺字段/空集合，绝不抛错（读路径口径）。

1. **L5 聚类**
   - `linkedUserIdsOf(d, userId)`：返回与该用户关联的用户集合（含自己）：
     - 收款账户聚类：`d.loveExchanges` 中 payeeAccount 非空且与该用户最近一次兑换单（或其全部历史）的 payeeAccount 相同的所有 userId；
     - 手机号聚类：`d.users` 中 phone 与该用户（或与 `d.farmers` 中该用户所属农户）phone 相同的所有 userId；
     - 注释写明"关联身份是弱信号，用于扩大拦截面，不放行判定"。
   - `linkedFarmerIdsOf(d, userId)`：关联用户各自的经营归属农户（复用 `merchantIdentity.resolve`，D1 可以 require 它——merchantIdentity 不 require riskBoard，无环）+ 关联用户中作为农户自绑定的 farmerId。
2. **回捐闭环检测**
   - `detectDonationLoop(d, donation)`：入参为已落库的捐赠行（`{userId, targetFarmerId, targetProjectId, createTime}`）。逻辑：找 7 日内（createTime 窗口）所有**同方向**捐赠给同一农户/项目的行中，是否存在「捐赠人 X（X≠d.userId）曾向 d.userId 所属农户捐赠，且 d.userId 向 X 所属农户捐赠」的双向对。归一化：以「农户↔用户」映射判断（farmer.userId 双向）。命中返回 `{loop:true, pair:[userA, userB], farmerId}`，未命中返回 null。调用方（D3）负责落 riskEvents + 消息。
   - 时间比较用 createTime 字符串前缀（与全库 nowText 口径一致）。
3. **商户看板聚合**
   - `merchantBoardOf(d, merchantFarmerId)`：对单个商户聚合：CR3（该商户相关捐赠的前 3 名捐赠人占比）、selfDonateBlocks（riskEvents 中 targetFarmerId 命中的行数）、donateLoopCount（riskEvents rule=DONATE_LOOP 且与该商户相关的行数）、cashoutRatio（该商户关联用户近 30 日换零钱出金 / 入账）、donationOrderReflux（7 日内捐赠人是否购买过该商户商品）、newAccDonateRatio（捐赠人注册 <24h 的占比）。
   - `boardSummary(d)`：全平台汇总 + 红黄阈值标注（CR3≥60 黄/≥85 红等，阈值常量集中在本文件，注释说明可进配置）。

### T1.2 `server/tools/smoke_love_p2.js`（新，端口 8791）

- 进程内启动模式与 smoke_api 一致（JSON 驱动、临时目录）。
- 断言：直接 require riskBoard 做纯函数断言（造数走 HTTP：登录→发放→兑换造 payeeAccount→农户代建/认领造 phone 聚类→捐赠造闭环对），并断言 `GET /api/admin/risk/board` 的结构与数值（该接口由 D3 实现，若尚未合入则本文件先断言 riskBoard 纯函数，集成轮补接口断言——D3 报告时确认接口状态）。
- 退出码 0 才算通过。

## T2 B端前端（D2）

契约（D3 实现，D2 按此消费，字段缺失时前端留空不崩）：
- `GET /api/admin/risk/board`（fund:risk:view）→ `{ summary:{...}, merchants:[{ merchantId, name, cr3, selfDonateBlocks, donateLoopCount, cashoutRatio, donationOrderReflux, newAccDonateRatio, level }] }`；
- 兑换单列表行新增 `needsReview`（boolean）、`merchantCashoutUsed`（爱心值个数）；
- 项目行/详情新增 `closed`（boolean）；新路由 `POST /api/admin/charity/project/close`（charity:project:audit）。

1. 新页 `admin/src/views/fund/risk-board.vue`：商户专项看板（KPI 卡 + 表 + 红黄徽标 + 风险明细下钻到 risk-events）；路由/菜单/api/mock 补齐（fund:risk:view）。
2. `admin/src/views/fund/love-exchange.vue`：兑换单列表加「需复核」列与近窗口已打款列；`needsReview=true` 的行高亮，打款按钮按双人复核流程（第一人复核动作、第二人打款）提示（接口动作名以 D3 实现为准，D2 按契约调用，缺动作时降级为普通打款）。
3. `admin/src/views/charity/projects.vue`：结项按钮（仅非结项项目）+ 勾稽提示（已筹 vs 已使用，不通过不可结项）；结项后行状态显示「已结项」。

## T3 资金与项目流程（D3）

### T3.1 L5/闭环接入（loveValue.js）

- `relatedFarmerIdsOf`：在现有 merchantIdentity 三链之后并入 `riskBoard.linkedFarmerIdsOf(d, userId)`（require 在模块顶部）。注释说明：L5 是弱信号扩大拦截面，identity 解析异常仍按"宁可不拦"放行。
- `donateApply` 捐赠落库后（donation row 已 unshift 之后）：调用 `riskBoard.detectDonationLoop`，命中则 `riskEvents.record`（type:'donate_loop', rule:'DONATE_LOOP', payload 含双方 userId 与农户）+ pushAdminMessage（标题「回捐闭环预警」）。**不阻断捐赠**（监控语义），写注释。
- L4 项目维度：`projectBeneficiaryFarmerIds` 不再返回 []——改读 `charityProject.beneficiaryFarmerIdsOf(d, projectId)`（D3 在 charityProject.js 实现，字段缺省返回 []，容忍 undefined）。

### T3.2 商户出金限额 + 双人复核（loveValue.js + settlementConfig + routes/admin/love.js）

- `settlementConfig.js`：DEFAULTS 增加 `merchantCashoutMaxFen`（默认 50000 = ¥500）、`merchantCashoutWindowDays`（默认 7），注释说明口径。
- `exchangeApply`：提交换零钱时，若用户是商户身份（merchantIdentity.resolve 非 none）：
  - 单笔 `amountFen > merchantCashoutMaxFen` → 40086「商户受赠爱心值出金超单笔上限，请拆分提交或联系客服」；
  - 窗口内（近 N 天该用户商户域已打款 love 累计 + 本次）> 上限 → 40086「近 N 日出金超限…」；
  - 该单打上 `needsReview: true` 标记（落入 exchanges 行，MySQL 映射 + schema 列 + 迁移登记）。
- `handleExchange`（loveValue.js）：状态机扩展——`EXCHANGE_STATUS` 增加 `REVIEWED = 3`（待复核→复核通过）：
  - 需要复核的单（needsReview=true 且 action=paid）：若当前操作人就是**申请时已复核过的人**或该单尚无复核记录 → 拒绝 40080「大额商户出金需双人复核：请先由复核人确认，再由另一管理员打款」；提供 `action=review`（reviewed 态，由任意持 fund:love:exchange 权限的管理员执行，写复核人）；已 review 的单再 paid 时要求「复核人 ≠ 打款人」（adminId 不同）否则 40080；
  - reject 路径对 needsReview 单不受限（拒绝原额退回）；
  - 注释逐条说明为什么（防"自己审自己打"的资金闭环）。
- `routes/admin/love.js` exchanges 列表：行补 `needsReview`、`merchantCashoutUsed`（近窗口已打款爱心值个数）。
- `docs/错误码表.md`：登记 40086（商户出金超限）、40080（大额出金双人复核未满足）。

### T3.3 项目受益农户 + 结项（charityProject.js + routes/admin/charity.js）

- 字段契约：`beneficiaryFarmerIds: []`（项目受益农户，审核/保存时可配置，C 端项目详情展示受益农户名）；`closed: 0/1`（0 进行中/1 已结项）。
  - mysqlStore charityProjects 映射 + 列迁移 + schema.sql 同步（D3 独占 server 持久化，D1 不碰）。
  - `beneficiaryFarmerIdsOf(d, projectId)`：返回数组，缺省 []。
- `charityProject.js`：`activeOf` 对 closed=1 返回 false（C 端过滤）；`viewOf` 输出 beneficiaryFarmerNames（补全）；`listOf/detailOf` 对 closed 项目不可见（同审核过滤口径）。
- 新路由 `POST /api/admin/charity/project/close`（charity:project:audit）：
  - 校验：项目存在、未结项、状态进行中；勾稽 `raisedFen ≥ Σoutcomes.costFen`（outcomes 为该项目的帮扶成果，未配置时按 0 计），不通过 → 40011「已筹金额不足以覆盖已使用金额，不能结项」；
  - 通过则 `closed=1` + 结项时间 + 操作日志（超管口径：写日志模块 '助残专区'，action '项目结项'）。
- `smoke_love_admin.js` 扩展：结项流程断言（未勾稽→40011；勾稽后→closed；C 端不可见；捐赠被拒）；出金限额断言（商户身份用户超额 → 40086；review+paid 双人流程；自审自打 → 40080）。

## T4 集成与回归（主代理）

1. diff 审查（重点：D1 只新增、D3 的接入点与 D2 的契约一致性）。
2. 复跑：`smoke_love_p2.js`、`smoke_love_guard.js`、`smoke_love_admin.js`、`smoke_api.js`、`smoke_error_code_policy.js`、`wx-app verify.py`、`admin vue-tsc`。
3. 对照验收标准勾验，更新总方案排期表 P2 行，交付报告。

# 实施计划：爱心值 P0 批次（商家自捐拦截 + 风控事件落库 + 门槛调整 + C端防呆）

> 依据《docs/specs/爱心值体系重构-资产分层与风控闭环-v1.md》第四章 P0 批次
> 日期：2026-11-30 · 方式：计划 → 子代理并行开发 → 主代理集成回归

## 目标（P0 验收标准）

1. 商家账号（店主直绑 / 店铺挂靠 / 家人代管三种归属）向自家农户发起定向捐赠，均被 **40312** 拦截，且 `riskEvents` 落库 + 运营端收到消息。
2. `donateMinLove` 代码默认值 10 → **1**；持有 5 个爱心值的用户可完成 1 个的捐赠（图5 卡点消解的服务端部分）。
3. C端「爱心捐赠」页：商家身份可见提示横幅（S1）；自家农户不出现在可选列表、定向进入自家店时给出明确提示（S2）；服务端拦截文案透传（S4）。
4. `node tools/smoke_love_guard.js`（新增专项）与 `node tools/smoke_api.js`（回归）全部通过。

## 明确不做（本轮范围外）

- L4（公益项目受益农户求交：现 charityProjects 无受益农户字段，无自捐向量）与 L5（同实名/设备聚类）→ 留 P2。
- 公益积分开放项目捐赠、混合扣减 R2/R3、三账户卡片文案改造 → P1。
- B端运营后台页面（项目审核/勾稽/拦截复核）→ P1。
- 商家工作台分享海报 CTA 隐藏（S6）仅当改动面 ≤ 一个按钮显隐时顺手做，否则记 TODO。

## T1 服务端（子代理 A）

### T1.1 新增风控事件模块 `server/src/riskEvents.js`

- `ensureList(d)`：`d.riskEvents` 兜底为 `[]`；`nextId(d)` 走 `d.seq.riskEvent`（模式同 `loveValue.nextDonationId`）。
- `record(d, payload)`：落一行 `{ id, type, rule, userId, targetFarmerId, targetProjectId, amount, blocked:true, createTime }`；同时 `adminRules.pushAdminMessage(d,'fund','商家自捐拦截', …, '/fund/donation', 'risk-self-donate:'+id)`。
- 查询辅助 `listOf(d, query)` 供 P1 复核页使用（可先最小实现）。

### T1.2 持久化登记（四处，缺一即"静默不落库"）

- `server/src/track.js`：`COLLECTION_PK` 增加 `riskEvents: 'id'`。
- `server/src/drivers/mysqlStore.js`：集合注册 `collection:'riskEvents', table:'risk_events', pk:'event_id'` + 双向行映射 + `CREATE TABLE IF NOT EXISTS risk_events` DDL（照抄 donations/charityProjects 模式）。
- `server/src/seed.js`：空数据文档补 `riskEvents: []`。
- 自查：JSON 驱动与 `SMOKE_DRIVER=mysql` 都要能写入并回读。

### T1.3 自捐判定与拦截 `server/src/loveValue.js`

- 新增 `relatedFarmerIdsOf(d, userId)`：复用 `merchantIdentity.resolve(d, userId)`（含店主 `farmers.user_id`、`farmerSelf` 历史单例、代管人 `merchantMembers` 三条归属链），返回 farmerId 集合；异常/未登录返回空集，**不抛错**。
- 新增 `assertNotSelfDonation(d, userId, targetFarmerId, targetProjectId)`：
  - L1 直绑 / L2 店铺归属 / L3 代管链统一由 `relatedFarmerIdsOf` 覆盖；
  - L4 先留 `projectBeneficiaryFarmerIds()` 空实现 + TODO 注释（当前项目无受益农户字段）；
  - 命中即 `riskEvents.record(...)` + `throw bizError(40312, '捐赠未成功：平台禁止向本人经营的店铺或相关项目捐赠（如需反馈请联系在线客服）')`。
- `donateApply` 中插入点：**目标农户/项目合法性校验之后、金额校验之前**（约 L1144 与 L1145 之间）。幂等键路径无需改动（拦截发生在幂等回放之前无副作用）。
- 导出 `relatedFarmerIdsOf` / `assertNotSelfDonation` 供路由与测试复用。

### T1.4 农户列表/详情下发标记 `server/src/routes/mp.farmer.js`

- `GET /api/mp/farmer/list`：`auth` 改为 `'mp-optional'`（保持匿名可用）；登录态下每行追加 `selfRelated: relatedFarmerIdsOf.has(farmerId)`，响应顶层追加 `viewerIsMerchant: related.size > 0`。
- `GET /api/mp/farmer/detail`：响应追加 `viewerSelfRelated`（供 C端隐藏自家店支持入口用）。
- 匿名请求两值恒为 false/空，不改变现有响应结构（只增不改）。

### T1.5 门槛默认值 10 → 1

- `server/src/settlementConfig.js` L86 默认 `donateMinLove: 10` → `1`（注释说明依据）。
- 检查并同步：`tools/apply_settlement_config.js` 的 CONFIG、`seed.js` 内置 settlementConfigs 行（若显式含 donateMinLove=10 一并改 1）。
- 注意：已部署环境 DB 行若显式存 10，需运营端配置页或 apply 脚本更新——在交付报告里写明这一步。

### T1.6 错误码登记

- `docs/错误码表.md`：登记 40312（爱心捐赠·主体风控拦截）。

### T1.7 专项自测 `server/tools/smoke_love_guard.js`（新增）

- 照 `tools/smoke_api.js` 的进程内启动模式（JSON 驱动、临时目录、端口 8789 避免冲突）。
- 断言场景：
  1. 种子中的农户店主登录 → 对自家 farmerId 定向捐赠 → 40312，且 `store` 重读后 `riskEvents` 有记录、adminMessages 有拦截消息；
  2. 家人代管人（走 delegate invite/accept 建立关系）→ 对店主 farmerId 捐赠 → 40312；
  3. 普通用户对同一农户捐赠 → 成功（余额、流水、捐赠证书链路不回归）；
  4. 捐 1 个成功、捐 0.5 个 → 40084、未登录捐 → 40001（既有语义不回退）；
  5. 商家登录态拉 `/api/mp/farmer/list` → 自家行 `selfRelated=true` 且不在可选项推荐位；匿名拉列表 → 全 false；
  6. `donateMinLove` 默认 1：summary 下发 `donateMinLove===1`。
- 运行：`node tools/smoke_love_guard.js` 必须全绿；再跑 `node tools/smoke_api.js` 全量回归必须全绿（JSON 模式）。

### 约束

- 服务端代码保持 ES5 function 风格与中文"为什么"注释；不新增依赖；不顺手重构无关代码；不改 wx-app/。
- 若 seed 无"已绑 userId 的认证农户"，允许在 smoke 内用运营端建商家/发入驻码 + enroll 流程构造，不改动种子语义。

## T2 C端（子代理 B）

### T2.1 `wx-app/pages/love-donate/index.js|wxml|wxss`

- 数据契约（服务端 T1.4 下发）：列表行新增 `selfRelated`；响应顶层 `viewerIsMerchant`。
- 逻辑：
  1. `loadFarmers` 记录完整列表；**可选项（farmerOptions/farmerNames）剔除 selfRelated 行**（原生 picker 无法单行置灰）；
  2. 进入参数 `farmerId` 为自家店时：不预选、`shortTip` 用 S2 文案；
  3. `viewerIsMerchant=true` 时展示顶部横幅（S1 文案，可关闭）；
  4. 剔除后可选项为空且 viewerIsMerchant → 捐赠表单置灰 + 提示"当前没有可支持的其他农户"；
  5. 服务端 40312 文案经 utils/request 统一透传，无需前端再写文案（确认现有 catch 不吞错误信息）。
- wxml：新增横幅卡片（含关闭按钮）；picker 逻辑不变；样式复用现有卡片语言。
- 文案（定稿，逐字使用）：
  - S1 横幅：`检测到商家身份：为公平起见，不能向本店捐赠。其他农户与公益项目均可正常支持。`
  - S2 定向进入自家店：`这是你自己的店铺，平台不允许自捐；选一位其他农户继续吧`
  - 空列表兜底：`不能向本店捐赠，且当前没有其他可支持的农户`

### T2.2 顺手项（可选，改动面小时才做）

- 商家详情/店铺页"支持/捐赠"入口：若 `farmer/detail` 返回 `viewerSelfRelated=true` 则隐藏该入口（S6）。
- 页头注释与 `minLove` 默认注释同步为"服务端下发，默认 1"。

### 约束

- 只改 wx-app/ 下文件；不引入新组件库；wxml/wxss 与现有页面风格一致；中文注释说明"为什么"。
- 无法真机验证时，至少自查：setData 字段齐全、picker 索引与 options 同步、横幅不遮挡表单。

## T3 集成与回归（主代理）

1. `git diff` 逐文件审查（两个子代理改动面不相交：server/ 与 wx-app/）。
2. 复跑 `node tools/smoke_love_guard.js` + `node tools/smoke_api.js`。
3. 对照 P0 验收标准逐条勾验，更新本计划勾选框与总方案文档（如需）。
4. 交付报告：改动清单、验收结果、遗留项（DB 配置行更新提示、P1/P2 衔接）。

# 实施计划：爱心值 P1 批次（混合扣减 R2/R3 · C端三账户体验 · B端审计模块）

> 依据《docs/specs/爱心值体系重构-资产分层与风控闭环-v1.md》第四章 P1 批次
> 日期：2026-11-30 · 方式：计划 → 三子代理并行开发 → 主代理集成回归
> 前置：P0 已交付（自捐拦截 40312、riskEvents 落库、donateMinLove=1、C端防呆横幅）

## 目标（P1 验收标准）

1. **R2 混合扣减**：定向农户捐赠按 暖心值→公益积分→公益余额 自动拆桶；公益项目捐赠按 公益积分→暖心值→公益余额 自动拆桶；用户只看到总个数。旧限制"签到积分只能捐给具体农户"删除。
2. **R3 拆分矩阵**：暖心值→项目 100% 公益池（商家份额 0）；公益积分→农户 100% 公益积分（同性质 1:1）；公益余额路径维持 20/80 现状；恒等式 `amountFen = platformFen + merchantFen` 全场景成立。
3. **R4/R5/R6**：捐赠/项目页差额引导（"还差 N 个" + 引导按钮）、快捷档 1/5/20/50/全部、≥500 大额强化确认。
4. **C端三账户文案**：我的爱心页改三账户卡片（公益余额/公益积分/暖心值 + 待入账 + 合计小字），禁词清理（可兑换爱心值/可兑零钱（爱心值）/签到积分）。
5. **B端**：自捐拦截复核页、公益项目额度三方勾稽、退款回滚与透支追偿登记、公益项目审核（审核状态字段 + C端过滤 + 审核路由/页面）。
6. 验证：`smoke_love_guard.js`（扩展）、`smoke_love_admin.js`（新增）、`smoke_api.js`、`smoke_error_code_policy.js`、`wx-app/tools/verify.py` 全绿。

## 文件所有权（并行开发防冲突，违者返工）

| 子代理 | 独占文件 | 禁碰 |
|---|---|---|
| C1 server-love | `server/src/loveValue.js`、`server/src/routes/mp.love.js`、`server/tools/smoke_love_guard.js`、`server/sql/schema.sql`、`server/src/drivers/mysqlStore.js`（**全部**持久化登记：donations 两新列 + charityProjects 审核列） | wx-app/、admin/、routes/admin/、charityProject.js、adminRules.js |
| C2 wxapp-love | `wx-app/pages/love/*`、`wx-app/pages/love-exchange/*`、`wx-app/pages/love-project-detail/*`、`wx-app/pages/love-donate/*`、`wx-app/pages/love-project-list/*` | server/、admin/、api/mp.js 接口签名 |
| C3 admin-bend | `server/src/charityProject.js`、`server/src/adminRules.js`、`server/src/routes/admin/risk.js`（新）、`server/src/routes/admin/charity.js`、`server/src/routes/admin/love.js`、`admin/src/**`、`server/tools/smoke_love_admin.js`（新，端口 8790） | loveValue.js、mp.love.js、mysqlStore.js、schema.sql、wx-app/ |

> 持久化列定义由 C1 统一落库，C3 只按本计划的字段契约消费（避免同文件并发编辑）。

## T1 服务端混合扣减与拆分矩阵（C1）

### T1.1 donateApply 拆桶重写（替换 L1169-1186 现状块）

```
giftBal/welfareBal/cashBal 口径不变（clamp ≥0；cashBal = balance - gift - welfare）
order = targetProjectId ? ['welfare','gift','cash'] : ['gift','welfare','cash']   // R2
welfareUse/giftUse/cashUse 按序贪心填 amount（删除"签到积分只能捐给具体农户"限制）
不足时 40072 文案：'可用爱心资产不足：当前共 X 个（暖心值 A / 公益积分 B / 公益余额 C），本次需 N 个，还差 D 个'
```

### T1.2 折算与拆分矩阵（R3）

```
giftFen = round(giftUse*100/loveRate)；welfareFen = round(welfareUse*100/loveRate)
cashFen = amountFen - giftFen - welfareFen          // 取整残差归 cash，合计恒等
定向农户：gift 20/80（现状）；welfare → merchantWelfareFen = welfareFen、platform 0；
         cash 20/80（现状）
公益项目：gift/welfare → merchant 份额 0、全额入 platformFen；cash 维持 20/80
merchantFen = merchantGiftFen + merchantCashFen + merchantWelfareFen（勾稽恒等式仍成立）
```

### T1.3 持久化（C1 独占）

- `donations` 新列：`welfare_love`（本次公益积分部分，整数个）、`merchant_welfare_fen`（农户收到的公益积分份额，分）。mysqlStore donations spec 双向映射 + 列迁移数组登记 + schema.sql 同步（照 `gift_love` 模式，DECIMAL/INT 对齐现有定义）。
- `charity_projects` 新列（按 T3 字段契约）：`audit_status` TINYINT NOT NULL DEFAULT 1（存量行=通过）、`audit_note` VARCHAR(255) NOT NULL DEFAULT ''、`audit_time` VARCHAR(32) NOT NULL DEFAULT ''、`audit_admin_name` VARCHAR(64) NOT NULL DEFAULT ''。mapper 双向映射 + 迁移登记 + schema.sql 同步。
- `summaryOf` 追加 `pendingLove`（复用现有"待入账"汇总函数，只增不改现有字段）。

### T1.4 donateApply 项目审核守卫（与 T3 的契约）

`targetProject.active` 校验处扩展为：`!targetProject || !targetProject.active || (targetProject.auditStatus !== undefined && Number(targetProject.auditStatus) !== 1)` → '公益项目不存在或已结束'（**必须容忍 undefined**，防止 C3 未落地时误杀存量捐赠）。

### T1.5 smoke_love_guard.js 扩展（同文件追加，端口 8789 不变）

- 造数：用户经故事流触发每日暖心得暖心值；gift→农户捐赠使农户侧得公益积分（现状链路复用）。
- 断言：① 仅暖心值捐项目成功且 merchantFen=0；② 公益积分→农户 100% 转移（农户 welfare 增量=捐赠个数、platformFen=0）；③ 公益积分+公益余额混合捐项目，恒等式与分项全对；④ 余额不足 40072 文案含"还差 D 个"；⑤ 旧限制文案不再出现；⑥ P0 全部既有断言不回退。

## T2 C端三账户体验（C2）

### T2.1 我的爱心页（pages/love/index）

- 三账户卡片：公益余额（副标：可换零钱 · 可抵扣 · 可捐赠）/ 公益积分（副标：只用于公益）/ 暖心值（副标：每日签到获得 · 支持心仪的农户）；数据用 summary 现有 `cashBalance/welfareBalance/giftBalance`；`pendingLove`（T1 下发后自动生效，缺省不显示该行）；合计小字 + 累计获得/消耗/流水数保留；分类 tabs 与流水列表不动。
- 删除"其中 10 来自每日暖心，只能捐赠，不可换零钱"解释行（信息已进卡片副标）。

### T2.2 换零钱页（pages/love-exchange）

- 头卡改"公益余额"口径（用 cashBalance），顶部说明"暖心值与公益积分不参与换零钱"；其余表单/收款账户/记录不动。

### T2.3 捐赠页 R4/R5/R6（pages/love-donate，在 P0 基础上增量）

- 可用展示改"可用爱心资产 N 个（暖心值 A / 公益积分 B / 公益余额 C）"。
- R5 快捷档 `1 / 5 / 20 / 50 / 全部`（全部 = 可用合计）。
- R4 差额引导：输入 > 可用时 inputTip="还差 N 个即可捐出"，并显示引导区：`[去赚暖心值]`（switchTab 我的爱心）/ `[捐出全部可用]`。
- R6：≥500 个时确认弹窗正文追加一行"本笔为大额捐赠，请再次核对目标与金额"。
- 服务端 40072 新文案透传即可（现有 catch 不吞错）。

### T2.4 项目详情捐赠卡（pages/love-project-detail）

- 可用行改混合口径（同 T2.3），placeholder "至少 1 个"，快捷档/差额引导/大额确认同上；服务端拆桶自动生效，前端不感知桶。

### 约束

- 不改 `api/mp.js` 签名、不新增接口；全部消费现有字段（`giftBalance/welfareBalance/cashBalance/pendingLove`），字段缺失（老服务端）时页面退回旧行为不白屏。
- `py wx-app/tools/verify.py` 必须全绿；文案与《总方案》1.2 文案规范表逐字一致。

## T3 B端审计模块（C3）

### T3.1 权限（server/src/adminRules.js）

- 爱心值台账组追加：`fund:risk:view`（查看风控事件与退款回滚）、`fund:risk:dispose`（复核/处置风控事件）；助残专区组追加：`charity:project:audit`（项目审核）。
- 种子角色授权对齐现有惯例（view 可给 auditor；dispose 仅超管；audit 给超管+运营），并在报告中写明授权表。

### T3.2 自捐拦截复核（新文件 routes/admin/risk.js + admin/src/views/fund/risk-events.vue）

- `GET /api/admin/risk/events`（fund:risk:view）：riskEvents.listOf + 用户昵称/目标农户名补全 + 分页筛选（rule/userId）。
- `POST /api/admin/risk/event/review`（fund:risk:dispose）：`{ id, action: 'confirmed'|'dismissed', note }` → 更新 riskEvents 行 status/reviewNote/reviewAdminName/reviewTime（riskEvents.js 由 C1 拥有？**否**：riskEvents.js P0 已存在且本轮 C1 不改它——C3 若需 status 字段，直接在路由层写行字段并在报告注明，需与 `risk_events` 表列对齐 → **改由 C1 在 risk_events 建表时一并加列**：`status` TINYINT DEFAULT 0（0 待复核/1 确认违规/2 误报放行）、`review_note`、`review_admin_name`、`review_time`、`review_admin_id`。见 T1.3 补充）。
- 页面：列表 + 命中规则/证据 + 复核动作；写操作日志（writeOperationLog）。

> **T1.3 补充（C1 执行）**：risk_events 建表 DDL 与 mapper 增加上述 5 个复核列；riskEvents.js 的 record() 默认 status=0（该文件属 P0 既有代码，C1 可最小改动：仅 default 值；其余复核写路径在 C3 路由层完成）。

### T3.3 额度三方勾稽（routes/admin/charity.js 追加 + 页面区块）

- `GET /api/admin/charity/projects/reconciliation`（charity:content:view 即可）：按项目输出 ΣamountFen / ΣplatformFen / ΣmerchantFen / Σ(welfare+gift+cash love) 与恒等式差值；差值≠0 红标；附 charity_pool 资金台账对照列。
- 页面：charity/projects.vue 增"额度勾稽"区块或独立 tab。

### T3.4 公益项目审核（charityProject.js + routes/admin/charity.js + charity/projects.vue）

- 字段契约（C1 已落库）：`auditStatus: 0 待审 / 1 通过 / 2 驳回`；`auditNote/auditTime/auditAdminName`。viewOf 对 `undefined` 存量行默认 1（**只对 undefined 默认，新建行必须显式 0**）。
- `project/save`：新建或编辑关键字段（title/cover/goalFen/startTime/endTime）后 `auditStatus=0`（待审）并清空旧审核意见；保存人若持 `charity:project:audit` 可同时直接通过。
- 新路由 `POST /api/admin/charity/project/audit`（charity:project:audit）：`{ projectId, action:'approve'|'reject', note }` → 写 audit 字段 + 操作日志；驳回必须填 note。
- C端过滤：`listOf(activeOnly)`、`detailOf`、`recommendedOf`、`projectOf` 仅返回 auditStatus===1；`donateApply` 侧守卫由 C1 兜底（容忍 undefined）。
- 页面：项目列表加审核状态列 + 审核/驳回操作 + 审核历史展示。

### T3.5 退款回滚与透支追偿（routes/admin/love.js 追加 + 页面）

- `GET /api/admin/love/refund-audit`（fund:risk:view）：① 近期 REFUND_REVERSE 流水（关联订单号）；② 透支户清单（d.loveAccounts 中 balance<0 或 overdraft=true，附用户昵称）。
- `POST /api/admin/love/overdraft/recovery`（fund:risk:dispose，仅超管语义同 40308 惯例）：`{ userId, note, requestId }` 幂等登记追偿 → pushAdminMessage + writeOperationLog；仅允许对透支户登记（非透支户 400xx）。**不改 loveAccounts 表结构**；若需解除 overdraft 旗标，仅当发放（现有 grant）使 balance≥0 后在路由层清旗（注释说明）。
- 页面：fund/love.vue 增"退款回滚"区块或独立页。

### T3.6 smoke_love_admin.js（新增，端口 8790）

- 复用 smoke_api.js 进程内启动模式；场景：① 触发一次自捐拦截（复用 smoke_love_guard 的建链路方式）→ superadmin 查列表有行 → dispose 复核落库 → 无 dispose 权限账号 40302；② 新建项目 auditStatus=0 → C端列表/详情不可见 → 对其捐赠被拒 → 审核通过 → C端可见且捐赠成功；③ 勾稽接口对含捐赠项目的恒等式为 0；④ 退款回滚列表与追偿登记权限/幂等。

## T4 集成与回归（主代理）✅ 已完成（2026-12-01）

1. 逐文件 diff 审查（mysqlStore/schema.sql 由 C1 独占落实、C3 未碰；另修复 app.js 存量缺陷：处理器返回 null 时未写 HTTP 响应导致连接关闭，由 smoke_love_admin 抓出，已回 200 + {code:0,data:null}）。
2. 复跑全部验证（实测结果）：
   - `smoke_love_guard.js`：34 项断言全绿（P0 ①–⑨ + P1 ⑩–⑯ 混合扣减/拆分矩阵）
   - `smoke_love_admin.js`：26 项断言全绿（复核闭环/项目审核/勾稽/追偿）
   - `smoke_api.js`：110 项断言全绿
   - `smoke_error_code_policy.js`：403 段 12 码全登记且语义独占满足
   - `wx-app/tools/verify.py`：104 js / 68 json / 53 页面全绿
   - `admin npm run typecheck`（vue-tsc --noEmit）：通过
3. 交付报告与排期更新已完成（见《爱心值体系重构-资产分层与风控闭环-v1.md》排期表 P1 行）。

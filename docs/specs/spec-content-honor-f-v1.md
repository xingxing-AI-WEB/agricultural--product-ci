# 规格：F 批次「内容与荣誉」补全（拍摄任务 / 代发布 / 捐赠 / 公益时长 / 证书编号）

> 2026-10-28 拍板：曝光位 + 线索池（E 批次）之外，原型「内容与荣誉」组剩余项全部落地。
> 依据：`后端改动清单-v1.0.md` 批次 3/4/5 遗留项 + 2026-10-23 会议口径。

## 0. 总原则

- **不碰钱的最先做**：F-1 拍摄任务、F-2 代发布是内容运营工具；F-3 捐赠、F-4 公益时长是爱心值**资金出口**（与「换零钱」同级），各自独立 smoke 套件 + 独立校验链。
- **MVP 边界（怎么简单怎么来）**：拍摄素材文件**线下微信传**，系统只做任务台账 + 状态机 + 留痕；不做文件存储。
- **合规红线**：文案全站禁「提现/志愿北京/下线/团队」；「志愿时长」对外统一叫**「公益时长」**。
- 三端同步落地（server / admin / wx-app），mock 同口径，新增集合按五处齐改，新页面按 render_preview 三件套。

## F-1 拍摄任务流（OP-3）

- 新集合 `shootTasks`：`{ id, farmerId, goodsId?, type(1 商品图/2 故事视频/3 布景), title, note, assignee(拍摄人,文本), dueDate, status(0 待拍摄/1 已回传/2 已采用/3 已作废), resultNote, createTime, updateTime }`。
- 接口：admin `shoot/list | save | status | remove`（权限 `content:shoot:view` / `content:shoot:edit`）。
- admin：拍摄任务页（新建派单 / 回传 / 采用 / 作废，按农户筛选）。
- C 端：本批**不做**农户端任务页（农户线下接通知）——避免做一个没人填的表单。
- 状态机：0→1→2 正向；0/1→3 作废；2 终态不可改。

## F-2 代发布

- 口径：入驻漏斗最后一环——线索池「已入驻」→ 农户认证 → **运营代农户上架**。
- admin 商品编辑已可选 farmerId，本批补齐缺口：
  1. 商品保存支持 `publishedFor: true` 标记（代发布留痕，操作日志已有体系）；
  2. `farmers.story`（故事文案）运营端可代编辑（新接口 `farmer/story`，权限 `farmer:story:edit`）；
  3. C 端 story/feed 不变（数据源就是 farmers 表）。
- 不做草稿箱 / 多级审批（单人运营没有第二双眼睛）。

## F-3 捐赠出口

- 口径（已拍板）：爱心值捐赠，**平台 20% / 商家 80% 自动拆分独立核算**，10 爱心值 = 1 元折算，**不可撤回**。
- 新集合 `donations`：`{ id, userId, amount(个), amountFen, platformFen, merchantFen, targetFarmerId?, createTime }`。
- 接口：`POST /api/mp/love/donate`（校验顺序：开关→整数个→最小额→余额，错误码沿用 4xxxx 段新编号）；admin `donation/list`（权限 `fund:donation:view`）。
- 流水：复用 loveTransactions，新增 `TX_TYPE.DONATE`（支出，direction=-1，refNo=捐赠单号）。**20/80 只拆台账记录，不动用户余额**（用户只看到捐了多少个）。
- C 端：love 页新增「捐出去」入口 + 捐赠页（输个数、实时折算展示）。
- admin：「捐赠管理」台账页（fund 组）。

## F-4 公益时长

- 口径：爱心值换公益时长，**人工审核发放**（无外部系统对接）。
- 新集合 `durationOrders`：`{ id, userId, amount(个), hours, status(0 待审核/1 已发放/2 已拒绝), code(发放编号), reviewNote, reviewTime, reviewAdminName, createTime }`。
- 档位：配置层 `durationTiers`（个数→小时映射），未配置 = 功能置灰「未开放」。
- 接口：`POST /api/mp/love/duration/apply` + admin `duration/list | review`（权限 `fund:duration:view` / `fund:duration:edit`）。
- 校验：只有 status=0 可审核（4008x）；通过 = 扣爱心值（支出流水 TX_TYPE.DURATION）+ 发编号；拒绝不扣。
- C 端：love 页「换公益时长」入口 + 提交/记录页。

## F-5 证书编号体系

- 新集合 `certificates`：`{ id, certNo(全局唯一 CERT-YYYY-序号), userId?, holderName, type(1 捐赠荣誉/2 推广荣誉/3 农户荣誉), refNo, title, issueTime, status(1 有效) }`。
- 模板：李总确认版整版预印底图（2026-10-28 落地，`wx-app/assets/images/cert-template.jpg`，1811×1280），`CERT_TEMPLATE`（title/issuer/header/footer/bgImage）随 certView 下发；C 端叠加动态文字——持有人落「兹证明」空位（约 x56%/y37%）、编号叠签章框上方空白（右 7%/y67%），日期在卡片数据条展示（预印日期空位不做像素级对位，换正式素材时一并处理）。
- 接口：admin `cert/list | issue | revoke`（权限 `content:cert:view` / `content:cert:edit`）；`GET /api/mp/cert/list`（我的证书）。
- C 端：「我的」页「我的证书」入口 + 列表页（先纯展示，海报合成后续再说）。
- 联动：捐赠成功自动发捐赠荣誉证书（同事务，幂等 refNo）。

## 验收底线

1. 每项独立 smoke 套件或并入现有套件扩断言（F-3/F-4 必须独立：资金出口）。
2. 金额/爱心值全整数运算；20/80 拆分断言（platformFen + merchantFen ≡ amountFen）。
3. 三端 mock 同口径；render_preview 全页覆盖；合规词库扫描通过。
4. 新集合五处齐改 + audit_roundtrip 绿。

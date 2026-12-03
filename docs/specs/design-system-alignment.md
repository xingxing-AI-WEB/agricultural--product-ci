# 乡善集 · 设计系统对齐基准（依据第二套设计稿）

> 来源：`设计稿/第二套设计稿/`（运营端 A01–A45、小程序 M01–M60，均 1440×900 / 780×1688）
> 用途：45 个运营端视图 + 42 个小程序页「视觉对齐」的唯一基准
> 原则：**保留业务逻辑（接口/权限/状态机/交互），只对齐视觉层**（布局、间距、字号、配色、组件样式）

---

## 一、已验证的代码基线

| 项 | 现状 | 与设计稿的关系 |
| --- | --- | --- |
| Token（`var.scss`） | 品牌绿 `#2e6b4a`、amber `#b45309`、zinc 中性阶、圆角 8/6/4、Noto Sans/Serif SC | **已一致**，无需重写 |
| 侧边栏 | `Sidebar.vue` 已是白底 + 1px 右描边 | **已一致** |
| 全局样式（`index.scss` 889 行） | `.page/.panel/.panel-hd/.kpi-grid/.two-col/.price/.el-table` 体系完整 | **已一致**，局部微调 |
| 类型检查 | `vue-tsc --noEmit` exit 0 | 基线健康 |
| 视图规模 | 45 个 .vue，约 2 万行 | 逐页对齐 |

**结论：不是推倒重来，是逐页视觉校准。**

---

## 二、设计稿的精确规格（实测）

### 2.1 框架布局

| 区域 | 规格 |
| --- | --- |
| 侧边栏 | 宽 **220px**，白底 `#FFFFFF`，右侧 1px 描边 `#E4E4E7`；logo 32×32 + 「乡善集」16px/600 + 副标 12px 灰 `#A1A1AA`；分组标题 12px 灰、上间距 16px；菜单项高 **40px**、字号 14px、图标 16px 左侧 20px；选中态：浅绿底 `#EBF3EE` + 左侧 **3px** 品牌绿竖条 + 文字/图标变品牌绿 `#2e6b4a`；底部账号区上边框 1px + 头像 32px 圆 |
| 顶栏 | 高 **56px**，白底，底部 1px 描边；左侧面包屑 13px（「乡善集 › 当前页」，末段深色 500）；中间搜索框（宽约 380px，h32，浅灰底 `#FAFAFA`，左放大镜 + 右 `Ctrl K` 徽标 11px）；右侧铃铛（红点/数字角标）+ 头像 + 姓名 13px + 下拉箭头 |
| 内容区 | padding **20px**；页面标题 20px/600，下方与内容间距 16px |

> 注：设计稿中部分页面（A01 商品编辑、A09 订单详情、A37 资金台账）的侧栏分组标题有轻微错位/重影，系出图瑕疵，**以 A34 商品管理、A31 工作台为准**（这两张最干净）。

### 2.2 页面头部（Page Head）

```
┌ 页面标题 20px/600 ──────────────────────── [次要按钮] [主按钮] ┐
```

- 标题 20px/600，颜色 `#09090B`
- 右侧操作按钮区：次要按钮白底描边，主按钮品牌绿实心
- 标题下方若有说明条，间距 12px

### 2.3 面板卡（Panel）

- 白底、1px 描边 `#E4E4E7`、圆角 **8px**、**无投影**
- 头部：padding 12px 16px，标题 14px/600；副标 12px 灰；右侧 extra 操作
- 主体：padding 16px；纯表格时 padding 0
- 面板间距 **16px**

### 2.4 KPI 卡

- 4 列等宽网格，间距 16px
- 卡片：白底/1px 描边/圆角 8px/padding 16px
- 结构：图标（28×28 圆角方块，浅绿底）+ 标签 13px 灰 → **数值 28px serif 600**（金额用 amber `#b45309`）→ 底部小字 12px（环比/说明）
- 无图标版本（A37 资金台账）：标签 13px + 右上小图标，数值 28px serif，底部说明

### 2.5 筛选胶囊（FilterTabs）

- 圆角 **6px**（不是全圆角），高 32px，padding 0 14px，字号 13px
- 未选中：白底 + 1px 描边 `#E4E4E7`，文字 `#52525B`
- 选中：**品牌绿实心** `#2e6b4a` + 白字
- 带数量徽标：选中态内嵌浅色半透明胶囊
- 危险项（如「售后」「失败」）：文字/描边描红

### 2.6 工具栏

- 高约 56px（含 padding），元素间距 **10px**
- 输入框/下拉：h32，圆角 6px，1px 描边，placeholder 灰 `#A1A1AA`
- 按钮：主按钮（查询/新增）绿实心 h32；次按钮（重置/导出）白底描边

### 2.7 表格

- 表头：浅灰底 `#FAFAFA`（muted/0.55），文字 12px `#71717A`，字重 500，行高 **38px**
- 单元格：13px，padding 9px 0（cell 内 12px 左右）
- 行分隔：1px `#E4E4E7`，**无竖线**
- 悬停：浅灰高亮
- 金额列：serif + amber `#b45309`，右对齐
- 商品行：40×40 缩略图（圆角 6px）+ 名称 13px + 副标 12px 灰
- 操作列：文字链接（品牌绿），危险操作红

### 2.8 状态徽标（StatusBadge）

| 状态 | 样式 |
| --- | --- |
| 上架 / 已完成 / 通过 | 浅绿底 `#EBF3EE` + 绿字 `#2e6b4a` |
| 待发货 / 待复核 / 待处理 | 浅黄底 `#FEF3C7` + 棕字 `#92400E` |
| 平台下架 / 超 24h / 失败 | 浅红底 `#FEF2F2` + 红字 `#DC2626` |
| 已支付 / 已发货 | 浅蓝底 `#EFF6FF` + 蓝字 `#2563EB` |
| 下架 / 已取消 | 浅灰底 `#F4F4F5` + 灰字 `#52525B` |

- 形状：圆角 **4px**，padding 2px 8px，字号 12px
- 部分页面用细边框 + 白底变体（如 A01「已转码」）

### 2.9 分页（Pager）

- 左侧「共 N 条」13px 灰
- 右侧：`< 1 2 3 4 5 ... 129 >`，页码按钮 32×32、圆角 6px、白底描边；当前页绿实心白字

### 2.10 提示条（Alert）

| 类型 | 样式 |
| --- | --- |
| 错误/严重 | 浅红底 `#FEF2F2` + 红字 + 左侧圆形图标 |
| 警告 | 浅黄底 `#FEF3C7` + 棕字 |
| 信息 | 浅蓝底 `#EFF6FF` + 蓝字 |
| 成功 | 浅绿底 `#EBF3EE` + 绿字 |

- 圆角 6px，padding 10px 14px，1px 同色系描边，左侧图标 + 正文 13px

### 2.11 弹窗（Dialog）

- 宽 520px（表单类）/ 640-720px（复杂表单）/ 860px（宽表）
- 白底、圆角 8px、**1px 描边**（设计稿中弹窗也无重投影）
- 头部 padding 16px 20px，标题 16px/600，右侧关闭 ×
- 主体 padding 20px，表单行 label 130px 右对齐或左对齐
- 底部 padding 12px 20px，右对齐按钮组

### 2.12 图表

- 折线/柱/环图统一无外框，网格线极浅 `#F4F4F5`
- 系列色：主绿 `#2e6b4a`、深绿 `#17422f`、浅绿 `#7dbb99`、最浅 `#c8e0d2`
- 坐标轴文字 11-12px 灰

---

## 三、页面级差异清单（待对齐时逐项核对）

### 3.1 需重点校准的点

1. **页面标题**：设计稿普遍有独立 h1 标题行（20px）+ 右侧按钮，现有部分页面把标题放在 PanelCard 头部 → 需拆出。
2. **筛选胶囊圆角**：设计稿是 6px 圆角矩形，现有若为全圆角 → 改。
3. **表格表头底色**：设计稿 `#FAFAFA`，现有 muted/0.55 接近，需目视校准。
4. **KPI 数值字体**：必须 serif + tabular-nums，金额 amber。
5. **按钮高度**：统一 32px；小按钮 28px。
6. **间距节奏**：面板间 16px、面板内 16px、表格行 9px 上下。
7. **侧栏选中态**：浅绿底 + 3px 左竖条 + 绿色文字（现有已实现，需确认粗细）。

### 3.2 各页面组的设计稿索引

**运营端（A 系列）**

| 编号 | 页面 | 文件 | 路由 |
| --- | --- | --- | --- |
| A01 | 商品新增/编辑 | `A01 商品新增编辑 · goods-edit.png` | `/goods/edit/:id?` |
| A02 | 违禁词库 | `A02 违禁词库 · banned-words.png` | `/goods/banned-words` |
| A03 | 农户详情 | `A03 农户详情 · farmer-detail.png` | `/farmer/detail/:id` |
| A04 | 用户查询 | `A04 用户查询 · users.png` | `/users` |
| A05 | 用户详情 | `A05 用户详情 · user-detail.png` | `/user/:userId` |
| A06 | 店铺管理 | `A06 店铺管理 · stores.png` | `/stores` |
| A07 | 履约点管理 | `A07 履约点管理 · pickup-points.png` | `/pickup-points` |
| A08 | 运费模板 | `A08 运费模板 · freight.png` | `/freight` |
| A08-DLG | 运费模板弹窗 | `A08-DLG 编辑运费模板弹窗 · freight-dialog.png` | 弹窗态 |
| A09 | 订单详情 | `A09 订单详情（运营） · order-detail.png` | `/order/detail/:orderNo` |
| A10 | 结算管理 | `A10 结算管理 · settlement.png` | `/settlement` |
| A10-DLG | 结算打款弹窗 | `A10-DLG 处理结算单打款弹窗 · settlement-action-dialog.png` | 弹窗态 |
| A11 | 分销佣金 | `A11 分销佣金 · commission.png` | `/commission` |
| A12 | 结算对账 | `A12 结算对账 · settlement-audit.png` | `/fund/settlement-audit` |
| A13 | 爱心值台账 | `A13 爱心值台账 · fund-love.png` | `/fund/love` |
| A14 | 爱心值兑换单 | `A14 爱心值兑换单 · love-exchange.png` | `/fund/love-exchange` |
| A15 | 爱心捐赠台账 | `A15 爱心捐赠台账 · fund-donation.png` | `/fund/donation` |
| A16 | 公益时长台账 | `A16 公益时长台账 · fund-duration.png` | `/fund/duration` |
| A17 | 自捐拦截复核 | `A17 自捐拦截复核 · risk-events.png` | `/fund/risk-events` |
| A18 | 短视频内容 | `A18 短视频内容 · story-videos.png` | `/content/story-videos` |
| A19 | 视频加热订单 | `A19 视频加热订单 · exposure-orders.png` | `/content/exposure-orders` |
| A20 | 拍摄任务 | `A20 拍摄任务 · shoot.png` | `/content/shoot` |
| A21 | 短视频管理 | `A21 短视频管理 · video.png` | `/content/video` |
| A22 | 捐赠证书 | `A22 捐赠证书 · cert.png` | `/content/cert` |
| A23 | 角色管理 | `A23 角色管理 · role.png` | `/system/role` |
| A23-DLG | 角色权限树弹窗 | `A23-DLG 编辑角色权限树弹窗 · role-dialog.png` | 弹窗态 |
| A24 | 操作日志 | `A24 操作日志 · audit.png` | `/system/audit` |
| A25 | 商家经营工作台 | `A25 商家经营工作台 · merchant-dashboard.png` | `/merchant/dashboard` |
| A26 | 商家店铺设置 | `A26 商家店铺设置网页 · merchant-shop.png` | `/merchant/shop` |
| A27 | 商家数据统计 | `A27 商家数据统计 · merchant-stats.png` | `/merchant/stats` |
| A28 | 爱心与荣誉 | `A28 爱心与荣誉 · merchant-care.png` | `/merchant/care` |
| A29 | 403/404 | `A29 403与404错误页 · error-pages.png` | `/403`、`*` |
| A30 | 登录页 | `A30 登录页 · login.png` | `/adm`、`/merch` |
| A31 | 运营工作台 | `A31 运营工作台 · dashboard.png` | `/dashboard` |
| A32 | 农户管理 | `A32 农户管理 · farmer.png` | `/farmer` |
| A33 | 分账参数配置 | `A33 分账参数配置 · settlement-config.png` | `/fund/settlement-config` |
| A34 | 商品管理 | `A34 商品管理 · goods.png` | `/goods` |
| A35 | 订单管理 | `A35 订单管理 · order.png` | `/order` |
| A36 | 发货与收货 | `A36 发货与收货 · fulfill.png` | `/fulfill` |
| A37 | 资金台账 | `A37 资金台账 · finance.png` | `/finance` |
| A38 | 售后处理 | `A38 售后处理 · refund-audit.png` | 订单售后弹窗 |
| A39 | 公益项目 | `A39 公益项目 · charity-projects.png` | `/charity/projects` |
| A40 | 内容审核 | `A40 内容审核 · content-audit.png` | **代码中无独立路由**（见下） |
| A41 | 数据看板 | `A41 数据看板 · stats.png` | `/stats` |
| A42 | 消息与公告 | `A42 消息与公告 · message.png` | `/message` |
| A43 | 账号与权限 | `A43 账号与权限 · admin.png` | `/system/admin` |
| A44 | 爱心值规则 | `A44 爱心值规则 · love-rules.png` | **代码中无独立路由**（并入 settlement-config） |
| A45 | 平台设置 | `A45 平台设置 · platform-settings.png` | **代码中无独立路由**（见下） |

### 3.3 需要确认的页面归属问题

设计稿有 3 页在现有代码中**没有对应独立路由**：

| 设计稿 | 说明 |
| --- | --- |
| A40 内容审核 | 代码里内容审核分散在 `charity/projects.vue`（项目审核）与 `content/*` 各页；无独立「内容审核」页 |
| A44 爱心值规则 | 代码里在 `fund/settlement-config.vue` 的「⑥ 结算与爱心值」区块 |
| A45 平台设置 | 代码里对应 `system/role`+`system/admin` 或 `freight` 等分散页面 |

> **处理建议**：这 3 页先**不出实现**（无路由可落），在交付说明中标注为「设计稿有、代码无对应页面，需产品确认」。其余 39 页全部对齐。

---

## 四、小程序（M 系列）

小程序页面对齐另行处理，基准为 M01–M60 设计稿与 `wx-app/pages/` 现有页面。验收走 `verify.py` + `render_preview.py`。

---

## 五、对齐验收口径（已确认）

- **关键页逐页比对**：登录、工作台、商品管理、商品编辑、订单管理、订单详情、资金台账、农户管理、结算管理、商家工作台（10 页）逐页截图与设计稿对比。
- **全量门禁**：45 个视图全部满足 `vue-tsc --noEmit` + `vite build` 通过；小程序 `verify.py` + `render_preview.py` 全绿。
- **Token 一致性**：不得引入新色值/新字号，全部走 `var.scss` 与 `index.scss` 既有变量。

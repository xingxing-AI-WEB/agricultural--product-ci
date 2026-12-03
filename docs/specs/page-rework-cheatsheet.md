# 页面改造速查（子代理必读）

> 前提：`design-system-alignment.md`（规格）+ `visual-diff-checklist.md`（差异清单）
> 本文只列**可以直接用的类**，避免每个页面重复造样式。

## 一、页面骨架（每个业务页都用）

```vue
<template>
  <div class="page">
    <!-- 1. 标题行（新增，全局类） -->
    <div class="page-head">
      <div class="ph-main">
        <div class="ph-title">商品管理</div>
        <div class="ph-sub">可选副标题</div>
      </div>
      <div class="ph-actions">
        <el-button>违禁词库</el-button>
        <el-button type="primary">+ 新增商品</el-button>
      </div>
    </div>

    <!-- 2. 筛选/工具栏 -->
    <div class="filter-bar"> ... </div>

    <!-- 3. 批量操作条（勾选后显示，v-if） -->
    <div v-if="selected.length" class="bulk-bar">
      <span class="bulk-count">已选 {{ selected.length }} 件</span>
      <el-button size="small">批量上架</el-button>
      <el-button size="small">批量下架</el-button>
      <el-button size="small">导出</el-button>
    </div>

    <!-- 4. 面板（表格页统一：PanelCard bodyClass="no-pad"） -->
    <PanelCard bodyClass="no-pad">
      <el-table ... />
      <Pager ... />
    </PanelCard>
  </div>
</template>
```

## 二、可用的全局类（`index.scss`）

| 类名 | 用途 |
| --- | --- |
| `.page` | 页面容器，纵向 flex + 16px 间距 |
| `.page-head` + `.ph-main` + `.ph-title` + `.ph-sub` + `.ph-actions` | 标题行（**新增**） |
| `.filter-bar` | 筛选条单行（**新增**） |
| `.bulk-bar` + `.bulk-count` | 批量操作条浅蓝底（**新增**） |
| `.toolbar` + `.spacer` | 通用工具条（已有） |
| `.kpi-grid` / `.kpi-grid.cols-3` | KPI 网格 |
| `.two-col` / `.two-col-2` / `.stat-grid` | 两栏布局 |
| `.panel` / `.panel-hd` / `.panel-bd` / `.panel-bd.no-pad` | 面板（`PanelCard` 组件已封装） |
| `.price` + `.price .cny` | 金额（serif + amber），用法 `<span class="price"><i class="cny">¥</i>128.00</span>` |
| `.ellipsis` | 单行省略 |
| `.up` / `.down` | 涨跌色（绿涨红跌已按后台口径反转） |
| `.text-muted` / `.text-dim` | 次级/弱文字 |

## 三、组件（已按设计稿对齐，直接用）

| 组件 | 关键 props | 说明 |
| --- | --- | --- |
| `FilterTabs` | `v-model`、`options: {key,name,count?,danger?}[]` | **已改**为独立胶囊 + 绿色选中态；支持数量徽标与危险项 |
| `StatusBadge` | `tone: 'g'\|'o'\|'r'\|'b'\|'n'`、`text`、`dot?` | **已改**去圆点、配色精确；需要圆点时传 `dot` |
| `KpiCard` | `label/value/unit/icon/iconBg/delta/deltaText/tone/hint` | **已改**数值 28px serif |
| `PanelCard` | `title/subtitle/bodyClass` + `#extra` 插槽 | 不变 |
| `Pager` | 见组件 | 不变 |
| `ChartBox` | 见组件 | 不变 |

## 四、CSS 变量（只用这些，禁止硬编码）

```
品牌绿  --green-900/800/700(primary #2e6b4a)/500/300/100
金额橙  --amber-700/600/500/100
中性    --bg --paper --ink --ink-2 --ink-3 --line
语义    --red --red-100 --blue --blue-100
字体    --font-sans  --font-serif（金额/大数字）
字号    --fs-xs(12) --fs-sm(13) --fs-md(14) --fs-lg(16) --fs-xl(20) --fs-num(28)
圆角    --radius-lg(8) --radius-md(6) --radius-sm(4)
```

## 五、硬红线

1. **可新增功能、可改逻辑（2026-12-01 用户授权）**：设计稿里有而代码没有的功能要补上；需要改的逻辑也改。
2. **订单模型：一单一店，无购物车**（2026-12-01 用户明确）：不做多店合并下单、不做购物车。涉及订单/结算的任何页面，都按「一个订单 = 一个店铺」设计，不得出现「跨店」「合并下单」「购物车」相关 UI 或文案。
3. **不可破坏既有业务正确性**：接口调用、权限判断（`hasPerm`）、状态机、乐观并发（`createLoadGuard`/`runLoad`）、必填校验、二次确认、审计留痕 —— 可新增，不可删除或弱化。
4. **缺后端接口先报告，不伪造数据**：在报告里列出「缺什么接口 + 入参出参」。
5. **不硬编码颜色/字号**：一律用上面的变量。
6. **金额必须 `.price`**（serif + amber）；**爱心值整数个不转元**；**不出现「志愿」**。
7. **敏感操作界面保留**：强制下架两步弹窗、查看完整收件信息、查看认证材料、驳回原因必填、冲正原因≥4字。
8. 改完自查：`cd admin && & 'node_modules\.bin\vue-tsc.cmd' --noEmit` 必须 exit 0。
9. **不要改**这几个文件（已被其它批次负责或已完成）：`fund/love.vue`、`components/FilterTabs.vue`、`components/StatusBadge.vue`、`components/KpiCard.vue`、`assets/styles/*.scss`。
10. **每批交付须列出「补了哪些设计稿有而代码无的功能」**。

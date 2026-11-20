# 运营端 UI 升级：切换到 shadcn 设计语言 v1

> 范围：`admin/`（Vue 3 + Element Plus）。68 个页面文件**未改动**，仅通过 token 层与全局样式层换掉整套视觉语言。
> 验证：`vue-tsc --noEmit` 通过、`vite build` 通过、8 个页面实机截图逐页目测。

---

## 1. 为什么不是「全量迁移到 shadcn-vue」

先说清楚这一点，避免以后有人误以为这次是妥协。

| 方案 | 工作量 | 风险 |
|---|---|---|
| 全量迁 shadcn-vue（卸 Element Plus） | 68 个页面重写，419 个表格列 / 249 个按钮 / 147 个表单项全部重验 | 高。表格固定列、级联选择、上传、树形授权这些 EP 已经踩过坑的能力要重新踩一遍 |
| **本次：换设计语言，不换组件实现** | 改 2 个样式文件 + 6 个共享组件 + 2 个布局 | 低。页面模板零改动，交互逻辑零改动 |

`shadcn/ui` 本身是 React 的（Radix + Tailwind），Vue 对应物是 `shadcn-vue`（reka-ui + Tailwind）。这个后台的真实资产不是组件库，而是**已经写好的 68 个业务页面**；换组件库等于把这些页面全部重做一遍，收益只是「组件源码可复制」。

所以本次做的是**设计语言层替换**：shadcn 的观感来自
`1px 描边 + 中性灰阶 + 8px 圆角 + 无阴影 + 高密度`，
这些全部可以在 token 层实现，不需要动 DOM 结构。

---

## 2. 三层结构（改动就打这三处）

```
admin/tailwind.config.cjs      ← 工具类与颜色出口（preflight 关闭）
admin/src/assets/styles/var.scss   ← 唯一 token 来源（HSL 通道 + 历史变量别名）
admin/src/assets/styles/index.scss ← Element Plus 全量映射 + 通用布局类
```

### 2.1 `var.scss`：token 单源

保留了全部历史 CSS 变量名（`--green-700`、`--ink`、`--line`、`--paper`、`--radius`、`--shadow`…），
只改值。**这是 68 个页面不改的前提**——它们在 scoped style 里 `var(--ink-2)` 直接引用。

新增 shadcn 标准 token：

| token | 值 | 含义 |
|---|---|---|
| `--background` | `0 0% 98%` | 页面底（zinc-50） |
| `--card` | `0 0% 100%` | 卡片面 |
| `--border` | `240 5.9% 90%` | 描边（zinc-200） |
| `--muted-foreground` | `240 3.8% 46.1%` | 次级文字 |
| `--primary` | `148 40% 30%` | 品牌绿 `#2e6b4a` |
| `--radius-lg/md/sm` | 8 / 6 / 4 px | 圆角阶梯 |

`--shadow` 置成 `0 0 0 0 transparent`：让历史样式里的 `box-shadow: var(--shadow)` 自然失效，
而不是留一堆「纸片阴影」破坏描边体系。

### 2.2 `index.scss`：Element Plus 变量级映射

不改组件模板，全部走 CSS 变量覆盖：`--el-color-primary(-light-3/5/7/8/9 / -dark-2)` 按品牌绿算出完整色阶，
`--el-text-color-*` / `--el-border-color-*` / `--el-fill-color-*` 对齐 zinc，
`--el-border-radius-base: 6px`、`--el-component-size: 32px`、`--el-font-size-base: 13px`。

组件级只用少量规则做「形状」修正：

- 表格：表头 `muted/55` 底、无斑马纹、行高 40、去掉 EP 自带的表格外框线（交给卡片描边）
- 按钮：32px 高 / 6px 圆角 / 500 字重 / 默认按钮白底描边
- 输入：`0 0 0 1px inset` 描边模拟 border，聚焦时 `+3px` 淡环
- 弹窗：18px 内边距 + 1px 描边 + 极轻投影（浮层才允许有阴影）
- 分页：方形描边按钮，选中项品牌绿实底
- 标签：6px 圆角 + 1px 同色描边

### 2.3 Tailwind：只当工具用，不开 preflight

```js
corePlugins: { preflight: false }
```

EP 自带完整重置。Tailwind 的 preflight 会把 `h1~h6` 字号、`button` 背景、`input` 边框全部抹平，
68 个页面的 EP 组件会集体走形。关掉后只保留 utilities。

---

## 3. 布局与共享组件改造（页面调用点零改动）

| 文件 | 改前 | 改后 |
|---|---|---|
| `Sidebar.vue` | 深绿渐变 + 白色半透明菜单 | 白底 + 1px 右描边；选中项 `muted` 底 + 左侧 2px 品牌色指示条 |
| `Topbar.vue` | 面包屑纯文字、铃铛裸图标 | `乡善集 › 页面` 面包屑；搜索做成带 `Ctrl K` 提示的伪输入框；图标按钮描边方形 |
| `BasicLayout.vue` | 侧栏 224 / 收起 66 | 220 / 60，内容区 20px 内边距 |
| `PanelCard.vue` | 靠全局 `.panel` | 全局 `.panel` 改为 1px 描边 + 8px 圆角（**props 与插槽未变，40 处调用无需改动**） |
| `KpiCard.vue` | 实心色块图标 + 衬线数字 + 投影 | 10% 透明底图标（由 `iconBg` 自动派生）+ 无衬线等宽数字 + 描边卡片 |
| `StatusBadge.vue` | 无描边纯色块 | 浅底 + 同色系 1px 描边 + 深色文字（shadcn Badge 观感） |
| `FilterTabs.vue` | 白底浮起 + 阴影 | `muted` 灰底容器 + 选中项白底描边（ToggleGroup 观感） |
| `MobileDrawer.vue` | 衬线标题 + 10px 圆角 | 无衬线 + 6px 圆角 + `muted` 选中态 |

`KpiCard` 的 `tint()` 用 6 位 hex → 10% rgba，所以页面传的 `icon-bg="#2E6B4A"` 这类值不用改。

---

## 4. 图表配色收敛（`src/utils/chartTheme.ts`）

4 个统计页原来各自把 `#A8A294` / `#F0EEE6` / `#E7E1D2` 硬编码在 ECharts option 里，
全局变量改不到它们。现在统一：

```ts
CHART_INK.axis   // '#e4e4e7' 轴线
CHART_INK.label  // '#71717a' 刻度文字（比 --ink-3 深一档，保证图内可读）
CHART_INK.split  // '#f1f1f4' 分隔线
CHART_PALETTE    // ['#2e6b4a','#3e8e5f','#b45309','#2563eb','#7c3aed','#dc2626','#71717a']
alpha(hex, a)    // 面积图渐变用的 rgba
```

> ECharts 走 canvas，读不到 CSS 变量（`getComputedStyle` 拿到的是 `hsl(...)` 字符串，部分系列不认），
> 所以这里用与 `var.scss` 对应的十六进制值，注释里标了对应关系。

---

## 5. 登录页

模板结构未动，只改样式：深绿渐变 → 近黑中性面 + 右下品牌绿微光；
衬线 52px 标语 → 无衬线 40px；橙色渐变 Logo → 品牌绿方圆；
登录卡 20px 圆角 + 重投影 → 8px 圆角 + 1px 描边 + 极轻投影。

---

## 6. 踩到的坑（务必记住）

### 6.1 Tailwind 会把 `class="text-muted"` 生成成近白色

`.text-muted` 是历史语义（次级文字灰），但 Tailwind 按 `theme.colors.muted` 生成同名工具类
`.text-muted { color: hsl(var(--muted)) }`——那是**近白底色**，当文字色用等于白字。
`@tailwind utilities` 在源顺序上更靠后，直接覆盖了历史声明。

现象：订单列表「下单时间」、分页「共 N 条」、商品列表副标题全部看不见。

处理：把 `.text-muted` / `.text-dim` 重新声明到 `@tailwind utilities` **之后**（同优先级靠源顺序胜出），
并在文件里留了醒目注释。以后再有与 Tailwind 语义冲突的历史类名，统一加在那一段。

### 6.2 `admin/dist` 是 gitignored

部署时构建，不要把 `dist` 提交。本地要预览生产包需自己 `npm run build`。

---

## 7. 视觉验证方法（可复用）

`admin/src` 是 hash 路由（`#/order`），用 Chrome DevTools Protocol 截图做逐页目测：

```bash
# 1. 起 mock 模式的 dev server（免后端登录态）
cd admin && VITE_USE_MOCK=true npx vite --port 5199

# 2. 注入会话后逐页截图（脚本在临时目录，可按需重建）
node shot.mjs http://127.0.0.1:5199 ./shots /dashboard /order /goods /farmer
```

要点（都是实际踩过的）：
- 路由是 hash 模式，URL 必须写成 `/#/order`，否则 SPA 不跳转
- Git Bash 会把 `/order` 参数转成 Windows 路径，需 `export MSYS2_ARG_CONV_EXCL='*'`
- 登录页要 `localStorage.clear()` 后再访问，否则守卫直接跳工作台

---

## 8. 已知取舍 / 后续

| 项 | 现状 | 建议 |
|---|---|---|
| 暗色模式 | 未做 | token 已经是 HSL 通道结构，加一套 `.dark` 覆盖即可，无需改组件 |
| `el-table` 宽表 | 列多时靠横向滚动，最右列被卡片边缘裁切 | 给常用宽表指定 `min-width` 合计或固定操作列 |
| 移动端 | 侧栏抽屉化，已适配 | 表格在窄屏仍需横滚，可后续做卡片化列表 |
| 图标 | 仍用 `@element-plus/icons-vue` | 与 lucide（shadcn 默认）线性风格接近，可保留 |

# 乡善集 · 运营管理平台（admin-web）

> 乡村振兴公益项目 · 残疾人农副产品销售 —— 运营端 Web 中后台。
> 设计文档见 [乡善集-运营端开发设计文档.md](./乡善集-运营端开发设计文档.md)。

## 技术栈

Vue 3 + Vite + TypeScript + Element Plus + Pinia + Vue Router 4 + ECharts 5.5.1 + Axios

## 快速开始

```bash
npm install
npm run dev        # 启动开发服务（默认 http://localhost:5173）
npm run build      # 类型检查 + 生产构建
npm run preview    # 预览构建产物
```

> Windows 下若 `npm` 被执行策略拦截，请改用 `npm.cmd`。

## 演示账号（Mock 模式）

`.env.development` 中 `VITE_USE_MOCK=true` 时**无需后端**即可走通全流程。

> **当前默认已是真实后端**：`.env.development` / `.env.production` 均置 `VITE_USE_MOCK=false`，
> 接口由同仓库 [`../server`](../server/README.md) 提供（`/api/admin/*` 全量实现）。
> 启动方式二选一：
> - 免构建：`npm.cmd run build` 后由后端托管，直接访问 `http://127.0.0.1:8080/`；
> - 开发模式：`npm.cmd run dev` → `http://localhost:5173`（vite proxy `/api` → `localhost:8080`）。
> 需要离线演示时把 `VITE_USE_MOCK` 改回 `true`。

| 账号 | 密码 | 角色 | 说明 |
| --- | --- | --- | --- |
| `superadmin` | `123456` | 超级管理员 | 账号密码一步登录；拥有全部权限 |
| `merchant9` | `123456` | 商家（AU） | 赵大叔果园·社区直供点；登录后进商家工作台，数据域只剩这家店 |
| `operator` | `123456` | 运营专员 | 平台内部岗位，权限子集，用于验证菜单/按钮级权限过滤 |
| `auditor` | `123456` | 农户审核员 | 平台内部岗位，仅农户审核相关权限 |

> 演示账号只保留「超管 + 商家」两个入口（登录页演示标签同此口径）；`operator` / `auditor` 是回归脚本的越权对照组，登录页不展示。
>
> ⚠️ **生产部署必须先改掉这些默认密码**：服务端启动自检发现仍是默认密码会拒绝启动。
> `node tools/reset_admin_password.js --list` 列出账号，`--account <账号> --password-stdin --apply` 改密。

## 演示路径

1. 用 `superadmin / 123456` 直接登录
2. 工作台：KPI、销售趋势（双 Y 轴）、品类占比、待办（可跳转）、最新订单
3. 商品管理：分类/状态筛选、新增/编辑（规格模板 + SKU 批量维护 + 图片）、上下架（二次确认）
4. 订单管理：状态 + 时间筛选、发货（幂等）、催付（同单最多 2 次）、售后处理
5. 农户管理：三统计卡、认证通过/驳回（驳回原因必填）、材料查看（写访问日志）、导出名单
6. 助残专区：Banner 跳转类型与投放时间窗、内容一级审核（提交人不可自审）→ 发布
7. 数据统计：4 KPI + 4 图表，点击品类/农户可下钻
8. 结算管理：T+1 结算单、欠款批量抵扣、导出、标记已结算
9. 履约管理：全国快递接单即发货（快递公司 + 运单号双必填，缺一 40002）、看板、门店履约能力
10. 分销佣金：单轨口径台账（已解冻 = 折爱心值不发现金）、份额角色列、受益人 Top
11. 分账参数配置：三层就近生效（全局/品类/单品）、selfShare/referrer 联动补 100%、佣金池 ≤ 推广员科目实时提示、试算改前→改后（防抖 400ms）、版本历史与回滚
12. 结算对账：快照状态 Tab（挂起行标黄）、详情命中链可视化（L1→L2→L3 各层字段贡献）、商家台账 MSR 回冲标记与应收合计
13. 爱心值台账：校验卡（账实相符/不平明细）、账户恒等式标记、流水 ± 爱心值与逐笔余额
14. 爱心值兑换单：待打款置顶、打款二次确认（不可撤销）、拒绝原因必填（原样给 C 端）、40077 已处理拦截；打款/拒绝按钮仅超管（fund:love:exchange）
15. 系统：角色管理（三级权限树）、账号管理、操作日志 / 材料访问记录

用 `operator` 登录可对比菜单与按钮的权限差异。

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `VITE_USE_MOCK` | `true` 走内置 Mock 数据层；`false` 走真实后端 |
| `VITE_API_BASE` | 接口前缀，默认 `/api`（`vite.config.ts` 中代理到服务端） |

接后端：将 `VITE_USE_MOCK` 置为 `false`，并把 `vite.config.ts` 的 proxy target 指向服务端地址。

## 界面截图核对

`ui-shots/` 是用 CDP 驱动无头 Chrome、登录真实后端（**MySQL 存储**）后逐页截取的界面
（工作台 / 订单 / 农户 / 商品 / 结算 / 操作日志），生成命令见 [`../server/tools/ui_check.js`](../server/tools/ui_check.js)。

## 目录结构

```
src/
├── api/          # 接口封装（按模块）
├── assets/styles # 设计 Token 与全局样式
├── components/   # KpiCard / PanelCard / ChartBox / PermissionTree / SkuEditor ...
├── config/       # constants.ts（订单状态机、权限码、阈值）· menu.ts
├── directives/   # v-perm 按钮级权限
├── layouts/      # Sidebar / Topbar / MobileDrawer
├── mock/         # Mock 数据层（seed + 路由表），单一开关切换
├── router/       # 路由表 + 权限守卫
├── store/        # user / permission / dict / app
├── utils/        # request / money / date / mask / permission / export
└── views/        # login / dashboard / goods / order / farmer / charity / stats / settlement / message / system
```

## 关键约定

- **金额一律以「分」（int）传输与计算**，前端仅做展示格式化。
- **权限只是体验，安全边界在服务端**：前端隐藏按钮，服务端必须二次校验（主文档 C-2）。
- **脱敏硬要求**：买家姓名/电话、农户身份证/残疾证在列表与详情一律脱敏。
- **审计**：关键操作写 `operation_log`；查看认证材料写 `material_access_log`（只 INSERT）。
- Mock 数据存于 `localStorage`（key：`xiangzhu_admin__mock_db`），刷新不丢；清空该键即可重置演示数据。

# P2-11 管理员端权限/403 与 typecheck 证据（2026-12-31）

## 代码

- `admin/src/router/guard.ts`：商家访问平台页时重定向；商家页无权限走 `/403`
- `admin/src/utils/request.ts`：HTTP 401/403 非 2xx 解析处理
- `admin/src/views/error/403.vue`：403 页面

## CI 证据

- run 52879150847：五 job success
- 运营端构建 job：`npm run build`（vue-tsc typecheck + vite build）成功
- 运营端 Playwright 冒烟 job：登录/商品/媒体等 19 项成功
- P2-09 保存双击回归（run 52888124254）：同一保存按钮连点两次，只发 1 次 `/api/admin/goods/save`；五 job success

## 说明

- P2-11 的“编辑路由权限/403 处理 + admin typecheck”已有真实 CI 结果。
- 本轮未新增 UI 403 交互专项脚本；如需更细的 403 页面点击回归，作为后续增强。

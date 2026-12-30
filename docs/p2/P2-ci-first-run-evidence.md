# P2 CI 首次真实运行证据（GitHub Actions 镜像仓库）

## 仓库与触发

- Gitee：https://gitee.com/xing-web/agricultural--product
- GitHub Actions 镜像：https://github.com/xingxing-AI-WEB/agricultural--product-ci
- 分支：`fix/p2-closeout`（镜像分支 `p2-ci`）
- GitHub PR：https://github.com/xingxing-AI-WEB/agricultural--product-ci/pull/1
- Gitee MR 审计评论：https://gitee.com/xing-web/agricultural--product/pulls/1#note_53462005
- **代码验证 SHA：`5e5ae82`**（GitHub Actions 成功 run 的对象）
- **`cdecf2d` 仅文档归档**：`git diff 5e5ae82..cdecf2d` 只改 `docs/p2/**`（台账、路由分类、CI 日志/artifact 归档），不含代码或 workflow；后续因日志脱敏重写文档提交，分支头哈希会变化，但代码验证 SHA 仍以 `5e5ae82` 为准。
- 成功 run：
  - pull_request：https://github.com/xingxing-AI-WEB/agricultural--product-ci/actions/runs/52493145546
  - push：https://github.com/xingxing-AI-WEB/agricultural--product-ci/actions/runs/52493139274
  - 闸门增量代码验证（b56db24）：https://github.com/xingxing-AI-WEB/agricultural--product-ci/actions/runs/52653204894
  - secrets 化验证（af3dbd0）：https://github.com/xingxing-AI-WEB/agricultural--product-ci/actions/runs/52659502868

## 轮次记录（失败/修复/通过均保留）

| 轮次 | 提交 | run | 结果 | 失败与修复 |
|---|---|---|---|---|
| 1 | c9c2dbe | 52478757251 / 52478750259 | cancelled | backend/admin/image 成功；backend-mysql 因 DB_NAME=`xiangzhu_ci` 被 `smoke_mysql.js` 的 `_smoke` 护栏拒绝；admin-ui 因旧 `.demo-list .tag` 选择器 15s 超时且异常未关闭浏览器导致挂起。日志：`docs/p2/ci-runs/run-52478757251/` |
| 2 | ae97ebf | 52491496534 / 52491489800 | failure | backend-mysql 仅在「备份恢复演练」失败：CI mysqldump 带 `CREATE DATABASE/USE`，恢复落回源库，临时库表数=0；admin-ui 失败：旧脚本按 `el-input-number` 找输入（当前为 `el-input`）、`page.evaluate` 多参数、分类必填、商家列表无归属列。日志：`docs/p2/ci-runs/run-52491496534/` |
| 3 | f5f82ed | 52492500285 / 52492492327 | failure | backend/admin/backend-mysql/image 成功；admin-ui 保存失败：商品图必填但未上传，且 hash 检查把 `/goods/edit` 误判为成功。日志：`docs/p2/ci-runs/run-52492500285/` |
| 4 | 5e5ae82 | 52493145546 / 52493139274 | **success** | backend / admin / backend-mysql / admin-ui / image 全部成功。日志与 artifact：`docs/p2/ci-runs/run-52493145546/`、`docs/p2/ci-runs/run-52493139274/` |
| 5 | b56db24 | 52653204894 / 52653199052 | **success** | 新增 requestGate/uploadGate 累计 rejected/exceptions 与 ops_monitor 闸门告警；backend/admin/backend-mysql/admin-ui/image 全绿。日志/artifact：`docs/p2/ci-runs/run-52653204894/` |
| 6 | 4a7adb8 | 52659385360 | failure（workflow 无效） | 将测试环境变量改为 `secrets` 后，`services.options` 中引用 secret 使 workflow 校验失败；已移除 health-cmd 的 secret 表达式 |
| 7 | af3dbd0 | 52659502868 / 52659496432 | **success** | workflow 使用 GitHub Actions secrets；五个 job 全绿；日志中 `XZ_JWT_SECRET`/`VITE_DEMO_PASSWORD` 显示 `***`，无明文。按归档政策只保留摘要：`docs/p2/ci-runs/run-52659502868/summary.md` |

## 首次成功运行的关键证据

- 后端：116 项 smoke、CORS/材料清理、`verify_gate_observability`、`verify_driver_contract`、支付/退款 21 项、物流 6 项、`verify_daemon_lock` 全部通过。
- MySQL：`smoke`、`smoke:consistency`（禁止 SKIP）、`smoke:mysql`、`verify_driver_contract`（含 MySQL 唯一索引断言）、`verify_backup_restore` 通过；恢复演练输出 `表=72 管理员=6 商品=31`。
- 运营端 UI：Playwright 真实登录/新增商品/上传图片/上下架/删除，19 项全部通过。
- 路由覆盖 artifact：`298/342（87.1%）`；未覆盖 44 条见 `docs/p2/P2-30-uncovered-routes.md`。
- 镜像构建成功。

## 证据归档

- `docs/p2/ci-runs/run-52493145546/run-logs/`：各 job 文本日志（**已脱敏**；原始 zip 因含 CI 环境变量明文已不入库）
- `docs/p2/ci-runs/run-52493145546/artifact-route-coverage/route-coverage.json`
- `docs/p2/ci-runs/run-52493145546/artifact-admin-ui-smoke-logs/`
- `docs/p2/ci-runs/run-52493145546/jobs.json`
- 同样结构见 `run-52493139274/`
- 失败轮次文本日志同样已脱敏：`run-52478757251/`、`run-52491496534/`、`run-52492500285/`
- 增量 run 日志：`run-52653204894/`（已脱敏）
- secrets 化 run 仅保留摘要：`run-52659502868/summary.md`（全量日志不入库；日志验证 `XZ_JWT_SECRET`/`VITE_DEMO_PASSWORD` 为 `***`）

## 未解决/未关闭项

- P2-24/P2-25：b56db24 增加 requestGate/uploadGate 累计 rejected/exceptions 与 ops_monitor 闸门告警（排队/拒绝/异常可区分；累计不重复刷屏），`verify_gate_alerts` 通过并进入 CI；已满足“告警可见”口径。
- P2-07 / P2-28 / P2-31 / P2-33：仍阻塞，原因分别见各自状态文件。
- 日志脱敏：`docs/p2/ci-runs/**` 中环境变量明文已替换为 `***`，原始 zip 已移除（避免未脱敏副本）；总计约 2.8MB。

# P2 CI 平台首跑：阻塞审计与所需输入

> 状态更新：该阻塞已解除。GitHub Actions 镜像仓库已完成 5 个 job 首轮/增量运行，最新证据见 `docs/p2/P2-ci-first-run-evidence.md`；本文件保留为当时阻塞审计记录。

**结论：当前无法真实触发远程 CI；所有“待 CI 首跑”项保持进行中，未标记关闭。**

## 已确认事实

- `git remote -v`：`origin` 仅指向 `https://gitee.com/xing-web/agricultural--product.git`。
- 仓库 CI 配置只有 `.github/workflows/ci.yml`，没有 GitHub remote、GitHub Actions 运行记录。
- `.gitee/` 只有 Issue/PR 模板，没有 Gitee Go 流水线配置。
- 远端 `fix/p2-closeout` 已更新到本地提交 `e3a88a1`（`git ls-remote` 核验）。
- 已创建 MR #1：https://gitee.com/xing-web/agricultural--product/pulls/1（head `fix/p2-closeout` → base `master`）。
- Gitee Go 页面（https://gitee.com/xing-web/agricultural--product/gitee_go/pipelines）显示“开通 Gitee Go”，并说明“Gitee Go 为增值服务，计费方式为预付费，按构建时长购买”；当前仓库未开通 Gitee Go，无法创建/触发流水线。
- 远端仓库只有 `.github/workflows/ci.yml`，没有 Gitee Go 流水线文件。
- 远端 `master` 比本地分支基点前进 37 个提交（`HEAD...origin/master` = 37/0）。
- **平台决定：选择 Gitee Go（与现有 Gitee remote 一致）；但需仓库管理员开通该付费服务。GitHub Actions 当前无 remote 不可触发。**

## 结论

- 现有 `.github/workflows/ci.yml` **不能**作为“已进入 CI”的证据。
- 本机所有测试结果只能作为本地记录；P2-24/25、P2-37、P2-30、P2-04、P2-32 等仍为“进行中（待 CI 首跑）”。
- 远端分支与 MR #1 已创建，但仓库未开通 Gitee Go，无法创建/触发流水线，也不能伪造首跑结果。

## 所需人工输入（已选择 Gitee Go）

1. **开通 Gitee Go**：仓库管理员在 Gitee 仓库的“流水线 → 开通 Gitee Go”完成开通/付费；这是当前阻塞 CI 首跑的直接原因。
2. 开通后按 Gitee Go YAML 规范迁移 backend/admin/backend-mysql/admin-ui/image job；需确认 Gitee Go YAML 路径与语法后配置并触发。
3. 备选：提供可写 GitHub remote/镜像仓库与 Actions 权限，或指定另一可用 CI 平台/自建 Runner。

## 所需权限

- 推送到远端分支并创建 PR/MR 的凭据（或由仓库管理员代为推送）。
- CI 平台中执行 job 的 Runner 权限：
  - 允许 Node 子进程（P2-37）；
  - 允许安装 Chromium/Playwright（P2-32）；
  - 允许 MySQL service（backend-mysql）；
  - 允许 Docker build（image，当前本机被 `.docker/buildx/.lock` 权限阻塞）。

## CI 平台确认后的执行顺序

1. 创建 `fix/p2-closeout` 分支并仅提交本批 P2 相关文件，发起 PR/MR。
2. 首跑 backend/admin/backend-mysql/admin-ui/image，下载并归档 job 日志、artifact、失败 trace。
3. P2-30 归档 route-coverage artifact；P2-24/25 归档 health detail 指标；P2-37 归档双进程锁日志；P2-04 归档 JSON/MySQL 契约结果；P2-32 归档 Playwright 日志/截图。
4. 更新 P2 收口台账；仍缺真实包体报告（P2-28）、外部日志/确认（P2-07）、人工审批（P2-31）、微信 Runner（P2-33）的项继续阻塞。

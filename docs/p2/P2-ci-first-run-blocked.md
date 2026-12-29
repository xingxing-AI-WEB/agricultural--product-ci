# P2 CI 平台首跑：阻塞审计与所需输入

**结论：当前无法真实触发远程 CI；所有“待 CI 首跑”项保持进行中，未标记关闭。**

## 已确认事实

- `git remote -v`：`origin` 仅指向 `https://gitee.com/xing-web/agricultural--product.git`。
- 仓库 CI 配置只有 `.github/workflows/ci.yml`，没有 GitHub remote、GitHub Actions 运行记录。
- `.gitee/` 只有 Issue/PR 模板，没有 Gitee Go 流水线配置。
- 已创建本地 `fix/p2-closeout` 分支并提交 `32b2342`（仅本批 P2/P1 相关文件）；远端同名分支仍指向旧提交 `6c92697`。
- 本地提交后尝试 `git -c http.sslBackend=openssl push origin HEAD:refs/heads/fix/p2-closeout` 失败：`could not read Username for 'https://gitee.com'`（`GIT_TERMINAL_PROMPT=0`，无凭据）。
- `git -c http.sslBackend=openssl ls-remote` 可读取远端（说明网络/SSL 可通，但默认 schannel 失败）；远端 `master` 比本地 HEAD 前进 37 个提交（`HEAD...origin/master` = 37/0）。
- `git -c http.sslBackend=openssl push --dry-run` 失败：`could not read Username for 'https://gitee.com'`，当前无推送凭据。
- 远端仓库同样只有 `.github/workflows/ci.yml`，未发现 Gitee Go 流水线文件。
- 环境变量中无 Gitee/GitHub/CI Runner 凭据。
- **平台决定：选择 Gitee Go（与现有 Gitee remote 一致）；GitHub Actions 当前不可触发。**

## 结论

- 现有 `.github/workflows/ci.yml` **不能**作为“已进入 CI”的证据。
- 本机所有测试结果只能作为本地记录；P2-24/25、P2-37、P2-30、P2-04、P2-32 等仍为“进行中（待 CI 首跑）”。
- 在无远程推送凭据/无可用 CI 平台前，无法创建 PR/MR 或触发 job，不能伪造首跑结果。

## 所需人工输入（已选择 Gitee Go）

1. **使用 Gitee Go（已决定）**：需要仓库管理员启用 Gitee Go，并提供一个可推送分支/创建 PR 的 Gitee 凭据（或由管理员代为推送 `fix/p2-closeout` 分支）；需确认 Gitee Go YAML 路径与语法后迁移 job。
2. 备选：提供可写 GitHub remote/镜像仓库与 Actions 权限，或指定另一可用 CI 平台/自建 Runner。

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

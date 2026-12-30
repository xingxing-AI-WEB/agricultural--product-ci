# P2 CI 归档政策（2026-12-30 起）

为避免仓库体积持续增长，并避免把 CI 日志中的测试环境变量/凭据明文带入 Git：

## 每次 CI 只保留

- run 元数据：run id、event、branch、head SHA、五个 job 状态、run/PR 链接
- 脱敏摘要：通过/失败步骤、关键断言摘要、失败原因
- artifact 关键 JSON：如 `route-coverage.json`（不含密钥）
- 校验和：`sha256sum` / `sha256` 摘要
- 链接：GitHub Actions run URL、Gitee MR 评论、Gitee MR URL

## 不再入库

- 原始 `run-logs.zip`、artifact zip、全量 job 文本日志
- 未脱敏的环境变量块（`XZ_JWT_SECRET`、`DB_PASSWORD`、`VITE_DEMO_PASSWORD`、`MYSQL_ROOT_PASSWORD` 等）
- token、私钥、连接串、真实个人信息

## 失败场景

- 仅当排障必需时，保留**脱敏后的**失败步骤摘录，并在提交说明中注明来源 run 与脱敏方式
- 禁止把原始日志 zip 直接提交；禁止用“本地通过”替代真实 run 链接

## 当前历史归档

- 现有 `docs/p2/ci-runs/**` 已脱敏并移除 zip（约 2.8MB），作为首轮/增量审计证据保留
- 后续 run 仅按本政策保存摘要/校验和/链接，不重复追加全量日志

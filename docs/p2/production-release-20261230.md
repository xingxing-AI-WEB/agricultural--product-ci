# 生产发布与运行证据（2026-12-30）

## 发布版本

- 生产部署 SHA：`9b23c40`
- 旧版本：`locals-2026-12-14(qa-fixes, dist=1132)`
- `DEPLOYED_COMMIT`：`9b23c40 (dist=1134)`
- 部署前备份：`/root/xiangzhu-deploy-backups/20261230_162729/`

## 部署执行

- 命令：`DEPLOY_SHA=9b23c40 bash /tmp/xz-deploy-7607f0b.sh`
- 结果：成功
- 健康检查：第 1 次 `/api/health` => 200
- PM2：`xiangzhu-server` online
- 部署后 `production_preflight`：PASS
- 部署后 `nginx -t`：PASS
- 迁移后 `migrate_all --dry-run`：0 pending
- 权限码检查：72 个合法权限码，0 失效

日志：`.scratch/prod-deploy-9b23c40.log`

## 备份恢复

- 备份 SQL：`/root/xiangzhu-deploy-backups/20261230_162729/db/xiangzhu_youxuan-20261230-162732.sql`
- 恢复演练：`恢复演练通过：xz_restore_1798620858021 表=72 管理员=4 商品=1`
- 日志：`.scratch/prod-restore-9b23c40.log`

## 生产配置与观测

- `XZ_CORS_ORIGINS=https://xsj.xingxingjob.com`（CORS 已实测）
- `XZ_ALERT_WEBHOOK` 已配置（钉钉，值不回显）；真实发送成功
- `XZ_ALERT_FORMAT=dingtalk`
- `XZ_SEED_DRIFT_IGNORE=merchant1,merchant2`
- `XZ_HEALTH_TOKEN` 已配置（值不回显）
- `xiangzhu-monitor` PM2 常驻，目标 `/api/health/detail`
- 监控日志包含 RSS、容量、快照行数、分片目录、gates
- Nginx 日志轮转保留 30 天

证据：

- `.scratch/prod-webhook-test.log`
- `.scratch/prod-monitor-detail.log`
- `.scratch/prod-nginx-logrotate.log`

## 回滚演练

- 旧代码包：`/root/xiangzhu-deploy-backups/20261230_144316/code.tgz`
- 旧代码 + 部署前备份库在临时库、端口 18080 启动，健康检查 200
- 生产未执行在线切换；临时库/进程已清理
- 证据：`.scratch/prod-rollback-rehearsal.log`

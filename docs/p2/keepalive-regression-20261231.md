# P2-17 keepalive detail memoryMB 实跑（2026-12-31）

## 环境

- 本地临时 JSON 数据，端口 `18081`，不接触生产进程/生产库
- `XZ_HEALTH_TOKEN=keepalive-test-token`
- `KA_MAX_RSS_MB=1`（刻意触发内存告警）
- `KA_INTERVAL_MS=1000`

## 结果

- keepalive 启动成功，子进程健康检查 200
- `/api/health/detail` 带 token 请求返回 **200**
- keepalive 日志出现内存读取与判定：

```text
RSS 过高 73MB / 1MB (1/3)
RSS 过高 72MB / 1MB (2/3)
RSS 过高 74MB / 1MB (3/3)
连续高内存，判定可能泄漏，杀掉进程重启
```

- 重启后服务恢复，日志出现“服务已恢复正常”
- 结束后已杀掉 keepalive 与 18081 子进程

## 说明

- 该验证仅本地执行，避免影响生产 `xiangzhu-server` / `xiangzhu-monitor`。
- 生产常驻由 PM2 管理；keepalive 读取 `/api/health/detail` 的 memoryMB 逻辑已实跑。

本地日志：`.scratch/keepalive-test/keepalive-out.log`

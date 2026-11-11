# 后端稳定性与账号恢复

## 已定位的挂起原因

1. 每个 API 请求都会串行读取几十张 MySQL 表，构造完整业务快照。突发并发会占满连接池，健康检查也随之排队。
2. 密码校验使用同步 `scrypt`，并发登录会阻塞 Node 事件循环。
3. `start-all.bat` 原来直接裸启动 Node，没有进程守护。进程退出或假死后不会自动恢复。

## 已实施

- GET 请求快照增加 1 秒单航班缓存；写入请求绕过缓存，提交后立即失效。
- API 并发闸门默认最多 24 个在途请求，超出后排队，队列超时返回“服务繁忙”。
- 登录密码哈希改为异步 `scrypt`，不再阻塞事件循环。
- HTTP 请求、Header、Socket 增加明确超时。
- `npm run keepalive` 负责进程退出重启、健康检查恢复和持续高 RSS 重启。
- `start-all.bat` 已改为通过 keepalive 启动 MySQL 后端。

## 运维参数

```text
XZ_SNAPSHOT_CACHE_MS=1000
XZ_MAX_ACTIVE_REQUESTS=24
XZ_REQUEST_QUEUE_TIMEOUT_MS=5000
XZ_REQUEST_TIMEOUT_MS=30000
KA_MAX_RSS_MB=900
```

`GET /api/health?fresh=1` 会返回 `snapshotCache` 和 `requestGate`，可以直接观察缓存年龄、在途请求、排队数和峰值。

## 账号恢复

- 连续 5 次密码错误锁定 15 分钟。
- 账号管理列表展示“登录锁定”、失败次数和锁定时间。
- 有账号保存权限的运营可执行“解锁”。
- 只有超级管理员可以“重置密码”，重置会同时解除锁定。
- MFA 失败提示不再输出固定演示码。

## 回归

```powershell
cd server
$env:BASE_URL = 'http://127.0.0.1:8080'
node tools/smoke_stability.js
node tools/smoke_account_security.js
```

稳定性脚本执行 1000 请求、100 并发，默认要求 P95 ≤ 400ms、压测期间健康检查 ≤ 1.5 秒、GC 后 Heap 增长 ≤ 200MB。

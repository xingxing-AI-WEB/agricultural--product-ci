# P2-01 gate 并发压测（2026-12-31）

新增 `server/tools/verify_gate_stress.js` 并接入 CI。

## 场景

- requestGate：`XZ_MAX_ACTIVE_REQUESTS=1`、排队超时 100ms；1 个慢请求 + 2 个排队请求
- staticGate：`XZ_MAX_STATIC_REQUESTS=1`；第二个并发请求被拒绝
- writeLock：JSON 驱动本地串行，第二个请求进入 waiting

## 结果

```text
PASS P2-01: requestGate 排队超时拒绝 / staticGate 超限拒绝 / writeLock 串行 waiting 均通过
```

断言：

- 2 个排队请求按 `50301` 超时拒绝
- requestGate peak=1、active=0、queued=0、rejected 累计
- staticGate peak=1、active=0、rejected 累计
- writeLock active=1、waiting>=1，释放后继续

## CI

- run 52881916766
- 五个 job 全部 success

# P2-07 生产访问日志审计（2026-12-30）

## 数据源

- 生产 Nginx：`/var/log/nginx/access.log*`
- 可读取日志覆盖：2026-12-20 00:02:39 ~ 2026-12-30 16:38:22（北京时间，约 11 天）
- 原始行数：47,011
- 成功解析行数：46,381

## 与 54 条候选对账

候选来源：`docs/p2/P2-07-route-inventory.json`

| 结果 | 数量 |
|---|---:|
| 有命中候选 | 1 |
| 零命中候选 | 53 |
| 候选总数 | 54 |

有命中：

```text
POST /api/mp/track/batch   130 次
```

其余 53 条候选在本次日志窗口内零命中。

## 结论

- 本次审计只覆盖约 11 天，不满足原定“近 30 天”要求。
- 53 条零命中不能直接作为删除依据：可能只是低流量/未触发、回调未发生或日志窗口不足。
- `POST /api/mp/track/batch` 已有生产命中，必须保留。
- 仍需继续收集满 30 天日志，并完成外部合作方/Webhook 归属确认；当前不删除任何路由。
- 结果文件：`docs/p2/P2-07-route-inventory-status.md`、`docs/p2/P2-closeout-ledger.md`。

## 原始证据

本地分析目录：`.scratch/p2-07-logs/`

- `access-all.log`（生产访问日志，仅本地分析，不入库）
- `route-hit-summary.json`
- `analyze-routes.js`

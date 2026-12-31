# P2-31 人工审批申请：run_regression 接入 CI

**状态：人工审批（手动回归）已批准；CI 接入仍待另行确认**

## 本轮人工审批记录（2026-12-30）

- **审批人：** 需求方（用户）
- **审批日期：** 2026-12-30
- **审批结论：** 批准以手动执行 `run_regression.sh` 的结果作为 P2-31 上线证据；本次不要求在 CI 中接入 required job。
- **已执行证据：** `run_regression.sh` 最终 `PASS 82 / FAIL 0`；日志 `server/logs/regression_20261230_104041.log`（SHA-256 `7D334E6357884B7A20FF4B89D4AA1E2EB45F2EDE2A07FE34037C5710DA70CAB2`）。
- **范围说明：** 原始“CI 接入”四个待确认项仍保留为发布后债务；本次批准仅覆盖上线前手动回归执行与结果验收。

## 原始 CI 接入审批（仍待确认）

## 变更范围

将 `run_regression.sh --mysql` 作为 CI job 接入，先以非阻塞观察运行，稳定后再转为 required job。

## 审批关注点

| 项 | 说明 |
|---|---|
| 幂等性 | `run_regression.sh` 使用固定测试库名并在开头做 `--reset --force`；并行 job 可能互相覆盖，需确认 CI 并发策略或改为每次运行独立库名 |
| 外部副作用 | 不调用真实微信/支付宝/物流供应商；`XZ_PAY_MODE=mock`、`DB_DRIVER=json` 段强制 mock；MySQL 段只访问 CI 测试库 |
| Secrets | 只需要 CI MySQL root 测试密码和测试用 `XZ_JWT_SECRET`；不得使用生产凭据。GitHub Actions secrets 需由仓库管理员配置 |
| 失败策略 | 第一周非阻塞观察：失败保留日志/矩阵，不阻断合并；确认稳定后再加 `continue-on-error: false` 并设为 required |
| 产生的数据 | CI MySQL service 临时库 + `server/logs/*.md`/`.log` 报告；需上传 artifact 供审计 |
| 回滚 | 删除 job 或关闭分支保护 required；不影响生产 |

## 待审批人确认

- [ ] 同意 CI 增加 MySQL service + run_regression job
- [ ] 同意测试库命名/并发隔离方案
- [ ] 同意非阻塞观察期（建议 1 周）
- [ ] 同意转为 required job 的条件与责任人

**审批人：** 待填写  
**审批日期：** 待填写  
**审批结论：** 待填写

> 在获得上述人工审批记录前，P2-31 不能标记为完成，也不能修改 CI workflow。

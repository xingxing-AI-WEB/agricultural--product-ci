# P2 收口台账（2026-12-29）

> 口径：只有代码 + 可重复验证记录 + CI/发布/台账入口同时存在，才标记“可关闭”。未满足的明确标记“进行中/阻塞”，不以代码已写冒充关闭。

## 总体状态

| 项 | 状态 | 证据/说明 |
|---|---|---|
| P2-01 | 进行中 | writeLock/静态门/后台边界已落地；无独立 gate 压测报告 |
| P2-02 | 进行中 | Docker 根上下文 + assets 复制；本机 docker build 被 `.docker/buildx/.lock` 权限阻塞，待 CI 首跑 |
| P2-03 | 进行中 | preflight OSS/CDN 域名校验已加；无 preflight 运行记录 |
| P2-04 | 可关闭（待 CI 首跑） | `verify_driver_contract.js` JSON/MySQL 均通过；已加入 CI；生产 JSON 禁止已加 |
| P2-05 | 进行中 | 商家 options 归属校验已加；无专项权限回归记录 |
| P2-06 | 进行中 | 分页上限统一 100；无专项分页契约记录 |
| P2-07 | 阻塞 | 路由候选清单已产出 54 条（与历史 43 不一致）；缺生产访问日志/外部合作方确认，未删除 |
| P2-08 | 进行中 | admin/wx 非 2xx 解析已加；无专项前端回归记录 |
| P2-09 | 进行中 | 保存重入保护已加；无 UI 回归记录 |
| P2-10 | 进行中 | 分页全量加载已加；无大数据列表回归记录 |
| P2-11 | 进行中 | 编辑路由权限/403 处理已加；admin typecheck 通过 |
| P2-12 | 进行中 | 履约请求序号保护已加；无小程序 UI 运行记录 |
| P2-13 | 进行中 | pay-result 恢复轮询/401 处理已加；无小程序 UI 运行记录 |
| P2-14 | 可关闭（待 CI 首跑） | `smoke_payment_refund.js` 21 项通过；已加入 backend CI |
| P2-15 | 可关闭（待 CI 首跑） | `smoke_logistics.js` 6 项通过；preflight KD100 检查已加；已加入 CI |
| P2-16 | 进行中 | deploy 迁移执行器 + npm ci 已加；未在真实/模拟部署执行 |
| P2-17 | 进行中 | keepalive 读取 detail memoryMB；无 keepalive 实跑记录 |
| P2-18 | 进行中 | monitor detail/token 告警 + Compose 更新；无 monitor 运行记录 |
| P2-19 | 可关闭（待 CI 首跑） | 恢复演练脚本实测通过；verify 未登记 exit 1；已加入 MySQL CI |
| P2-20 | 进行中 | Nginx timeout 600s；无 nginx -t/真实上传记录 |
| P2-21 | 进行中 | logger 脱敏实测通过；无 CI 断言入台账 |
| P2-22 | 进行中 | IP 维度限速已加；无多 IP 自动化记录 |
| P2-23 | 进行中 | preflight 禁止 weak escape；无 preflight 运行记录 |
| P2-24 | 可关闭（待 CI 首跑） | staticGate + 流式输出；`verify_gate_observability.js` 通过并进 CI |
| P2-25 | 可关闭（待 CI 首跑） | staticGate/writeLock/fundLock 指标可查询；gate 超时日志；`verify_gate_observability` 通过并进 CI |
| P2-26 | 进行中 | 脱敏字段扩展已加；无自动化字段扫描报告 |
| P2-27 | 进行中 | `check_release_config.js` 通过；未接 CI/发布流程 |
| P2-28 | 阻塞 | 只产出采集方案；无真实微信开发者工具包体报告 |
| P2-29 | 进行中 | fulfill 列表脱敏 + contact 按需 + AU 权限；无专项 PII 回归 |
| P2-30 | 可关闭（待 CI 首跑） | 路由覆盖报告 298/342、CI artifact 已接；hermetic smoke 通过 |
| P2-31 | 阻塞 | 审批申请已建 `docs/p2/P2-31-ci-regression-approval-request.md`；无人工审批记录，未接 CI |
| P2-32 | 进行中 | Playwright 迁移 + CI admin-ui job 已建；本机浏览器安装超时/未运行 |
| P2-37 | 进行中 | 单实例锁、双进程测试脚本已进 CI；本地 spawn EPERM |
| P2-33 | 阻塞 | 策略已定 `docs/p2/P2-33-wx-ui-runner-policy.md`；无微信开发者工具 Runner/运行记录 |
| P2-34 | 进行中 | requestMeta IP 已接；无专项 XFF 回归记录 |
| P2-35 | 进行中 | migrate_all 测试库 apply 通过、dry-run 0；无生产预发执行记录 |
| P2-36 | 进行中 | package scripts 已加；无调用记录 |

## 建议关闭前的最小动作

- 等首次 CI 运行并下载 artifact：P2-14/15/19/30/32；
- 补生产访问日志与外部确认：P2-07；
- 人工审批：P2-31；
- 真实微信开发者工具 Runner / 构建报告：P2-28、P2-33；
- 其余进行中项按每项补充一次可重复测试/运行记录。

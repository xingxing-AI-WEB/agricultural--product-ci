# P2 收口台账（2026-12-30，GitHub Actions 首轮成功）

> 口径：只有代码 + 可重复验证记录 + CI/发布/台账入口同时存在，才标记“可关闭”。未满足的明确标记“进行中/阻塞”，不以代码已写冒充关闭。

## CI 首轮成功证据

- Gitee MR：https://gitee.com/xing-web/agricultural--product/pulls/1
- Gitee MR 审计评论：https://gitee.com/xing-web/agricultural--product/pulls/1#note_53462005
- Gitee MR 审计闭环评论：https://gitee.com/xing-web/agricultural--product/pulls/1#note_53463069
- GitHub Actions 镜像 PR：https://github.com/xingxing-AI-WEB/agricultural--product-ci/pull/1
- **SHA 映射**：首轮 CI 代码验证 SHA=`5e5ae82`；`cdecf2d` 仅文档归档（`git diff 5e5ae82..cdecf2d` 仅 `docs/p2/**`，无代码/workflow）。因归档日志含测试环境变量明文，已脱敏并重写文档历史；后续文档归档均为 docs-only 提交（自 `40d7597` 起）。增量代码 `b56db24`（闸门计数/告警）与 secrets 化 `af3dbd0` 均有成功 CI。
- 成功 run（pull_request）：https://github.com/xingxing-AI-WEB/agricultural--product-ci/actions/runs/52493145546
- 成功 run（push）：https://github.com/xingxing-AI-WEB/agricultural--product-ci/actions/runs/52493139274
- 增量代码成功 run（b56db24）：https://github.com/xingxing-AI-WEB/agricultural--product-ci/actions/runs/52653204894
- secrets 化验证成功 run（af3dbd0）：https://github.com/xingxing-AI-WEB/agricultural--product-ci/actions/runs/52659502868
- 归档日志/artifact：`docs/p2/ci-runs/run-52493145546/`、`run-52493139274/`、`run-52653204894/`；后续按政策仅保留摘要（`run-52659502868/summary.md`）
- 失败轮次与修复记录：`docs/p2/ci-runs/run-52478757251/`（round1）、`run-52491496534/`（round2）、`run-52492500285/`（round3）

## 审计闭环记录（2026-12-30）

- **文档-only 确认**：`git diff --stat b56db24..ec74fd3` 只包含 `docs/p2/**`；`git diff --name-only ... | grep -v '^docs/p2/'` 为空；无代码/workflow 变更，未因该提交重跑 CI。
- **归档脱敏**：`docs/p2/ci-runs/**` 中测试环境变量（JWT 密钥、数据库密码、演示密码、MySQL root 密码、`-p***` 命令行）已替换为 `***`；原始 zip 已移除；当前约 2.8MB。所有发现值均为 CI 测试假值（测试 JWT、测试 DB 密码、演示密码、root 测试密码），未发现真实 token/私钥/连接串/真实个人信息，未做真实凭据轮换。
- **workflow secrets 化**：测试值已配置为 GitHub Actions secrets（`CI_XZ_JWT_SECRET`/`CI_UI_JWT_SECRET`/`CI_DB_PASSWORD`/`CI_MYSQL_ROOT_PASSWORD`/`CI_VITE_DEMO_PASSWORD`），workflow 改为 `${{ secrets.* }}` 引用；`af3dbd0` 成功 run 52659502868 日志中 `XZ_JWT_SECRET`/`VITE_DEMO_PASSWORD` 已显示为 `***`，未出现明文；后续按 `CI-ARCHIVE-POLICY.md` 不再入库全量日志。
- **旧提交可达性**：`git ls-remote` 在 Gitee/GitHub 的 branch/PR refs 中已无 `cdecf2d`；但 Gitee/GitHub commit API 仍可按 SHA 返回该对象（平台对象保留/缓存），故记录为“测试假值、ref 已不可达、平台对象保留”；未发现真实凭据。
- **合并性**：fetch 后 `origin/master` = `8a1c188` 是 `fix/p2-closeout` 的祖先；`git merge-tree --write-tree HEAD origin/master` 无冲突；若 fast-forward 合并，最终合并 SHA 为当前 `fix/p2-closeout` 分支头（docs-only 提交）；代码验证仍以 `af3dbd0`（secrets 化）/`b56db24`（闸门增量）/`5e5ae82`（首轮）为准。
- **P2-24/25 口径**：明确以 `ops_monitor` 告警 + `record.gates` 指标查询替代图形看板，满足“看板/告警”口径；若需求方不接受，可退回进行中并补最小图形看板。
- **P2-07 口径变更**：43 为无历史清单的旧口径，54 为当前静态扫描候选；新验收口径（生产日志 + 外部确认 + 54 候选对账）见 `docs/p2/P2-07-acceptance-change-request.md`，待需求方确认，未确认前继续阻塞。
- **后续 CI 归档**：执行 `docs/p2/CI-ARCHIVE-POLICY.md`，只保留脱敏摘要、校验和、链接与关键 artifact JSON，避免仓库体积持续增长。

## 总体状态

| 项 | 状态 | 证据/说明 |
|---|---|---|
| P2-01 | **完成（CI）** | 新增 `verify_gate_stress.js`：requestGate 排队超时、staticGate 超限拒绝、writeLock JSON 串行 waiting 均通过；run 52881916766 五 job success；证据 `docs/p2/gate-stress-20261231.md` |
| P2-02 | **完成（CI）** | image job 成功（Dockerfile 根上下文/assets）；日志见 run 52493145546 |
| P2-03 | **完成（生产 preflight）** | 生产 `production_preflight.js` PASS（含 OSS/CDN 域名校验）；证据 `docs/p2/production-release-20261230.md` |
| P2-04 | **完成（CI）** | JSON/MySQL `verify_driver_contract` 均通过（空值/空结果/排序/幂等/同键冲突/重复支付/MySQL 唯一索引）；MySQL job 同时跑并发确认收货与并发不超卖 |
| P2-05 | **完成（CI）** | 新增 `verify_merchant_options.js` 并接入 CI；买家被拒 code=40030；run 52876598222 五 job success |
| P2-06 | **完成（CI）** | 新增 `verify_pagination.js` 并接入 CI；pageSize<=100、默认 10、越界页、total 语义全部通过；run 52723240683 |
| P2-07 | 阻塞 | **43/54 口径**：43 来自历史审计（未归档逐条清单/旧快照），54 来自本轮前端调用静态扫描（`docs/p2/P2-07-route-inventory.json`，含上传/回调等候选）；两者都不是删除白名单。2026-12-30 已接入约 11 天生产 Nginx 日志（47,011 行）：1 条命中（`POST /api/mp/track/batch` 130 次），53 条零命中；仍缺满 30 天日志与外部确认，未删除路由 |
| P2-08 | **完成（CI）** | 新增 `wx-app/tools/smoke_request_non2xx.js` 并接入 CI：2xx/403/500 envelope 保留业务码与 message、silent 不弹 toast；admin 由 CI typecheck/build/Playwright 覆盖；run 52882485712 |
| P2-09 | **完成（CI）** | Playwright 商品保存按钮连点两次仅 1 次 `/api/admin/goods/save`；run 52888124254 五 job success |
| P2-10 | 进行中 | 分页全量加载已加；无大数据列表回归记录 |
| P2-11 | **完成（CI admin job）** | CI run 52879150847：admin `vue-tsc`+build 成功，Playwright 冒烟成功；证据 `docs/p2/admin-ui-ci-20261231.md` |
| P2-12 | **完成（CI）** | 新增 `smoke_fulfill_seq.js`：第二次请求先返回后，迟到旧请求不覆盖新结果；run 52887702670 五 job success |
| P2-13 | **完成（CI）** | 新增 `smoke_pay_result.js`：非 401 继续轮询，40101/40400 停止并展示失败态；run 52887390048 五 job success |
| P2-14 | **完成（CI）** | backend job 运行 `smoke_payment_refund`，21 项通过 |
| P2-15 | **完成（CI）** | backend job 运行 `smoke_logistics`，6 项通过；preflight KD100 检查已加 |
| P2-16 | **完成（生产部署）** | 生产 `deploy-remote.sh` 实际执行成功（备份/迁移/npm ci/PM2/健康检查）；证据 `docs/p2/production-release-20261230.md` |
| P2-17 | **完成（本地 keepalive 实跑）** | 临时 JSON/端口 18081 实跑；`/api/health/detail` 200；日志触发 `RSS 过高 73MB / 1MB` 并重启恢复；证据 `docs/p2/keepalive-regression-20261231.md` |
| P2-18 | **完成（生产 monitor）** | `xiangzhu-monitor` PM2 常驻，目标 `/api/health/detail`，日志含 RSS/容量/gates；webhook 已真实发送成功；证据 `docs/p2/production-release-20261230.md` |
| P2-19 | **完成（CI）** | MySQL job `verify_backup_restore` 通过（剥离 mysqldump 库级语句后，表=72/管理员=6/商品=31） |
| P2-20 | **完成（生产修正+真实上传）** | Nginx `proxy_read/send_timeout` 修正为 600s；`nginx -t` PASS；公网 HTTPS 真实上传 1×1 PNG 成功 HTTP 200；证据 `docs/p2/nginx-upload-smoke-20261231.md` |
| P2-21 | **完成（本地专项回归）** | `smoke_logger_redaction` 5 项通过；证据 `docs/p2/security-regression-20261230.md` |
| P2-22 | **完成（CI）** | 新增 `verify_ip_rate_limit.js` 并接入 CI；同 IP 连续失败达阈值返回 40105，异 IP 独立计数；run 52879150847 |
| P2-23 | **完成（生产 preflight）** | 生产 `production_preflight.js` PASS，禁止生产 weak escape；证据 `docs/p2/production-release-20261230.md` |
| P2-24 | **完成（CI）** | `verify_gate_observability` 通过并进入 CI（b56db24 run 52653204894）：staticGate/requestGate/uploadGate 的 active/queued/rejected/exceptions 可查询；`verify_gate_alerts` 验证排队/拒绝/异常可区分；以 ops_monitor 告警 + record.gates 替代图形看板 |
| P2-25 | **完成（CI）** | writeLock/fundLock 的 waiting/timeouts/exceptions 与 requestGate/uploadGate 队列指标可查询；ops_monitor 接入闸门告警并验证可见（`verify_gate_alerts`，累计不重复刷屏）；以告警替代图形看板，按“看板/告警”口径满足 |
| P2-26 | **完成（本地专项回归）** | `smoke_backup_redact` 8 项 + `smoke_audit_redaction` 通过；证据 `docs/p2/security-regression-20261230.md` |
| P2-27 | **完成（本地发布配置检查）** | `check_release_config.js` 通过：env=prod、experience=false、mock.pay=false、HTTPS baseUrl；证据 `docs/p2/security-regression-20261230.md` |
| P2-28 | **完成（真实微信构建）** | 微信开发者工具真实 `preview`/`upload` 成功；包体报告 preview 1,951,158 bytes / upload 1,959,485 bytes；证据 `docs/p2/wechat-build-20261230.md` |
| P2-29 | **完成（本地专项回归）** | `smoke_admin` 81 项（受控 contact/PII 脱敏）、`smoke_merchant_scope` 57 项（AU 权限）、`smoke_audit_redaction` 通过；证据 `docs/p2/security-regression-20261230.md` |
| P2-30 | **完成（CI）** | CI artifact `route-coverage` 298/342（87.1%）；44 条未覆盖分类见 `docs/p2/P2-30-uncovered-routes.md` |
| P2-31 | **完成（人工审批+手动回归）** | 2026-12-30 需求方批准手动 `run_regression.sh` 作为上线证据；`PASS 82 / FAIL 0`；CI required job 接入保留发布后债务 |
| P2-32 | **完成（CI）** | `admin-ui` job 成功：Playwright 真实登录/新增商品/上传图片/上下架/删除 19 项通过；无 puppeteer 依赖；失败日志已归档 |
| P2-33 | **完成（真实构建/预览/上传+核心页冒烟）** | 无 CI Runner 要求；真实构建/预览/上传成功；8 个核心页面 8/8 PASS；证据 `docs/p2/wechat-build-20261230.md` |
| P2-34 | **完成（CI）** | 新增 `verify_xff.js` 并接入 CI；run 52718405523 五 job success；公网直连忽略伪造头/可信代理取最右公网/X-Real-IP/显式信任开关均通过 |
| P2-35 | **完成（生产迁移）** | 生产部署执行迁移，部署后 dry-run 0；部署前备份恢复演练通过；证据 `docs/p2/production-release-20261230.md` |
| P2-36 | **完成（CI 调用）** | CI 实际调用 `npm run smoke`、`npm run smoke:consistency`、`npm run smoke:mysql`、`npm run build`（run 52723240683 五 job success） |
| P2-37 | **完成（CI）** | CI `verify_daemon_lock` 通过：同目录拒绝/不同目录独立/退出后可重启 |

## 未关闭项与下一步

- P2-24/25：已随 b56db24 关闭（闸门计数 + ops_monitor 告警 + `verify_gate_alerts` CI 验证）；无图形看板，按“看板或告警”口径以告警满足。
- P2-07：需近 30 天生产网关/访问日志、合作方回调清单，完成 43/54 对账；未确认前不删路由。
- P2-31 已按“人工审批 + 手动回归”完成；CI required job 接入转为发布后债务。
- P2-28/P2-33 已按真实微信构建、预览/上传与核心页冒烟证据完成。
- 其余进行中项：按各自缺口补专项测试/运行记录后再评估关闭。

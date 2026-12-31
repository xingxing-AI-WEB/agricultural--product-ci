# 安全/脱敏回归记录（2026-12-30）

## 执行环境

- `DB_DRIVER=json`
- `NODE_ENV=test`
- `XZ_PAY_MODE=mock`
- 关闭 OSS/WX 真实依赖
- 测试库/临时数据隔离

## 结果

| 测试 | 结果 |
|---|---|
| `smoke_logger_redaction.js` | 5 项断言通过，exit=0 |
| `smoke_backup_redact.js` | 8 项断言通过，exit=0 |
| `smoke_audit_redaction.js` | 通过，exit=0 |
| `smoke_merchant_scope.js` | 57 项通过，exit=0 |
| `smoke_admin.js` | 81 项断言通过，exit=0 |
| `wx-app/tools/check_release_config.js` | 发布配置检查通过（env=prod，experience=false，mock.pay=false，HTTPS baseUrl） |
| `verify_xff.js` | 通过；已接入 CI（run 52718405523，五 job success） |
| `verify_pagination.js` | 通过；已接入 CI（run 52723240683，五 job success） |
| `verify_merchant_options.js` | 通过；买家访问商家 options 被拒（40030）；已接入 CI（run 52876598222，五 job success） |
| `verify_ip_rate_limit.js` | 通过；同 IP 连续失败达阈值返回 40105，异 IP 独立计数；已接入 CI（run 52879150847，五 job success） |
| `wx-app/tools/smoke_request_non2xx.js` | 通过；wx 2xx/403/500 envelope 解析与 silent 行为；已接入 CI（run 52882485712，五 job success） |
| `wx-app/tools/smoke_pay_result.js` | 通过；非 401 继续轮询，40101/40400 停止并展示失败态；已接入 CI（run 52887390048，五 job success） |
| `wx-app/tools/smoke_fulfill_seq.js` | 通过；履约请求迟到旧响应不覆盖新结果；已接入 CI（run 52887702670，五 job success） |

证据日志：`.scratch/security-regression-20261230.log`

## 覆盖点

- 日志敏感字段脱敏、非敏感 traceId 保留
- 备份按表+列脱敏：手机号/身份证/姓名/地址/openid/收款账号/口令
- 审计日志历史脱敏使用追加覆盖层，原记录不被 UPDATE
- 商家数据域隔离与 AU 权限
- 运营端完整收件信息：详情脱敏、受控接口全量、操作日志
- 发布配置：prod、非体验版、非 mock 支付、HTTPS

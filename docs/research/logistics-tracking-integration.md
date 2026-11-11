# 物流真实信息接入方案

日期：2026-11-10

## 结论

当前业务不建议让商家自由填写任意“快递公司 + 运单号”。推荐分三层处理：

1. **平台先做强格式校验**：固定承运商选项，校验承运商编码、单号长度、字符和承运商规则，直接拦截 `111` 这类明显伪造值。
2. **发货时调用真实物流查询服务**：首选快递100实时查询 API，按承运商编码和运单号查询轨迹。返回轨迹时标记 `verified`；明确“暂无轨迹”时标记 `pending_pickup`，不能标成已核验。
3. **后续接入订阅推送**：进入运输链路后用快递100订阅推送更新轨迹，减少高频轮询和接口成本。

如果要求“平台直接生成唯一官方运单号”，应改用电子面单服务。它比“查询运单号”更强，但需要与快递公司或服务商开通电子面单账号、模板、网点与结算关系，适合作为下一阶段。

## 什么是“真实验证”

必须区分以下五种状态，不能混成一个 `verified`：

| 状态 | 含义 | 平台展示 |
| --- | --- | --- |
| `format_valid` | 单号格式与承运商一致 | 单号格式已校验 |
| `accepted` | 查询供应商已受理，但还没有轨迹 | 物流单号已受理 |
| `pending_pickup` | 承运商暂未查到揽收记录 | 等待快递员揽收 |
| `verified` | 查询服务已返回真实物流事件 | 物流轨迹已核验 |
| `provider_unavailable` | 物流供应商超时或不可用 | 物流轨迹待同步 |

“查不到轨迹”不等于“单号一定伪造”。新面单可能尚未揽收，也可能刚揽收但快递公司尚未回传。因此：

- 格式明显错误：拒绝发货。
- 格式有效但暂无轨迹：默认允许发货并标记 `pending_pickup`，后续自动复查。
- 严格要求揽收后才可发货：开启 `XZ_LOGISTICS_BLOCK_PENDING=true`。
- 物流服务故障：生产建议 `XZ_LOGISTICS_PROVIDER_REQUIRED=true`，失败关闭，不能静默放行。

## 供应商比较

### 快递100

快递100官方“实时快递查询”文档提供按快递公司编码和运单号查询物流轨迹的接口，并要求商户身份、参数和签名：

- 官方实时查询接口文档：<https://api.kuaidi100.com/document/5f0ffb5ebc8da837cbd8aefc>
- 官方订阅推送接口文档：<https://api.kuaidi100.com/document/5f0ffa8f2977d50a94e1023c>
- 官方电子面单产品介绍：<https://api.kuaidi100.com/document/5f0ff6a32977d50a94e10235>
- 官方快递公司编码表：同上实时查询文档“二、快递公司编码”

适配建议：

- 实时查询：平台发货时立即查询一次。
- 订阅推送：发货后订阅该单号，轨迹变化由快递100回调平台，避免每 3 秒轮询。
- 电子面单：只有平台需要统一生成面单时才接入，依赖快递公司账号和面单协议。

价格、套餐和调用额度以快递100官方产品价格与商务合同为准，不能从接口文档推断。

### 聚合数据

聚合数据官方“全球快递查询接口”提供快递跟踪查询，并提供免费测试入口：

- 官方产品与接口页：<https://www.juhe.cn/docs/api/id/43>

适合快速验证或低复杂度项目，但当前平台已经有统一发货服务和后续资金/售后链路，建议将供应商差异封装在 `logistics.js`，不要把某一供应商字段直接散落到订单路由。价格、QPS 和商用授权需以聚合数据官方商务信息为准。

### 微信小程序发货信息管理

微信官方“发货信息管理”主要解决小程序订单向微信侧同步发货信息和物流信息：

- 官方文档：<https://developers.weixin.qq.com/miniprogram/dev/platform-capabilities/business-capabilities/order-shipping/order-shipping.html>

它不是快递公司运单真实性查询服务。不能因为微信侧接收了发货信息，就认为运单号已在承运商系统存在。正确顺序是：

1. 平台校验单号。
2. 物流供应商查询或电子面单生成。
3. 验证通过后更新平台订单。
4. 再同步微信发货信息。

## 本仓库已采用的结构

- `server/src/logistics.js`
  - 承运商归一；
  - 单号格式校验；
  - 快递100实时查询适配器；
  - 验证状态和失败关闭策略。
- `server/src/shipping.js`
  - 运营端和小程序商家版共用唯一发货入口；
  - 先验证，再迁移订单状态；
  - 保存 `verifyStatus`、`verifyProvider`、`verifiedAt` 和查询轨迹。
- `server/.env.example`
  - `XZ_LOGISTICS_VERIFY_MODE=format|query`
  - `XZ_LOGISTICS_PROVIDER=kuaidi100`
  - `KD100_CUSTOMER`、`KD100_KEY`
  - `XZ_LOGISTICS_PROVIDER_REQUIRED`
  - `XZ_LOGISTICS_BLOCK_PENDING`

## 推荐生产配置

有快递100商户凭据后：

```dotenv
XZ_LOGISTICS_VERIFY_MODE=query
XZ_LOGISTICS_PROVIDER=kuaidi100
KD100_CUSTOMER=<快递100 customer>
KD100_KEY=<快递100 key>
XZ_LOGISTICS_PROVIDER_REQUIRED=true
XZ_LOGISTICS_BLOCK_PENDING=false
XZ_LOGISTICS_TIMEOUT_MS=5000
```

`BLOCK_PENDING=false` 的理由是：新面单常在上门揽收前没有轨迹，强制要求必须先有轨迹会导致正常订单无法发货。平台应保存 `pending_pickup`，在 2 小时、12 小时、24 小时分层复查；超过 24 小时仍无轨迹时提醒运营。

## 后续工作

1. 接入快递100订阅推送，收到回调后校验签名、幂等落库并按时间倒序更新轨迹。
2. 建立 `express.lastTrackedAt`、`nextTrackAt`、`pendingAlertedAt` 字段或等价 JSON 字段。
3. 增加运营端“物流异常”列表：超过 24 小时未揽收、轨迹停滞超过 72 小时、疑似虚假单号。
4. 对更正单号保留审计日志，仅允许在尚无真实轨迹或运营审批时修改。
5. 正式上线前向物流供应商确认：商用套餐、QPS、回调重试、数据保存期限、手机号字段要求和个人信息处理条款。

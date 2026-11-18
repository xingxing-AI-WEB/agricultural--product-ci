# 微信支付真实接入方案评审

> 评审日期：2026-11-06
> 决策更新：2026-11-17
> 适用项目：乡善集微信小程序；一个平台、多个农户/门店、平台收取佣金
> 状态：一期 A 直连已落地；待真实商户凭证联调

## 0.1 2026-11-17 决策：先走 A 直连

供货人多为残疾人，普遍没有商户号，也没有精力逐户完成商户进件。当前先采用 A：

- 平台用自己的微信支付普通商户号统一收款，供货人不需要商户号。
- 平台作为销售/代销主体，与供货人签采购或代销协议；确认收货且售后期结束后，平台按 `merchantSettlements` 给供货人结算。
- 退款由平台商户号原路退回，售后责任在平台，平台再按合同向供货人追偿。
- 配置 `WX_PAY_MODE=direct`；门店的 `wechatSubMchid` 一期不参与支付通道选择。
- 平台收付通（B）保留为后续方案，不作为一期上线前提。

一期必须同步解决：平台真实销售主体、二清边界、个人供货的发票/完税方案；不能只是“代收后再手工转付”。

## 0. 2026-11-06 已确认口径

业务已确认按以下方式落地：

- `merchantSettlements` 作为唯一新结算主账；旧 `settlements` 只读保留历史。
- 已支付、未发货订单由用户取消后立即发起原路退款。
- 待收货订单允许发起“未收到货”仅退款；商家审核通过后再提交渠道退款，不要求退货。

实现采用报文中独立支付/通知/退款流水；渠道退款成功前订单不会提前显示“已退款”。

运营端已增加：

- `GET /api/admin/payment/reconcile`：逐单核对订单、支付流水、退款流水与商家结算主账。
- `POST /api/admin/payment/query`：支付回调丢失时主动查单并补记支付。
- `POST /api/admin/payment/refund/query`：退款回调丢失时主动查询渠道退款状态。

## 1. 结论

**一期采用“平台直连商户 + 小程序 JSAPI 支付 + 平台统一结算”。**

- 平台申请微信支付普通商户号，开通 JSAPI 支付，绑定小程序 AppID。
- 配置 `WX_PAY_MODE=direct`，使用 `WX_PAY_MCHID + WX_PAY_APPID` 收款。
- 供货人不需要商户号；平台统一收款、统一退款、按结算单向供货人付款。
- 现有 APIv3 骨架、回调、退款、主动查单和三层对账全部复用。
- 平台收付通（服务商 + 二级商户 + 分账）作为后续规模化方案，见本文第 3–7 节。

微信官方将“平台收付通”定义为基于服务商模式、面向电商行业场景的支付与结算方案；二级商户直接收款，平台可进行账期管理和佣金分账。[平台收付通简介](https://pay.weixin.qq.com/doc/v3/partner/4012086891.md)

## 2. 单一商户直连与收付通的边界

以下三种模式需要明确区分：

| 模式 | 资金路径 | 适用情况 | 对本项目的结论 |
|:--|:--|:--|:--|
| 直连商户 | 所有货款先进入平台商户号，平台再线下打给农户 | 平台自己进货、自己销售，农户只是供货方 | **一期采用**：供货人无需商户号；前提是平台作为真实销售/代销主体，并解决二清与税务 |
| 普通服务商 + 特约商户 | 各二级商户直接收款，但缺少电商冻结/分账编排 | 每个商户有独立小程序/独立收银台，平台只做技术服务 | 可避免平台代收，但当前平台需要统一购物流程、账期和抽佣，能力不完整 |
| 平台收付通 | 货款直接进入各二级商户，平台按规则冻结、分账、解冻 | 多商户电商平台，平台统一交易、管理和抽佣 | **后续目标**：供货人可批量进件为小微商户，资金不入平台池 |

平台收付通官方说明中，合单支付款项分别进入二级商户账户；平台可根据确认收货等业务条件解冻资金并收取佣金。[平台收付通简介](https://pay.weixin.qq.com/doc/v3/partner/4012086891.md)

如果最终无法开通平台收付通，只能退回到“单一法定主体销售”模式：平台或一家合作社作为唯一卖家，与农户建立采购/代销合同并取得对应发票，所有商品页面和资金关系都属于该主体。不要保留“多个独立农户卖货，但平台统一代收后手工打款”的现状。

## 3. 本项目的商户模型

### 一期 A：平台是收款主体

- 平台商户号收款，`shops` 只作为展示/履约/结算核算单元，不要求 `wechatSubMchid`。
- 订单、支付流水、退款流水仍按 `shopId/farmerId` 记账，结算引擎照旧算供货方、平台、推广员三方金额。
- 平台与供货人签采购/代销协议；结算单是平台对供货人的付款依据。
- 商品页可展示“生产者/农户”，但订单销售主体和售后责任必须明确为平台或合作销售主体。

### 后续 B：一店一收款主体

推荐一店一收款主体：

| 项目实体 | 微信支付实体 | 说明 |
|:--|:--|:--|
| `farmers.farmer_id` | 二级商户业务主键 | 农户/合作社与平台内部主体的唯一映射 |
| `shops.shop_id` | 门店展示/履约主体 | 一个农户长期固定一个 `sub_mchid` |
| `admin_users.shop_id` | 商家后台操作范围 | 不直接决定资金收款主体 |
| 商品 `farmer_id + shop_id` | 下单时的二级商户 | 订单创建时快照 `sub_mchid`，后续不能改 |

官方二级商户进件支持企业、个体工商户、小微、个人卖家、政府/事业单位和其他组织。小微商户可凭个人身份证进件；个人卖家要求已持续从事电商经营满 6 个月且累计收入超过 20 万元。小微商户还有日收款额度和信用卡收款限制，初期上线前必须按实际经营规模评估。[二级商户进件](https://pay.weixin.qq.com/doc/v3/partner/4012087137.md)

运营建议：

- 优先让农户加入合作社，以合作社作为二级商户，结算和售后更稳定。
- 小额试点农户可以走“小微”进件，但必须接受额度限制。
- 同一农户只能绑定一个有效的二级商户收款主体。
- 平台不能把多个无营业执照的个人简单合并成一个平台收款商户号后再分钱。

## 4. 开通与资质

> 一期 A 直连只需要平台自己的微信支付普通商户号（民办非企业可用登记证书）+ JSAPI 支付；以下是后续 B 平台收付通的开通步骤。

平台收付通不是普通商户号里的一个开关，接入前需要：

1. 入驻成为微信支付服务商。
2. 在合作工具箱中申请开通“平台收付通”并提交平台资质。
3. 完成平台商户号与小程序 AppID 的绑定。
4. 开通前确认普通服务商模式下没有已入驻或正在入驻流程中的子商户，这是官方的迁移前置条件。
5. 选择手续费承担方。由平台承担时，平台需要给手续费账户预留余额。

上述前置条件来自官方平台接入指引。[平台收付通开通与配置](https://pay.weixin.qq.com/doc/v3/partner/4012086921.md)

平台应当准备：营业执照、平台 ICP、电商经营场景说明、小程序主体和 AppID、服务商商户号、客服与售后规则、隐私政策。具体材料以微信支付审核页面为准。

## 5. 支付主流程

### 5.1 下单

1. 小程序提交订单，服务端重新计算金额、库存、运费和优惠。
2. 服务端创建内部订单和一条支付尝试记录，生成唯一的 `out_trade_no`。
3. 根据 `shopId -> sub_mchid` 确定收款二级商户。
4. 服务端调用平台小程序支付接口：
   - `POST /v3/pay/partner/transactions/jsapi`
   - 必填包含 `sp_appid`、`sp_mchid`、`sub_mchid`、`description`、`out_trade_no`、`notify_url`、`amount`、`payer.sp_openid`。
   - 需要账期控制时传 `settle_info.profit_sharing=true`。
5. 微信返回 `prepay_id`，服务端生成 `timeStamp/nonceStr/package/signType/paySign`。
6. 小程序仅调用 `wx.requestPayment(...)`。

官方小程序支付接口要求 `notify_url` 为外网 HTTPS 地址且不能携带查询参数；订单超过支付截止时间后需要先关单，再用新的商户订单号重新下单。[平台小程序支付](https://pay.weixin.qq.com/doc/v3/partner/4012714911.md)

### 5.2 支付结果

`wx.requestPayment` 的 success 只表示客户端调起成功，**不能作为订单已支付依据**。

服务端必须以支付通知为准：

1. 验证 `Wechatpay-*` 请求头中的时间戳、随机串、签名和序列号。
2. 使用微信支付公钥验证签名。
3. 使用 APIv3 密钥解密通知资源。
4. 校验 `sp_mchid`、`sub_mchid`、`out_trade_no`、金额和币种。
5. 在数据库事务内记录通知事件并更新订单。
6. 通知事件 ID 建唯一键，重复通知直接返回成功。
7. 处理成功返回 HTTP 200；处理失败返回 5xx 让微信重试。

APIv3 使用 SHA256-RSA 非对称签名，并推荐使用微信支付公钥验证应答和回调通知。[APIv3 接口规则](https://pay.weixin.qq.com/doc/v3/merchant/4012081606.md)

### 5.3 主动补偿

- 支付后 30 秒内订单仍未更新，主动查询微信订单。
- 小程序返回后轮询内部订单状态，不轮询微信接口。
- 用户超时未支付：先调用关单接口，再释放本地库存。
- 关单返回 `ORDERPAID`：禁止取消订单，转去查询并补记支付。

## 6. 退款与售后

退款必须走微信退款接口，不能只把本地订单改为“已退款”。

推荐状态：

```text
PENDING
  -> REVIEW_APPROVED
  -> CHANNEL_REFUNDING
  -> REFUNDED

PENDING
  -> REJECTED
```

实现规则：

- `out_refund_no` 全局唯一，与内部售后单一一对应。
- 同意售后只代表审核通过，不能提前写“已退款”。
- 必须等退款通知或主动查询确认 `SUCCESS` 后才完成退款。
- 退款中禁止进行分账、解冻和结算。
- 已分账退款时，先做分账回退，再做用户退款；官方说明平台支持对商户类型接收方发起分账回退。[平台收付通简介](https://pay.weixin.qq.com/doc/v3/partner/4012086891.md)
- 退款成功后在同一事务中回冲商家/农户收益、佣金、爱心值、库存和平台台账。
- 已退款订单不能再次确认收货。

## 7. 分账、佣金与账期

建议把“支付成功”和“可结算”分开：

1. 支付成功：资金进入二级商户并冻结。
2. 商家发货、用户确认收货。
3. 等待 `afterSaleDays` 售后窗口结束。
4. 平台按成交时快照计算平台服务费、推广服务费和供货方金额。
5. 发起分账，平台收取自己的部分。
6. 完结分账，解冻二级商户剩余资金。
7. 写不可变分账流水。

官方说明：

- 需分账订单在下单时打上分账标识。
- 平台可准实时分账，也可延时分账，最长默认冻结 180 天。
- 默认最高分账比例 30%，最终以实际签署的产品配置为准。
- 订单可分账 50 次，每次最多 50 个接收方。
- 平台可通过完结分账解冻未分账资金。

[平台收付通简介](https://pay.weixin.qq.com/doc/v3/partner/4012086891.md)

当前项目中的 `merchantSettlements` 可以保留为“内部分账/结算明细”，但不能替代微信支付的真实资金凭证。最终主账必须以微信支付分账、退款和账单结果为准。

## 8. 数据表建议

不要在 `orders` 一个 JSON 字段里承载所有支付信息。建议新增以下独立表：

### `payment_transactions`

- `id`
- `order_no`
- `attempt_no`
- `sp_mchid`
- `sub_mchid`
- `sp_appid`
- `out_trade_no`，唯一
- `prepay_id`
- `transaction_id`，成功后唯一
- `trade_type`
- `amount_total_fen`
- `payer_openid`
- `trade_state`
- `success_time`
- `created_at/updated_at`

### `payment_notify_events`

- `event_id`，唯一
- `event_type`
- `signature_serial`
- `resource_type`
- `payload_hash`
- `payload_json`
- `processed_at`
- `process_result`

### `refund_transactions`

- `refund_no`
- `out_refund_no`，唯一
- `out_trade_no`
- `transaction_id`
- `amount_fen`
- `status`
- `channel_refund_id`
- `success_time`
- `notify_event_id`

### `profit_sharing_records`

- `transaction_id`
- `out_order_no`
- `receiver_mchid`
- `amount_fen`
- `status`
- `finish_state`
- `raw_result`

`orders` 保留业务状态；支付尝试、回调、退款和分账各自独立留痕。

## 9. 服务端模块边界

建议新增一个隔离的支付适配层：

```text
server/src/payment/
  wechatClient.js      # APIv3 签名、请求、响应验签
  wechatPay.js         # 小程序下单、查询、关单
  wechatRefund.js      # 退款、退款查询
  wechatNotify.js      # 通知验签、解密、幂等
  wechatSettlement.js  # 分账、分账回退、完结
```

业务层只调用统一接口：

```js
createPayment(order)
queryPayment(outTradeNo)
closePayment(outTradeNo)
refund(refundNo)
queryRefund(outRefundNo)
settle(orderNo)
```

不要让 `mp.trade.js` 直接拼接签名逻辑。后续更换服务商或增加支付宝时，订单和售后状态机不需要重写。

APIv3 官方目前明确提供 Java 和 Go 工具库；Node.js 端应基于官方签名规则做薄封装，并为签名、验签和回调解密写独立测试。不要在小程序端保存商户私钥或 APIv3 密钥。[APIv3 接口规则](https://pay.weixin.qq.com/doc/v3/merchant/4012081606.md)

## 10. 必需凭证与配置

服务端环境变量或密钥管理服务保存：

- `WX_PAY_SP_MCHID`：服务商户号
- `WX_PAY_SP_APPID`：平台小程序 AppID
- `WX_PAY_API_V3_KEY`：32 字节 APIv3 密钥
- `WX_PAY_MERCHANT_SERIAL_NO`：商户 API 证书序列号
- `WX_PAY_MERCHANT_PRIVATE_KEY`：商户私钥文件路径
- `WX_PAY_PUBLIC_KEY_ID`：微信支付公钥 ID
- `WX_PAY_PUBLIC_KEY`：微信支付公钥文件路径
- `WX_PAY_NOTIFY_URL`：公网 HTTPS 支付通知地址
- `WX_PAY_REFUND_NOTIFY_URL`：公网 HTTPS 退款通知地址

小程序端只接收一次性支付参数，不接收任何密钥。密钥不得进入 `.env.example` 明文、前端包、日志、Git 或数据库。

## 11. 对账与告警

每日至少执行：

1. 下载微信交易账单、退款账单和资金账单。
2. 与 `payment_transactions/refund_transactions/orders` 按 `out_trade_no/transaction_id/out_refund_no` 对账。
3. 检查“微信成功但本地未支付”“本地已退款但渠道未成功”“分账成功但本地未记账”。
4. 对超过 5 分钟未闭环的支付、退款、分账告警。
5. 保存原始账单文件和校验哈希，不能只保留汇总金额。

核心告警：

- 重复 `out_trade_no`
- 金额不一致
- 回调验签/解密失败
- 回调重试超过 3 次
- 支付成功 60 秒内未更新订单
- 退款申请成功 24 小时未确认
- 分账失败或分账回退失败

## 12. 建议上线顺序

### 阶段 1：A 直连联调（当前）

1. 平台主体申请微信支付普通商户号，开通 JSAPI 支付，绑定小程序 AppID。
2. 配置 `XZ_PAY_MODE=wechat`、`WX_PAY_MODE=direct`、`WX_PAY_MCHID`、`WX_PAY_APPID`、APIv3 密钥/证书/公钥/回调地址。
3. 运行 `node tools/check_wechat_pay_config.js` 和 `node tools/check_wechat_mchids.js`。
4. 0.01 元验证：下单 → 支付 → 回调入账 → 发货/退款 → 退款回调 → 台账回冲。
5. 验证主动查单和运营端结算打款。
6. 同步落地平台与供货人的采购/代销合同、结算单、发票/完税方案。

### 阶段 2：后续 B 收付通

- 开通服务商与平台收付通。
- 供货人批量进件为小微商户，保存 `shopId -> sub_mchid`。
- 补分账/完结/退款回退接口后再切 `WX_PAY_MODE=partner`。
- 按门店灰度，未进件门店继续 A 直连。

### 阶段 3：多商户合单

- 只有业务确认恢复跨店购物车后再做。
- 使用官方合单支付，不能先收进平台再拆分。
- 每笔子订单、子商户、金额、退款都单独留痕。

## 13. 验收底线

1. 客户端支付成功、后台未收到回调时，订单不能直接变成已支付。
2. 同一支付通知重复 10 次，只入账一次。
3. 回调签名错误、金额不一致、`sub_mchid` 不一致均拒绝。
4. 关单返回已支付时，订单不会取消或释放库存。
5. 退款审核通过后，渠道未确认前状态仍是退款中。
6. 退款期间禁止分账和解冻。
7. A 直连：平台是真实销售/代销主体，供货人结算有合同、结算单和付款凭证；后续 B 收付通：每笔货款直接进入对应二级商户，平台不形成代收资金池。
8. 每日账单能对上所有支付、退款和分账。

## 14. 官方来源

- [平台收付通简介与资金模型](https://pay.weixin.qq.com/doc/v3/partner/4012086891.md)
- [平台收付通开通与小程序 AppID 配置](https://pay.weixin.qq.com/doc/v3/partner/4012086921.md)
- [二级商户进件类型与资料要求](https://pay.weixin.qq.com/doc/v3/partner/4012087137.md)
- [平台小程序支付下单接口](https://pay.weixin.qq.com/doc/v3/partner/4012714911.md)
- [APIv3 签名与验签规则](https://pay.weixin.qq.com/doc/v3/merchant/4012081606.md)
- [开发必要参数说明](https://pay.weixin.qq.com/doc/v3/partner/4013080340.md)

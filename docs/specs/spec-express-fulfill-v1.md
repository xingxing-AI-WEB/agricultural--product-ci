# 规格 · 履约方式改造：全国发快递（批次 4）

> 2026-10-27 拍板：配送物流为**自提 + 全国发快递** → 随后口径变更：**删除自提，履约只剩全国发快递**。
> 四项拍板：① 固定运费 + 满额包邮；② 店铺级开关；③ 彻底废弃距离校验；④ 发货必填快递公司 + 运单号。

## 1. 履约模型（唯一方式 = 快递）

- `fulfillType` 枚举值不动：`1` 历史自提（**业务不再认**，防旧 JSON 残留报错用）、`2` 快递、`0` 老路径农产物流（本就与门店履约无关）。
- 新订单 `fulfillType` 只允许 `2`；传 `1` → `40008 自提已下线，请选择快递配送`。
- 状态机复用 0–6：`0 待付款 → 1 待接单 → 2 待收货 → 3 已完成（用户确认收货）`。
- **接单即发货**：`POST /api/admin/fulfill/accept` 必填 `expressCompany` + `expressNo`（缺一 40002），写 `o.express = {company, no, traces:[{已发货}]}`（复用 `orders.express` JSON 列，**不加列**）。理由：拆「接单/发货」两步需要新增状态码，而 0–6 没有中间值；一次动作完成符合人工打单发货的真实流程。
- 不再生成假骑手轨迹（旧代码 accept 时伪造 `{company:'门店配送', no:'PS...'}` 全删）。

## 2. 运费（店铺级，沿用现有字段，语义改「快递费」）

| 字段 | 语义 | 默认 |
|---|---|---|
| `deliveryFeeFen` | 固定快递费（分） | 300 |
| `freeDeliveryFen` | 满额包邮门槛（分），0 = 不设门槛 | 0 |
| `minOrderFen` | 起送门槛（分），0 = 不限 | 0 |

- 自提免运费逻辑删除；所有快递单 `freightAmount = calcDeliveryFee()`，佣金池基数仍**不含运费**（既有口径不动）。
- `deliveryRangeM` / `pickupEnabled` **业务代码不再读**；`shops.pickup_enabled` 列留档不删（未上线，无真实数据）。

## 3. 下单校验（`fulfill.checkFulfill`）

1. 店铺存在且营业中；`deliveryEnabled === 1`（文案改「该店铺不支持快递配送」）。
2. 商品级：`g.fulfillTypes` 非空且不含 `'delivery'` → 拒（空数组 = 不限制）。
3. 起送门槛：`goodsAmountFen < minOrderFen` → 拒。
4. **距离/坐标/范围校验全删**：`geo` 不再进履约链（`shop/list` 附近门店接口保留 geo，不受影响）。

## 4. 删除清单（未上线，无真实历史单，彻底删）

| 项 | 位置 |
|---|---|
| 自提码生成 `genPickupCode`、`pickupStatusText` | `server/src/fulfill.js` |
| `GET /api/mp/order/pickup-code` | `server/src/routes/mp.fulfill.js` |
| C 端动作 `pickup-code` / 自提状态文案分支 | `fulfill.js` `mpActions`/`statusText`、wx-app order-list/order-detail |
| `POST /api/admin/fulfill/verify`、`GET /api/admin/fulfill/pickup-records` | `server/src/routes/admin/fulfill.js` |
| 权限点 `order:fulfill:verify`（label「自提核销」） | `server/src/adminRules.js`；`accept` label 改「快递发货」 |
| `pickupRecords` 集合 | **五处反向**：`sql/schema.sql` 建表、`mysqlStore` to/from、`jsonStore` 初始化、`track.js` COLLECTION_PK、`seed.js` |
| `orders.pickupCode / pickupTime` 字段引用 | `mp.trade.js`、`rules.fulfillView`、mysqlStore（列保留留档） |
| `BIZ.fulfill` 的 `typePickup/pickupFeeFen/pickupCodeLength/deliveryRangeM` | `server/src/config.js`（`TYPE.PICKUP:1` 枚举值保留） |

## 5. 种子与演示数据（改不删，保住订单计数断言）

- 10 号「纯自提点」→ 改普通快递店（`deliveryEnabled: 1`），名字改「农场直供点·金星中路」。
- 全部自提演示单（`fulfillType: 1`）→ 改快递单（`fulfillType: 2`、`distanceM: 0`、去 `pickupCode`、带 `express`）。
- 商品 `fulfillTypes: ['pickup','delivery']` → `['delivery']`；商品文案「门店自提」→「全国快递」。
- 站内消息「自提码 668812…」→ 快递发货文案。

## 6. 接口 delta

| 接口 | 变化 |
|---|---|
| `GET /api/mp/fulfill/options` | `options` 只剩 1 项（type=2 全国快递）；删 `distanceM/distanceText/distanceKnown`；`recommendType` 恒 2 |
| `POST /api/mp/order/create` | `fulfillType` 只认 2；`lng/lat` 不再参与校验；`distanceM` 落 0 |
| `POST /api/admin/fulfill/accept` | 必填 `expressCompany`/`expressNo`；消息「商家已发货」 |
| `GET /api/admin/fulfill/summary` | 删 `pickupPending/pickupDoneToday`、`deliveryRangeM/deliveryRangeText`；店铺行加 `freeDeliveryFen` |
| `GET /api/mp/order/pickup-code`、`POST /api/admin/fulfill/verify`、`GET /api/admin/fulfill/pickup-records` | **删除** |

## 7. C 端文案

- 「配送费」→「快递费」；「商家配送」→「全国快递」；自提词全清（order-confirm / order-detail / order-list / mock）。
- 下单确认页：履约块改**单选项展示**（不再二选一），收货地址必选；不再调 `wx.getLocation`。
- 订单详情：删自提码卡、自提门店卡；`express` 块展示快递公司 + 运单号（可复制）。

## 8. 自测计划

- `smoke_fulfill` 重构：自提全链路段改「快递全链路（含必填单号校验、缺单号 40002、重复发货 40901）」；距离/范围断言删；options 单选项断言；下单传 `fulfillType=1` 拒。
- `smoke_api` / `smoke_admin` / `smoke_community_repair`：种子相关断言跟改（订单计数不变）。
- wx-app：`smoke_mock` / `e2e_backend` / `render_preview`（order-confirm、order-list、order-detail 帧更新）。
- README 计数同步。

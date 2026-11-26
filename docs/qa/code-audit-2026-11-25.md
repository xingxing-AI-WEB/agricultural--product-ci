# 代码审查报告 · 2026-11-25

> 审查范围：本工作区 `C:\Users\EDY\WorkBuddy\2026-10-26-10-14-29\agricultural--product`，HEAD `9003bd6`（2026-10-29）。
> 方式：全量静态阅读（server 69 个 JS / 15,335 行、admin 119 文件、wx-app 274 文件）+ 隔离环境运行时探针复现。
> 上一轮审计文档（`docs/qa/*audit*`、`*summary*`）**未阅读、未引用**，本报告结论全部来自本轮独立取证。
> 证据等级：`静态`=源码可直接确认；`实测`=在 `DB_DRIVER=json` 隔离实例上跑出的真实响应。

---

## 0. 先说结论：工作区与线上是两套代码

| | 本工作区 | 线上服务器 |
|---|---|---|
| HEAD | `9003bd6` 2026-10-29 | `46c0b99` 2026-11-20 |
| server/src JS | 69 个 / 15,335 行 | 129 个 / 38,500 行 |
| 支付 | `payMode: demo`（直改状态） | `XZ_PAY_MODE=wechat`，真实微信支付 |
| 存储 | 本地 MySQL / JSON | MySQL + 阿里云 OSS |
| 业务模块 | 无 `wechatPay.js` `payment.js` `oss.js` `logistics.js` `requestGate.js` `merchantScope.js` `bannedWords.js` … | 全部存在 |

**工作区落后线上 79 个提交**（`git log 9003bd6..2c14c1f` 计数），server 侧差异 245 文件 / +48,390 行。

> ⚠️ 因此「用本工作区代码重新部署」= 把线上回滚到 10 月 29 日，同时删除微信支付、OSS、物流、商家体系。**这不是修复，是重大生产事故。** 部署目标必须先确认（见文末）。

---

## 一、P0 致命（必须阻止上线 / 立即修）

### P0-1 支付是假的：不付钱就能把订单置为已支付
`server/src/routes/mp.trade.js:433-457`

```js
'POST /api/mp/order/pay': { auth: 'mp', handle: function (ctx) {
  if (o.status !== 0) throw bizError(40006, ...);
  o.status = 1;            // ← 无任何支付凭证校验
  o.payTime = Date.now();
  ...
  return { orderNo: o.orderNo, status: o.status, payAmount: o.payAmount, payMode: 'demo' };
}}
```
- 原因：服务端把「用户点击支付」直接等同于「支付成功」，没有 `wx.requestPayment` 的回调验签，也没有商户侧对账。
- 实测：`POST /api/mp/order/pay` → `{"code":0,"status":1,"payMode":"demo"}`，未发生任何资金流动。
- 修复：接入微信支付 v3 JSAPI —— 统一下单拿 `prepay_id` → 返回 `paySign` → 状态只由 `/api/mp/payment/wechat/notify` 验签回调推进（线上 `46c0b99` 已实现，见 `src/payment.js` / `src/wechatPay.js`）。

### P0-2 幂等键未按用户隔离 → 跨用户串单
`server/src/routes/mp.trade.js:286-292`、`409`、`520-537`

```js
if (q.idempotentKey && ctx.d.idempotents[q.idempotentKey]) {   // 全局 map，键不含 userId
  const exist = rules.findOrder(ctx.d.idempotents[q.idempotentKey]);
  if (exist) return { orderNo: exist.orderNo, payAmount: exist.payAmount, ... };
}
```
批量下单更严重 —— 不传 key 时**所有人共用同一个键**：
```js
const g = Object.assign({}, groups[i], {
  idempotentKey: String(ctx.q.idempotentKey || 'batch') + '-' + i,   // 默认 "batch-0"
});
```
- 实测（两个用户）：
  ```
  [A] alice 下单 => no=20261125129357
  [A] bob 同 key 下单 => no=20261125129357 idempotent=true   ← 拿到别人的单号
  [A] bob 订单总数=0
  [C] alice batch => ["20261125900337"]
  [C] bob   batch => ["20261125900337"]                      ← 同上
  ```
- 影响：用户看到「下单成功」但自己的订单列表是空的；若后续 `pay` 用该单号，会因 `userId` 不匹配报 40403（数据不会串账），但**下单链路对用户是断的**，且暴露他人订单号。
- 修复：键改为 `userId + ':' + idempotentKey`；批量路径要求客户端必须传 key，服务端不提供默认值。

### P0-3 收货地址越权（mass assignment）
`server/src/routes/mp.account.js:118-143`

```js
const hit = mine.filter(a => String(a.addressId) === String(addressId))[0];
if (!hit) throw bizError(40405, '地址不存在');
Object.assign(hit, q);        // ← q 里带 userId 就改归属
```
- 实测：alice 保存自己的地址时附带 `userId=bob` →
  ```
  [D] alice 带 userId=bob 保存自己地址 => code=0
  [D] alice 地址数=0，bob 地址数=1
  ```
- 影响：任意登录用户可把自己的（或经 id 猜到的）地址转移到他人名下；反向也可把他人地址抢到自己名下（`mine` 过滤只挡了「改」，没挡「字段注入」）。
- 修复：白名单字段赋值，禁止 `userId` / `addressId` / `isDefault` 之外的字段透传。

### P0-4 农户身份是全局单例，任何用户都能改别人的认证资料
`server/src/rules.js:266-285`、`342-368`；`server/src/drivers/mysqlStore.js:1062`

```js
d.farmerSelf = profileRows.length ? SINGLE_SPECS.farmerSelf.from(profileRows[0]) : seed.farmerSelf;
// farmer_profiles 只读 LIMIT 1，全平台共用一行
```
`mp.farmer.js:37-98` 的 `center` / `cert` / `cert/submit` 全部读写 `ctx.d.farmerSelf`，不校验归属。
- 实测：
  ```
  alice farmerId=1 certStatus=-1
  bob   farmerId=1 certStatus=-1
  bob 提交 farmer1 认证 => code=0
  提交后 alice 看到的 name="BOB-CLAIMED-FARM" certStatus=0
  ```
- 影响：任意买家可冒充/覆盖农户认证资料（含姓名、手机号、残疾类型），而认证材料按合规要求会被运营审核并删除 —— 属于个人信息安全事故面。
- 修复：`farmer_profiles` 按 `user_id` 主键归属，`store.load().farmerSelf` 改为按当前 `ctx.user.userId` 解析；无认领记录时返回空档案而不是全局种子。

### P0-5 SKU 与商品不校验归属 → 价格/名称/库存串配
`server/src/routes/mp.trade.js:308-345`（`order/create` 同 `quote`）

```js
const g   = rules.findGoods(it.goodsId);   // 各查各的
const sku = rules.findSku(it.skuId);
if (!g || !sku || g.status !== 1) throw ...;   // 没有 sku.goodsId === g.goodsId 校验
items.push({ price: sku.price, ... });          // 用 A 的商品 + B 的价格
```
- 实测：
  ```
  用 A=1(价 1280) 配 B 的 skuId=201(B 价 890)
  => code=0 payAmount=1190 freight=300
  订单实际明细：[{"goodsId":1,"skuId":201,"goodsName":"高山有机番茄 3斤装","spec":"2斤装","price":890}]
  下单后 A 总库存=355（原应有扣减）；B 的 sku 库存=201:239
  ```
- 影响：可以「高价商品名 + 低价 SKU 价」组合下单；库存扣的两头（`skus.stock` 按 skuId、`goods.stock` 按 goodsId）落在不同商品上，造成一侧超卖、一侧虚扣。
- 修复：`if (Number(sku.goodsId) !== Number(g.goodsId)) throw bizError(40004, '商品规格不匹配')`，并同步修 `quote` 与 `batch-create`。

### P0-6 门店费率封顶把门店编辑彻底锁死
`server/src/routes/admin/shop.js:61-67`、`307-312`

```js
function totalRateBp(d, shop) {
  const platform = Math.round(Number(shop.platformRate || 0) * 10000);
  const dist = promoterBpOf(d) === null ? 0 : promoterBpOf(d);   // 推广员科目整层加进来
  ...
}
if (totalBp > MAX_TOTAL_RATE_BP /* 1000 = 10% */) throw bizError(42301, ...);
```
- 实测（先按建议值配好三科目 70/10/20）：
  ```
  save cfg => code=0
  shop save (platformRate 0.06) => 42301 费率合计超过封顶 10%（当前 26.00%）
  shop save (platformRate 0)    => 42301 费率合计超过封顶 10%（当前 20.00%）
  ```
- 影响：只要推广员科目 ≥10%，**任何门店都无法新建/编辑**（含 platformRate=0 也一样）。种子店铺 platformRate 0.06 使其恒为 26%。
- 修复：封顶只应约束「平台费 + 代理返点」（分销佣金是另一科目，已在三科目里校验合计 100%）；或将上限改为可配并纳入 settlementConfig。

### P0-7 超级管理员数量上限可绕过
`server/src/routes/admin/system.js:64-78`（`role/assign` 无上限校验）vs `99-160`（`admin/save` 有）

- 实测：
  ```
  assign ... => code=0 | 启用超管数=2（上限 2）
  assign ... => code=0 | 启用超管数=3（上限 2）
  assign ... => code=0 | 启用超管数=4（上限 2）
  ```
- 影响：`SUPER_ADMIN_LIMIT=2` 的设计控制（高危账号最小化）形同虚设；配合 P1-1 的默认弱口令可直接批量造超管。
- 修复：`role/assign` 内加同样的 `willSuper && !wasSuper && superCount >= LIMIT` 校验。

### P0-8 台账人工冲正用 `length+1` 生成主键 → 可覆盖历史分录
`server/src/routes/admin/finance.js:266-287`

```js
var newId = ledger.length + 1;      // 不是 max(id)+1
```
而 MySQL 驱动写入是 **upsert**（`mysqlStore.js:writeEntity` → `ON DUPLICATE KEY UPDATE`）。平台台账号称「只增不删」，一旦历史 id 不连续（导入、回冲、修复脚本都会造成空洞），新 id 会命中已有行并**静默覆盖原始分录**。
- 静态 + 实测：种子台账 id 为 1..9 连续时新行 id=10 恰好正确，掩盖了问题。
- 同文件 `settlementEngine.appendLedger` 用的是 `nextLedgerId()`（max+1，正确），两处口径不一致。
- 修复：改用 `Math.max(...ids)+1`，并在 `platform_ledger` 上加 `INSERT ... ` 而非 upsert（审计表禁止 UPDATE）。

---

## 二、P1 严重

| # | 位置 | 问题 | 证据 |
|---|---|---|---|
| P1-1 | `admin/system.js:137` | 新建账号不传密码 → 默认 `'123456'` | 实测：新建后 `123456` 登录 `code=0` |
| P1-2 | `auth.js:24` | `XZ_MFA_DEMO_CODE` 未设置时默认 `'123456'` 生效 | 实测：`superadmin` 用 123456 通过 MFA 拿到超管 token；线上 `.env` 无此变量 |
| P1-3 | `auth.js:13` | `XZ_JWT_SECRET` 兜底 `'xz-dev-secret-change-me'` | 静态；未配可伪造任意 token |
| P1-4 | `fulfill.js:87-90` | 运费模板接管 `minOrderFen`/`freeDeliveryFen`/`deliveryFeeFen`，模板为 0 时**抹掉**店铺配置 | 单测：店铺 `minOrderFen=100000` + 模板 `0` → 直接「已满额包邮 fee=0」；seed 给所有店挂模板 1，故运营端改这三项全部无效 |
| P1-5 | `adminRules.js:53-192` vs 路由 `perm` | 权限树只有 48 个码，路由实际用 57 个；**12 个码无法在界面勾选授予** | 静态 diff：`content:exposure:*` `lead:*` `content:shoot:*` `content:cert:*` `farmer:story:edit` `fund:donation:view` `fund:duration:*`；非超管角色只能靠种子硬编码获得 |
| P1-6 | `mysqlStore.js:1052-1057` | 每请求 `buildSeed()` + 36 张表全量 `SELECT *`，无缓存 | 实测 `buildSeed()` ≈ 6.6ms/次、62KB、212 行；随数据量线性劣化，且 `buildSeed` 里有 `scrypt` 缓存的密码哈希 |
| P1-7 | `adminRules.js:215-216` | 审计日志 `ip` 写死 `'10.10.1.21'`、`location` 写死 `'湖南·长沙'` | 静态；只有越权告警分支被 `app.js:157` 覆盖为真实 IP，其余全部伪造 —— 审计不可信 |
| P1-8 | `admin/goods.js:166` | 新建商品不传 `farmerName` → `farmerId` 落 `1` | 实测：`farmerName='' farmerId=1`，商品被算成「李大哥家庭农场」的，影响分账与助残统计 |
| P1-9 | `admin/farmer.js:108` | 材料查看返回的 `url` 指向 `/api/admin/farmer/material/file`，**该路由不存在** | 静态：190 条路由里无此 key；前端 `detail.vue:177` 直接 `<img :src>` → 404 |
| P1-10 | `http.js:9` | `Access-Control-Allow-Origin: *` 且允许 `Authorization` | 静态；任意站点可携带用户 token 调用（无 cookie，但放大 XSS/中间人面） |
| P1-11 | `http.js:69-73` | `decodeURIComponent` 未 try/catch，畸形 `%` 直接抛错 | 实测：`?keyword=%zz` → `50000 服务器内部错误：URI malformed`，可用于刷日志/探测 |

---

## 三、P2 中等

1. **静态目录穿越前缀匹配不严** — `static.js:60-65` 用 `target.startsWith(root)`，`/assets/../../server/.env` 能越过 `ASSET_ROOT`。实测落到 SPA 回退返回 `index.html`（未泄露 `.env`），但应改为 `root + path.sep` 前缀并 `path.resolve` 比较。
2. **售后回冲少冲运费** — `admin/order.js:86-94` 调 `settlementEngine.reverse`，后者用 `snap.amountFen`（不含运费，见 `settlementSnapshot.js:118`），而退款额 `o.refund.amount = o.payAmount`（含运费）→ 台账回冲比实际少一笔运费。
3. **多农户订单欠款只挂第一个** — `admin/order.js:100-118` 只用 `o.items[0].farmerId`。
4. **退款状态机只允许「已完成」申请** — `mp.trade.js:481` `o.status !== 3` 即拒；已发货/待收货不可申请售后，与「7 天无理由」口径不符。
5. **`story/feed` 穿插逻辑脆弱** — `mp.home.js:164-166` 用浮点 `(idx+1)/FEED_INTERVAL > ci` 控制插入，命中条件依赖取整，订单量变化时可能漏插/多插。
6. **`rules.changeStock` 是死代码** — `rules.js:126` 内存改库存、导出但无任何调用（`mp.trade.js:418` 已改走 `store.claimStock`）。留着会被误用成非原子扣减。
7. **路由表混入非路由键** — `mp.shop.js:116` 导出的 `_` 工具被 `app.js:30-46` 合并进 routes，`Object.keys(routes)` 里多一个 `_`（190 → 实际 189 条）。
8. **`adminRules.writeOperationLog` 的 2000 条截断无效** — `adminRules.js:224`，但 MySQL 驱动 `d.auditLogs = []` 根本不回读历史，截断只作用于本次请求的数组。
9. **`mp.user.profile` 头像/昵称无长度与内容校验** — `mp.account.js:78-79`，昵称可任意长（仅 `auth.js` 前端 `slice(0,20)`）。
10. **`exposureAds` 支付同样是演示支付** — `exposureAds.js:194-207` 同样直接改状态。
11. **`admin/upload/image` 是占位实现** — `admin/goods.js:211-216` 返回内联 SVG，运营以为上传成功。

---

## 四、P3 建议

- **注释编码混乱**：多个文件中文注释是 GBK/UTF-8 混排（`server/.env`、`nginx.conf.example`、`seed.js`），阅读成本高，建议统一 UTF-8 并加 `.editorconfig`。
- **魔法数字**：`100000`（保证金）、`2000`（推荐奖励比）、`4000`（池上限）散落各处，建议集中到 `config.BIZ`。
- **README 的「零 npm 依赖」已过期**：`server/package.json` 依赖 `mysql2`。
- **`order_no` 用 `Math.random()`** — `util.js:21-25`，6 位随机 + 日期，撞号概率可用；建议改雪花/自增序列。
- **`wx-app/config/index.js:22` `ENV='dev'` 指向裸 IP HTTP**，正式版发不出请求（上线清单 A2 已记录）。

---

## 五、可删除 / 重构计划

**立即安全删除**
- `rules.changeStock`（死代码，且语义危险）
- `mp.shop.js` 导出的 `_` 键（改名为 `helpers` 并在 `app.js` 过滤非 `METHOD /path` 键）
- `admin/_shared.js` 中未使用的 `rules` 导入
- `admin/dashboard.js:105-112` 写死的「助残专区素材待更新」待办项（永远为真，噪音）

**延后（附检查点）**
- 把 `settlementConfig` 三层合并逻辑抽成纯函数模块（现在 `effective` / `breakdown` / `trial` 耦合在一个 517 行文件里）
- `loveValue.js` 1,380 行拆成 `account` / `exchange` / `donate` / `duration` 四个模块（现在改动一处要读全文）
- 审计日志的 IP/地域改为从 `ctx.req.socket.remoteAddress` + 可选 GeoIP 注入，禁止写死

---

## 六、安全摘要

已覆盖：注入（无 SQL 拼接，全参数化；`mysqlStore` 表名来自常量白名单）、认证（JWT 伪造面 P1-3）、越权（P0-2/3/4/7）、路径穿越（P2-1）、上传（扩展名白名单 + 2MB 上限 + 文件名白名单，`upload.js` 实现正确）、SSRF（仅微信/快递固定域名，无用户可控 URL）、加密（scrypt + 独立盐 + timingSafeEqual，正确）、敏感信息（C 端不下发身份证/残疾证号，实测确认）、竞态（库存走 DB 条件更新 + 事务，正确）。

未覆盖：微信支付回调验签（工作区无此代码，线上版本未审）、OSS 签名（同上）、快递 100 回调（同上）。

---

## 七、亮点

1. **金额全整数分、比例全万分比**，资金链路无浮点运算。
2. **库存扣减走数据库条件更新**（`UPDATE ... WHERE stock >= qty` + 事务 + 死锁重试），多实例不超卖；内存 `changeStock` 已弃用。
3. **结算快照「一单一快照」**，配置改动不回写历史订单；三科目合计≠实付时自动挂起（`settlementEngine.anomalyOf`）。
4. **爱心值幂等键 `(userId, type, refNo)`**，退款回收走追加流水而不改历史，审计链完整。
5. **密码 scrypt + 每账号独立随机盐 + `timingSafeEqual`**，历史明文自动升级。
6. **邀请码用时间戳+质数派生**而非 `Math.random`，规避枚举伪造。
7. **认证材料合规闭环**：仅审核期可见、每次查看落 `material_access_log`、通过后 24h 删除、保留食品资质。设计意图正确（尽管 P0-4 的身份归属破坏了它）。

---

## 八、结论与部署阻断

代码审查结论：**当前工作区版本不可上线**（P0-1 ~ P0-8 全部为阻断项）。

但更关键的是——**本工作区不是线上代码**。线上 `46c0b99` 已包含微信支付、OSS、物流、商家体系、请求闸门等 60 个本工作区没有的模块。用工作区代码重新部署，会把线上回滚两个月的进度并移除支付能力。

因此「修复 + 重新部署」必须先在**正确的仓库**上执行。

---

## 九、执行结果（2026-11-25 完成）

### 目标确认
用户确认在 `C:\Users\EDY\Desktop\agricultural--product`（`2c14c1f`，与线上同源）修复并部署，范围 P0 + P1。

### 该仓库已修好的（本轮复核，无需改动）
| 原编号 | 复核结论 |
|---|---|
| P0-1 演示支付 | **已修**：`payment.mockPay` 在 `NODE_ENV=production` 直接拒绝；线上 `XZ_PAY_MODE=wechat` |
| P0-4 农户身份全局单例 | **已修**：`farmerProfile.findByUserId` 按 userId 归属，实测 alice/bob 各得 farmerId=0 |
| P0-6 门店费率锁死 | **已修**：`totalRateBp` 只算平台费（推广员科目不占额度） |
| P0-7 超管上限绕过 | **已修**：`role/assign` 有 `activeSuperCount >= LIMIT` 校验 |
| P0-8 台账 id 覆盖 | **已修**：改用 `Math.max(...ids)+1` |
| P1-1 默认弱口令 | **已修**：`admin/save` 强制显式初始密码；启动自检 production 下弱口令直接 fatal |
| P1-2 MFA 演示码 | **已修**：MFA 整体下线（2026-11-17） |
| P1-3 JWT 兜底密钥 | **已修**：production 下缺失/不足 32 位拒绝启动 |
| P1-6 每请求全表扫描 | **已修**：`snapshotCache`（默认 1000ms） |
| P1-7 审计 IP 写死 | **已修**：`stampRequestLogs` 在请求结束时回填真实 IP/地点 |
| P1-8 商品 farmerId 兜底 1 | **已修**：无农户时落到 `isMerchant` 分支，不再默认 1 |
| P1-9 材料 URL 指向死路由 | **已修**：改为落库的真实 `hit.url` |
| P1-4 运费模板覆盖店铺字段 | **判定非缺陷**：运营端界面已明确提示「选模板后店铺字段不生效」，属设计行为 |

### 本轮实际修复的 6 项（commit `9fc3865`）
| 编号 | 文件 | 修法 |
|---|---|---|
| P0-3 地址越权 | `routes/mp.account.js` | 字段白名单，`userId`/`addressId` 不可透传 |
| P0-5 SKU 串配 | `routes/mp.trade.js` | 新增 `skuOfGoods`，加购/试算/下单三处校验 `sku.goodsId` |
| P0-2 幂等串单 | `routes/mp.trade.js` | 键加 `u<userId>:` 前缀；`batch-create` 缺省键改为按请求唯一 |
| P1-11 畸形编码 500 | `http.js`、`static.js` | `safeDecode` + `safeResolve` 兜底 `decodeURIComponent` |
| P1-10 CORS 通配 | `http.js`、`app.js` | 白名单 `XZ_CORS_ORIGINS`，production 不再 `*` |
| P1-5 权限树缺口 | `adminRules.js` | 补 10 个路由已在用的权限点，树覆盖 100% |

### 验证
- 隔离实例实测：SKU 串配 → `40004`；跨用户幂等 → 各自单号、bob 订单数 1；地址越权 → 地址数不变
- 回归：server 40 套件全绿；wx-app 7 套件全绿；`vue-tsc --noEmit` 通过；`vite build` 成功
- 3 个原有失败（`smoke_story_videos` / `smoke_cert_material_purge` / `smoke_product_store_v2`）经 pristine worktree 复现，确认由本机 `.env` 配置真实 OSS 导致，与本次改动无关

### 部署
- 备份：`/www/wwwroot/xiangzhu-deploy-backups/20261125-124733/`（src + dist + db.sql）
- **注意**：线上是 `46c0b99`，Desktop HEAD 是 `2c14c1f`（多 12 个未验证提交）。为不把未验证提交带上线，补丁以 46c0b99 为基线生成后上传，`app.js` 保持 46c0b99 版本 + 仅 CORS 一行改动。
- 上传文件：`app.js` `http.js` `static.js` `adminRules.js` `routes/mp.trade.js` `routes/mp.account.js`
- 重启：`pm2 restart xiangzhu-server` → 进程 online，`/api/health` 200，公开接口正常，鉴权仍拦截
- 线上实测：`?keyword=%zz` 不再 500；`OPTIONS` 预检不再回 `*`；`/assets/%zz` 返回 404

### 后续（同日追加）
- `9fc3865` 后按最新提交全量部署到 `46c0b99` → `9fc3865`：src / sql / tools / dist 同步，10 个新列自动迁移，299 路由，重启后 HTTPS 全链路验证通过
- `22be284` 文案与品牌优化：运营端登录页 logo 改用小程序同款（MD5 一致）；去「农副产品 / 残疾人农户 / 幂等键 / order_in / 后端 400xx / mock」等措辞与内部术语；已部署新 dist
- `6ca977c` 登录入口分离：`/#/adm` 运营端、`/#/merch` 商家端，旧 `/login` 重定向 `/adm`；商家端恢复「设置登录密码」入口（用平台转交的一次性激活码）；已部署新 dist，线上两入口均 200，构建产物含 `portal-admin` / `portal-merchant`

### 商家账号怎么激活（当前流程）
1. 运营端 `/#/adm` → 系统管理 → 账号管理：为店铺/农户开通账号时会下发一次性激活码（列表不展示，只在开通/重发时显示一次；可「重发激活码」）
2. 运营把账号 + 激活码转交商家
3. 商家打开 `/#/merch` → 点「首次使用？…设置登录密码」→ 填账号、激活码、新密码（≥8 位含字母数字）→ 激活成功
4. 商家用新密码在同一页登录，自动进商家工作台（小程序端也可从「我的 → 切换商家版」进入）


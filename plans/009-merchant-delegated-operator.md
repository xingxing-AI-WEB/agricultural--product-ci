# Plan 009: 家人代管 —— 一个店铺多个操作人

> **Executor instructions**：本计划**当前状态是「待业务确认」，不要直接开工**。Stage 0 是业务决策，必须由产品/业务方签字后，再从 Stage 1 开始。Stage 1 之后按顺序执行，每个 Stage 末尾的验证命令必须实际运行。
>
> **Drift check（先跑，2026-11-23 实测基线）**：
> ```bash
> cd /c/Users/EDY/Desktop/agricultural--product
> git log --oneline -1
> # 预期 0：除 mysqlStore 的 SPECS 映射容器外，不允许任何地方给 mpUserId 赋值
> grep -rnE "mpUserId\s*=|mpUserId\s*:" server/src/ | grep -v "drivers/mysqlStore.js" | wc -l
> # 预期 0：成员表迁移脚本还不存在
> ls server/sql/migrate_*merchant_member*.sql 2>/dev/null | wc -l
> # 基线记录：商家工作台身份判定应只有这两处（116=currentMerchant，192=merchantContext）
> grep -n "findByUserId" server/src/routes/mp.merchant.js
> # 基线记录：商家端接口目前**一个 perm 都没声明**（返回 0）。
> # 这正是本计划要新增授权层的原因 —— 现在只要身份过了，改价/退款/结算全都能调。
> grep -c "perm:" server/src/routes/mp.merchant.js
> ```
> 第一条若返回 >0，说明有人已经开始写这个字段了 → 先 STOP 核对，别在别人的半成品上继续。
> 第三条若出现第三处调用，说明有人加过别的入口，需要逐个确认是否也要接入代管逻辑。

## Status

**已完成（2026-11-24）：Stage 0–4 全部落地，Stage 5 门禁已接入**（详见下方「施工日志」）。
施工中又抓出 4 个计划漏项（D10 `COLLECTION_PK`、D11 `ensureDomainTables`、D15 `context` 泄漏结算、D17 代管人不能调 `delegate/list`），已逐一修掉并记录。

**Stage 0 部分确认（2026-11-23）：D1 = 「只能发货」**，其余三项用推荐默认值（见下表，可随时改）。

> **D1 的直接后果：本计划从「加个绑定」升级为「加一层接口级授权」。**
> 因为小程序商家端接口**一个 `perm` 都没声明**（`grep -c "perm:" src/routes/mp.merchant.js` = 0），
> 现在所有商家接口只校验「你是不是商家」，不校验「你能做哪件事」。
> 要限制成「只能发货」，必须新增一层授权，**且必须是默认拒绝**——否则漏标一个接口就是一个越权漏洞。

- **Priority**: P1（自购拦截绕开 + 家人无法代管，两件事叠加；D1 定档后风险还多一条：越权）
- **Effort**: M+（约 4–5 人日：数据层 1 + 绑定链路 1 + **授权层 1** + 工作台联动 1 + 小程序页 0.5 + 测试 0.5）
- **Risk**: MEDIUM–HIGH（动商家身份判定 + 新增授权层；`merchantContext` 是全小程序商家版的门禁，改错会把所有商家挡在门外）
- **Depends on**: plans/008（`mp_user_id` 列已加、映射已通，本计划会**弃用它**，见下）
- **Category**: product-capability / authorization
- **Planned at**: 2026-11-23

## Why this matters

### 业务事实（已确认）

助残农户**常由家人代为管店**：本人操作不便，实际发货、看账、回消息的是配偶、子女或亲属。这不是边缘场景，是这个人群的常态。

### 当前系统的三个硬阻塞

调研（2026-11-23 核实，非推测）：

| # | 事实 | 位置 | 后果 |
|---|---|---|---|
| 1 | 小程序商家工作台只认 `farmers.user_id` | `mp.merchant.js:192` `farmerProfile.findByUserId(d, uid)`（`merchantContext` 内） | 家人用自己微信登录 → `findByUserId` 命不中 → **进不了商家版**，只能看普通用户界面 |
| 2 | 一家店在后台只有一个工号 | `merchantAccount.js:70` `accountOfSubject` 取首个匹配；`openForSubject` 同主体复用、异主体报 40031 | 不给「同店第二个人」留位置，`admin_users` 里没有可绑定的对象 |
| 3 | 自购拦截只覆盖店主本人 | `merchantOwnership.js` 生效路径只有 `farmers.user_id` 和 `shops.owner_user_id` | 家人用自己微信下单自家商品 → **不会被拦截**，等于绕开风控刷单 / 自己给自己刷销量 |

第 3 条是钱的事：刷单会影响销量展示、爱心值统计、甚至结算口径。

### 为什么单列 `mp_user_id` 撑不住

plans/008 给 `admin_users` 加了 `mp_user_id`（BIGINT，0=未绑定）。它现在**零写入方**，是悬空字段。有人可能想「那就写个页面往里写呗」——不行，四个理由：

1. **换微信号是常态，单列只能存最后一个。** 家人 A 用了一年后换成家人 B，单列直接覆盖，A 的历史身份丢了，A 再登录就又能买自家商品。
2. **语义错位。** `admin_users` 是「后台账号」，`mp_user_id` 是「哪个微信」。把「哪些微信能代表这个商家」塞进账号表，等于让一个字段承担一对多关系。
3. **反查无索引。** 小程序工作台是「拿 userId 找商家」，单列在多账号场景下要全表扫；成员表可以直接建 `(mp_user_id, status)` 唯一索引。
4. **绑了也进不了工作台。** 即使 `mp_user_id` 写了值，`merchantContext` 仍然只读 `farmers.user_id` —— 家人照样进不去商家版。这是最容易漏的一环：**绑定功能和工作台门禁是两条独立的链路，只修一条等于没修。**

所以本计划**新建 `merchant_members` 表**，`admin_users.mp_user_id` 保持原样、标注为历史预留，不删列（删列有迁移风险，且留着不碍事）。

## Stage 0：业务决策

| # | 决策点 | 结论 | 状态 |
|---|---|---|---|
| **D1** | 代管人能做什么？ | **只能发货**（含查看待发货订单与订单详情，不含改商品、不含审核退款、不含看结算） | ✅ **已确认（2026-11-23）** |
| D2 | 怎么验证「这个微信确实该被授权」？ | 店主在小程序生成一次性邀请码，家人输入兑换（32 位 hex、24h、一次性） | 默认值，可改 |
| D3 | 一个商家最多几个代管人？ | ≤ 5 | 默认值，可改 |
| D4 | 代管人能自己解绑吗？ | 能自己退出；店主也能踢人 | 默认值，可改 |

### D1「只能发货」的精确边界（这段是施工依据，不要自由发挥）

**发货的唯一出口是 `POST /api/mp/merchant/order/accept`。** 它名字叫「接单」，实际内部调 `shipping.ship()` 完成发货（`mp.merchant.js:1060`）。系统里没有第二个发货接口 —— `mp.fulfill.js` 只有 `GET fulfill/options` 和买家侧的 `POST order/confirm`（确认收货）。

**允许的接口（白名单，共 5 条）：**

| 接口 | 为什么必须放行 |
|---|---|
| `GET /api/mp/merchant/context` | 进工作台的前提；也是前端判断 `delegated` / `role` 的唯一来源 |
| `GET /api/mp/merchant/order/list` | 不看列表就不知道有哪些待发货 |
| `GET /api/mp/merchant/order/detail` | 不看详情就不知道发什么、发给谁 |
| `POST /api/mp/merchant/order/accept` | **核心：发货** |
| `GET /api/mp/fulfill/options` | 发货要选快递公司，选项来自这里 |

**必须拒绝的接口（其余全部，重点这几个）：**

| 接口 | 为什么危险 |
|---|---|
| `POST /api/mp/merchant/refund/approve` / `reject` | **退款审核 = 钱**。代管人一旦能批退款，就能给自己或熟人放款 |
| `GET /api/mp/merchant/settlement/summary` | 结算金额、平台抽成、待结算款 —— 家人代管不需要看这些 |
| `POST /api/mp/merchant/goods/save` | 改价、改库存、改规格。能改价就能 1 分钱卖给自己 |
| `POST /api/mp/merchant/goods/status` | 上下架，会影响正常销售 |
| `POST /api/mp/merchant/shop/save` | 改运费与包邮门槛，直接影响收入 |
| `POST /api/mp/merchant/shop/license` | 证照提交，属店主身份行为，不该由代管人做 |
| `POST /api/mp/merchant/review/reply` | 以店主名义对外发言，有舆情风险 |
| `POST /api/mp/merchant/goods/media-remove` | 删商品媒体文件，不可逆 |

### 为什么不能用「前端隐藏菜单」实现

前端隐藏只能改变「看得见什么」，改不了「能调什么」。小程序包可以被反编译，接口可以被直接构造请求 —— 代管人拿到自己 token 后，只要手上有 `orderNo`，就能直接 POST 退款审核。

所以本计划的授权必须有**服务端拦截**，且方向必须是**默认拒绝**（白名单放行）：漏标一个接口的后果是「代管人少了个功能」（可发现、可修），而不是「代管人能提现」（不可发现、已造成损失）。

实现位置见 Stage 3.0。

## 施工日志（执行时回填，含计划本身的错漏）

### 2026-11-23 Stage 1 完成 ✅

改动清单：

| 文件 | 改了什么 |
|---|---|
| `server/sql/schema.sql` | 加 `merchant_members`(10 列) / `merchant_invites`(8 列)；`admin_users.mp_user_id` 注释改为「已被取代，勿新增写入方」 |
| `server/sql/migrate_20261123_merchant_members.sql` | 新增，幂等建表（`CREATE TABLE IF NOT EXISTS`） |
| `server/src/drivers/mysqlStore.js` | SPECS 加两集合全字段 to/from；**`ensureDomainTables()` 也加了两张表的建表语句**；`adminUsers` 映射注释更新 |
| `server/src/track.js` | `COLLECTION_PK` 加 `merchantMembers` / `merchantInvites` |
| `server/src/seed.js` | 加两个空集合 + `seq.merchantMember` / `seq.merchantInvite` |
| `server/src/drivers/jsonStore.js` | `migrate()` 给老库补两个空集合 |

**D10（计划漏项，必记）：`COLLECTION_PK` 是第 5 个必须同步的地方。**
1.3 那张表只列了 3 处（schema.sql / SPECS / 迁移脚本），**漏了 `track.js` 的 `COLLECTION_PK`**。
不登记它，`trackCollection()` 拿不到主键 → `push` 进集合不标脏 → `commitScope()` 的「只写脏实体」把整行**静默丢掉**：兑换接口返回成功、库里零行、工作台永远进不去，且没有任何报错。
2026-11-23 用反向对照实测：摘掉 `merchantMembers` 登记后，绑定行读回为空，而仍登记着的邀请码行正常落库。

**D11（计划漏项）：老库要进 `ensureDomainTables()`，只写 `schema.sql` 会炸测试。**
`schema.sql` 全是 `CREATE TABLE IF NOT EXISTS`，对已存在的库不生效；而 `importSnapshot()`（= `reset()`，所有冒烟脚本的 `prepare()` 都会调）会 `DELETE FROM` SPECS 里每张表。老库没这两张表时，第一句 DELETE 就报「表不存在」→ 31 个脚本全红，且报错指向 reset 而不是缺表。

**D12（计划数值错）：`merchant_members` 是 10 列，不是 9 列。**
本文档 Stage 1 验证段写的「预期 9 列」有误，按 DDL 实际数是 10（member_id / mp_user_id / admin_id / shop_id / farmer_id / role / status / bind_time / unbind_time / bind_by）。`merchant_invites` 8 列无误。

**主键分配**：两表 DDL 带 `AUTO_INCREMENT`，但业务侧**必须自己分配 id**（`d.seq.merchantMember`）——
MySQL 驱动只写「有主键的脏实体」，靠数据库自增的话 `push` 那一刻 pk 还是 undefined，
`markInserted` 直接 return，同样静默不落库。做法与 `goods` / `address` 一致。

**Stage 1 验证结果**：3307 实例建表通过（10 / 8 列），迁移脚本二次执行幂等；
探针双驱动 13/13 绿（JSON + MySQL：写入 / 读回类型 / 改字段写回 / 集合缺失兜底）；
`audit_roundtrip.js` 56 映射 0 问题；`run_regression.sh` JSON 段全绿，
`--mysql` 全量段 **PASS 97 / FAIL 0**（MySQL 31 条，SKIP 仅 `consistency` 的 9 条 JSON 侧跳过，属设计内）。

### 2026-11-23 施工前发现的两个越权缺口（Stage 3.0 必须改）

**D13：`delegateGuard` 不能对全部 mp 路由生效，只能对商家端路由生效。**
3.0 的代码是「不在白名单就 403」，但调用点写在 `route.auth === 'mp'` 分支里 —— 那会把代管人的**普通用户功能**一起挡掉
（`GET /api/mp/home/index`、`POST /api/mp/order/create`、物流、爱心值……全 403），等于「绑了代管，连首页都打不开」。
而 3.2 的设计是「代管人买自家商品 → 40036（自购拦截）」，不是 403 —— 两者矛盾。
正确范围：`key` 以 `/api/mp/merchant/` 开头才进守卫，另加显式例外 `POST /api/mp/upload/goods-video`（商家侧上传，不在该前缀下）。

**D14：白名单漏了 `delegate/revoke`，D4 的「能自己退出」无法实现。**
3.0 白名单只有 5 条，全是发货链路。但 D4 已确认「代管人能自己退出」，而退出走的就是 `POST /api/mp/merchant/delegate/revoke`。
默认拒绝会把「退出代管」按钮打成 40305 —— 代管人只能求店主踢人。
白名单必须加这一条（handler 侧约束：代管人调用时只允许解绑**自己**，忽略传入的 memberId）。
`/delegate/list` 不加：代管人视角的信息由 `context` 的 `delegated/ownerName` 提供，不需要额外开一个入口。

### 2026-11-23 Stage 2 + 3 完成 ✅（服务端）

| 文件 | 改了什么 |
|---|---|
| `server/src/merchantIdentity.js` | **新增**：`resolve()` / `activeMembership()` / `ownerFarmer()` / `farmerOfMembership()` / `requireError()`。`mp.merchant.js` 的 `merchantContext` 与 `currentMerchant` 都改为调它，报错文案逐字保留 |
| `server/src/delegateGuard.js` | **新增**：路由级默认拒绝 + 6 条放行（含 D14 的 `delegate/revoke`）；作用域限定 `/api/mp/merchant/` 前缀 + `upload/goods-video` |
| `server/src/routes/mp.delegate.js` | **新增**：invite / accept / revoke / list 四个接口，`role` 固定写 `'deliver'` |
| `server/src/app.js` | 分发层接入 `delegateGuard.check()`（只在 `auth:'mp'` 且进商家作用域时判定）；注册 `mp.delegate` |
| `server/src/routes/mp.merchant.js` | `context` 对代管人**提前返回**精简体；`merchantContext` 支持 delegated 分支 |
| `server/src/merchantOwnership.js` | `identityOf` 吃 `merchant_members(status=1)`；文件头把 `mp_user_id` / `merchantStaff` / `users.admin_id` 三条死分支的现状写清 |

**D15：`context` 是结算金额的泄漏面，必须提前返回。**
Stage 3.0 只堵了 `settlement/summary`，但 `context` 本身就带 `settleableAmountFen / paidAmountFen / reversalAmountFen`。
不提前返回，等于「拦截了明细页、却把总额写在工作台首页」—— 拦截形同虚设。

**D16：`Object.assign({state:OK, shop:shop}, base)` 的顺序写反会静默丢 shop。**
`base` 里带 `shop: null`，放在后面会把 OK 状态的 shop 覆盖成 null →
`currentMerchant` 拿到 `shop=null`，工作台 first paint 报 50000。
`smoke_merchant_app` 立刻红，属于「改得对但顺序错」的典型，已改为 `base` 在前、状态字段覆盖在后。

**Stage 2/3 验证**：`smoke_merchant_delegate.js` 28 项断言双驱动全绿（JSON + MySQL）；
反向验证采用**直打接口**（不经过界面）：代管人对 5 条改价/退款/结算/店铺/上下架全 40305，
对 order/list、order/accept 全 200；同一批请求换店主 token 全放行（用例 16，防「把有权限的人一起挡了」）。

### 2026-11-24 Stage 4 完成 ✅（小程序端）

| 文件 | 改了什么 |
|---|---|
| `wx-app/pages/merchant/deliver/*` | **新增**：代管发货台。只有待发货清单 + 发货 + 退出代管；不含商品/结算/评价入口 |
| `wx-app/pages/merchant/delegate/*` | **新增**：店主侧代管管理（生成码 / 倒计时 / 复制 / 脱敏列表 / 移除） |
| `wx-app/pages/mine/delegate-join/*` | **新增**：代管人输入邀请码加入；已在代管则显示当前状态 |
| `wx-app/pages/merchant/workbench/index.js` | `load()` 遇 `ctx.delegated` → `redirectTo` 发货台（否则 `goods/list` 40305 导致白屏）；更多工具加「家人代管」 |
| `wx-app/pages/mine/index.js` | `merchantCopy()` 加 delegated 分支（标题「代管中：XX 的店铺」）；点卡片进发货台；功能区加「加入商家（代管）」 |
| `wx-app/api/mp.js` | 加 4 个方法：`createDelegateInvite` / `acceptDelegateInvite` / `revokeDelegate` / `getDelegateList` |
| `wx-app/mock/index.js` | 加 4 条 mock 路由 + `MOCK_DELEGATE_SCOPE`（与服务端 `scopeText()` 逐条一致）+ `d.mockDelegate` 预览标记 |

**D17：代管人页不能调 `delegate/list`（D14 已把它排除在白名单外）。**
`mine/delegate-join` 最初用 `getDelegateList()` 判断「我是否已在代管」，
但该接口对代管人是 40305 —— 页面会退化成空表单，用户再输一次码只会收到 40093。
改用 `context`（白名单接口，且刚好带 `delegated/ownerName/pendingShipCount`）。

**为什么发货台是新页面而不是「工作台 + 藏按钮」**：藏按钮漏一个就露馅，且家人会困惑「灰的为什么点不了」；
新页面同时避免了「误点订单详情看到退款审核按钮被 40305」这种半残体验（发货台不跳详情页）。

**Stage 4 验证**：`wx-app/tools/verify.py` 全绿（53 页面 / 102 接口 / 102+ 图标组合，4 条新 mock 路由全部对上）。

## Stage 1：数据模型（0.5 人日）

### 1.1 新表 `merchant_members`

```sql
CREATE TABLE IF NOT EXISTS `merchant_members` (
  `member_id`    BIGINT      NOT NULL AUTO_INCREMENT,
  `mp_user_id`   BIGINT      NOT NULL DEFAULT 0 COMMENT '代管人的小程序用户 id',
  `admin_id`     INT         NOT NULL DEFAULT 0 COMMENT '指向 admin_users，0=未关联后台账号',
  `shop_id`      INT         NOT NULL DEFAULT 0 COMMENT '冗余主店铺，供工作台反查',
  `farmer_id`    INT         NOT NULL DEFAULT 0,
  `role`         VARCHAR(16) NOT NULL DEFAULT 'deliver' COMMENT 'deliver=只能发货（D1 已确认，当前唯一类型）；留字段为未来细粒度预留',
  `status`       TINYINT     NOT NULL DEFAULT 1 COMMENT '1=有效 0=已解绑',
  `bind_time`    BIGINT      NOT NULL DEFAULT 0,
  `unbind_time`  BIGINT      NOT NULL DEFAULT 0,
  `bind_by`      INT         NOT NULL DEFAULT 0 COMMENT '操作人 admin_id，0=自助绑定',
  PRIMARY KEY (`member_id`),
  KEY `idx_mp_user` (`mp_user_id`, `status`),
  KEY `idx_shop` (`shop_id`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='商家代管人（家人/亲属）';
```

**不加 `UNIQUE(mp_user_id)`**：解绑后重新绑定要留历史（`status=0` 的行要保留），唯一索引会挡住第二次绑定。应用层校验「同一时刻只能有一个 status=1 的绑定」。

### 1.2 邀请码表 `merchant_invites`

```sql
CREATE TABLE IF NOT EXISTS `merchant_invites` (
  `invite_id`    BIGINT      NOT NULL AUTO_INCREMENT,
  `code`         VARCHAR(64) NOT NULL DEFAULT '' COMMENT '一次性邀请码，32 位十六进制',
  `shop_id`      INT         NOT NULL DEFAULT 0,
  `farmer_id`    INT         NOT NULL DEFAULT 0,
  `admin_id`     INT         NOT NULL DEFAULT 0 COMMENT '发起邀请的商家后台账号',
  `expire_at`    BIGINT      NOT NULL DEFAULT 0,
  `used_at`      BIGINT      NOT NULL DEFAULT 0 COMMENT '0=未使用',
  `used_by`      BIGINT      NOT NULL DEFAULT 0 COMMENT '兑换人的 mp_user_id',
  PRIMARY KEY (`invite_id`),
  UNIQUE KEY `uniq_code` (`code`),
  KEY `idx_shop` (`shop_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='商家代管邀请码';
```

**为什么独立表而不是复用 `admin_users.activate_code`**：那个码的用途是「给这个后台账号首设密码」，兑换后立刻清空。拿它做绑定会互相踢掉 —— 家人兑了码，店主的密码就设不成了；店主设了密码，家人就兑不了码。两个一次性动作共用一个码，必然打架。

### 1.3 三处同步（同 plans/008 的套路，缺一不可）

| 位置 | 改什么 |
|---|---|
| `server/sql/schema.sql` | 加两张建表语句，位置放在 `admin_users` 之后 |
| `server/src/drivers/mysqlStore.js` | `SPECS` 加 `merchantMembers` / `merchantInvites` 两个集合（`to` / `from` 全字段映射）；`COLUMN_MIGRATIONS` **不需要**加（新表由 schema.sql 建，不是加列） |
| `server/sql/migrate_20261123_merchant_members.sql` | 幂等建表（`CREATE TABLE IF NOT EXISTS`），给生产 DBA 留档 |

> **易错点**：`SPECS` 的 `from` 里所有 INT/BIGINT 列必须 `Number(...)`，否则 MySQL 驱动返回字符串，前端拿到 `"0"` 做数值比较会静默走错分支（plans/008 踩过：`status` 用 `||` 把合法的 `0` 抹成 `1`）。

### 验证

```bash
cd /c/Users/EDY/Desktop/agricultural--product/server
# 建表
"D:/MySQL Server 8.0/bin/mysql.exe" -h 127.0.0.1 -P 3307 -u root \
  --default-character-set=utf8mb4 xiangzhu_youxuan_smoke3 < sql/migrate_20261123_merchant_members.sql
# 确认两张表存在且列齐全
"D:/MySQL Server 8.0/bin/mysql.exe" -h 127.0.0.1 -P 3307 -u root -N -e \
  "select table_name, count(*) from information_schema.columns \
   where table_schema='xiangzhu_youxuan_smoke3' \
     and table_name in ('merchant_members','merchant_invites') group by table_name"
# 预期：merchant_members 9 列、merchant_invites 8 列
```

## Stage 2：绑定链路（1 人日）

### 2.1 生成邀请码 `POST /api/mp/merchant/delegate/invite`

- 权限：**必须已通过商家身份校验**（复用 `currentMerchant(d, ctx.user.userId)`），否则任何人都能给别人的店发邀请
- 校验：当前有效代管人数 < 上限（D3 的答案）
- 行为：生成 32 位十六进制码，`expire_at = now + 24h`，写 `merchant_invites`
- 返回：`{ code, expireAt, expireText }`
- 审计：`writeOperationLog(..., '商家管理', '生成代管邀请', ...)`

**码的强度要求**：`crypto.randomBytes(16).toString('hex')` = 32 位。不能用 `Math.random()`，不能短于 16 位 —— 这是能被爆破的授权凭证，一旦猜中等于把整店操作权交出去。有效期 24 小时，一次性。

### 2.2 兑换邀请码 `POST /api/mp/merchant/delegate/accept`

- 入参：`{ code }`
- 校验顺序（**顺序不能乱，每条都要单独报错**）：
  1. 码存在且 `used_at = 0` → 否则 `40090 邀请码无效或已被使用`
  2. `expire_at > now` → 否则 `40091 邀请码已过期，请让店主重新生成`
  3. 当前用户**不是**该店的 farmer 本人 → 否则 `40092 你已经是本店店主，无需代管`
  4. 当前用户没有绑定其他商家（`status=1` 且 `shop_id != 本店`） → 否则 `40093 你已在代管其他店铺，请先退出`
- 行为（同一作用域内）：
  - 写 `merchant_members`（`mp_user_id` = 当前 `ctx.user.userId`，`admin_id` = 邀请发起人，**`role='deliver'`**，`status=1`，`bind_time=now`）

  > ⚠️ `role` 必须写 `'deliver'`，不能写 `'staff'`。Stage 3.0 的 `delegateGuard` 是 `member.role !== 'deliver'` 就全拒 —— 写成 `staff` 会让代管人绑定成功但**什么都做不了**，而且报错信息是 40305「只能处理发货」，极难定位。
  - 更新 `merchant_invites` 的 `used_at` / `used_by`
  - 审计日志
- 返回：`{ shopId, shopName, role }`

**为什么限制「一个微信只能代管一家店」**：不自购拦截是按 `shopIds` 判定的，一个微信挂两家店会让 `identityOf` 同时命中两个 shopId，判定逻辑没写多店场景（`addShop` 是 set，能存，但业务上「你是哪家的人」会说不清）。先限制，有真实需求再放开。

### 2.3 解绑 `POST /api/mp/merchant/delegate/revoke`

- 两种调用者：店主（踢人，传 `memberId`）/ 代管人（退出自己，不传参）
- 行为：`status=0`、`unbind_time=now`，**不物理删除**（保留历史，便于追责与重新绑定）
- 店主解绑后，代管人立即失去工作台入口（见 Stage 3 的判定顺序）

### 2.4 列表 `GET /api/mp/merchant/delegate/list`

- 店主视角：本店有效代管人（`mp_user_id` 脱敏成 `userId` + 昵称 + 绑定时间，**不返回 openid**）
- 代管人视角：我代管哪家店

### 验证

```bash
cd /c/Users/EDY/Desktop/agricultural--product/server
# 建一个冒烟脚本（Stage 5 会正式落盘，这里先手验）
# 关键断言：
#   1. 非商家身份调用 invite → 403/40030
#   2. 正确码兑换成功，merchant_members 多一行 status=1
#   3. 同一个码兑换第二次 → 40090
#   4. 过期码 → 40091（把 expire_at 改成过去时间）
#   5. 存量码用掉后 used_at > 0
```

## Stage 3：身份识别联动（1.5 人日）——**最容易漏的一段**

只做 Stage 2 的话，家人能「绑定成功」但**什么都不会发生**：进不了工作台，也拦不住自购。三条链路都要改。

### 3.0 新增接口级授权层（默认拒绝）

**这一段是 D1「只能发货」的施工核心，不先做这段，后面两条都白做。**

现状：`grep -c "perm:" src/routes/mp.merchant.js` 返回 **0** —— 商家端接口没有任何权限码，全靠在每个 handler 里调 `currentMerchant()` 验「你是不是商家」。只要身份过了，改价、退款审核、看结算全都能调。

**实现方式：在路由分发层做统一拦截，不在 20 多个 handler 里逐个加。**

`src/app.js` 里 mp 路由分发处（`ctx.user` 已解析之后、handler 执行之前）：

```js
/*
 * 代管人授权：默认拒绝，白名单放行。
 * 只允许「发货」这一件事所需的 5 个接口，其余一律 403。
 * 方向必须是默认拒绝 —— 漏标一个接口的后果是「代管人少个功能」，
 * 反过来（默认放行 + 黑名单）漏标一个就是「代管人能提现」。
 */
const DELEGATE_DELIVER_ALLOW = new Set([
  'GET /api/mp/merchant/context',
  'GET /api/mp/merchant/order/list',
  'GET /api/mp/merchant/order/detail',
  'POST /api/mp/merchant/order/accept',
  'GET /api/mp/fulfill/options',
]);

function delegateGuard(d, user, routeKey) {
  if (!user || !user.userId) return null;
  const member = (d.merchantMembers || []).filter(function (m) {
    return Number(m.mpUserId || 0) === Number(user.userId) && Number(m.status) === 1;
  })[0];
  // 不是代管人 → 不拦（店主本人走自己的权限体系）
  if (!member) return null;
  if (member.role !== 'deliver') return member;          // 未知角色 = 全拒，失败安全
  if (DELEGATE_DELIVER_ALLOW.has(routeKey)) return null;  // 白名单放行
  return member;                                          // 其余全拒
}
```

调用点：在 `app.js` 的 `route.auth === 'mp'` 分支内，`ctx.user` 解析成功之后加一段；命中就 `fail(res, 40305, '代管人只能处理发货，其他操作请联系店主')` 并落 `writeOperationLog(..., '越权访问被拦截', ...)`（与 admin 侧 403 的审计口径一致，便于以后统一查「谁在试越权」）。

**四个实现注意点：**

1. **`routeKey` 用 `route.method + ' ' + route.path` 的原样拼接**，不要用 URL 去匹配 —— 代管人可以把 query 串改得花里胡哨（`?a=1`），但路由键是框架已经分配好的，改不了。
2. **每次请求都要查一次 `merchantMembers`**。别为了省一次查库把结果缓存在 token 里 —— 店主踢人后必须立刻生效，缓存会让解绑延迟到 token 过期。
3. **`member.role` 未知值一律全拒**（上面代码里的 `!== 'deliver'` 就是干这个）。以后加新角色时，忘了改白名单的后果是「新角色什么都不能做」，而不是「新角色什么都能做」。
4. **不改 `currentMerchant` 的签名**。授权层在它之前拦截，两层职责分开：`currentMerchant` 管「你是不是商家」，`delegateGuard` 管「你能不能做这件事」。

### 3.1 工作台门禁 `merchantContext`

现在（`mp.merchant.js:185` 起 `merchantContext`，第 192 行是关键判定）：

```js
let farmer = farmerProfile.findByUserId(d, uid);
if (!farmer && d.farmerSelf && Number(d.farmerSelf.userId) === uid) farmer = d.farmerSelf;
if (!farmer) return notApplied();        // ← 家人在这里被挡死
if (Number(farmer.certStatus) !== 1) { ... }
const shop = farmerProfile.shopOfFarmer(d, farmer.farmerId);
```

> 函数名以 `farmerProfile.js:293` 的导出为准：只有 `findById(d, farmerId)` 和 `shopOfFarmer(d, farmerId)`，**没有** `farmerById` / `farmerOfShop`。按 shopId 找 farmer 要自己查 `d.shops` 取 `shop.farmerId` 再 `findById`。

改成：**先查 farmer，查不到再查 member**。

```js
let farmer = farmerProfile.findByUserId(d, uid);
if (!farmer && d.farmerSelf && Number(d.farmerSelf.userId) === uid) farmer = d.farmerSelf;

let delegatedFrom = null;   // 代管来源，用于工作台展示「你正在代管 XX 的店铺」
if (!farmer) {
  const member = (d.merchantMembers || []).filter(function (m) {
    return Number(m.mpUserId || 0) === uid && Number(m.status) === 1;
  })[0];
  if (!member) return notApplied();
  // 代管人没有自己的 farmer，用店主的 farmer 走后续统一逻辑
  farmer = farmerProfile.findById(d, member.farmerId);
  if (!farmer && member.shopId) {
    const shop = (d.shops || []).filter(function (s) {
      return Number(s.shopId) === Number(member.shopId);
    })[0];
    if (shop) farmer = farmerProfile.findById(d, shop.farmerId);
  }
  delegatedFrom = member;
  if (!farmer) return notApplied();
}
```

**三个必须注意的点**：

1. **`certStatus` 校验对代管人要跳过吗？** 不跳。店主认证不通过（`certStatus=2`）时，店本身不该被操作，代管人也应该被挡。保持统一逻辑。
2. **`currentMerchant` 也要改**（`mp.merchant.js:115`，其中第 116 行同样调 `findByUserId`）。它是写操作的 actor 构造器，比 `merchantContext` 更关键 —— 只改 `merchantContext` 会导致「能进工作台但一发货就 40030」。**这两处必须抽同一个 helper，不要复制粘贴两遍**，否则以后改一处忘另一处。
3. **返回体加字段**：`delegated: true`、`ownerName`、`role`。前端要在工作台显眼位置提示「你正在代管 XX 的店铺」，否则家人容易误以为这是自己的店（涉及提现、改价这类敏感操作，混淆会出真实纠纷）。`role` 是前端裁剪菜单的依据 —— 但**只用于隐藏，不是安全边界**（安全边界在 Stage 3.0）。
4. **店主本人的返回体必须完全不变**（`delegated` 字段不出现或为 `false`）。店主不该因为这次改动看到任何新东西，否则等于凭空给所有商家加了个提示条。

### 3.2 自购拦截 `identityOf`

`merchantOwnership.js` 里加一条（放在现有 `adminUsers` 预留分支**之前**，因为这是真实生效路径）：

```js
// 代管人：生效路径，与 farmers.user_id / shops.owner_user_id 同级
(d.merchantMembers || []).forEach(function (m) {
  if (Number(m.status) !== 1) return;
  if (Number(m.mpUserId || 0) !== uid) return;
  addShop(m.shopId);
  addFarmer(m.farmerId);
});
```

注意：`merchantMembers` 集合不存在时（老库未跑迁移）`|| []` 兜底，不能让拦截逻辑抛错 —— 那样会把**所有**下单请求打成 500。

### 3.3 把 `admin_users.mp_user_id` 彻底标注为历史预留

本计划上线后，`mp_user_id` 的定位从「未来预留」变成「已被 merchant_members 取代」。两处要改：

- `merchantOwnership.js` 文件头注释：说明 `mp_user_id` 那条分支保留只为兼容，新代码一律走 `merchantMembers`
- `schema.sql` 列注释：加「已被 merchant_members 取代，勿新增写入方」

**不要删列**。删列要停机迁移，而这一列没有任何读写方，留着零成本。

### 3.4 授权层验证（必须绕开界面直打接口）

「只能发货」这类限制**一定要直接构造请求验证**，因为任何通过 UI 走一遍的测试，都只证明了「按钮被藏起来了」。

```bash
cd /c/Users/EDY/Desktop/agricultural--product/server
# 用代管人 token 逐个直打。预期 40305：改价 / 退款审核 / 看结算 / 改运费 / 上下架
curl -s -X POST  localhost:$PORT/api/mp/merchant/goods/save     -H "Authorization: $DELEGATE_TOKEN" -d '{}'  # → 40305
curl -s -X POST  localhost:$PORT/api/mp/merchant/refund/approve -H "Authorization: $DELEGATE_TOKEN" -d '{}'  # → 40305
curl -s          "localhost:$PORT/api/mp/merchant/settlement/summary" -H "Authorization: $DELEGATE_TOKEN"   # → 40305
curl -s -X POST  localhost:$PORT/api/mp/merchant/shop/save      -H "Authorization: $DELEGATE_TOKEN" -d '{}'  # → 40305
curl -s -X POST  localhost:$PORT/api/mp/merchant/goods/status   -H "Authorization: $DELEGATE_TOKEN" -d '{}'  # → 40305

# 预期 200：发货链路本身
curl -s          "localhost:$PORT/api/mp/merchant/order/list"   -H "Authorization: $DELEGATE_TOKEN"          # → 200
curl -s -X POST  localhost:$PORT/api/mp/merchant/order/accept   -H "Authorization: $DELEGATE_TOKEN" \
  -d '{"orderNo":"...","expressCompany":"中通快递","expressNo":"ZT123"}'                                     # → 200

# 预期 200：同样的 5 条拒绝项，换成店主 token 必须全部通过
# （授权层不能误伤店主 —— 这是最容易写错的地方：把「是代管人」和「有权限」混为一谈）
```

**判据**：5 条拒绝项对代管人全 40305、对店主全 200；2 条放行项对代管人全 200。少验一条就等于留一个越权口子。

### 验证

```bash
cd /c/Users/EDY/Desktop/agricultural--product/server
# 关键断言（Stage 5 会沉淀成 smoke_merchant_delegate.js）
#   1. 家人（member status=1）调 /api/mp/merchant/context → canSwitch=true, delegated=true
#   2. 家人调 /api/mp/goods/detail?goodsId=店主商品 → isOwnGoods=true
#   3. 家人调 /api/mp/order/create 买自家商品 → 40036
#   4. 解绑后（status=0）→ context 回到 notApplied，且能正常下单自家商品（40036 消失）
#   5. 店主本人行为完全不变（回归 smoke_own_purchase_guard 全绿）
```

## Stage 4：小程序端（1 人日）

### 4.0 先解决一个会直接报错的问题：工作台不能复用

`pages/merchant/workbench/index.js` 的 `load()` 是这么写的：

```js
return api.getMerchantContext().then(function (ctx) {
  if (!ctx || !ctx.canSwitch) { ... }
  return api.getMerchantGoods({ pageNum: 1, pageSize: 5 }).then(...)   // ← 代管人会被 403
});
```

代管人调 `goods/list` 会被 Stage 3.0 的授权层拒掉，整个 `load()` 抛错，工作台直接白屏。

**必须分叉**：

```js
if (ctx.delegated && ctx.role === 'deliver') {
  // 发货专用视图：只拉待发货订单，不碰商品/结算/评价
  return api.getMerchantOrders({ tab: 'pending' }).then(function (page) {
    return { ctx: ctx, orders: page };
  });
}
```

### 4.1 发货专用工作台（`delegated && role==='deliver'` 时）

不是「把完整工作台的按钮藏几个」，而是**另一套更简单的界面**。因为藏按钮既容易漏（漏一个就露馅），又会让家人困惑「这些灰的为什么点不了」。

| 区域 | 内容 |
|---|---|
| 顶部横幅 | 「你正在代管 {ownerName} 的店铺」+ 「只能处理发货」小字说明 |
| 主区 | 待发货订单卡片列表（订单号 / 商品摘要 / 收件人 / 下单时间） |
| 操作 | 每单一个「发货」按钮 → 弹窗填快递公司 + 运单号 → 调 `order/accept` |
| 底部 | 不显示「商品管理 / 结算 / 店铺设置 / 评价」入口（整块不渲染，不是置灰） |
| 退出 | 「退出代管」按钮（D4 已确认可自己退出） |

### 4.2 其余页面

| 页面 | 位置 | 内容 |
|---|---|---|
| 代管管理 | `pages/merchant/delegate/index` | 店主：生成邀请码（大字展示 + 有效期倒计时 + 复制按钮）、已授权列表（脱敏昵称 + 绑定时间 + 移除按钮） |
| 加入商家 | `pages/mine/delegate-join/index` | 代管人：输入邀请码 → 兑换 → 成功后跳发货专用工作台 |
| 入口 | `pages/mine/index` | 「我的」页加一行「加入商家（代管）」；已在代管的显示「代管中：XX 的店铺」 |

### 4.3 文案要求（**这条容易写错，已修正**）

邀请码页面必须写清授权范围。**原来计划的「对方将获得本店全部操作权限」是错的** —— D1 定的是只能发货，照着写会让店主以为把整店都交出去了，出了纠纷说不清。

正确文案：

> 此码 24 小时内有效，仅能使用一次。
> 对方可以：查看待发货订单、填写快递单号完成发货。
> 对方不能：改价格、改库存、审核退款、查看结算金额、修改店铺设置。

「不能做什么」这一句不能省 —— 店主对「授权」的恐惧主要来自「不知道对方能干什么」，把边界写清楚才有信任。

## Stage 5：测试与门禁（0.5 人日）

### 5.1 新增 `server/tools/smoke_merchant_delegate.js`

覆盖：

| # | 用例 | 预期 |
|---|---|---|
| 1 | 非商家身份生成邀请码 | 40030 |
| 2 | 正常生成 → 兑换 → 代管生效 | `merchant_members` 一行 `status=1` |
| 3 | 同码二次兑换 | 40090 |
| 4 | 过期码兑换 | 40091 |
| 5 | 店主自己兑自己的码 | 40092 |
| 6 | 代管人进工作台 | `canSwitch=true`、`delegated=true`、`role='deliver'` |
| 7 | 代管人买自家商品 | 40036（**自购拦截，本计划的价值之一**） |
| 8 | 店主解绑后代管人 | 工作台 40030、自购 40036 消失 |
| 9 | 解绑后重新绑定 | 成功，且保留两条历史行（`status` 0 和 1） |
| 10 | 超出代管人数上限 | 40094 |
| **11** | 代管人调 `goods/save` 改价 | **40305**（越权拦截） |
| **12** | 代管人调 `refund/approve` 批退款 | **40305** |
| **13** | 代管人调 `settlement/summary` 看结算 | **40305** |
| **14** | 代管人调 `shop/save` 改运费 | **40305** |
| **15** | 代管人调 `order/list` + `order/accept` 发货 | **200**，订单状态变为已发货且有运单号 |
| **16** | **店主本人**调 11–14 那四个接口 | **全部 200**（授权层不能误伤店主） |
| **17** | 解绑后代管人立刻再调 `order/list` | **40305 / 40030**（不能等到 token 过期才生效） |

11–17 是 D1「只能发货」的验收核心。**17 条必须全部覆盖，缺一条就等于留一个未验证的越权口子。**

特别是 16：最容易写错的实现是把「当前用户是代管人」当成「当前用户受限」，结果店主一进工作台发现改不了价 —— 那会是上线当天最刺眼的 bug。

用例 17 验的是「授权层每次请求实时查库」这个设计（Stage 3.0 注意点 2）。如果谁为了性能把 member 缓存进 token，这条会红 —— 这正是它存在的意义。

必须**双驱动都跑**（`SMOKE_DRIVER=json` / `mysql`），并用 `_smoke_harness` 的 `applyDriver` / `prepare` / `close` 三接口 —— 不要自己写 reset 和连接池收尾（plans/007 踩过：MySQL 下不关池会 `exit=124`）。

### 5.2 接进门禁

- `run_regression.sh` 的 **JSON 段**加 `run_test "merchant delegate" server tools/smoke_merchant_delegate.js`
- `--mysql` 全量段加 `run_test_mysql "merchant delegate" server tools/smoke_merchant_delegate.js`
- 不登记 SKIP 预算：本计划的功能是真做，不允许用 SKIP 换绿

### 5.3 回归不能退化

```bash
cd /c/Users/EDY/Desktop/agricultural--product
bash run_regression.sh                                                   # JSON 段 0 FAIL
DB_PORT=3307 DB_USER=root DB_PASSWORD= DB_NAME=xiangzhu_youxuan_smoke3 \
  bash run_regression.sh --mysql                                          # failed=0、MySQL 段 SKIP=0
node server/tools/gate_coverage.js                                        # OK
```

重点回归 `smoke_own_purchase_guard`（店主本人路径不能被改坏）、`smoke_merchant_scope`（数据域收窄逻辑）、`smoke_merchant_app`（商家工作台接口）。

## 本期不做

| 项 | 原因 |
|---|---|
| 代管人其他权限档位（全部能力 / 只能看账） | D1 已定「只能发货」，所以 `role` 当前只有 `deliver` 一个值。**字段留着**，以后加档位只需在 `delegateGuard` 里加白名单分支，不用改表 |
| 给 mp 端也上完整的 `perm` 权限码体系 | 当前用「路由级白名单」就够用。上一套权限码要改 20+ 个路由声明 + 建角色表，收益不值 |
| 代管人管理后台（运营端查看所有代管关系） | 先由店主自助，运营需要时查库。`operation_logs` 已有审计 |
| 一个微信代管多家店 | 见 Stage 2.2 的理由。多店会让 `identityOf` 的 shopIds 语义模糊 |
| 代管人接收订单通知 | 消息中心按 `mp_user_id` 路由，需要先确认通知模板，属独立需求 |
| 删除 `admin_users.mp_user_id` | 零成本保留，删列要停机迁移 |
| 手机号反查绑定 | `mp_users` 表**无 phone 列**，微信登录不返回手机号，此路不通（plans/008 已核实） |

## 风险与对策

| 风险 | 概率 | 影响 | 对策 |
|---|---|---|---|
| **授权层漏掉一个接口 → 代管人能改价 / 批退款** | 中 | **高（资金损失，且发现不了）** | 默认拒绝 + 白名单；用例 11–15 逐条验；代码评审只问一句「新接口进白名单了吗」 |
| **授权层误伤店主** | 中 | 高（上线当天店主发现改不了价，最刺眼的 bug） | `delegateGuard` 先判「是不是代管人」，不是就 `return null` 不拦；用例 16 专验这条 |
| 工作台直接复用 → 代管人白屏 | 高（不改必发） | 中 | Stage 4.0 强制分叉。注意：`goods/list` 被 403 后 `load()` 是**抛错**，不是「少显示一块」 |
| **改 `merchantContext` 把所有商家挡在门外** | 中 | 高（全站商家版不可用） | Stage 3.1 的改动是「查不到 farmer 才查 member」，farmer 路径零改动；`smoke_merchant_app` / `smoke_own_purchase_guard` 必须全绿才算过 |
| 只改 `merchantContext` 没改 `currentMerchant` | 高（容易漏） | 中（能进工作台但一发货就 40030） | Stage 3.1 第 2 点明确列出；用例 15 验的就是发货成功 |
| 代管人权限被缓存进 token，解绑延迟生效 | 中 | 中（踢了人还能继续发货） | Stage 3.0 注意点 2；用例 17 专验「解绑后立刻失效」 |
| 代管人被误认为店主 | 中 | 高（资金纠纷） | 工作台强制显示「代管中」横幅（Stage 4.1）；邀请码页明写「不能做什么」（Stage 4.3） |
| 邀请码被爆破 | 低 | 高（整店操作权） | 32 位十六进制 + 24h 有效 + 一次性；兑换失败按 IP 限频（复用现有限频中间件） |
| 代管关系泄漏（谁能代管哪家店） | 低 | 中（隐私） | 列表接口只返回脱敏昵称，不返回 openid / 手机号 |
| 老库未跑迁移导致 `merchantMembers` 为 undefined | 中 | 高（下单 500） | 所有读取处 `(d.merchantMembers || [])` 兜底：`merchantContext` / `delegateGuard` / `identityOf` 三处 |

## 一句话验收口径

```
1. 家人用自己微信登录 → 看到「代管中：XX 的店铺」→ 进发货专用工作台
   → 能给待发货订单填快递公司+运单号，订单状态变已发货
2. 同一个微信 → 买这家店的商品被 40036 拦死
3. 同一个微信 → 直打 改价/批退款/看结算/改运费/上下架 → 全部 40305
4. 店主本人 → 上面那五项全部 200（授权层不误伤店主）
5. 店主解绑 → 1、2、3 同时失效，且立刻生效（不等 token 过期）
6. run_regression.sh 与 --mysql 双段全绿，无新增 SKIP
```

第 3 条和第 4 条必须**同时**成立。只做第 3 条会让店主失去自己的权限，只做第 4 条等于没做限制 —— 这两条是一对。

## 与 plans/008 的关系

plans/008 给 `admin_users` 加了 `mp_user_id` 列并修通了映射，同时**明确标注了「零写入方、不代表功能可用」**。本计划是那句话的后续：

- 008 证明的是「映射层能落库 + `identityOf` 的判定逻辑正确」（测试用 `runInScope` 注入验证）
- 009 才解决「谁来写、写了之后工作台能不能认、能不能多个人」

`mp_user_id` 在本计划里**不被用作绑定载体**，改由 `merchant_members` 承担。008 的列保留、注释改成「已被取代」。

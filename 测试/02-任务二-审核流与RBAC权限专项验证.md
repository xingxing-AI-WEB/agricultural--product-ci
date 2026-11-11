# 任务二 · 审核流程与 RBAC 权限专项验证

> 代码依据：`server/src/adminRules.js`（权限中枢）、`server/src/merchantScope.js`（数据域）、`server/src/claim.js`（乐观锁）、`server/src/farmerProfile.js` / `goodsModeration.js` / `farmerQualifications.js`（状态机）、`admin/src/store/user.ts` + `directives/permission.ts`（前端权限）。

---

## 一、权限模型（测试前必读）

1. **权限码是唯一硬边界**：`permissionsOf()` 取账号所有角色的 `permissions` **并集**；`roleCodes` 含 `SUPER_ADMIN` 直接返回 `['*']`。前端 `v-perm` 无权限时**直接从 DOM 移除按钮**（非置灰、非禁用）——"看不到"≠"不能调接口"，**每条前端隐藏用例都要补一条直调 API 的越权用例**。
2. **数据域与权限分离**：权限码管"能不能用功能"，`merchantScope` 管"能看到谁的数据"。商家账号（`admin_users.shop_id>0` 或 `farmer_id>0`）自动收窄数据域；`shop_id=0` 的 AU 角色被判 `kind='unbound'`，**必须显式报 40304，绝不能退化成平台视角**。
3. **越权读他人资源返回 404 语义**（`40004 '商品不存在'` / `40403 '订单不存在'`），防止 ID 探测；越权访问接口返回 **HTTP 403 + `40302 '无权限访问该资源'`**，并写 alert=1 的越权告警日志。
4. **通配符两级**：`'*'` 全量；`goods:*` 模块级通配。

## 二、角色权限矩阵（以 seed.js 原文为准）

### 2.1 权限码对照表

| 权限域 | 权限码 | SUPER_ADMIN | OPERATOR 运营专员 | AUDITOR 农户审核员 | AU 商家 |
|---|---|---|---|---|---|
| 总览 | `dashboard:view` | ✓ | ✓ | ✓ | ✗ |
| 商家端 | `merchant:merchant:view` / `merchant:shop:save` | ✓ | ✗ | ✗ | ✓ |
| 商品 | `goods:goods:view` / `save` / `status` / `onbehalf` | ✓ | ✓（含 onbehalf） | ✗ | ✓（仅自家，无 onbehalf） |
| 订单 | `order:order:view` / `urge` / `aftersale` / `order:fulfill:accept` | ✓ | ✓（urge+accept，无 aftersale） | ✗ | ✓ |
| 农户 | `farmer:farmer:view` / `audit` / `save` / `export` | ✓ | ✓（仅 view+save，**无 audit/export**） | ✓（view+audit，**无 save/export**） | ✗ |
| 敏感材料 | `farmer:material:view` | ✓ | **✗** | ✓ | ✗ |
| 农户故事 | `farmer:story:edit` | ✓ | ✓ | ✗ | ✗ |
| 门店 | `shop:shop:view` / `save` / `audit` / `status` | ✓ | ✓（view+save+status，**无 audit**） | ✓（view+audit，无 save/status） | ✗ |
| 资金 | `finance:ledger:view/export/adjust` | ✓ | ✓（仅 view/export，**无 adjust**） | ✗ | ✗ |
| 结算 | `settlement:settlement:view/export/confirm`、`fund:settlement:view/edit` | ✓ | **✗（全部）** | ✗ | ✗ |
| 爱心值 | `fund:love:view` / `fund:love:exchange` | ✓ | ✓（仅 view，**无 exchange**） | ✗ | ✗ |
| 公益 | `fund:duration:view/edit`、`fund:donation:view` | ✓ | ✓ | ✗ | ✗ |
| 内容 | `charity:*`、`content:exposure/shoot/cert:*` | ✓ | ✓（E/F 批次内容权限） | ✗ | ✗ |
| 系统 | `system:role:*` / `system:admin:*` / `system:audit:view` / `system:material-log:view` | ✓ | **✗（全部）** | ✗ | ✗ |

### 2.2 创建权限验证用例（菜单可见性）

| 用例 | 前置条件 | 操作步骤 | 预期结果 | 边界与异常测试 |
|---|---|---|---|---|
| RBAC-01 超管全量菜单 | superadmin + MFA 登录 | 查看侧边栏四组菜单 | 「人和货」「钱」「内容与荣誉」「支撑」全部可见；角色管理/账号管理/操作日志均在 | 权限树含 `'*'` 时打开角色编辑框权限树**清空不回显** |
| RBAC-02 运营专员菜单 | operator 登录 | 查看侧边栏 | 可见：商品/农户/店铺/履约点/运费/订单/发货、爱心值台账、公益时长、内容与荣誉、工作台/统计/消息；**不可见**：结算管理、分账参数配置、结算对账、角色管理、账号管理、操作日志、资金台账冲正按钮 | 直调 `GET /api/admin/settlement/list` → HTTP 403 + `40302`；操作日志出现「越权访问被拦截」alert 行 |
| RBAC-03 审核员最小菜单 | auditor 登录 | 查看侧边栏 | 仅：工作台、农户管理、（店铺管理若含 view）；**无**任何商品/订单/资金菜单 | 直调 `POST /api/admin/farmer/create`（无 `farmer:farmer:save`）→ 403；直调 `GET /api/admin/farmer/material`（**有** `farmer:material:view`）→ 成功且写留痕 |
| RBAC-04 商家菜单互斥 | merchant1 登录 | 查看侧边栏 | 仅「我的店」组：经营工作台/商品管理/订单管理/订单发货/数据统计/到账记录/店铺设置；**无**平台「人和货/钱」组 | merchant1 直调 `GET /api/admin/farmer/list` → 403（AU 权限里没有任何 farmer:/fund:/content: 码） |
| RBAC-05 v-perm 删 DOM 验证 | operator 登录 | 进 `/farmer` 列表页，F12 检查操作列 | 无 `farmer:farmer:audit` → **`通过`/`驳回` 按钮节点不存在**（不是 hidden）；`查看材料` 同理 | 对照 auditor 账号同页：`通过/驳回/查看材料` 均存在，但 `新建商家`/`导出名单` 不存在（无 save/export） |
| RBAC-06 未绑定门店商家 | 手工建 AU 账号且 `shop_id=0` | 登录进经营工作台 | 所有商家接口返回 `40304 '账号还没绑定门店，请联系平台开通后再操作'`（前端 error alert `账号还没绑定店铺`） | **绝不能看到平台全量数据**（注释原文：那是越权，不是降级）；核对 `/api/admin/merchant/overview` 返回 40304 |
| RBAC-07 数据域隔离 | merchant1 与 merchant2 双账号 | 各自打开商品/订单/结算列表 | merchant1 仅 shopId=1 数据，merchant2 仅 shopId=2；KPI 数值不同 | merchant1 拿 merchant2 的 goodsId 直调 `GET /api/admin/goods/detail` → `40004 '商品不存在'`（404 而非 403，防 id 探测） |
| RBAC-08 越权告警留痕 | 任一角色触发越权 | 事后查 `/system/audit` 操作日志 | 存在 module=`系统管理`、action=`越权访问被拦截`、alert=1 的记录，含操作人/IP | 无 |
| RBAC-09 角色分配边界 | superadmin | `/system/role` 分配角色 | alert `超级管理员角色强制 MFA，且账号数 ≤ 2`；分配第 3 个 SUPER_ADMIN 被拦（`SUPER_ADMIN_LIMIT=2`） | 内置角色 `编辑` 按钮禁用；新建角色不勾权限 → `请至少勾选一项权限` |

---

## 三、农户入驻审核流（certStatus 状态机）

### 3.1 状态机与流转表

```
certStatus: -1 未入驻 ──提交认证──▶ 0 待审核 ──审核通过──▶ 1 已认证（终态，自动建店+开商家工号）
                ▲                      │
                │                      └──审核驳回──▶ 2 已驳回 ──补充材料重新提交──▶ 0
                └────────────────────────────────────────（-1/2 可重提）
```

**单级审核**：代码中**没有初审/复审两级**，一次 `POST /api/admin/farmer/audit`（`result=1|2`）直接定终态。若需求文档要求两级，此处为需求与实现的偏差点，测试时先与产品确认。

| 步骤 | 操作端·页面 | 操作 | 状态变化 | 预期表现（原文断言） |
|---|---|---|---|---|
| F-1 | 小程序 `pages/farmer-apply` | 新用户提交完整表单+3 必传材料+勾选授权，点 `提交认证` | -1 → 0 | toast `已提交，等待审核`；标题转 `认证档案`（只读）；时间线节点 `提交材料`（`已提交 {时间}`）+`平台审核`（`审核中 · 预计 1 个工作日内完成`）；C 端消息 `认证材料已提交`：`「{name}」的助残农户认证材料已提交，运营会在 1 个工作日内完成审核。` |
| F-2 | 小程序重复提交防护 | 待审核状态再次进入认证页尝试重提 | 保持 0 | 后端 `40030 '认证材料已在审核中，请等待审核结果'` |
| F-3 | 运营端 `/farmer` | auditor 在 `待审核` Tab 找到该农户，点 `查看材料` | — | 材料弹窗逐类型展示；**此时开始计时**：通过后 24h 内证件删除 |
| F-4 | 运营端 `/farmer` | 点 `通过` → `确认通过` | 0 → 1 | 确认框 `确认通过「{name}」的农户认证？通过后认证材料将在 24 小时内删除或匿名化，并自动开通这位农户的商家后台工号。`；toast `已通过认证`；弹 MerchantAccountNotice 展示工号+一次性激活码；运营端消息中心 `农户认证已通过`（含 `商家工号 X，激活码 Y（时间前有效，请转交商家）`） |
| F-5 | 系统副作用链（自动） | 验证 4 项副作用 | — | ① `pruneMaterialsAfterApprove`：身份证/残疾证删除、`farm_photo/food_license/village_proof/gov_recommend` 保留，`materialDeleted=true`，逐条写 materialLog；② 自动建店（shopType=4、status=1、platformRate 0.06、T+1、坐标 0）+ 农户线上店铺（`{人名}的小店`）+ ship_from 履约点；③ `food_license` 材料转入资质库（typeCode=`legacy_food_license`，status=approved，可被加工食品复用）；④ 开通商家后台工号（未激活，登录返回 40106） |
| F-6 | 小程序 `pages/farmer-center` | 农户查看结果 | 1 | 状态 pill `已认证`（desc `认证已通过，商品可正常上架销售`）；节点 `认证结果`：`已认证，商品可正常上架`；C 端消息 `农户认证已通过`：`「{name}」的助残农户认证已通过审核，身份证/残疾证材料已按合规要求删除，资质/证明已存档。`；出现 `进入商家版` 按钮 |
| F-7 | 商家后台登录 | 用工号登录 → 40106 → 激活页设密码 → 登录 | — | `激活成功，请用新密码登录`；登录后进入经营工作台，数据域=本店 |
| F-8 | 运营端（驳回分支） | 新农户走 F-1~F-3 后点 `驳回` 填原因 | 0 → 2 | toast `已驳回并短信通知农户`；运营消息 `农户认证已驳回`；小程序状态 pill `已驳回`（desc `认证未通过，请根据驳回原因补充材料后重新提交`）；认证页显示 `驳回原因：{reason}` |
| F-9 | 小程序驳回重提 | 修改资料重新 `提交认证` | 2 → 0 | 可编辑；材料行重置（旧材料被覆盖）；`rejectReason` 清空；再次进入审核 |
| F-10 | 材料合规验证 | F-4 通过后 24h 内 | — | 运营端 `查看材料` → `41001 '认证材料已按合规要求（通过/驳回后 24 小时内）删除或匿名化'`；农户端 `材料访问记录` 页 chips 显示 `证件材料已删除`；农户详情显示绿色 `已按合规要求处理` |

### 3.2 并发与异常用例（重点）

| 用例 | 操作 | 预期 | 备注 |
|---|---|---|---|
| F-C1 双运营抢审核 | **两个浏览器**分别用 auditor 和 superadmin 打开同一待审核农户，几乎同时点 `通过`/`驳回` | 先到者成功；后到者 `40905 '该农户已被其他管理员审核，请刷新'`（claim 条件 UPDATE `expect: cert_status = 0`） | **必须 MySQL 驱动**；JSON 驱动 claim 自动跳过测不出 |
| F-C2 审核后重复审核 | 已通过农户再调 audit 接口 | 入口拦截 `40905 '该农户已审核，请刷新'` | 状态不再是 0 |
| F-C3 审核结果参数 | 直调 API 传 result=3 | `40008 '审核结果只能是 1 通过 / 2 驳回'` | |
| F-C4 驳回缺原因 | 直调 API result=2 不带 reason | `40008 '驳回原因必填'` | 前端也有 `驳回原因必填` 校验 |
| F-C5 入驻码爆破 | 错误入驻码连输 5 次 | 第 5 次后 `40079 '入驻码尝试次数过多，请 10 分钟后再试'`（10 分钟窗口） | |
| F-C6 已认领店铺二次认领 | 用同码再认领 | `40031 '该店铺已被认领，请联系平台重新发放入驻码'`；一个微信号认领第二家 → `40031 '你已认领「X」，一个微信号只能经营一家店'` | |
| F-C7 重置入驻码联动 | 已认领农户执行 `重置入驻码`（clearOwner） | 旧码失效 + 解绑认领人；原认领人商家工号无法再用旧码登录（确认文案已明示） | |

---

## 四、门店入驻审核流（shops.status，与农户认证同构但独立）

| 步骤 | 操作 | 状态变化 | 预期表现 |
|---|---|---|---|
| S-1 | 运营端 `/shop` 新建门店（`提交（进入待审核）`） | → 0 | toast `已创建，待审核后开业` |
| S-2 | 待审核门店直接点启停 | — | 前端**无启停按钮**（注释：待审核/已驳回门店不能直接启停，必须先走 audit） |
| S-3 | `通过`（v-perm `shop:shop:audit`） | 0 → 1 | 确认文案 `确认通过门店「{name}」的入驻审核？通过后即可在 C 端展示与下单，并自动开通该店的商家后台工号。`；成功 `已通过审核` + MerchantAccountNotice（与农户审核共用 `merchantAccount.openForSubject`） |
| S-4 | `驳回` 原因 3 个字 | — | 前端校验 `驳回原因至少 4 个字`；通过后 `已驳回并通知门店` |
| S-5 | 已驳回门店 `重新提交` | 2 → 0 | `将「{name}」重新提交审核？门店会回到「待审核」，不会直接恢复营业。` |
| S-6 | 营业中 `停业` | 1 → 3 | `停业后 C 端不再展示，已成立订单按原发货流程完成。`；停业后商家端改设置 → `40306 '门店已停业，无法修改设置，请联系平台'`；C 端下单 → `40011 '该店铺暂停营业，请选择其他店铺'` |
| S-7 | 停业 `复业` | 3 → 1 | `复业后即可正常发货。` |
| S-8 | 费率合计越限 | — | 平台费+代理返点 >1000bp → 服务端 `42301` 拦截 |

---

## 五、商品发布审核 / 平台强制下架流（goods.status + review_status 状态机）

### 5.1 状态机

```
status: 0 下架 ◀──商家上架──▶ 1 上架 ──平台强制下架──▶ 2 平台下架
  ▲  ▲                        │                          │
  │  └──商家修改保存──▶ review_status='pending'（待平台复核）│
  │                                                   │
  └──────商家修改 PLATFORM_OFF/pending 商品保存────▶ status=0 + review_status='pending'（重新提审）
                                                        │
                                    平台复核上架（仅 platform 可解）──▶ 1 + review_status='approved'
```

### 5.2 全流程测试路径（强制下架 → 红点 → 修改提审 → 复核）

| 步骤 | 端·页面 | 操作 | 状态变化 | 预期表现（原文断言） |
|---|---|---|---|---|
| G-1 | 运营端 `/goods` | 对上架商品点 `强制下架`，第一步填原因、第二步填整改建议 | 1 → 2，写 `offline_reason(≤255)/offline_suggestion(≤500)/offline_by_name/offline_time`，`review_status='platform_off'` | 第一步文案 `请填写强制下架「{name}」的原因，例如：资质过期、商品信息违规、抽检不合格。`；成功 `已强制下架，并通知商家`；操作日志 action=`平台强制下架` |
| G-2 | 商家端通知 | 检查三处红点/消息 | — | ① 小程序工作台铃铛角标 +1；② 小程序消息中心 type=goods：标题 `商品被平台下架`，content `商品「{name}」因「{reason}」被平台下架。整改建议：{suggestion}`；③ 运营端 admin 视角 `/message` 同步有记录（notifyMerchantOffline 按 farmerId+shopId+adminUsers 多路去重投递） |
| G-3 | 商家端 C 端可见性 | 用户端搜索/详情该商品 | — | 商品详情显示 `这件已下架 / 很抱歉，这件暂时不卖了`；status=2 对 C 端等同不可售 |
| G-4 | 商家端 `merchant/goods-list` | 观察平台下架 Tab 行 | — | 徽章 `平台下架`；行内 `平台下架原因：{reason}；整改建议：{suggestion}`；按钮文案 `修改并重新提审`（非 `上架`） |
| G-5 | 商家端直调上架（越权尝试） | 直调 `POST /api/mp/merchant/goods/status` status=1 | 拒绝 | `40030 '商品已被平台下架，请修改并重新提审'`；商家端 admin 页面按钮禁用文案 `等待平台复核` |
| G-6 | 商家端 `goods-edit?resubmit=1` | 按整改建议修改资料后点 `保存` | 2 → 0，`review_status='pending'`，`review_submit_time=now` | 标题 `修改并重新提审`；横幅 `这件商品已被平台下架`+`修改商品资料后点击保存，会重新提交平台复核，不能直接上架。`；toast `已保存` |
| G-7 | 运营端收到提审通知 | 查 `/message` | — | pushAdminMessage type=goods：标题 `商家商品重新提审`，content `商家已修改「{name}」，请复核后决定是否重新上架。`，link `/goods` |
| G-8 | 运营端复核 | 列表中该商品状态显示 `待平台复核`(o)；点 `复核上架` | pending → 1，`review_status='approved'` | 上架前置校验：主图/价格>0/库存>0/加工食品资质有效；通过 toast `已上架`；C 端恢复可见 |
| G-9 | 商家对 pending 商品直调上架 | — | 拒绝 | `40030 '商品正在等待平台复核，暂不能直接上架'` |
| G-10 | 强制下架参数校验 | 直调 API：只传 reason 不传 suggestion；reason/suggestion 均空；非 platform 身份调用 | 拒绝 | `40011 '强制下架必须填写下架原因'` / `40011 '强制下架必须填写整改建议'` / `40310 '只有平台运营可以强制下架商家商品'` |
| G-11 | 与退款流程叠加（状态机交互） | 商品被强制下架时，该商品参与的订单正处于 status=5 售后中 | 退款流程不受影响 | 订单状态机与商品状态解耦：退款审核/原路退款正常走完（5→6），库存按 refund 规则处理（**未发货退款才回滚库存**）；验证无报错（任务三故事流 D 复测） |

### 5.3 商品状态机补充用例

| 用例 | 操作 | 预期 |
|---|---|---|
| G-X1 资质过期与在售商品 | 资质 `valid_to` 已过今天（`isEffective` 判过期）但商品仍 status=1 | **商品不会被自动下架**（无扫描任务）；但商家点 `上架`（重新下架再上架）→ `加工食品缺少有效资质，审核通过后才能上架`；运营复核上架同样被拦。此为**潜在产品缺陷**（在售商品可能带过期资质继续售卖），需产品拍板是否加定时扫描 |
| G-X2 批量状态操作混权 | operator 批量下架含平台下架商品的集合 | 批量走逐条校验，任一失败整体失败；`平台下架或待复核商品只能由平台复核上架` |
| G-X3 商品归属不可篡改 | 商家保存商品时改 farmerId/shopId 字段 | 服务端强制写回 `g.shopId=ownerShopId` / `g.farmerId=m.farmerId` |
| G-X4 删除保护 | 上架商品删除 → `请先下架再删除`；有历史订单 → `这件商品有历史订单，不能删除；如需停售请保持下架` | |

---

## 六、越权与并发防护汇总表（直调 API 验证）

| 场景 | 接口示例 | 预期 code / message |
|---|---|---|
| 无权限码访问 | operator 调 `POST /api/admin/settlement/...` | **HTTP 403** + `40302 '无权限访问该资源'` + 越权告警日志 |
| 平台调商家专用接口 | superadmin 调 `GET /api/admin/merchant/overview` | `40305 '这是商家专用接口，平台账号请用运营端功能'` |
| 商家强制下架 | merchant1 调 `POST /api/admin/goods/status` status=2 | `40310 '只有平台运营可以强制下架商家商品'` |
| 商家复核上架 | merchant1 对 status=2 商品上架 | `40310 '平台下架或待复核商品只能由平台复核上架'` |
| 越权读他人商品 | merchant1 读 merchant2 商品 | `40004 '商品不存在'`（404 语义） |
| 越权读他人订单 | merchant1 读 merchant2 订单 | `40403 '订单不存在'` |
| 并发审核农户 | 双会话同时 audit | 后到者 `40905 '该农户已被其他管理员审核，请刷新'` |
| 并发确认结算单 | 双会话同时确认应付 | `40906 '结算单已被其他操作变更，请刷新'` |
| 并发售后审核 | 双会话同时 agree | `40904 '该售后申请已处理，请刷新'` |
| 商家未激活登录 | 新工号直接登录 | `40106` → 前端自动跳激活页 |
| 请求闸门打满 | 并发 >24 请求（`XZ_MAX_ACTIVE_REQUESTS`） | `50301 '服务繁忙，请稍后重试'` |

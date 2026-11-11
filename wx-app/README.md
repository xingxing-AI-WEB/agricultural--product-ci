# 乡善集 · 微信小程序端（wx-app）

残疾人农副产品销售平台的小程序端。**原生微信小程序**，零 npm 依赖，可直接被微信开发者工具导入运行；内置完整 Mock 数据层，**不连后端也能走通「看故事 → 进她的店 → 单品直购 → 支付 → 收货 → 售后」全链路**，并已补齐**农户侧（助残农户端）**：认证材料提交、认证状态、只读收益账单、材料访问记录。

> 页面结构以**产品架构原型 v2** 为准（客户拍板「怎么简单怎么来」）：TabBar 三项（故事 / 我的爱心 / 我的），首屏即一条农户故事；分类、搜索、购物车、门店列表页已整体下线，下单只走「立即购买」单品直购。爱心值出口仍按 2026-10-23 会议口径（捐赠 / 平台内权益 / 换零钱），与原型的资金方案差异以会议拍板为准。

> 需求基线与技术方案见同目录 [`乡善集-小程序端开发设计文档.md`](./乡善集-小程序端开发设计文档.md)。

---

## 一、快速开始

### 0. 接真实后端（当前默认，`ENV = 'prod'`）

```bash
cd ../server && npm install && node tools/setup_mysql.js && node src/app.js
# 首次需在 server/.env 配置 DB_USER / DB_PASSWORD（MySQL 8）
# 只想离线演示：DB_DRIVER=json node src/app.js  +  把 config/index.js 的 ENV 改回 'mock'
```

后端起来后，按下面「1. 用微信开发者工具跑」导入本目录即可；小程序会自动 `wx.login → /api/mp/auth/login` 拿 token。
`config/index.js` 已把 `dev` 和 `prod` 的 `baseUrl` 统一指向 `https://xsj.xingxingjob.com`。

> 想离线演示（不启动后端）：把 `config/index.js` 的 `ENV` 改回 `'mock'`，走包内 Mock 数据层，其余代码不用动。

### 1. 用微信开发者工具跑

1. 打开**微信开发者工具** → 导入项目 → 目录选择本目录（`wx-app`）。
2. AppID 选**测试号**或「不使用 AppID（游客模式）」（`project.config.json` 已置 `touristappid`）。
3. 详情 → 本地设置 → 勾选**「不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书」**（连本机后端必须勾）。
4. 编译即可预览。

### 2. 没装开发者工具（静态校验 + 视觉预览）

```bash
python tools/verify.py            # 静态校验：语法/路由/组件/图标/资源/接口对齐
node tools/smoke_mock.js          # 链路自测：买家主链路 + 故事流 + 农户侧 + 我的小摊 + 爱心值/换零钱/捐赠/公益时长/证书 + 全国快递履约 + 曝光卡/招商线索（100 项断言）
node tools/e2e_backend.js         # 契约自测：用本工程真实 api/mp.js 打真实后端（42 项断言，需先起 server）
python tools/render_preview.py    # 生成 preview/index.html（可浏览器直接打开，支持 ?page=N 看单页）
python tools/shoot_preview.py     # 无头 Chrome 逐页截图到 preview/shots/
```

`render_preview.py` 每次渲染后都会自检（`{{}}` 是否泄漏、图片是否缺 `src`、页面是否渲染过短），**自检不通过就不要拿预览结果核对视觉**。

> `shoot_preview.py` 会逐页拉起无头 Chrome；若环境限制导致中途失败，可用 `--only farmer` 分批截。

### 3. 切到真实后端

`config/index.js` 顶部三选一：

```js
const ENV = 'mock';   // 包内 Mock，离线演示
const ENV = 'dev';    // 联调后端 https://xsj.xingxingjob.com
const ENV = 'prod';   // 生产后端 https://xsj.xingxingjob.com（当前默认）
```

`ENV` 非 `mock` 时 `config.mock.enable` 自动为 `false`，请求走 `wx.request`；
上线前在微信公众平台配置 request 合法域名（生产必须 HTTPS）。

> 接口契约、鉴权、状态机、运费、库存、合规删除全部在服务端，见 [`../server/README.md`](../server/README.md)。

---

## 二、目录结构

```
wx-app/
├─ app.js / app.json / app.wxss      全局入口、24 页面注册、自定义导航栏、设计 Token
├─ project.config.json               开发者工具工程配置（touristappid / libVersion 3.5.0）
├─ config/index.js                   ENV、Mock 开关、业务常量、分类表、订单状态机、文案枚举
├─ api/mp.js                         50 个接口，路径严格对齐开发文档第 7 章
├─ mock/
│  ├─ data.js                        8 农户 / 26 商品(含 SKU) / 2 Banner / 地址 / 消息
│  ├─ shops.js                       门店 / 门店商品 / 履约口径
│  ├─ settlement.js                  结算配置层（三科目 / 佣金池 / 汇率，未配置时降级）
│  ├─ love.js                        爱心值账户与流水（幂等键 / 解冻记账 / 余额衔接）
│  ├─ distribute.js                  一级分销（邀请码 / 佣金池拆分 / 自购抵扣）
│  └─ index.js                       Mock 路由表 + Storage 持久化 + 订单超时/自动发货/售后审核/解冻 sweep
├─ store/                            极简发布订阅 Store：user.js（用户与角标；cart.js 已随购物车下线删除）
├─ utils/
│  ├─ request.js                     统一请求：自动带 token、Mock 分流、401 静默重登重放
│  ├─ auth.js                        wx.login 换 token（并发去重/过期判断）/ saveProfile（头像昵称填写能力）/ logout / relogin
│  ├─ money.js                       金额：全链路以「分」传输，展示两位小数；groupInt 用于爱心值千分位
│  ├─ util.js                        时间/倒计时/订单号/脱敏/节流
│  ├─ track.js                        埋点（Mock 下 console + 缓冲）
│  └─ icons.wxss                     291 个图标类（由 tools/gen_icons.py 生成，勿手改）
├─ components/                       nav-bar / goods-card / goods-row / stepper / empty / sec-title
├─ custom-tab-bar/                   自定义 TabBar（3 项：故事 / 我的爱心 / 我的，无角标）
├─ pages/                            32 个页面，按区块：
│                                    · 交易主链 8：home 故事流（首屏） / goods-list 她的产品 /
│                                      goods-detail 详情（立即购买直购） /
│                                      order-confirm 下单 / pay-result 支付成功·助农凭证 /
│                                      poster 生成海报 / order-list 订单 / order-detail 订单详情
│                                    · 售后 1：refund-apply
│                                    · 个人中心 5：mine 我的 / address-list+address-edit 地址 /
│                                      message 消息中心 / distribute 我的小摊
│                                    · 爱心值 2：love 我的爱心（TabBar 第二项）/ love-exchange 换零钱
│                                    · 助残内容 2：farmer-list 助残专区 / farmer-story 农户故事（她的店）
│                                    · 农户侧 4：farmer-center 农户中心 / farmer-apply 农户认证 /
│                                      farmer-income 收益账单 / farmer-material-log 材料访问记录
│                                    · 说明 1：about 关于我们
│                                    · 仍在册待决：category 分类（首页入口在）/ search 搜索（全站无入口）
│                                    · 已删除（原型 v2 砍掉，代码已移除）：cart 购物车 /
│                                      shop-list 门店列表 / shop-detail 门店详情
├─ assets/images/                    18 张本地图（免域名白名单，可离线跑）
├─ tools/                            gen_icons.py / fetch_images.py / verify.py / smoke_mock.js /
│                                    e2e_backend.js / render_preview.py / shoot_preview.py
└─ preview/                          index.html（单页 HTML 预览）+ shots/（逐页截图）
```

规模：52 个 js / 36 个 json / 24 个页面（各 4 文件）/ 6 个公共组件 / 52 个接口 ↔ 52 条 Mock 路由（同一份契约由 `server/` 真实实现）。
页面分五类：**交易主链 10 页**（含支付成功凭证、生成海报、售后）+ **个人中心 7 页**（含「我的小摊」「我的爱心」「换零钱」）+ **助残内容 2 页** + **农户侧 4 页** + **说明 1 页**（关于我们），合计 24 页。

---

## 三、关键实现约定

| 主题 | 约定 |
| --- | --- |
| 金额 | 全链路以**分**（整数）传输计算，明细用 `fen2yuan()`，汇总 KPI 用 `fen2compact()` 按「元/千/万」自适应展示。**禁止在 WXML 里做 `/100` 运算** |
| 订单状态 | 单一映射表 `config.ORDER_STATUS`：0 待付款 / 1 待发货 / 2 待收货 / 3 已完成 / 4 已取消 / 5 售后中 / 6 已退款 |
| 订单超时 | 待付款 15 分钟自动取消并**释放库存**（Mock 侧 `sweep()` 模拟） |
| 运费 | 满 ¥99 包邮；偏远地区加收；**互斥不叠加**（已达包邮门槛不再加收） |
| 下单路径 | 原型 v2：**无购物车**，商品详情「立即购买」单品直购；`order-confirm` 只收 `_from=buynow` 入参 |
| 爱心值 | 每完成 1 单 +1，**只展示不抵扣**；口径 = 基线 + 已完成订单数 |
| 合规红线 | 农户信息只输出**脱敏字段**（残疾类型 + 省市级），**不展示**身份证号 / 残疾证号；不碰资金池 |
| 图片 | 零外链：图标为内联 SVG（`utils/icons.wxss`），实拍图为本地压缩 JPG（`assets/images/`） |
| 农户侧 | 与运营端同源：认证状态 `0 待审核 / 1 已认证 / 2 已驳回`（未入驻为 `-1`）；**农户端不展示身份证号 / 残疾证号**，证件材料审核通过后 24h 内删除并留痕；收益账单只读、T+1 人工结算、**不支持自助提现**（Q12） |

---

## 四、常见改动入口

- **改文案 / 枚举**：`config/index.js`（分类、订单状态、退款原因、页面文案映射）
- **改 Mock 数据**：`mock/data.js`（商品、农户、Banner、平台数据）；`mock/index.js`（路由与业务逻辑）
- **加接口**：先在 `api/mp.js` 加方法，再到 `mock/index.js` 注册同名路由，最后跑 `tools/verify.py` 确认对齐
- **加图标**：在 `tools/gen_icons.py` 的 `ICONS` 里加 SVG path → 重跑脚本生成 `utils/icons.wxss` → `tools/verify.py` 会校验引用
- **改配色**：`app.wxss` 顶部的 CSS 变量（`--green-700` 主色 / `--amber-500` 点缀 / `--cream` 背景）

---

## 五、已知问题（需产品/设计拍板）

1. ~~**「我的」功能列表图标几乎不可见**~~ —— **已修复（v1.2）**：改为「浅色底 + 深绿图标」（方案 B），对比度约 5.0:1，与订单入口图标风格一致。改动仅 `pages/mine/index.js` 的 `functions[].color`，回退同样是一行。
2. **部分素材自带烧字** —— `banner-1.jpg` / `banner-2.jpg` / `charity-1.jpg` / `charity-2.jpg` 是设计稿占位图，图片本身烧了文案（如「助残增收 · 农货直供」「竹编工坊 · 非遗传承」），与页面叠加的文字重复，且被 `aspectFill` 裁切后顶部文字只剩一半。上线前需替换为无文字实拍图。
3. **全部素材为设计稿占位图** —— `assets/images/` 19 张图与真实拍摄效果有差距，上线前统一替换。

详见设计文档第 16 章。

---

## 六、提交前自检

```bash
python tools/verify.py            # 必须「全部校验通过 ✅」
node tools/smoke_mock.js          # 必须「全部通过 ✅ 共 100 项断言」（Mock 层）
node tools/e2e_backend.js         # 必须「全部通过 ✅ 共 42 项断言」（真实后端契约，需先起 server）
python tools/render_preview.py    # 必须「全部页面渲染自检通过 ✅」
```

全绿再提测。

# 上线检查清单（Go-Live Checklist）

> 生成：2026-10-28 · 依据当日代码与配置实查（非估计）。
> 用法：每项完成后把 `[ ]` 改 `[x]` 并注明日期/commit。完成一项删一项注释，最后这份应可以整体删除。
> 分层：A 硬阻塞 → B 安全 → C 审核/合规 → D 运维 → E 小尾巴。

---

## A. 硬阻塞（不解决无法上线）

- [ ] **A1 微信支付接入**（最重，周期最长）
  - 现状：`server/src/routes/mp.trade.js` 的 `POST /api/mp/order/pay` 是演示支付（代码注释明写「无商户号，直接置为已支付」）。
  - 一期口径：**平台直连统一收银（A），供货人不需要商户号**；平台作为销售/代销主体，确认收货且售后期结束后按结算单给供货人付款。
  - 待办：
    - [ ] 用平台主体（民办非企业可用登记证书）注册微信支付普通商户号，开通 JSAPI 支付
    - [ ] 统一下单 → 返回 `timeStamp/nonceStr/package/signType/paySign` 给 `wx.requestPayment`（trade.js 注释已预留接口形状）
    - [ ] 支付结果回调（需 HTTPS 公网地址 + 商户证书 + 验签），以回调为准改订单状态
    - [ ] 退款接口（现金退款；爱心值回收已实现，见 `refund_reverse` 流水）
    - [ ] 生产 `.env`：`XZ_PAY_MODE=wechat`、`WX_PAY_MODE=direct`、`WX_PAY_MCHID`、`WX_PAY_APPID`、APIv3 密钥/证书/公钥/回调地址
    - [ ] 运行 `node tools/check_wechat_pay_config.js`，确认无阻塞项
    - [ ] 补平台与供货人的采购/代销合同、结算单、发票/完税方案（二清与税务边界需法务/税务确认）
  - 关联：C2（爱心值换零钱的合规风险）。

- [ ] **A2 HTTPS + 备案域名**
  - 代码侧已统一为 `https://xsj.xingxingjob.com`：小程序 `prod/dev`、运营端生产 API、支付回调示例和 Nginx 示例均已同步。
  - 2026-11-09 已部署最新版后端、运营端构建产物和 Let's Encrypt 证书；HTTPS 健康检查返回 200，HTTP 会 301 到 HTTPS，证书续期 dry-run 通过。
  - 当前只剩微信公众平台合法域名配置与微信支付商户凭证；服务器侧的 HTTPS 阻塞已解除。
  - **✅ 小程序备案已完成**（2026-10-28 后台确认「已备案」；微信认证 2026-05-09 已过，主体类型：民办非企业——A1 开商户号用登记证书即可）。
  - 待办：
    - [ ] **域名 ICP 备案（仍待办，与小程序备案是两条独立流程）**：小程序「request 合法域名」必须是已 ICP 备案的域名——先买域名，再在云服务器接入商处提交 ICP 备案（周期 1~3 周，最早启动）
    - [x] SSL 证书并部署 Nginx HTTPS（证书到期 2027-02-07，已配置每日续期检查）
    - [x] `config/index.js` 的 `BASE_URL.prod` 改为真实域名，ENV 切 `prod`
    - [ ] 微信公众平台「开发 → 开发设置 → 服务器域名」配置合法域名（2026-10-28 已定位该页：现有 qingmang.mobi 旧域名不影响，追加即可；**request + downloadFile 两栏都要加**，uploadFile 暂无上传场景可不配；域名每月修改次数有限，一次配齐）
      - **downloadFile 必须包含媒体域名**：`<image>` / `<video>` / `wx.downloadFile` 都走 downloadFile 白名单，只配 request 会导致图片视频在真机加载不出来
      - **私有桶 302 的额外一项**：`/api/media` 会 302 到 `{BUCKET}.oss-{region}.aliyuncs.com` 的签名直链，302 目标是 OSS 域名，**大概率也要进 downloadFile 白名单**（如 `xiangshanji.oss-cn-beijing.aliyuncs.com`）。真机验证：若控制台报「不在合法域名列表」或图片空白，优先补这一项；补不了则改用 CDN 域名（`ALIYUN_OSS_PUBLIC_BASE` + `URL_MODE=public`）把媒体域名收敛成一个
      - 详见 `docs/媒体存储配置-XZ_PUBLIC_BASE_URL-说明-v1.md`
    - [ ] 微信支付回调域名同步配置（A1）

- [ ] **A3 WX_SECRET 配置**（代码侧已完成，2026-10-28：多用户改造落地）
  - ~~现状~~ 已解决：登录曾是单用户模型（`d.user` 单实体，后登录覆盖前者 openid，所有人共用 userId=1 的数据）。已改造为多用户：`mp_users` 变真集合、openid ↔ 用户一一对应、建号/认领/数据隔离，见 `smoke_security` ⑥ 段 3 项新断言。
  - 待办：
    - [x] 微信公众平台拿 AppID / AppSecret 并校验配对（2026-10-29）
      - 正式 appid：`wx6a9e9106e5a638eb`；已同步到 `wx-app/project.config.json`、`server/.env`、`server/.env.example`。
      - 用无效 code 探测 `jscode2session` 返回 `40029 invalid code`（不是 `40125 invalid appsecret`），说明 appid 与 secret 配对有效。
    - [ ] 生产 `.env` 填 `WX_SECRET`（密钥不入库；本机 `server/.env` 保持空值 = 继续演示模式，避免 smoke 测试的固定 code 失效）
      - [x] 已准备本机 git-ignored 片段 `server/.env.production.wechat`（含 `WX_APPID` / `WX_SECRET`）；部署时把两行合并进服务器 `.env` 后重启。
      - [x] 服务端真实登录路径已验证（临时注入环境变量）：`health.wxLogin = wechat-code2session`；无效 code 返回 `40100 登录凭证已失效`，不再落 500。
      - [x] 合并到服务器 `.env` → 重启 → 健康检查确认 `wechat-code2session`。
    - [ ] 真机验证：不同微信登录 → 各自 userId（健康检查 `wxLogin` 字段显示 `code2session` 即已生效）
      - 两个微信各登录一次后，在服务器执行 `node tools/check_wx_login.js`：脚本只读校验「真实 openid ≥ 2、userId 不重复、openid 不重复」。

- [x] **A4 生产数据库 MySQL 落地**（2026-10-28 完成）
  - 本机已落地：`server/.env` 配置 MySQL（root@127.0.0.1），`setup_mysql.js` 建库 38 张 + 种子，`smoke_mysql` 21 项全绿（修复其未跟上批次 4 快递口径的两处 `fulfillType:1`，新增批次 4 反向断言），`audit_roundtrip` 一致性审计通过。
  - 顺带修复：`setup_mysql.js` 新增 `LEGACY_TABLES` 废弃表清理（老库里 `pickup_records` 不会随 schema 删除而消失，只加列不删表的盲区）。commit `001a814`。
  - 剩余（云服务器侧）：
    - [ ] 服务器安装 MySQL 8 → 上传 `server/.env`（换生产密码）→ `node tools/setup_mysql.js --app-user`（建低权限应用账号，服务用 xz_app 不用 root）
    - [ ] 服务器上 `node src/app.js` 确认 `存储驱动 : mysql`
    - [ ] 若服务器 dev 曾用 JSON 驱动积累了要保留的数据：`node tools/migrate_json_to_mysql.js`

- [ ] **A5 演示数据清洗**
  - 现状：dev 环境（本机 JSON 库与云服务器）的种子/演示订单/兑换单不能带上生产。
  - 待办：
    - [ ] 生产库只用 `setup_mysql.js` 灌种子后，人工替换为真实招商数据（店铺/商品/农户）
    - [ ] 复核 `legacyCleanup` 报告（启动日志），确认无 `fulfillType!==2` 残留单

## B. 安全项（上线前必须改）

- [ ] **B1 JWT 密钥**：生产 `XZ_JWT_SECRET` 换随机长串（本机 `.env` 里的是联调值，禁止照抄）
- [ ] **B2 管理端凭证**：
  - [ ] superadmin 初始密码 123456 改掉（MFA 已下线，密码是唯一入口，务必换成独立强口令）
  - [x] 登录失败锁定（连续 5 次锁 15 分钟）与操作审计已启用；`XZ_MFA_DEMO_CODE` 已废弃，不再生效
- [x] **B3 运营端生产地址**：`admin/.env.production` 已统一为 `https://xsj.xingxingjob.com/api`。
- [x] **B4 安全组复核**：8080 不对公网（保持 nginx 80/443 反代）

## C. 业务 / 审核合规

- [ ] **C1 提审资料**：食品/生鲜类目资质（食品经营许可证等）、隐私保护指引（手机号/地址收集声明）、用户协议
- [ ] **C2 「爱心值换零钱」话术与类目**：10 爱心值 = 1 元兑现金，审核可能归为虚拟支付/提现类。文案已避开「提现/下线/团队」；提审前再核一遍话术。打款目前是人工线下转账记 `channelNo`，单量大后接「商家转账到零钱」API
- [ ] **C3 退款闭环演练**：微信退款回调 → 订单退款 → 爱心值 `refund_reverse` 回收（后半段已实现，前半段依赖 A1）
- [ ] **C4 爱心值经济口径（2026-11-02 已改代码，上线前确认）**：买货赠送已删除（原「实付 100% 返值」= 100% 返现套利）；每日签到积分改为**不可换零钱**，只能捐赠/公益时长，兑换只校验可兑部分（40090）；连签奖改为每 7 天一次。上线前核对运营端账户页「可换零钱 / 仅可捐赠」两列与 C 端余额拆分一致。

## D. 运维（上线时一起做）

- [ ] **D1 进程守护**：`server/scripts/` 现全是 Windows 脚本（.cmd/.ps1）；云服务器 Linux 需 systemd unit 或 pm2
- [ ] **D2 数据库备份**：`node tools/backup_db.js` 挂 crontab（每日）
- [ ] **D3 日志**：确认启动日志落盘与轮转（当前 stdout）
- [ ] （可选）D4 订阅消息：发货/打款通知目前是站内信
- [ ] （可选）D5 告警：`/api/health` 有检查端点，无告警通道

## E. 不阻塞的小尾巴

- [ ] `wx-app/config/index.js` 的 `STORY_VIDEO.enabled` 上视频素材时置 true（页面代码已就绪）
- [x] `wx-app/tools/shoot_preview.py` 逐页截图回归（2026-10-29：Chrome headless，52 帧通过；原「需 playwright」记录有误）
- [ ] 云服务器跑一轮 `node tools/smoke_mysql.js` 确认生产库口径

---

## 附：E 批次「内容与荣誉」已落地（2026-10-28，三端 `64e8bf5` / `de860b9` / `0432944`）

原盘点时「曝光位 / 线索池」未排期（原型超前于口径），已拍板开发并全部完成：

- **后端**：`story_videos` 保存商家/商品绑定、转码状态和处理结果；`exposures` 只承载视频加热订单。首页接口不返回任何图片卡，未发布/失败/商品下架的视频直接退出。
- **运营端**：「短视频内容」支持批量上传、目标绑定、转码状态、发布/停用与失败重试；「视频加热订单」支持周期、生效时间、CTR 与取消退款。
- **小程序端**：首页故事流曝光卡渲染（点击先打点再按 linkType 跳转）；新页 `pages/lead-form` 供货入驻表单；「我的」页「我要供货」入口。
- **顺手修复**：`mp.track.js` 匿名上报 500（A3 多用户改造漏网：ctx.user 不再恒存在）；admin build 的系统 Temp 权限问题（构建时把 TEMP 指向项目内目录即可）。
- 回归：server 17 套件全绿（440 项）+ smoke_mock 91 项 + e2e_backend 42 项 + render_preview 25/25 + admin typecheck/build。

上线前无需为此批次追加动作；曝光位卡图素材（`/assets/uploads/`）由运营侧随时在运营端上传替换。

---

## 附：F 批次「爱心值三大出口 + 荣誉证书」已落地（2026-10-28，`9c18704` / `088fb8c` / `f969a71`）

- **F-3 爱心捐赠**（`9c18704`）：10 爱心值=1 元，即时扣减不可撤回；平台 20%/商家 80% 拆分只落台账（donations 表）；错误码 40083/40084/40072；小程序 love 页「捐出去」+ `pages/love-donate`。
- **F-4 公益时长**（`088fb8c`）：档位制（100→2h / 500→10h / 1000→20h），申请挂单不扣钱、人工审核通过时才扣（pass 前重验余额）；编号 GD+日期+6 位；错误码 40085~40088；运营端公益时长审核页（fund:duration:*）+ `pages/love-duration`。
- **F-5 证书编号体系**（`f969a71`）：CERT-YYYY-XXXX 全局编号（作废不回收）、幂等键 (type, refNo)、捐赠联动自动发证（失败不阻断捐赠，响应带 certNo）；运营端捐赠证书台账（content:cert:*）+ `pages/cert-list`。
  > 2026-11-02 调整：证书只保留**捐赠证书**（爱心关爱 / 推广 / 农户荣誉下线），C 端样式改为抖音公益式（照片 + 第 N 位爱心伙伴 + 乡善集 logo 落款），可保存图片到相册；原预印底图 `cert-template.jpg` 不再使用。
- 回归：server 18 套件全绿（含 smoke_donate 14 / smoke_duration 15 / smoke_content 26 / smoke_mysql 21，schema 44 张表）+ smoke_mock 100 + render_preview 28/28 + admin vue-tsc/build。

上线前无需为此批次追加动作。

---

## 建议排期锚点

1. **立即启动**（周期长）：A2 备案、A1 商户号开通审核
2. **代码侧改动很小**：支付段替换（接口形状已预留）、配置切换；预计 1~2 天
3. **提审前一周**：B1~B4 全部完成 + C1/C2 材料准备

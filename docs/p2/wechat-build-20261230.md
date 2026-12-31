# 微信真实构建/预览/上传/核心页冒烟证据（2026-12-30）

- 登录态：`islogin=true`
- AppID：`wx6a9e9106e5a638eb`
- 项目：`wx-app`，`ENV=prod`
- 代码候选 SHA：`7607f0b`

## 真实构建与上传

- `preview`：success，包体 1,951,158 bytes；预览二维码 `preview-qr.png`（470×470）
- `upload`：success，版本 `0.1.0-p2.7607f0b`，描述 `P2 release candidate 7607f0b`，包体 1,959,485 bytes
- 日志：`preview.log`、`upload.log`
- 信息：`preview-info.json`、`upload-info.json`

## 核心页面冒烟（真实 prod 配置、只读）

通过 `miniprogram-automator` + `mp.evaluate(getCurrentPages())` 验证 8/8 PASS：

- 首页 `/pages/home/index`
- 商品列表 `/pages/goods-list/index`
- 商品详情 `/pages/goods-detail/index?goodsId=101`
- 下单确认页 `/pages/order-confirm/index`
- 订单列表 `/pages/order-list/index`
- 我的 `/pages/mine/index`
- 爱心页 `/pages/love/index`
- 消息中心 `/pages/message/index`

未提交订单，未写业务数据。

## 本地原始证据

`.scratch/wechat-build-20261230/`

- `preview-info.json` SHA-256 `6E87C9A6FC81204ECC6223733F89D25C9372E1A60874646BAA7C9A11D3A2B643`
- `upload-info.json` SHA-256 `1127D50C2939144610926C817AC14DBD3F7B128C0CA285C2C6CB4151FF795BC5`
- `core-smoke-eval.log`

## 说明

- `ui_e2e.js --mock` 在该 DevTools 版本下 `page.data()` 超时，未作为证据；已终止并恢复 `ENV=prod`。
- 核心页面冒烟使用 `mp.evaluate` 读取页面状态与路由，未执行写操作。
- 本次没有 CI Runner 要求；真实构建/上传与核心页证据由本记录覆盖。

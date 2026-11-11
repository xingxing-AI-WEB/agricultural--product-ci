# 真实商家数据 Manifest

导入器位于 `server/tools/bootstrap_real_data.js`，默认只预演。正式写库必须同时提供 `--manifest` 与 `--apply`。

manifest 固定放在 `server/data/inbox/bootstrap/real-data.json`。该目录与导入备份均在 `.gitignore` 中，不能提交真实姓名、手机号、身份证/残疾证信息或认领码。

```json
{
  "merchants": [
    {
      "farmerId": 1,
      "merchantKey": "merchant-a",
      "name": "商家名称",
      "contactName": "联系人姓名",
      "displayName": "首页署名覆盖（可选）",
      "phone": "13800000000",
      "province": "省",
      "city": "市",
      "district": "区县",
      "village": "村",
      "disabilityType": "残疾类别",
      "disabilityLevel": 1,
      "story": "经授权的真实商家故事",
      "certStatus": 1
    }
  ],
  "shops": [
    {
      "shopId": 1,
      "farmerId": 1,
      "name": "门店名称",
      "address": "完整门店地址",
      "businessHours": "08:00-19:00",
      "deliveryEnabled": 1,
      "deliveryFeeFen": 300,
      "freeDeliveryFen": 4900,
      "minOrderFen": 0
    }
  ],
  "goods": [
    {
      "goodsId": 1,
      "farmerId": 1,
      "name": "商品名称",
      "categoryKey": "fruit",
      "priceFen": 1990,
      "stock": 100,
      "goodsType": 1,
      "specs": ["500g", "1kg"],
      "images": ["/uploads/真实图片.jpg"],
      "description": "商品真实简介",
      "licenseType": "",
      "licenseUrl": "",
      "licenseIssuer": ""
    }
  ]
}
```

## 校验规则

- 恰好 3 个商家、3 家门店；每个商家恰好 2–3 个商品。
- `farmerId`、`merchantKey`、手机号、`shopId`、`goodsId` 均不可重复。
- 门店与农户一一对应，商家认证状态必须为 1。
- 价格必须为正整数分，库存必须为非负整数。
- 加工食品（`goodsType=2`）必须提供 `licenseType`、`licenseUrl`、`licenseIssuer`。
- 本地图片必须真实存在；缺少图片、简介或库存为 0 的商品保留草稿，其余自动上架。

## 执行

```powershell
cd server
node tools/bootstrap_real_data.js --manifest data/inbox/bootstrap/real-data.json --dry-run
node tools/bootstrap_real_data.js --manifest data/inbox/bootstrap/real-data.json --apply --confirm-database=xiangzhu_youxuan
```

`--apply` 会先检查 `:8080` 已停止，再备份数据库快照、SQL、`server/data/uploads` 和一次性认领码。数据库或 uploads 写入失败时会自动恢复。认领码只写入 `server/backups/bootstrap/<时间>/claim-codes.json`，通过安全渠道分别发送。

## 名单测试数据

本地联调可使用 `server/data/inbox/bootstrap/real-data.test.json`，先导入独立 smoke 库：

```powershell
cd server
$env:DB_NAME = 'xiangzhu_youxuan_smoke3'
node tools/bootstrap_real_data.js --manifest data/inbox/bootstrap/real-data.test.json --apply --confirm-database=xiangzhu_youxuan_smoke3
```

启动 smoke 库时显式指定库名和端口：

```powershell
cd server
$env:DB_NAME = 'xiangzhu_youxuan_smoke3'
$env:PORT = '18080'
node src/app.js
```

测试 manifest 中的手机号、区县、村、价格、库存、图片和商品规格均为占位值，不能直接作为正式商家资料。姓名和故事来自供货人名单，仅用于本地功能联调；正式导入必须补齐已授权、可核实的资料。

### 名单视频联调

本机 `视频/` 目录中的名单素材可用于 smoke 库。当前实际有 8 条唯一视频：张大哥 3 条、丁转成 2 条、杨青 3 条；名单所列丁转成第 2 条尚未找到。张大哥第 1 条和杨青第 1 条原始时长超过 180 秒，测试导入时只截取前 180 秒，原文件不做修改。

视频通过运营端同一套上传、校验和转码链路进入 `story_videos`，最终统一输出 720×1280、H.264 Main、`yuv420p`、AAC 和 faststart。测试绑定元数据位于 Git 忽略的 `server/data/inbox/story-videos/bindings.smoke3.json`，不要在未取得对外发布授权前把原始公开视频用于正式环境。

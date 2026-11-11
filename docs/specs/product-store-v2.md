# 个体农户商品、店铺与内容重构

## 领域口径

- `farmers`：残疾人农户个人身份、认证与结算主体。
- `farmer_stores`：农户专属线上店铺，认证通过后按 `farmer_id` 幂等创建。
- `pickup_points`：店铺下的自提点、发货点或两者兼有，不随农户审核自动创建自提点。
- `goods`：归店铺销售，同时保留 `farmer_id` 做收益和内容溯源。
- `farmer_qualifications`：农户级食品加工资质，可供多个商品复用。
- `story_videos`：必须绑定农户；商品关联通过 `story_video_goods` 多对多表保存。

## 商品性质与分类

商品性质：

1. 生鲜 / 初级农产品
2. 加工食品
3. 工艺品 / 手工作品

分类由 `server/src/productCatalog.js` 统一维护，服务端保存时校验
`category.natureCode` 与 `goodsType` 必须匹配。前端只展示当前性质下的叶子分类。

商品级“助残直供/助残手作”人工编辑入口已移除。历史 `isCharity`、`isHandmade`
字段保留兼容，但助残身份不再作为商品营销标签下发；`isHandmade` 由工艺品性质推导。

## 加工食品资质

查询：

```text
GET /api/admin/goods/qualification-context
  ?farmerId=1&goodsType=2&categoryKey=honey
```

有效资质必须同时满足：

- 属于当前农户
- 审核状态为 `approved`
- 有效期未过
- 类型属于该分类接受的食品加工资质

有有效资质时前端隐藏上传控件；没有时强制上传。上传后的新资质默认为待审核，
审核通过前商品不能上架。旧入驻材料中的 `food_license` 会自动迁移为
`legacy_food_license`。

## 短视频关联

- `story_videos.farmer_id` 必填。
- `story_videos.primary_goods_id` 可空。
- `story_video_goods` 保存视频关联的 0..N 个同农户商品。
- 没有任何关联商品时仍可作为农户介绍视频发布，首页入口引导进入农户店铺。

## 全局搜索

`GET /api/admin/search?q=...&limit=5` 统一返回订单、商品、农户三组结果。
服务端按账号权限和商家数据域过滤，前端顶部搜索框展示联想并跳转原详情页。

当前使用 MySQL 请求级快照编排。数据量、拼写纠错或拼音检索需求明显增长后，
可将同一服务接口替换为 OpenSearch/Elasticsearch 适配器。

## 迁移

旧 `shops` 暂时保留给订单、结算和履约兼容；`farmer_stores.store_id` 与自动生成的
`shop_id` 保持一致。新页面读取专属店铺和履约点，旧 `/shop` 页面已隐藏。
完成订单结算字段迁移后，再移除兼容依赖。

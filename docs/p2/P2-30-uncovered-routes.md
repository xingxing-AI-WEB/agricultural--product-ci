# P2-30 路由覆盖未覆盖清单（CI artifact）

- 来源：GitHub Actions run 52493145546（pull_request）backend artifact `route-coverage`
- 报告：`docs/p2/ci-runs/run-52493145546/artifact-route-coverage/route-coverage.json`
- 口径：方法无关的路径级静态覆盖；不是运行时覆盖率。
- 结果：298/342（87.1%），未覆盖 44 条（含 GET/POST 同路径重复登记）。

| # | 路由 | 分类 | 建议 |
|---|---|---|---|
| 1 | `/api/admin/auth/logout` | 运营端接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 2 | `/api/admin/content/audit/handle` | 运营端接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 3 | `/api/admin/content/audit/list` | 运营端接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 4 | `/api/admin/dashboard/fund-alerts` | 运营端接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 5 | `/api/admin/duration/list` | 运营端接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 6 | `/api/admin/duration/review` | 运营端接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 7 | `/api/admin/farmer/fund` | 运营端接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 8 | `/api/admin/farmer/qualification/material` | 运营端接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 9 | `/api/admin/goods/batch-status` | 运营端接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 10 | `/api/admin/goods/media-delete` | 上传/视频转码（异步/运维） | 待补基线/专项冒烟或确认仅外部调用 |
| 11 | `/api/admin/goods/media-retranscode` | 上传/视频转码（异步/运维） | 待补基线/专项冒烟或确认仅外部调用 |
| 12 | `/api/admin/merchant/settlements` | 运营端接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 13 | `/api/admin/shop/refresh-geo` | 运营端接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 14 | `/api/admin/stats/category-pie` | 运营端接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 15 | `/api/admin/system/platform-config` | 运营端接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 16 | `/api/admin/system/platform-config` | 运营端接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 17 | `/api/admin/upload/video/complete` | 上传/视频转码（异步/运维） | 待补基线/专项冒烟或确认仅外部调用 |
| 18 | `/api/admin/upload/video/part` | 上传/视频转码（异步/运维） | 待补基线/专项冒烟或确认仅外部调用 |
| 19 | `/api/admin/video/retry` | 上传/视频转码（异步/运维） | 待补基线/专项冒烟或确认仅外部调用 |
| 20 | `/api/admin/video/status` | 上传/视频转码（异步/运维） | 待补基线/专项冒烟或确认仅外部调用 |
| 21 | `/api/mp/care/carers` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 22 | `/api/mp/cart/check` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 23 | `/api/mp/content/config` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 24 | `/api/mp/exposure/order` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 25 | `/api/mp/exposure/orders` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 26 | `/api/mp/exposure/pay` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 27 | `/api/mp/farmer/care-visible` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 28 | `/api/mp/farmer/goods` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 29 | `/api/mp/farmer/shop-home` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 30 | `/api/mp/goods/nearby` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 31 | `/api/mp/home/brand-stats` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 32 | `/api/mp/home/nearby` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 33 | `/api/mp/location/report` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 34 | `/api/mp/logistics/kuaidi100/callback` | 外部回调（签名/沙箱） | 待补基线/专项冒烟或确认仅外部调用 |
| 35 | `/api/mp/love/project` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 36 | `/api/mp/love/projects/recommended` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 37 | `/api/mp/merchant/goods/qualification-context` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 38 | `/api/mp/message/read` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 39 | `/api/mp/order/batch-create` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 40 | `/api/mp/order/batch-pay` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 41 | `/api/mp/payment/wechat/notify` | 外部回调（签名/沙箱） | 待补基线/专项冒烟或确认仅外部调用 |
| 42 | `/api/mp/shop/detail` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 43 | `/api/mp/story/click` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |
| 44 | `/api/mp/user/avatar` | 小程序接口 | 待补基线/专项冒烟或确认仅外部调用 |

> 说明：本清单只记录静态扫描缺口，不代表这些接口无前端调用或可删除；不得据此删除路由。

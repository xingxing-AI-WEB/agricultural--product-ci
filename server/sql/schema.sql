-- ============================================================================
-- 乡善集 · MySQL 8.0 结构（与 server/src/drivers/mysqlStore.js 的映射一一对应）
--
-- 设计约定：
--   * 金额一律 BIGINT，单位「分」（与前后端一致，禁止浮点）
--   * 毫秒时间戳用 BIGINT；展示用字符串（'YYYY-MM-DD HH:mm:ss'）用 VARCHAR
--   * 结构化数组/对象用 JSON 列（images / tags / skus 快照 / 物流轨迹 / 退款单 …）
--   * 角色权限用关联表（role_permissions / admin_roles），不塞 JSON
--   * 审计类表只 INSERT：material_logs / operation_logs（合规 C-1 / C-3）
-- ============================================================================

CREATE DATABASE IF NOT EXISTS `xiangzhu_youxuan`
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_0900_ai_ci;

USE `xiangzhu_youxuan`;

-- ---------------------------------------------------------------- 字典 / 基础
CREATE TABLE IF NOT EXISTS `categories` (
  `category_key` VARCHAR(32) NOT NULL COMMENT '一级分类 key',
  `name`         VARCHAR(64) NOT NULL,
  `hero_image`   VARCHAR(512) NOT NULL DEFAULT '',
  `parent_key`   VARCHAR(32) NOT NULL DEFAULT '',
  `nature_code`  VARCHAR(32) NOT NULL DEFAULT '',
  `level`        TINYINT NOT NULL DEFAULT 1,
  `selectable`   TINYINT NOT NULL DEFAULT 1,
  `qualification_policy_code` VARCHAR(64) NOT NULL DEFAULT '',
  `status`       TINYINT NOT NULL DEFAULT 1,
  `sort`         INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`category_key`)
) ENGINE=InnoDB COMMENT='商品分类树（按商品性质强联动）';

CREATE TABLE IF NOT EXISTS `farmer_qualifications` (
  `qualification_id` INT NOT NULL,
  `farmer_id` INT NOT NULL,
  `type_code` VARCHAR(64) NOT NULL DEFAULT '',
  `certificate_no` VARCHAR(64) NOT NULL DEFAULT '',
  `issuer` VARCHAR(128) NOT NULL DEFAULT '',
  `valid_from` VARCHAR(10) NOT NULL DEFAULT '',
  `valid_to` VARCHAR(10) NOT NULL DEFAULT '',
  `file_name` VARCHAR(128) NOT NULL DEFAULT '',
  `file_url` VARCHAR(512) NOT NULL DEFAULT '',
  `status` VARCHAR(24) NOT NULL DEFAULT 'pending',
  `source` VARCHAR(24) NOT NULL DEFAULT 'goods',
  `reviewed_by` INT NOT NULL DEFAULT 0,
  `review_time` VARCHAR(32) NOT NULL DEFAULT '',
  `create_time` VARCHAR(32) NOT NULL DEFAULT '',
  `update_time` VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`qualification_id`),
  KEY `idx_farmer_status` (`farmer_id`, `status`, `valid_to`)
) ENGINE=InnoDB COMMENT='farmer reusable qualifications';

CREATE TABLE IF NOT EXISTS `farmer_stores` (
  `store_id` INT NOT NULL,
  `farmer_id` INT NOT NULL,
  `store_name` VARCHAR(64) NOT NULL,
  `logo` VARCHAR(512) NOT NULL DEFAULT '',
  `intro` VARCHAR(500) NOT NULL DEFAULT '',
  `dispatch_contact_name` VARCHAR(64) NOT NULL DEFAULT '',
  `dispatch_phone` VARCHAR(20) NOT NULL DEFAULT '',
  `dispatch_region` VARCHAR(128) NOT NULL DEFAULT '',
  `dispatch_address` VARCHAR(255) NOT NULL DEFAULT '',
  `status` VARCHAR(24) NOT NULL DEFAULT 'active',
  `onboard_time` VARCHAR(32) NOT NULL DEFAULT '',
  `create_time` VARCHAR(32) NOT NULL DEFAULT '',
  `update_time` VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`store_id`),
  UNIQUE KEY `uk_farmer_store` (`farmer_id`)
) ENGINE=InnoDB COMMENT='farmer online stores';

CREATE TABLE IF NOT EXISTS `pickup_points` (
  `pickup_point_id` INT NOT NULL,
  `store_id` INT NOT NULL,
  `farmer_id` INT NOT NULL,
  `legacy_shop_id` INT NOT NULL DEFAULT 0,
  `name` VARCHAR(64) NOT NULL,
  `point_type` VARCHAR(24) NOT NULL DEFAULT 'pickup',
  `contact_name` VARCHAR(64) NOT NULL DEFAULT '',
  `contact_phone` VARCHAR(20) NOT NULL DEFAULT '',
  `province` VARCHAR(32) NOT NULL DEFAULT '',
  `city` VARCHAR(32) NOT NULL DEFAULT '',
  `district` VARCHAR(32) NOT NULL DEFAULT '',
  `address` VARCHAR(255) NOT NULL DEFAULT '',
  `lng` DECIMAL(10,7) NOT NULL DEFAULT 0,
  `lat` DECIMAL(10,7) NOT NULL DEFAULT 0,
  `geo_hash` VARCHAR(16) NOT NULL DEFAULT '',
  `business_hours` VARCHAR(128) NOT NULL DEFAULT '',
  `pickup_enabled` TINYINT NOT NULL DEFAULT 0,
  `status` VARCHAR(24) NOT NULL DEFAULT 'active',
  `audit_status` VARCHAR(24) NOT NULL DEFAULT 'approved',
  `audit_reason` VARCHAR(255) NOT NULL DEFAULT '',
  `create_time` VARCHAR(32) NOT NULL DEFAULT '',
  `update_time` VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`pickup_point_id`),
  KEY `idx_store` (`store_id`),
  KEY `idx_farmer` (`farmer_id`)
) ENGINE=InnoDB COMMENT='pickup and dispatch points';

CREATE TABLE IF NOT EXISTS `farmers` (
  `farmer_id`           INT NOT NULL COMMENT '农户 ID',
  `merchant_key`        VARCHAR(64) NULL DEFAULT NULL COMMENT '真实数据导入稳定键，用于幂等重跑',
  /*
   * 申请人 / 认领人（mp_users.user_id）。2026-11-06 多租户改造：
   * 自助申请按 user_id 唯一绑定；运营代建时先为 NULL，商家输码认领后回填。
   * 多个 NULL 不参与唯一约束，所以用可空唯一键而不是 NOT NULL DEFAULT 0。
   */
  `user_id`             INT NULL DEFAULT NULL COMMENT '小程序申请人/认领人，NULL=未认领',
  `name`                VARCHAR(128) NOT NULL,
  `contact_name`        VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '联系人姓名',
  `region`              VARCHAR(64)  NOT NULL DEFAULT '',
  `region_json`         JSON NULL COMMENT '省/市/区数组（小程序地区 picker 回填）',
  `village`             VARCHAR(64)  NOT NULL DEFAULT '',
  `region_full`         VARCHAR(128) NOT NULL DEFAULT '' COMMENT '省·市·村（C 端只展示到这一级）',
  `disability_type`     VARCHAR(32)  NOT NULL DEFAULT '',
  `disability_level`    TINYINT NOT NULL DEFAULT 0 COMMENT '残疾等级 1-4，0=未填',
  `business_type`       VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '经营类型（2026-11-06 删除，保留列兼容历史）',
  `cert_status`         TINYINT NOT NULL DEFAULT 0 COMMENT '0 待审核 / 1 已认证 / 2 已驳回',
  `income_total`        BIGINT  NOT NULL DEFAULT 0 COMMENT '累计增收（分）',
  -- 敏感字段：仅服务端留存，C 端接口一律不下发（合规红线）
  `phone`               VARCHAR(20)  NOT NULL DEFAULT '',
  `id_card_no`          VARCHAR(32)  NOT NULL DEFAULT '',
  `disability_card_no`  VARCHAR(32)  NOT NULL DEFAULT '',
  `story`               TEXT NULL COMMENT '农户故事（取得书面授权后发布）',
  -- 旧单条视频字段仅兼容历史数据；新首页只读取 story_videos。
  `video_url`           VARCHAR(512) NOT NULL DEFAULT '' COMMENT '旧单条视频地址（兼容）',
  `video_poster`        VARCHAR(512) NOT NULL DEFAULT '' COMMENT '旧视频封面（兼容）',
  `video_duration_sec`  INT NOT NULL DEFAULT 0 COMMENT '旧视频时长（兼容）',
  `enroll_code`         VARCHAR(16) NOT NULL DEFAULT '' COMMENT '一次性 6 位商家认领码；使用后清空',
  PRIMARY KEY (`farmer_id`),
  UNIQUE KEY `uk_user` (`user_id`) COMMENT '一个微信号只能绑定一位农户；NULL 不参与唯一',
  UNIQUE KEY `uk_merchant_key` (`merchant_key`) COMMENT 'NULL 不参与唯一约束',
  KEY `idx_cert_status` (`cert_status`)
) ENGINE=InnoDB COMMENT='残疾人农户档案';

CREATE TABLE IF NOT EXISTS `goods` (
  `goods_id`      INT NOT NULL,
  `name`          VARCHAR(128) NOT NULL,
  `category_key`  VARCHAR(32)  NOT NULL,
  `farmer_id`     INT NOT NULL,
  `farmer_name`   VARCHAR(128) NOT NULL DEFAULT '',
  `farmer_region` VARCHAR(128) NOT NULL DEFAULT '',
  `price`         BIGINT NOT NULL DEFAULT 0 COMMENT '售价（分）',
  `origin_price`  BIGINT NOT NULL DEFAULT 0 COMMENT '划线价（分）',
  `main_image`    VARCHAR(512) NOT NULL DEFAULT '',
  `images`        JSON NULL COMMENT '轮播图 URL 数组',
  `tags`          JSON NULL,
  `services`      JSON NULL COMMENT '服务承诺',
  `specs`         JSON NULL COMMENT '规格名数组（同规格同价，Q3）',
  `is_charity`    TINYINT NOT NULL DEFAULT 1,
  `is_handmade`   TINYINT NOT NULL DEFAULT 0,
  `goods_type`    TINYINT NOT NULL DEFAULT 1 COMMENT '1 生鲜/初级、2 加工食品、3 工艺品',
  `license_type`  VARCHAR(32) NOT NULL DEFAULT '' COMMENT 'food_production/business_license/coop_certificate/village_proof/gov_recommend',
  `license_url`   VARCHAR(512) NOT NULL DEFAULT '' COMMENT '资质图片',
  `license_issuer` VARCHAR(128) NOT NULL DEFAULT '' COMMENT '出具主体（合作社/村委会/政府部门）',
  `video_url`     VARCHAR(512) NOT NULL DEFAULT '' COMMENT '商品视频',
  `video_poster`  VARCHAR(512) NOT NULL DEFAULT '' COMMENT '视频封面',
  `primary_video_id` INT NOT NULL DEFAULT 0 COMMENT 'story_videos primary relation',
  `sold_count`    INT NOT NULL DEFAULT 0,
  `stock`         INT NOT NULL DEFAULT 0,
  `weight_g`      INT NOT NULL DEFAULT 0 COMMENT '单件重量（克），0=不计重',
  `status`        TINYINT NOT NULL DEFAULT 1 COMMENT '1 上架 / 0 商家下架 / 2 平台强制下架',
  `offline_reason` VARCHAR(255) NOT NULL DEFAULT '' COMMENT '平台强制下架原因',
  `offline_suggestion` VARCHAR(500) NOT NULL DEFAULT '' COMMENT '平台整改建议',
  `offline_by_admin_id` INT NOT NULL DEFAULT 0,
  `offline_by_name` VARCHAR(64) NOT NULL DEFAULT '',
  `offline_time` VARCHAR(32) NOT NULL DEFAULT '',
  `review_status` VARCHAR(32) NOT NULL DEFAULT '' COMMENT 'pending=商家已修改待平台复核',
  `review_submit_time` VARCHAR(32) NOT NULL DEFAULT '',
  `sort`          INT NOT NULL DEFAULT 0,
  `description`   TEXT NULL,
  -- v0.4 社区电商转型：挂门店 + LBS 粗筛 + 履约方式
  `shop_id`      INT NOT NULL DEFAULT 0 COMMENT '所属门店 ID（0=老农产路径）',
  `lng`          DECIMAL(10,7) NOT NULL DEFAULT 0 COMMENT '经度（GCJ-02）',
  `lat`          DECIMAL(10,7) NOT NULL DEFAULT 0 COMMENT '纬度（GCJ-02）',
  `geo_hash`     VARCHAR(16) NOT NULL DEFAULT '' COMMENT 'Geohash（范围粗筛）',
  `fulfill_types` JSON NULL COMMENT '履约方式：["pickup","delivery"]',
  PRIMARY KEY (`goods_id`),
  KEY `idx_category` (`category_key`, `status`),
  KEY `idx_farmer` (`farmer_id`),
  KEY `idx_shop` (`shop_id`),
  KEY `idx_geo` (`geo_hash`)
) ENGINE=InnoDB COMMENT='商品';

-- 商品多媒体：图片与视频统一轮播（《商品详情处理方案》第二阶段）
-- goods.main_image / images / video_url / video_poster 继续保留并保持同步，旧客户端不受影响
CREATE TABLE IF NOT EXISTS `goods_media` (
  `id`            BIGINT NOT NULL AUTO_INCREMENT,
  `goods_id`      INT NOT NULL DEFAULT 0 COMMENT '所属商品；0=运营端草稿',
  `media_type`    VARCHAR(16) NOT NULL COMMENT 'image / video',
  `role_type`     VARCHAR(16) NOT NULL DEFAULT 'gallery' COMMENT 'cover / gallery / product_video',
  `url`           VARCHAR(512) NOT NULL,
  `poster_url`    VARCHAR(512) NOT NULL DEFAULT '',
  `thumbnail_url` VARCHAR(512) NOT NULL DEFAULT '',
  `duration_ms`   INT NOT NULL DEFAULT 0,
  `width`         INT NOT NULL DEFAULT 0,
  `height`        INT NOT NULL DEFAULT 0,
  `size_bytes`    BIGINT NOT NULL DEFAULT 0,
  `mime_type`     VARCHAR(64) NOT NULL DEFAULT '',
  `sort`          INT NOT NULL DEFAULT 0 COMMENT '越小越靠前，0 通常为视频首屏',
  `status`        VARCHAR(24) NOT NULL DEFAULT 'ready' COMMENT 'uploaded/queued/processing/ready/failed',
  `error_message` VARCHAR(255) NOT NULL DEFAULT '',
  `source_url`    VARCHAR(512) NOT NULL DEFAULT '' COMMENT '视频原始素材（转码用）',
  `checksum`      VARCHAR(64) NOT NULL DEFAULT '' COMMENT '内容指纹，秒传去重（2026-11-26）',
  `uploader_admin_id` INT NOT NULL DEFAULT 0 COMMENT '上传者账号 id；草稿行只能由本人操作',
  `attempt_count` INT NOT NULL DEFAULT 0,
  `lease_until`   BIGINT NOT NULL DEFAULT 0 COMMENT '转码租约（多实例防重）',
  `create_time`   DATETIME NOT NULL,
  `update_time`   DATETIME NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_goods_sort` (`goods_id`, `sort`),
  KEY `idx_status` (`status`, `media_type`)
) ENGINE=InnoDB COMMENT='商品多媒体（图片/视频统一轮播）';

-- 商品评价（2026-11-16）：详情页评价数 / 好评率与列表卡片同源
CREATE TABLE IF NOT EXISTS `reviews` (
  `id`              INT NOT NULL,
  `order_no`        VARCHAR(32) NOT NULL DEFAULT '' COMMENT '来源订单；种子数据用 SEED-*',
  `goods_id`        INT NOT NULL DEFAULT 0,
  `sku_id`          INT NOT NULL DEFAULT 0,
  `shop_id`         INT NOT NULL DEFAULT 0,
  `farmer_id`       INT NOT NULL DEFAULT 0,
  `goods_name`      VARCHAR(128) NOT NULL DEFAULT '' COMMENT '下单时商品名快照',
  `goods_image`     VARCHAR(512) NOT NULL DEFAULT '' COMMENT '下单时商品图快照',
  `user_id`         INT NOT NULL DEFAULT 0,
  `nickname`        VARCHAR(64) NOT NULL DEFAULT '' COMMENT '买家昵称；读取时脱敏',
  `nickname_masked` TINYINT NOT NULL DEFAULT 0 COMMENT '1=已脱敏，读取时不再二次处理',
  `rating`          TINYINT NOT NULL DEFAULT 5 COMMENT '1-5 星；4 星及以上计入好评',
  `content`         VARCHAR(1000) NOT NULL DEFAULT '',
  `spec_text`       VARCHAR(128) NOT NULL DEFAULT '',
  `status`          TINYINT NOT NULL DEFAULT 1 COMMENT '0=运营下架，不参与展示',
  `sort`            INT NOT NULL DEFAULT 0,
  `create_time`     VARCHAR(32) NOT NULL DEFAULT '',
  `reply_content`   VARCHAR(500) NOT NULL DEFAULT '' COMMENT '商家回复',
  `reply_time`      VARCHAR(32) NOT NULL DEFAULT '',
  `reply_by_name`   VARCHAR(64) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_goods_status` (`goods_id`, `status`),
  KEY `idx_farmer` (`farmer_id`),
  KEY `idx_order` (`order_no`),
  UNIQUE KEY `uk_order_goods_sku` (`order_no`, `goods_id`, `sku_id`)
) ENGINE=InnoDB COMMENT='商品评价（买家提交 + 商家回复）';

-- 违禁词库（2026-11-16）：运营可增删启停，商品保存时按启用词校验
CREATE TABLE IF NOT EXISTS `banned_words` (
  `id`          INT NOT NULL,
  `word`        VARCHAR(64) NOT NULL,
  `category`    VARCHAR(32) NOT NULL DEFAULT '其他违规',
  `level`       VARCHAR(16) NOT NULL DEFAULT 'block' COMMENT 'block=拦截 / warn=提示',
  `enabled`     TINYINT NOT NULL DEFAULT 1,
  `create_time` VARCHAR(32) NOT NULL DEFAULT '',
  `update_time` VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_word` (`word`),
  KEY `idx_enabled` (`enabled`)
) ENGINE=InnoDB COMMENT='违禁词库';

CREATE TABLE IF NOT EXISTS `skus` (
  `sku_id`     INT NOT NULL,
  `goods_id`   INT NOT NULL,
  `spec_name`  VARCHAR(64) NOT NULL,
  `price`      BIGINT NOT NULL DEFAULT 0,
  `stock`      INT NOT NULL DEFAULT 0,
  `sold_count` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`sku_id`),
  KEY `idx_goods` (`goods_id`),
  CONSTRAINT `fk_sku_goods` FOREIGN KEY (`goods_id`) REFERENCES `goods` (`goods_id`) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='商品规格（同规格同价）';

-- ---------------------------------------------------------------- 用户 / 地址
CREATE TABLE IF NOT EXISTS `mp_users` (
  `user_id`              INT NOT NULL,
  `openid`               VARCHAR(64) NOT NULL DEFAULT '' COMMENT '微信 openid',
  `nickname`             VARCHAR(64) NOT NULL DEFAULT '',
  `avatar`               VARCHAR(512) NOT NULL DEFAULT '',
  `role_tag`             VARCHAR(32) NOT NULL DEFAULT '',
  `coupon_count`         INT NOT NULL DEFAULT 0,
  `is_login`             TINYINT NOT NULL DEFAULT 0,
  `love_order_count_base` INT NOT NULL DEFAULT 0 COMMENT '历史累计（服务端维护）',
  `love_point_base`      INT NOT NULL DEFAULT 0,
  -- v0.4 社区电商转型：一级分销邀请关系
  `invite_code`      VARCHAR(16) NOT NULL DEFAULT '' COMMENT '用户专属邀请码',
  `inviter_user_id`  INT NOT NULL DEFAULT 0,
  `inviter_bind_time` BIGINT NOT NULL DEFAULT 0 COMMENT '绑定上级时间戳（毫秒）',
  -- 2026-11-25（P1-4）：显式标记「占位/演示账号，允许首个微信登录者认领」。
  -- 认领只为把「预置用户=userId 1」的演示与 e2e 断言续上；默认 0 = 不可认领。
  -- 生产环境另有启动自检硬拦（XZ_ALLOW_OPENID_CLAIM 为 fatal）。
  `claimable`        TINYINT NOT NULL DEFAULT 0 COMMENT '1=允许被首个微信登录认领',
  PRIMARY KEY (`user_id`),
  KEY `idx_openid` (`openid`),
  KEY `idx_invite_code` (`invite_code`)
) ENGINE=InnoDB COMMENT='小程序用户';

CREATE TABLE IF NOT EXISTS `addresses` (
  `address_id` INT NOT NULL,
  `user_id`    INT NOT NULL,
  `name`       VARCHAR(64) NOT NULL,
  `phone`      VARCHAR(20) NOT NULL,
  `region`     VARCHAR(128) NOT NULL DEFAULT '',
  `detail`     VARCHAR(255) NOT NULL DEFAULT '',
  `is_default` TINYINT NOT NULL DEFAULT 0,
  `addr_type`  TINYINT NOT NULL DEFAULT 1 COMMENT '1 配送地址/2 自提点（本期不用）',
  -- v0.4：配送距离以收货地址坐标为准，这两列是配送链路的前置条件。
  -- 缺它们时服务端会拒绝配送（无法判断是否在配送范围内），不要再回退到兜底坐标。
  `lng`        DECIMAL(10,7) NOT NULL DEFAULT 0 COMMENT 'GCJ-02 经度；0=未知',
  `lat`        DECIMAL(10,7) NOT NULL DEFAULT 0 COMMENT 'GCJ-02 纬度；0=未知',
  PRIMARY KEY (`address_id`),
  KEY `idx_user` (`user_id`),
  KEY `idx_geo` (`lng`, `lat`)
) ENGINE=InnoDB COMMENT='收货地址';

CREATE TABLE IF NOT EXISTS `carts` (
  `cart_id`  VARCHAR(32) NOT NULL,
  `user_id`  INT NOT NULL,
  `goods_id` INT NOT NULL,
  `sku_id`   INT NOT NULL,
  `qty`      INT NOT NULL DEFAULT 1,
  `checked`  TINYINT NOT NULL DEFAULT 1,
  `added_at` BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (`cart_id`),
  UNIQUE KEY `uk_user_sku` (`user_id`, `sku_id`)
) ENGINE=InnoDB COMMENT='服务端购物车（未登录也可用客户端本地车）';

-- ---------------------------------------------------------------- 交易
CREATE TABLE IF NOT EXISTS `orders` (
  `order_no`         VARCHAR(32) NOT NULL,
  `user_id`          INT NOT NULL,
  `status`           TINYINT NOT NULL DEFAULT 0 COMMENT '0 待付款/1 待发货/2 待收货/3 已完成/4 已取消/5 售后中/6 已退款',
  `create_time`      BIGINT NOT NULL,
  `pay_time`         BIGINT NULL,
  `ship_time`        BIGINT NULL,
  `receive_time`     BIGINT NULL,
  `finish_time`      BIGINT NULL,
  `cancel_time`      BIGINT NULL,
  `total_amount`     BIGINT NOT NULL DEFAULT 0 COMMENT '商品总额（分）',
  `freight_amount`   BIGINT NOT NULL DEFAULT 0 COMMENT '运费（分）',
  `pay_amount`       BIGINT NOT NULL DEFAULT 0 COMMENT '实付（分）',
  `payment_mode`     VARCHAR(16) NOT NULL DEFAULT '' COMMENT 'mock/wechat',
  `payment_status`   VARCHAR(24) NOT NULL DEFAULT 'unpaid' COMMENT 'unpaid/pending/paid/refunding/refunded/closed',
  `out_trade_no`     VARCHAR(32) NOT NULL DEFAULT '' COMMENT '最近一次支付尝试的商户订单号',
  `transaction_id`   VARCHAR(64) NOT NULL DEFAULT '' COMMENT '微信支付订单号',
  `prepay_id`        VARCHAR(64) NOT NULL DEFAULT '' COMMENT '小程序支付预支付标识',
  `remark`           VARCHAR(255) NOT NULL DEFAULT '',
  `receiver_name`    VARCHAR(64) NOT NULL DEFAULT '',
  `receiver_phone`   VARCHAR(20) NOT NULL DEFAULT '',
  `receiver_address` VARCHAR(255) NOT NULL DEFAULT '',
  `express`          JSON NULL COMMENT '物流：{company,no,traces[]}',
  `refund`           JSON NULL COMMENT '售后：{refundNo,reason,amount,status,...}',
  `urge_count`       INT NOT NULL DEFAULT 0 COMMENT '催付次数（≤2，Q13）',
  `urge_times`       JSON NULL,
  `after_sale_result` VARCHAR(16) NOT NULL DEFAULT '' COMMENT '同意 / 驳回',
  `cancel_reason`    VARCHAR(32) NOT NULL DEFAULT '' COMMENT 'timeout / user',
  -- 批次 4 社区电商履约：全国发快递（自提已下线，2026-10-27）
  `shop_id`        INT NOT NULL DEFAULT 0 COMMENT '发货店铺',
  `fulfill_type`   TINYINT NOT NULL DEFAULT 0 COMMENT '0 老路径/2 全国快递（1 自提已下线）',
  `deliver_time`   BIGINT NULL,
  `delivery_fee`   BIGINT NOT NULL DEFAULT 0 COMMENT '快递费（分），满额包邮为 0',
  `parent_order_no` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '拆单父单号（预留）',
  `inviter_user_id` INT NOT NULL DEFAULT 0 COMMENT '邀请人快照（佣金冻结/解冻用）',
  `source_story_video_id` INT NOT NULL DEFAULT 0 COMMENT '内容归因：下单来源故事视频 id（未归因=0）',
  -- 跨端一致性（2026-11-03）
  `version`              INT NOT NULL DEFAULT 0 COMMENT '乐观锁版本号，每次状态变更 +1',
  `status_before_refund` TINYINT NOT NULL DEFAULT -1 COMMENT '进入售后(5)时定格的退款前状态；驳回/退款失败只能回退到它',
  `discount_fen`         BIGINT NOT NULL DEFAULT 0 COMMENT '平台优惠（券/活动），本期恒 0',
  `deduct_fen`           BIGINT NOT NULL DEFAULT 0 COMMENT '自购抵扣（佣金池抵扣，只抵货款不抵运费）',
  `discount_detail`      JSON NULL COMMENT '金额构成明细：{lines:[{skuId,qty,amountFen,rateBp,deductFen}]}',
  `freight_detail`       JSON NULL COMMENT '运费快照：区域、计费重量、首重续重、包邮',
  PRIMARY KEY (`order_no`),
  KEY `idx_user_status` (`user_id`, `status`),
  KEY `idx_create_time` (`create_time`),
  KEY `idx_shop` (`shop_id`),
  KEY `idx_inviter` (`inviter_user_id`)
) ENGINE=InnoDB COMMENT='订单（状态机 0-6，服务端唯一口径）';

CREATE TABLE IF NOT EXISTS `order_items` (
  `id`            BIGINT NOT NULL AUTO_INCREMENT,
  `order_no`      VARCHAR(32) NOT NULL,
  `goods_id`      INT NOT NULL,
  `sku_id`        INT NOT NULL,
  `goods_name`    VARCHAR(128) NOT NULL DEFAULT '',
  `spec`          VARCHAR(64) NOT NULL DEFAULT '',
  `image`         VARCHAR(512) NOT NULL DEFAULT '',
  `price`         BIGINT NOT NULL DEFAULT 0 COMMENT '成交单价（分，下单时快照）',
  `qty`           INT NOT NULL DEFAULT 1,
  `farmer_id`     INT NOT NULL,
  `farmer_name`   VARCHAR(128) NOT NULL DEFAULT '',
  `farmer_income` BIGINT NOT NULL DEFAULT 0 COMMENT '农户到手（分，结算口径）',
  -- 跨端一致性（2026-11-03）：明细行落门店快照，订单归属门店不能只靠主表判（串单 R13）
  `shop_id`       INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `idx_order` (`order_no`),
  KEY `idx_farmer` (`farmer_id`),
  CONSTRAINT `fk_item_order` FOREIGN KEY (`order_no`) REFERENCES `orders` (`order_no`) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='订单明细（含农户收益分摊）';

-- ---------------------------------------------------------------- 故事视频（2026-11-06）
CREATE TABLE IF NOT EXISTS `story_videos` (
  `story_video_id` INT NOT NULL,
  `farmer_id` INT NOT NULL,
  `shop_id` INT NOT NULL DEFAULT 0,
  `goods_id` INT NOT NULL,
  `primary_goods_id` INT NOT NULL DEFAULT 0,
  `scope_type` VARCHAR(24) NOT NULL DEFAULT 'farmer_story',
  `display_name` VARCHAR(128) NOT NULL DEFAULT '',
  `title` VARCHAR(128) NOT NULL DEFAULT '',
  `description` VARCHAR(500) NOT NULL DEFAULT '',
  `source_name` VARCHAR(255) NOT NULL DEFAULT '',
  `source_url` VARCHAR(512) NOT NULL DEFAULT '',
  `video_url` VARCHAR(512) NOT NULL DEFAULT '',
  `poster_url` VARCHAR(512) NOT NULL DEFAULT '',
  `duration_sec` INT NOT NULL DEFAULT 0,
  `width` INT NOT NULL DEFAULT 0,
  `height` INT NOT NULL DEFAULT 0,
  `bytes` BIGINT NOT NULL DEFAULT 0,
  `status` VARCHAR(24) NOT NULL DEFAULT 'uploaded' COMMENT 'uploaded/queued/processing/ready/failed/disabled',
  `enabled` TINYINT NOT NULL DEFAULT 0,
  `sort` INT NOT NULL DEFAULT 0,
  `error_message` VARCHAR(255) NOT NULL DEFAULT '',
  `attempt_count` INT NOT NULL DEFAULT 0,
  `lease_until` BIGINT NOT NULL DEFAULT 0,
  `upload_admin_id` INT NOT NULL DEFAULT 0,
  `upload_admin_name` VARCHAR(64) NOT NULL DEFAULT '',
  `publish_time` BIGINT NOT NULL DEFAULT 0,
  `create_time` VARCHAR(32) NOT NULL DEFAULT '',
  `update_time` VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`story_video_id`),
  KEY `idx_farmer_status` (`farmer_id`, `status`, `enabled`),
  KEY `idx_goods` (`goods_id`),
  KEY `idx_queue` (`status`, `lease_until`)
) ENGINE=InnoDB COMMENT='商家+商品的短视频内容';

-- ---------------------------------------------------------------- 支付/退款流水（2026-11-06 第二批）
CREATE TABLE IF NOT EXISTS `story_video_goods` (
  `id` INT NOT NULL,
  `story_video_id` INT NOT NULL,
  `goods_id` INT NOT NULL,
  `relation_type` VARCHAR(24) NOT NULL DEFAULT 'related',
  `sort` INT NOT NULL DEFAULT 0,
  `create_time` VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_video_goods` (`story_video_id`, `goods_id`),
  KEY `idx_goods` (`goods_id`)
) ENGINE=InnoDB COMMENT='video to goods many-to-many';

CREATE TABLE IF NOT EXISTS `goods_qualification_bindings` (
  `id` INT NOT NULL,
  `goods_id` INT NOT NULL,
  `qualification_id` INT NOT NULL,
  `source_type` VARCHAR(24) NOT NULL DEFAULT 'farmer',
  `create_time` VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_goods_qualification` (`goods_id`, `qualification_id`),
  KEY `idx_qualification` (`qualification_id`)
) ENGINE=InnoDB COMMENT='goods to qualification bindings';

CREATE TABLE IF NOT EXISTS `payment_transactions` (
  `id`             BIGINT NOT NULL AUTO_INCREMENT,
  `order_no`       VARCHAR(32) NOT NULL,
  `provider`       VARCHAR(16) NOT NULL DEFAULT 'mock' COMMENT 'mock/wechat',
  `provider_mode`  VARCHAR(16) NOT NULL DEFAULT 'mock' COMMENT 'mock/direct/partner',
  `sub_mchid`      VARCHAR(32) NOT NULL DEFAULT '' COMMENT '二级商户号（partner 模式）',
  `out_trade_no`   VARCHAR(32) NOT NULL,
  `transaction_id` VARCHAR(64) NOT NULL DEFAULT '',
  `prepay_id`      VARCHAR(64) NOT NULL DEFAULT '',
  `amount_fen`     BIGINT NOT NULL DEFAULT 0,
  `payer_openid`   VARCHAR(128) NOT NULL DEFAULT '',
  `status`         VARCHAR(24) NOT NULL DEFAULT 'pending' COMMENT 'pending/paid/closed/failed',
  `callback_event_id` VARCHAR(64) NOT NULL DEFAULT '',
  `success_time`   BIGINT NULL,
  `raw`            JSON NULL,
  `create_time`    BIGINT NOT NULL,
  `update_time`    BIGINT NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_out_trade_no` (`out_trade_no`),
  KEY `idx_order` (`order_no`),
  KEY `idx_transaction` (`transaction_id`)
) ENGINE=InnoDB COMMENT='支付尝试与渠道支付流水';

CREATE TABLE IF NOT EXISTS `payment_notify_events` (
  `event_id`       VARCHAR(64) NOT NULL,
  `provider`       VARCHAR(16) NOT NULL DEFAULT 'mock',
  `event_type`     VARCHAR(32) NOT NULL DEFAULT 'payment.success',
  `order_no`       VARCHAR(32) NOT NULL DEFAULT '',
  `transaction_id` VARCHAR(64) NOT NULL DEFAULT '',
  `amount_fen`     BIGINT NOT NULL DEFAULT 0,
  `payload`        JSON NULL,
  `status`         VARCHAR(24) NOT NULL DEFAULT 'processed',
  `message`        VARCHAR(255) NOT NULL DEFAULT '',
  `create_time`    BIGINT NOT NULL,
  `process_time`   BIGINT NOT NULL,
  PRIMARY KEY (`event_id`),
  KEY `idx_order` (`order_no`)
) ENGINE=InnoDB COMMENT='支付/退款通知幂等事件';

CREATE TABLE IF NOT EXISTS `refund_transactions` (
  `id`              BIGINT NOT NULL AUTO_INCREMENT,
  `refund_no`       VARCHAR(32) NOT NULL COMMENT '内部售后单号',
  `out_refund_no`   VARCHAR(32) NOT NULL COMMENT '渠道退款单号',
  `order_no`        VARCHAR(32) NOT NULL,
  `out_trade_no`    VARCHAR(32) NOT NULL DEFAULT '',
  `transaction_id`  VARCHAR(64) NOT NULL DEFAULT '',
  `amount_fen`      BIGINT NOT NULL DEFAULT 0,
  `status`          VARCHAR(24) NOT NULL DEFAULT 'pending_audit',
  `reason`          VARCHAR(255) NOT NULL DEFAULT '',
  `channel_refund_id` VARCHAR(64) NOT NULL DEFAULT '',
  `notify_event_id` VARCHAR(64) NOT NULL DEFAULT '',
  `state_history`   JSON NULL,
  `success_time`    BIGINT NULL,
  `create_time`     BIGINT NOT NULL,
  `update_time`     BIGINT NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_refund_no` (`refund_no`),
  UNIQUE KEY `uk_out_refund_no` (`out_refund_no`),
  KEY `idx_order` (`order_no`),
  KEY `idx_transaction` (`transaction_id`)
) ENGINE=InnoDB COMMENT='退款尝试与渠道退款流水';

CREATE TABLE IF NOT EXISTS `idempotents` (
  `idempotent_key` VARCHAR(64) NOT NULL COMMENT '下单幂等键',
  `order_no`       VARCHAR(32) NOT NULL,
  PRIMARY KEY (`idempotent_key`)
) ENGINE=InnoDB COMMENT='下单防重';

-- ---------------------------------------------------------------- 消息
CREATE TABLE IF NOT EXISTS `messages` (
  `msg_id`    INT NOT NULL,
  `user_id`   INT NOT NULL,
  `type`      VARCHAR(16) NOT NULL COMMENT 'cert / order / fund / goods',
  `scope`     VARCHAR(16) NOT NULL DEFAULT 'user' COMMENT 'user=买家消息 / merchant=商家工作台消息',
  `title`     VARCHAR(128) NOT NULL DEFAULT '',
  `content`   VARCHAR(512) NOT NULL DEFAULT '',
  `time`      VARCHAR(32) NOT NULL DEFAULT '',
  `read_flag` TINYINT NOT NULL DEFAULT 0,
  `goods_id`  INT NOT NULL DEFAULT 0 COMMENT '商品消息关联商品，0=无',
  `notice_key` VARCHAR(128) NOT NULL DEFAULT '' COMMENT '业务幂等键；同用户同键只推一条',
  PRIMARY KEY (`msg_id`),
  KEY `idx_user` (`user_id`, `read_flag`)
) ENGINE=InnoDB COMMENT='C 端站内信（认证 / 订单 / 资金 / 商品）';

CREATE TABLE IF NOT EXISTS `admin_messages` (
  `id`          INT NOT NULL,
  `type`        VARCHAR(16) NOT NULL,
  `title`       VARCHAR(128) NOT NULL DEFAULT '',
  `content`     VARCHAR(512) NOT NULL DEFAULT '',
  `link`        VARCHAR(128) NOT NULL DEFAULT '',
  `read_flag`   TINYINT NOT NULL DEFAULT 0,
  `notice_key`  VARCHAR(128) NOT NULL DEFAULT '' COMMENT '业务幂等键；同键只推一条',
  `target_role` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '定向角色；空=全部运营，SUPER_ADMIN=仅超管',
  `create_time` VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB COMMENT='运营端消息中心';

-- ---------------------------------------------------------------- 助残专区内容
CREATE TABLE IF NOT EXISTS `banners` (
  `id`           INT NOT NULL,
  `title`        VARCHAR(128) NOT NULL DEFAULT '',
  `image`        VARCHAR(512) NOT NULL DEFAULT '',
  `position`     VARCHAR(32) NOT NULL DEFAULT 'home_main',
  `link_type`    VARCHAR(16) NOT NULL DEFAULT 'category' COMMENT 'goods / category / content / link',
  `link_value`   VARCHAR(128) NOT NULL DEFAULT '',
  `sort`         INT NOT NULL DEFAULT 0,
  `status`       TINYINT NOT NULL DEFAULT 1 COMMENT '1 启用 / 0 下架',
  `impressions`  BIGINT NOT NULL DEFAULT 0,
  `click_count`  BIGINT NOT NULL DEFAULT 0,
  `start_time`   VARCHAR(32) NOT NULL DEFAULT '',
  `end_time`     VARCHAR(32) NOT NULL DEFAULT '',
  `create_time`  VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB COMMENT='首页 / 专区 Banner';

CREATE TABLE IF NOT EXISTS `contents` (
  `id`           INT NOT NULL,
  `title`        VARCHAR(128) NOT NULL DEFAULT '',
  `content_type` VARCHAR(32) NOT NULL DEFAULT '',
  `cover_image`  VARCHAR(512) NOT NULL DEFAULT '',
  `body`         TEXT NULL,
  `farmer_id`    INT NULL,
  `read_count`   INT NOT NULL DEFAULT 0,
  `status`       TINYINT NOT NULL DEFAULT 0 COMMENT '1 已发布 / 0 未发布',
  `audit_status` TINYINT NOT NULL DEFAULT 0 COMMENT '0 待审核 / 1 通过 / 2 驳回',
  `audit_by`     VARCHAR(64) NOT NULL DEFAULT '',
  `audit_time`   VARCHAR(32) NOT NULL DEFAULT '',
  `publish_time` VARCHAR(32) NOT NULL DEFAULT '',
  `submit_by`    VARCHAR(64) NOT NULL DEFAULT '' COMMENT '提交人（不得自审）',
  `create_time`  VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB COMMENT='助残专区内容（先审后发）';

CREATE TABLE IF NOT EXISTS `charity_projects` (
  `project_id`   INT NOT NULL,
  `title`        VARCHAR(128) NOT NULL DEFAULT '',
  `sub_title`    VARCHAR(255) NOT NULL DEFAULT '',
  `cover`        VARCHAR(512) NOT NULL DEFAULT '',
  `intro`        TEXT NULL,
  `goal_fen`     BIGINT NOT NULL DEFAULT 0,
  `outcomes`     JSON NULL,
  `updates`      JSON NULL,
  `status`       TINYINT NOT NULL DEFAULT 1 COMMENT '1 active / 0 disabled / 2 completed',
  `recommended`  TINYINT NOT NULL DEFAULT 0,
  `sort`         INT NOT NULL DEFAULT 0,
  `start_time`   VARCHAR(32) NOT NULL DEFAULT '',
  `end_time`     VARCHAR(32) NOT NULL DEFAULT '',
  `audit_status` TINYINT NOT NULL DEFAULT 1 COMMENT '审核状态：0 待审 / 1 通过 / 2 驳回（存量行=通过；新建行由保存方显式写 0）',
  `audit_note`   VARCHAR(255) NOT NULL DEFAULT '' COMMENT '审核意见（驳回必填）',
  `audit_time`   VARCHAR(32) NOT NULL DEFAULT '' COMMENT '审核时间',
  `audit_admin_name` VARCHAR(64) NOT NULL DEFAULT '' COMMENT '审核操作人',
  `beneficiary_farmer_ids` VARCHAR(255) NOT NULL DEFAULT '' COMMENT '受益农户 id 列表（逗号分隔，L4 透明化；空=未设置）',
  `update_time`  VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`project_id`)
) ENGINE=InnoDB COMMENT='爱心捐赠公益项目公示配置';

-- ---------------------------------------------------------------- 农户侧
CREATE TABLE IF NOT EXISTS `farmer_profiles` (
  `user_id`          INT NOT NULL COMMENT '小程序用户 = 农户本人',
  `farmer_id`        INT NOT NULL,
  `name`             VARCHAR(128) NOT NULL DEFAULT '',
  `contact_name`     VARCHAR(64) NOT NULL DEFAULT '',
  `phone`            VARCHAR(20) NOT NULL DEFAULT '',
  `region`           JSON NULL COMMENT '省市区数组',
  `region_text`      VARCHAR(128) NOT NULL DEFAULT '',
  `disability_type`  VARCHAR(32) NOT NULL DEFAULT '',
  `disability_level` TINYINT NOT NULL DEFAULT 0 COMMENT '残疾等级 1-4，0=未填',
  `manage_type`      VARCHAR(32) NOT NULL DEFAULT '' COMMENT '经营类型（已删除，保留兼容历史）',
  `cert_status`      TINYINT NOT NULL DEFAULT -1 COMMENT '-1 未入驻 / 0 待审核 / 1 已认证 / 2 已驳回',
  `submit_time`      BIGINT NOT NULL DEFAULT 0,
  `cert_time`        BIGINT NOT NULL DEFAULT 0,
  `reject_reason`    VARCHAR(255) NOT NULL DEFAULT '',
  `material_deleted` TINYINT NOT NULL DEFAULT 0,
  `materials`        JSON NULL COMMENT '[{type,name,uploadTime}]（证件类 24h 内删除）',
  PRIMARY KEY (`user_id`)
) ENGINE=InnoDB COMMENT='农户侧认证档案（小程序提交）';

CREATE TABLE IF NOT EXISTS `farmer_cert_records` (
  `farmer_id`        INT NOT NULL,
  `cert_status`      TINYINT NOT NULL DEFAULT 0,
  `submit_time`      BIGINT NOT NULL DEFAULT 0,
  `audit_time`       BIGINT NOT NULL DEFAULT 0,
  `audit_reason`     VARCHAR(255) NOT NULL DEFAULT '',
  `material_deleted` TINYINT NOT NULL DEFAULT 0,
  `materials`        JSON NULL,
  PRIMARY KEY (`farmer_id`)
) ENGINE=InnoDB COMMENT='农户认证记录与材料（敏感：每次查看留痕）';

CREATE TABLE IF NOT EXISTS `farmer_income` (
  `income_id`     INT NOT NULL,
  `farmer_id`     INT NOT NULL,
  `order_no`      VARCHAR(32) NOT NULL,
  `date`          VARCHAR(16) NOT NULL DEFAULT '',
  `goods_name`    VARCHAR(128) NOT NULL DEFAULT '',
  `spec`          VARCHAR(64) NOT NULL DEFAULT '',
  `qty`           INT NOT NULL DEFAULT 0,
  `amount_fen`    BIGINT NOT NULL DEFAULT 0 COMMENT '订单实付（分）',
  `income_fen`    BIGINT NOT NULL DEFAULT 0 COMMENT '农户到手（分）',
  `entry_type`    VARCHAR(24) NOT NULL DEFAULT 'income' COMMENT 'income/refund_reverse',
  `refund_no`     VARCHAR(32) NOT NULL DEFAULT '' COMMENT '收益回冲关联退款单',
  `original_income_id` INT NOT NULL DEFAULT 0 COMMENT '冲回的原收益行',
  `settle_status` TINYINT NOT NULL DEFAULT 0 COMMENT '0 待结算 / 1 已结算',
  `settle_date`   VARCHAR(16) NOT NULL DEFAULT '',
  PRIMARY KEY (`income_id`),
  KEY `idx_farmer` (`farmer_id`)
) ENGINE=InnoDB COMMENT='农户收益明细（只读账单）';

CREATE TABLE IF NOT EXISTS `material_logs` (
  `id`            INT NOT NULL,
  `farmer_id`     INT NOT NULL,
  `farmer_name`   VARCHAR(128) NOT NULL DEFAULT '',
  `admin_id`      INT NOT NULL DEFAULT 0,
  `admin_name`    VARCHAR(64) NOT NULL DEFAULT '',
  `material_type` VARCHAR(32) NOT NULL DEFAULT '',
  `material_name` VARCHAR(128) NOT NULL DEFAULT '',
  `action`        VARCHAR(32) NOT NULL DEFAULT 'view',
  `purpose`       VARCHAR(128) NOT NULL DEFAULT '',
  `ip`            VARCHAR(64) NOT NULL DEFAULT '',
  `location`      VARCHAR(64) NOT NULL DEFAULT '',
  `create_time`   VARCHAR(32) NOT NULL DEFAULT '',
  `ts`            BIGINT NOT NULL DEFAULT 0 COMMENT '毫秒时间戳（C 端排序用）',
  PRIMARY KEY (`id`),
  KEY `idx_farmer` (`farmer_id`)
) ENGINE=InnoDB COMMENT='认证材料访问记录（合规留痕，只 INSERT）';

-- ---------------------------------------------------------------- 结算
CREATE TABLE IF NOT EXISTS `settlements` (
  `settlement_no`  VARCHAR(32) NOT NULL,
  `farmer_id`      INT NOT NULL,
  `farmer_name`    VARCHAR(128) NOT NULL DEFAULT '',
  `period_start`   VARCHAR(16) NOT NULL DEFAULT '',
  `period_end`     VARCHAR(16) NOT NULL DEFAULT '',
  `order_count`    INT NOT NULL DEFAULT 0,
  `income_fen`     BIGINT NOT NULL DEFAULT 0 COMMENT '应结（分）',
  `deduct_debt_fen` BIGINT NOT NULL DEFAULT 0 COMMENT '抵扣欠款（分）',
  `actual_fen`     BIGINT NOT NULL DEFAULT 0 COMMENT '实结（分）',
  `status`         TINYINT NOT NULL DEFAULT 0 COMMENT '0 待确认/1 已确认/2 已打款/3 已结算',
  `voucher_url`    VARCHAR(512) NOT NULL DEFAULT '',
  `remark`         VARCHAR(255) NOT NULL DEFAULT '',
  `operator_id`    INT NULL,
  `settle_time`    VARCHAR(32) NOT NULL DEFAULT '',
  `create_time`    VARCHAR(32) NOT NULL DEFAULT '',
  `data_version`   INT NOT NULL DEFAULT 1 COMMENT '数据版本：1 新数据 / 0 老系统迁移数据（映射与 COLUMN_MIGRATIONS 已有，此处补齐建表列，audit_roundtrip 门禁）',
  PRIMARY KEY (`settlement_no`),
  KEY `idx_farmer` (`farmer_id`)
) ENGINE=InnoDB COMMENT='T+1 结算单（人工打款，系统只记账）';

CREATE TABLE IF NOT EXISTS `debts` (
  `id`                  INT NOT NULL,
  `farmer_id`           INT NOT NULL,
  `farmer_name`         VARCHAR(128) NOT NULL DEFAULT '',
  `order_no`            VARCHAR(32) NOT NULL DEFAULT '',
  `refund_no`           VARCHAR(32) NOT NULL DEFAULT '',
  `amount_fen`          BIGINT NOT NULL DEFAULT 0,
  `status`              TINYINT NOT NULL DEFAULT 0 COMMENT '0 挂账中/1 已抵扣/2 追讨中/3 已核销',
  `deduct_settlement_no` VARCHAR(32) NOT NULL DEFAULT '',
  `create_time`         VARCHAR(32) NOT NULL DEFAULT '',
  `data_version`        INT NOT NULL DEFAULT 1 COMMENT '数据版本：1 新数据 / 0 老系统迁移数据（映射与 COLUMN_MIGRATIONS 已有，此处补齐建表列，audit_roundtrip 门禁）',
  PRIMARY KEY (`id`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB COMMENT='农户欠款挂账（已结算后退款，下期抵扣）';

-- ---------------------------------------------------------------- 运营端账号
CREATE TABLE IF NOT EXISTS `roles` (
  `id`         INT NOT NULL,
  `role_code`  VARCHAR(64) NOT NULL,
  `role_name`  VARCHAR(64) NOT NULL,
  `builtin`    TINYINT NOT NULL DEFAULT 0 COMMENT '内置角色不可修改',
  `status`     TINYINT NOT NULL DEFAULT 1,
  `remark`     VARCHAR(255) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_role_code` (`role_code`)
) ENGINE=InnoDB COMMENT='角色';

CREATE TABLE IF NOT EXISTS `agreement_consents` (
  `consent_id`      BIGINT       NOT NULL AUTO_INCREMENT,
  `user_id`         BIGINT       NOT NULL DEFAULT 0 COMMENT '同意人 mp_users.user_id（0=未登录时的匿名同意，仅记录不追溯）',
  `bundle_version`  VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '同意时的协议版本组合指纹（如 service@v1.2|privacy@v1.3）',
  `versions_json`   TEXT         NULL COMMENT '各文档版本快照 JSON：[{key,title,version}]',
  `source`          VARCHAR(24)  NOT NULL DEFAULT 'mp' COMMENT '来源：mp=小程序 / admin=运营端代录 / api=接口调用',
  `scene`           VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '场景：first_launch=首次进入 / reconsent=条款更新后重签 / settings=设置页补签',
  `ip`              VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '同意时的客户端 IP（合规留痕用，已截断）',
  `ua`              VARCHAR(255) NOT NULL DEFAULT '' COMMENT '客户端 UA（截断 255）',
  `revoked`         TINYINT      NOT NULL DEFAULT 0 COMMENT '1=用户已撤回同意（撤回不等于删除记录，合规要求保留）',
  `revoke_time`     BIGINT       NOT NULL DEFAULT 0 COMMENT '撤回时间（毫秒时间戳），0=未撤回',
  `create_time`     BIGINT       NOT NULL DEFAULT 0 COMMENT '同意时间（毫秒时间戳）',
  PRIMARY KEY (`consent_id`),
  KEY `idx_user_time` (`user_id`, `create_time`),
  KEY `idx_bundle` (`bundle_version`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='协议同意记录（只增不改，最新一条为当前生效）';

-- ---------------------------------------------------------------- 捐赠协议签署留档（L4）
/*
 * 与 agreement_consents 的区别：那是「平台条款整套 bundle」的同意记录；
 * 捐赠协议是捐赠资金出口前的单独签署件 —— 用户第一次捐赠前必须显式同意《爱心捐赠协议》，
 * 同意记录只增不改（合规留档：能回答「这个用户在哪一版、什么时间、从哪个 IP 同意的」）。
 */
CREATE TABLE IF NOT EXISTS `donation_agreement_consents` (
  `id`         BIGINT       NOT NULL AUTO_INCREMENT,
  `user_id`    BIGINT       NOT NULL DEFAULT 0 COMMENT '签署人 mp_users.user_id',
  `version`    VARCHAR(16)  NOT NULL DEFAULT '' COMMENT '同意时的协议版本（服务端定义，不信任前端上报）',
  `scene`      VARCHAR(32)  NOT NULL DEFAULT 'donate' COMMENT '场景：donate=捐赠前签署 / admin=运营代录',
  `ip`         VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '签署时的客户端 IP（合规留痕）',
  `ua`         VARCHAR(255) NOT NULL DEFAULT '' COMMENT '客户端 UA（截断 255）',
  `revoked`    TINYINT      NOT NULL DEFAULT 0 COMMENT '1=已撤回（撤回不等于删除，合规保留）',
  `revoke_time` BIGINT      NOT NULL DEFAULT 0 COMMENT '撤回时间（毫秒时间戳）',
  `create_time` BIGINT      NOT NULL DEFAULT 0 COMMENT '签署时间（毫秒时间戳）',
  PRIMARY KEY (`id`),
  KEY `idx_user_time` (`user_id`, `create_time`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='爱心捐赠协议签署留档（只增不改）';

CREATE TABLE IF NOT EXISTS `role_permissions` (
  `role_code`  VARCHAR(64) NOT NULL,
  `permission` VARCHAR(64) NOT NULL COMMENT '权限码，* 表示全部',
  PRIMARY KEY (`role_code`, `permission`)
) ENGINE=InnoDB COMMENT='角色-权限（三级权限树叶子节点）';

CREATE TABLE IF NOT EXISTS `admin_users` (
  `admin_id`        INT NOT NULL,
  `account`         VARCHAR(64) NOT NULL,
  `password`        VARCHAR(128) NOT NULL COMMENT '演示为明文，生产必须加盐哈希（bcrypt/argon2）',
  `name`            VARCHAR(64) NOT NULL,
  `org_name`        VARCHAR(128) NOT NULL DEFAULT '',
  `shop_id`         INT NOT NULL DEFAULT 0 COMMENT '归属门店：>0 即商家账号，数据域收窄到本店；0=平台账号',
  `farmer_id`       INT NOT NULL DEFAULT 0 COMMENT '归属助残农户：>0 即农户账号；0=未绑定',
  `status`          TINYINT NOT NULL DEFAULT 1 COMMENT '1 启用 / 0 停用',
  `mfa_enabled`     TINYINT NOT NULL DEFAULT 0 COMMENT '超管强制 MFA',
  `last_login_time` VARCHAR(32) NOT NULL DEFAULT '',
  `mfa_secret`      VARCHAR(64) NOT NULL DEFAULT '' COMMENT 'TOTP 密钥（Base32），空=未绑定',
  `fail_count`      INT NOT NULL DEFAULT 0 COMMENT '连续登录失败次数（≥5 锁定）',
  `locked_until`    BIGINT NOT NULL DEFAULT 0 COMMENT '锁定到期时间（毫秒时间戳）',
  `password_updated_at` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '密码最近修改时间',
  `token_version` INT NOT NULL DEFAULT 0 COMMENT 'JWT 会话版本；退出/改密递增后旧 admin token 失效',
  /*
   * 一次性激活码（2026-11-05）：审核通过自动开通的商家账号 **不落密码**，
   * 由商家自己拿码设密码 —— 早期靠线下口头发放 123456，等于任何人都能登进别人家的店。
   * 空 = 已激活或本来就不需要激活（平台账号建号时直接带密码）。
   */
  `activate_code`      VARCHAR(64) NOT NULL DEFAULT '' COMMENT '一次性激活码，空=已激活',
  `activate_expire_at` BIGINT NOT NULL DEFAULT 0 COMMENT '激活码到期时间（毫秒时间戳），超时由运营重发',
  /*
   * 绑定的小程序用户（2026-11-23，plans/008 缺口 3）：
   * 客服/运营子账号用自己微信下单时，merchantOwnership.js 靠这列判断
   * 「这个后台账号对应哪个微信用户」，命中则复用主店铺数据域 → 禁止购买本店商品。
   * 缺列时该链路对子账号完全失效（可绕开自购风控刷单）。
   * 0 = 未绑定。不加唯一索引：存量全为 0，唯一索引遇重复默认值会直接建失败，
   * 改由绑定接口做应用层占用校验。
   */
  `mp_user_id`         BIGINT NOT NULL DEFAULT 0 COMMENT '已被 merchant_members 取代（plans/009），勿新增写入方；仅为兼容保留，恒 0',
  PRIMARY KEY (`admin_id`),
  UNIQUE KEY `uk_account` (`account`)
) ENGINE=InnoDB COMMENT='运营端账号';

CREATE TABLE IF NOT EXISTS `admin_roles` (
  `admin_id`  INT NOT NULL,
  `role_code` VARCHAR(64) NOT NULL,
  PRIMARY KEY (`admin_id`, `role_code`),
  CONSTRAINT `fk_admin_role` FOREIGN KEY (`admin_id`) REFERENCES `admin_users` (`admin_id`) ON DELETE CASCADE
) ENGINE=InnoDB COMMENT='账号-角色';

-- ---------------------------------------------------------------- 商家代管人（plans/009）
/*
 * 助残农户常由家人代为管店：本人操作不便，实际发货的是配偶/子女/亲属。
 * 一家店因此需要「多个操作人」，而 farmers.user_id 只能记一个人。
 *
 * 刻意**不复用** admin_users.mp_user_id 存绑定：
 *   ① 单列只能存最后一个微信，换人后前一个人的身份丢失，又能买自家商品；
 *   ② admin_users 是「后台账号」，把「哪些微信能代表这家店」塞进账号表 = 一对多硬塞进一列；
 *   ③ 工作台是「拿 userId 找商家」，单列无索引要全表扫。
 * 故单独建表，mp_user_id 那列保留但标注为历史预留。
 *
 * 不加 UNIQUE(mp_user_id)：解绑后要保留历史行（status=0），唯一索引会挡住第二次绑定。
 * 「同一时刻只能有一个有效绑定」由应用层校验。
 */
CREATE TABLE IF NOT EXISTS `merchant_members` (
  `member_id`    BIGINT      NOT NULL AUTO_INCREMENT,
  `mp_user_id`   BIGINT      NOT NULL DEFAULT 0 COMMENT '代管人的小程序用户 mp_users.user_id',
  `admin_id`     INT         NOT NULL DEFAULT 0 COMMENT '发起邀请的 admin_users.admin_id，0=自助绑定',
  `shop_id`      INT         NOT NULL DEFAULT 0 COMMENT '冗余主店铺，供工作台反查',
  `farmer_id`    INT         NOT NULL DEFAULT 0 COMMENT '店主 farmer_id（代管人自身不是 farmer）',
  `role`         VARCHAR(16) NOT NULL DEFAULT 'deliver' COMMENT 'deliver=只能发货（D1 已确认，当前唯一档位）',
  `status`       TINYINT     NOT NULL DEFAULT 1 COMMENT '1=有效 0=已解绑',
  `bind_time`    BIGINT      NOT NULL DEFAULT 0 COMMENT '绑定时间（毫秒时间戳）',
  `unbind_time`  BIGINT      NOT NULL DEFAULT 0 COMMENT '解绑时间（毫秒时间戳），0=未解绑',
  `bind_by`      INT         NOT NULL DEFAULT 0 COMMENT '操作人 admin_id，0=自助绑定',
  PRIMARY KEY (`member_id`),
  KEY `idx_mp_user` (`mp_user_id`, `status`),
  KEY `idx_shop` (`shop_id`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='商家代管人（家人/亲属）';

/*
 * 邀请码独立成表，不复用 admin_users.activate_code：
 * 那个码的用途是「给这个后台账号首设密码」，兑换后立刻清空。
 * 两个一次性动作共用一个码必然打架 —— 家人兑了码，店主密码就设不成；
 * 店主设了密码，家人就兑不了码。
 *
 * 强度要求：32 位十六进制（crypto.randomBytes(16).toString('hex')），24h 有效，一次性。
 * 这是能被爆破的授权凭证，猜中等于把整店操作权交出去，不能用 Math.random()。
 */
CREATE TABLE IF NOT EXISTS `merchant_invites` (
  `invite_id`    BIGINT      NOT NULL AUTO_INCREMENT,
  `code`         VARCHAR(64) NOT NULL DEFAULT '' COMMENT '一次性邀请码，32 位十六进制',
  `shop_id`      INT         NOT NULL DEFAULT 0,
  `farmer_id`    INT         NOT NULL DEFAULT 0,
  `admin_id`     INT         NOT NULL DEFAULT 0 COMMENT '发起邀请的商家后台账号，0=小程序店主自己发起',
  `expire_at`    BIGINT      NOT NULL DEFAULT 0 COMMENT '到期时间（毫秒时间戳）',
  `used_at`      BIGINT      NOT NULL DEFAULT 0 COMMENT '使用时间（毫秒时间戳），0=未使用',
  `used_by`      BIGINT      NOT NULL DEFAULT 0 COMMENT '兑换人的 mp_user_id',
  PRIMARY KEY (`invite_id`),
  UNIQUE KEY `uniq_code` (`code`),
  KEY `idx_shop` (`shop_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='商家代管邀请码';

CREATE TABLE IF NOT EXISTS `operation_logs` (
  `id`          INT NOT NULL,
  `admin_id`    INT NOT NULL DEFAULT 0,
  `admin_name`  VARCHAR(64) NOT NULL DEFAULT '',
  `module`      VARCHAR(32) NOT NULL DEFAULT '',
  `action`      VARCHAR(32) NOT NULL DEFAULT '',
  `target_id`   VARCHAR(64) NOT NULL DEFAULT '',
  `target_desc` VARCHAR(255) NOT NULL DEFAULT '',
  `before_json` TEXT NULL,
  `after_json`  TEXT NULL,
  `ip`          VARCHAR(64) NOT NULL DEFAULT '',
  `location`    VARCHAR(64) NOT NULL DEFAULT '',
  `alert`       TINYINT NOT NULL DEFAULT 0 COMMENT '1 = 越权告警',
  `create_time` VARCHAR(32) NOT NULL DEFAULT '',
  `ts`          BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `idx_module` (`module`),
  KEY `idx_create_time` (`create_time`)
) ENGINE=InnoDB COMMENT='操作日志（合规：只 INSERT，不 UPDATE/DELETE）';

-- ---------------------------------------------------------------- 其它
CREATE TABLE IF NOT EXISTS `operation_log_redactions` (
  `id`          BIGINT NOT NULL AUTO_INCREMENT,
  `log_id`      INT NOT NULL,
  `target_desc` VARCHAR(255) NOT NULL DEFAULT '',
  `before_json` TEXT NULL,
  `after_json`  TEXT NULL,
  `reason`      VARCHAR(255) NOT NULL DEFAULT '',
  `created_by`  VARCHAR(64) NOT NULL DEFAULT 'system-cleanup',
  `create_time` VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_log_latest` (`log_id`, `id`)
) ENGINE=InnoDB COMMENT='操作日志脱敏覆盖（追加，不修改原审计记录）';

CREATE TABLE IF NOT EXISTS `track_events` (
  `id`      BIGINT NOT NULL AUTO_INCREMENT,
  `event`   VARCHAR(64) NOT NULL,
  `params`  JSON NULL,
  `page`    VARCHAR(64) NOT NULL DEFAULT '',
  `ts`      BIGINT NOT NULL DEFAULT 0,
  `user_id` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `idx_event` (`event`, `ts`)
) ENGINE=InnoDB COMMENT='埋点（生产建议改写入数仓 / 消息队列）';

CREATE TABLE IF NOT EXISTS `sequences` (
  `name`  VARCHAR(32) NOT NULL,
  `value` INT NOT NULL DEFAULT 100,
  PRIMARY KEY (`name`)
) ENGINE=InnoDB COMMENT='业务自增号（地址/订单/消息/结算单等）';

-- ============================================================================
-- v0.4 社区电商转型新增结构（门店 / 代理 / 分销 / 佣金 / 台账 / 自提核销）
-- 老库升级请执行：node tools/migrate_v04.js（或手工跑 sql/migrate_v0.4.sql）
-- 主键约定：shops/agents 用业务号段（sequences），台账类 id 也由应用侧 sequences 生成
-- ============================================================================

-- ---------------------------------------------------------------- 新表：商家/门店
CREATE TABLE IF NOT EXISTS `freight_templates` (
  `id`                   INT NOT NULL,
  `name`                 VARCHAR(64) NOT NULL,
  `base_fee_fen`         BIGINT NOT NULL DEFAULT 300,
  `free_threshold_fen`   BIGINT NOT NULL DEFAULT 4900,
  `min_order_fen`        BIGINT NOT NULL DEFAULT 0,
  `packaging_weight_g`   INT NOT NULL DEFAULT 0,
  `region_rules`         JSON NULL,
  `weight_billing`       TINYINT NOT NULL DEFAULT 0 COMMENT '1=启用重量计费',
  `first_weight_g`       INT NOT NULL DEFAULT 1000,
  `extra_weight_fee_fen` BIGINT NOT NULL DEFAULT 0,
  `remote_provinces`     VARCHAR(255) NOT NULL DEFAULT '新疆,西藏,内蒙古,青海,宁夏,海南',
  `remote_surcharge_fen` BIGINT NOT NULL DEFAULT 800,
  `enabled`              TINYINT NOT NULL DEFAULT 1,
  /*
   * 整单包邮开关（2026-11 补登记）。原先只在 mysqlStore 的 COLUMN_MIGRATIONS 里，
   * 新库靠 ensureColumns 也能加上，但 schema.sql 缺列会让「文档即结构」失效：
   * 按 schema.sql 手工建库的 DBA / 只读结构评审都会漏掉它，运费判读随即错。
   */
  `free_shipping`        TINYINT NOT NULL DEFAULT 0 COMMENT '1=整单包邮（跳过基础运费与重量计费）',
  `create_time`          VARCHAR(32) NOT NULL DEFAULT '',
  `update_time`          VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB COMMENT='运费模板（基础运费/包邮门槛/偏远附加）';

CREATE TABLE IF NOT EXISTS `shops` (
  `shop_id`           INT NOT NULL,
  /*
   * 跨端一致性（2026-11-03）：农户即商家 —— 一家农户只能开一家店，1:1。
   * NULL = 该店尚未关联农户（入驻审核中）；uk_farmer 允许多个 NULL，
   * 但禁止两家店挂同一个农户。商品表的 farmer_id 必须与本列一致，
   * 否则就是「农户 A 供货、门店 B 卖货」，结算与助残溯源全部对不上。
   */
  `farmer_id`         INT NULL DEFAULT NULL COMMENT '归属农户（农户即商家，1:1）',
  `name`              VARCHAR(128) NOT NULL,
  `owner_user_id`     INT NOT NULL DEFAULT 0,
  /*
   * 商家后台归属账号（admin_users.admin_id）。
   * 与 owner_user_id 语义不同、不能复用：那是 C 端买家 id，
   * 挂上后台账号 id 会让 C 端逻辑误以为店主是某个普通用户。
   * 此前只有 JSON 里有这一字段、表里没有，MySQL 驱动「只写脏实体」时静默丢弃
   * —— 表现为运营给门店开通的商家账号刷新就没了。
   */
  `owner_admin_id`    INT NOT NULL DEFAULT 0 COMMENT '商家后台归属账号，0=未开通',
  `wechat_sub_mchid`  VARCHAR(32) NOT NULL DEFAULT '' COMMENT '微信支付二级商户号（平台收付通）',
  `shop_type`         TINYINT NOT NULL DEFAULT 1 COMMENT '1 社区水果店/2 便利店/3 农场直供点/4 纯自提点',
  `logo`              VARCHAR(512) NOT NULL DEFAULT '',
  `cover`             JSON NULL,
  `intro`             VARCHAR(512) NOT NULL DEFAULT '',
  /* 店铺公告（2026-12-07，设计稿 M44 底部橙条）：商家自己发一句「本月限量」之类的话 */
  `notice`            VARCHAR(255) NOT NULL DEFAULT '' COMMENT '店铺公告（C 端店铺主页展示）',
  `phone`             VARCHAR(20) NOT NULL DEFAULT '',
  `province`          VARCHAR(32) NOT NULL DEFAULT '',
  `city`              VARCHAR(32) NOT NULL DEFAULT '',
  `district`          VARCHAR(32) NOT NULL DEFAULT '',
  `address`           VARCHAR(255) NOT NULL DEFAULT '',
  `lng`               DECIMAL(10,7) NOT NULL DEFAULT 0,
  `lat`               DECIMAL(10,7) NOT NULL DEFAULT 0,
  `geo_hash`          VARCHAR(16) NOT NULL DEFAULT '',
  `delivery_enabled`  TINYINT NOT NULL DEFAULT 1 COMMENT '1 支持全国快递（批次 4 起）',
  `delivery_fee_fen`  BIGINT NOT NULL DEFAULT 300,
  `free_delivery_fen` BIGINT NOT NULL DEFAULT 0,
  `min_order_fen`     BIGINT NOT NULL DEFAULT 0,
  `freight_template_id` INT NOT NULL DEFAULT 0 COMMENT '运费模板，0=用门店自身字段',
  `business_hours`    VARCHAR(64) NOT NULL DEFAULT '08:00-21:00',
  `avg_prepare_min`   INT NOT NULL DEFAULT 20,
  `platform_rate`     DECIMAL(5,4) NOT NULL DEFAULT 0.0600 COMMENT '平台技术服务费（建议 6%，HARDCODED v0.4）',
  `settle_cycle`      VARCHAR(16) NOT NULL DEFAULT 'T+1',
  `status`            TINYINT NOT NULL DEFAULT 1 COMMENT '0 待审核/1 营业中/2 已驳回/3 已停业',
  `score`             DECIMAL(3,2) NOT NULL DEFAULT 5.00,
  `sold_count`        INT NOT NULL DEFAULT 0,
  /*
   * 商家在「店铺设置」里完成保存的时间戳（毫秒），0 = 从未保存过。
   * 三个用途，都不能省：
   *   1) 上架前置校验：未设置过的店上架商品会被 40310 拦下；
   *   2) 建店时刻的店名可能是旧规则生成的「X的小店」，setup_time>0 后
   *      fix_store_names 不再自动改名（商家自己的选择要尊重）；
   *   3) 判断新店是否走完引导流程。
   * 原先只在 COLUMN_MIGRATIONS 里，schema.sql 缺列（2026-11-20 补登记）。
   */
  `setup_time`        BIGINT NOT NULL DEFAULT 0 COMMENT '店铺设置完成时间（ms），0=未设置',
  /*
   * 主体证照（2026-11-20 补登，上线审计 P0 缺口）
   * ----------------------------------------------------------------
   * 此前 shops 表没有任何主体资质字段，平台无法回答「这家店背后是谁、
   * 有没有执照、哪天到期」——《电子商务法》第二十七条要求平台核验登记
   * 平台内经营者的身份与行政许可，《电子商务法》第二十八条要求报送，
   * 因此证号必须结构化落库，不能只留一张图片。
   *
   * entity_type 取值见 server/src/shopLicense.js：
   *   enterprise / individual_business / cooperative / individual
   * individual = 个人销售自产农副产品，依《电子商务法》第十条免于
   * 市场主体登记，但必须关联已认证农户（farmer_id 非空）。
   */
  `entity_type`       VARCHAR(24) NOT NULL DEFAULT '' COMMENT '主体类型，空=未登记',
  `license_no`        VARCHAR(64) NOT NULL DEFAULT '' COMMENT '统一社会信用代码/注册号（个人豁免时为空）',
  `license_name`      VARCHAR(128) NOT NULL DEFAULT '' COMMENT '证照上的主体名称（与店名可能不同，分开存）',
  `license_img`       VARCHAR(512) NOT NULL DEFAULT '' COMMENT '营业执照照片（核验留档）',
  `license_expire`    VARCHAR(16) NOT NULL DEFAULT '' COMMENT "有效期至：'长期' 或 YYYY-MM-DD",
  `license_verified_at` BIGINT NOT NULL DEFAULT 0 COMMENT '运营核验通过时间（ms），0=未核验；改动证照即清零',
  `license_submit_at` BIGINT NOT NULL DEFAULT 0 COMMENT '商家最近一次自助提交时间（ms），0=从未自助提交',
  `license_reject_reason` VARCHAR(255) NOT NULL DEFAULT '' COMMENT '运营驳回原因，核验通过后清空；只有运营可写',
  /*
   * 入驻审核结果（2026-11-23，plans/008 缺口 4）：驳回原因必须落库，
   * 否则运营端门店详情恒为空，客服无法向商家解释「为什么被拒」；
   * shop/resubmit 的幂等键 'shop-resubmit:'+shopId+':'+(auditTime||auditReason)
   * 也会退化成 Date.now() —— 重复点「重新提交」会重复推送运营消息。
   * 注意：与上面的 license_reject_reason（证照核验驳回）是两回事，不可互相复用。
   */
  `audit_reason`      VARCHAR(255) NOT NULL DEFAULT '' COMMENT '入驻审核驳回原因；审核通过时清空',
  `audit_time`        VARCHAR(32) NOT NULL DEFAULT '' COMMENT '最近一次入驻审核时间（YYYY-MM-DD HH:mm:ss）',
  `create_time`       VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`shop_id`),
  UNIQUE KEY `uk_farmer` (`farmer_id`) COMMENT '一家农户只能开一家店（NULL 不参与唯一）',
  KEY `idx_geo` (`geo_hash`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB COMMENT='商家/店铺（发货方，全国快递；farmer_id 表达「农户即商家」）';

-- ---------------------------------------------------------------- 新表：分销关系（一级）
CREATE TABLE IF NOT EXISTS `distributors` (
  `user_id`        INT NOT NULL,
  `invite_code`    VARCHAR(16) NOT NULL,
  `inviter_user_id` INT NOT NULL DEFAULT 0 COMMENT '上级邀请人（一级）',
  `bind_time`      BIGINT NOT NULL DEFAULT 0,
  `bind_source`    VARCHAR(32) NOT NULL DEFAULT 'link',
  `is_locked`      TINYINT NOT NULL DEFAULT 1,
  `status`         TINYINT NOT NULL DEFAULT 1,
  PRIMARY KEY (`user_id`),
  UNIQUE KEY `uk_invite_code` (`invite_code`),
  KEY `idx_inviter` (`inviter_user_id`)
) ENGINE=InnoDB COMMENT='用户分销关系（仅一级）';

-- ---------------------------------------------------------------- 新表：佣金流水（统一台账）
CREATE TABLE IF NOT EXISTS `commission_records` (
  `id`              BIGINT NOT NULL COMMENT '应用侧 sequences.commission 生成',
  `order_no`        VARCHAR(32) NOT NULL,
  `order_item_id`   BIGINT NOT NULL DEFAULT 0,
  `from_user_id`    INT NOT NULL DEFAULT 0,
  `to_user_id`      INT NOT NULL DEFAULT 0,
  `commission_type` TINYINT NOT NULL DEFAULT 1 COMMENT '1 分销/3 履约补贴/4 入驻奖励/5 拉新奖励',
  `dist_level`      TINYINT NOT NULL DEFAULT 1 COMMENT '计佣层级（本期固定 1）',
  `share_role`      VARCHAR(16) NOT NULL DEFAULT '' COMMENT '佣金池份额角色：self 推广份额 / upline 推荐奖励（空=旧口径）',
  `shop_id`         INT NOT NULL DEFAULT 0,
  `base_fen`        BIGINT NOT NULL DEFAULT 0,
  `rate`            DECIMAL(5,4) NOT NULL DEFAULT 0,
  `amount_fen`      BIGINT NOT NULL DEFAULT 0,
  `status`          TINYINT NOT NULL DEFAULT 0 COMMENT '0 冻结中/1 可提现/2 已结算/3 已失效',
  `freeze_until`    BIGINT NOT NULL DEFAULT 0,
  `settle_id`       VARCHAR(32) NOT NULL DEFAULT '',
  `settle_no`       VARCHAR(32) NOT NULL DEFAULT '' COMMENT '打款凭证号（单轨本期恒空，留痕用）',
  `create_time`     VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_to_user` (`to_user_id`, `status`),
  KEY `idx_order` (`order_no`)
) ENGINE=InnoDB COMMENT='佣金流水（一级分销台账）';

-- ---------------------------------------------------------------- 新表：商家结算单（本期无打款，仅台账/账单/导出）
CREATE TABLE IF NOT EXISTS `merchant_settlements` (
  `settlement_no`   VARCHAR(32) NOT NULL,
  `order_no`        VARCHAR(32) NOT NULL DEFAULT '',
  `shop_id`         INT NOT NULL,
  `shop_name`       VARCHAR(128) NOT NULL DEFAULT '',
  `period_start`    VARCHAR(16) NOT NULL DEFAULT '',
  `period_end`      VARCHAR(16) NOT NULL DEFAULT '',
  `order_count`     INT NOT NULL DEFAULT 0,
  `gmv_fen`         BIGINT NOT NULL DEFAULT 0,
  `freight_fen`     BIGINT NOT NULL DEFAULT 0,
  `platform_fee_fen` BIGINT NOT NULL DEFAULT 0,
  `dist_fee_fen`    BIGINT NOT NULL DEFAULT 0,
  `charity_fee_fen` BIGINT NOT NULL DEFAULT 0,
  `deduct_debt_fen` BIGINT NOT NULL DEFAULT 0,
  `actual_fen`      BIGINT NOT NULL DEFAULT 0,
  `pay_channel`     VARCHAR(16) NOT NULL DEFAULT 'pending',
  `source_type`     VARCHAR(24) NOT NULL DEFAULT 'income',
  `reverse_of`      VARCHAR(32) NOT NULL DEFAULT '',
  `status`          TINYINT NOT NULL DEFAULT 0 COMMENT '0 待确认/1 已确认/2 已打款/3 已结清/4 已回冲',
  `version`         INT NOT NULL DEFAULT 0 COMMENT '乐观锁版本；退款/打款并发时防止覆盖',
  `confirm_operator_id` INT NOT NULL DEFAULT 0,
  `confirm_time`    VARCHAR(32) NOT NULL DEFAULT '',
  `pay_operator_id` INT NOT NULL DEFAULT 0,
  `paid_time`       VARCHAR(32) NOT NULL DEFAULT '',
  `voucher_url`     VARCHAR(512) NOT NULL DEFAULT '',
  `state_history`   JSON NULL,
  `remark`          VARCHAR(255) NOT NULL DEFAULT '',
  `operator_id`     INT NULL,
  `settle_time`     VARCHAR(32) NOT NULL DEFAULT '',
  `create_time`     VARCHAR(32) NOT NULL DEFAULT '',
  /*
   * 老数据隔离（问题6）：data_version = 1 新数据 / 0 老系统迁移数据。
   * 查询层默认只取 1。2026-12-04 补进建表语句：
   * 该列原先只登记在 COLUMN_MIGRATIONS，靠启动自愈补，
   * 全新环境若只导 schema.sql（不经应用启动）就会缺列。
   */
  `data_version`    INT NOT NULL DEFAULT 1,
  PRIMARY KEY (`settlement_no`),
  KEY `idx_shop` (`shop_id`),
  KEY `idx_order` (`order_no`)
) ENGINE=InnoDB COMMENT='商家结算主账（确认/打款凭证/结清/退款回冲）';

-- ---------------------------------------------------------------- 新表：平台资金台账
CREATE TABLE IF NOT EXISTS `platform_ledger` (
  `id`           BIGINT NOT NULL COMMENT '应用侧 sequences.platformLedger 生成',
  `biz_type`     VARCHAR(32) NOT NULL COMMENT 'order_in/refund_out/platform_fee/dist_commission/shop_settle/freight_settle/love_exchange_out/withdraw/adjust',
  `order_no`     VARCHAR(32) NOT NULL DEFAULT '',
  `shop_id`      INT NOT NULL DEFAULT 0,
  `user_id`      INT NOT NULL DEFAULT 0,
  `direction`    TINYINT NOT NULL DEFAULT 1 COMMENT '1 入账/-1 出账',
  `amount_fen`   BIGINT NOT NULL DEFAULT 0,
  `balance_fen`  BIGINT NOT NULL DEFAULT 0,
  `reverse_of`   BIGINT NOT NULL DEFAULT 0 COMMENT '被冲正的原分录 id（0=普通分录）；运营端据此拦重复冲正',
  `adjusted_by`  BIGINT NOT NULL DEFAULT 0 COMMENT '被人工冲正时指向反向分录 id；0=未冲正（并发抢占用）',
  `pay_channel`  VARCHAR(16) NOT NULL DEFAULT 'pending' COMMENT '打款通道（本期恒 pending，只留痕）',
  `remark`       VARCHAR(255) NOT NULL DEFAULT '',
  `create_time`  VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_biz` (`biz_type`),
  KEY `idx_order` (`order_no`)
) ENGINE=InnoDB COMMENT='平台资金台账（可对账/可审计）';

-- ---------------------------------------------------------------- sequences：补新自增号
-- （pickup 序列随自提下线删除，2026-10-27）
INSERT IGNORE INTO `sequences` (`name`, `value`) VALUES
  ('shop', 100),
  ('platformLedger', 0),
  ('commission', 0);

-- ---------------------------------------------------------------- 新表：分账配置（只增不删的版本记录）
CREATE TABLE IF NOT EXISTS `settlement_configs` (
  `id`            BIGINT NOT NULL COMMENT '应用侧 sequences.settlementConfig 生成',
  `level`         TINYINT NOT NULL COMMENT '1 全局 / 2 品类 / 3 单品',
  `scope_id`      VARCHAR(64) NOT NULL DEFAULT '0' COMMENT '层级关联：0 / 品类 key / SKU',
  `config_json`   TEXT NOT NULL COMMENT '三科目比例、佣金池、T+N、汇率等（万分比整数）',
  `version`       INT NOT NULL DEFAULT 1 COMMENT '同层同适用范围递增，只增不删',
  `operator_id`   BIGINT NOT NULL DEFAULT 0,
  `operator_name` VARCHAR(64) NOT NULL DEFAULT '',
  `create_time`   VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_level_scope` (`level`, `scope_id`, `version`)
) ENGINE=InnoDB COMMENT='分账配置版本记录';

-- ---------------------------------------------------------------- sequences：补分账配置号段
INSERT IGNORE INTO `sequences` (`name`, `value`) VALUES ('settlementConfig', 100);

-- ---------------------------------------------------------------- 新表：结算快照（一单一快照）
CREATE TABLE IF NOT EXISTS `settlement_snapshots` (
  `order_no`      VARCHAR(32) NOT NULL,
  `user_id`       BIGINT NOT NULL DEFAULT 0,
  `shop_id`       INT NOT NULL DEFAULT 0,
  `amount_fen`    BIGINT NOT NULL DEFAULT 0 COMMENT '商品金额（不含运费）',
  `amount_mismatch_fen` BIGINT NOT NULL DEFAULT 0 COMMENT '行合计与实付差额（对账用）',
  `freight_fen`   BIGINT NOT NULL DEFAULT 0,
  `supplier_fen`  BIGINT NULL COMMENT '供货方科目（未配置挂起时为 NULL）',
  `platform_fen`  BIGINT NULL,
  `promoter_fen`  BIGINT NULL COMMENT '推广员科目（单轨：不发现金，转爱心值）',
  `pool_fen`      BIGINT NULL COMMENT '佣金池',
  `no_referrer_owner` VARCHAR(16) NOT NULL DEFAULT 'legacy' COMMENT '无有效推广员时佣金池归属快照：platform/supplier/charity；空=挂起；legacy=旧快照按当前配置兼容',
  `subsidy_fen`   BIGINT NOT NULL DEFAULT 0 COMMENT '自购抵扣额',
  `rounding_fen`  INT NOT NULL DEFAULT 0 COMMENT '三科目取整尾差合计（负数=从三方合计里减掉的尾差）；审计留痕，不参与结算计算',
  `self_buy`      TINYINT NOT NULL DEFAULT 0 COMMENT '是否自购（推广员复购，享佣金池全额抵扣）',
  `settle_days`   INT NULL COMMENT 'T+N 快照（未配置挂起时为 NULL，补算时回填）',
  `love_rate`     BIGINT NULL COMMENT '爱心值汇率快照（1 元 = N 爱心值）',
  `status`        TINYINT NOT NULL DEFAULT 0 COMMENT '0 未配置挂起/1 已配置/2 已分账/3 已回冲',
  `version`       INT NOT NULL DEFAULT 0 COMMENT '乐观锁版本；分账/回冲并发时防止覆盖',
  `hold_reason`   VARCHAR(160) NOT NULL DEFAULT '' COMMENT '异常挂起原因（待人工真实性审核）',
  `settle_time`   VARCHAR(32) NOT NULL DEFAULT '' COMMENT '分账落账时间',
  `recalc_at`     VARCHAR(32) NOT NULL DEFAULT '' COMMENT '补算时间（非成交时点口径）',
  `chain_json`    TEXT NOT NULL COMMENT '命中配置链（层级+字段清单）',
  `lines_json`    TEXT NOT NULL COMMENT '明细行拆分',
  `create_time`   VARCHAR(32) NOT NULL DEFAULT '',
  `update_time`   VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`order_no`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB COMMENT='结算快照';

-- ---------------------------------------------------------------- 新表：爱心值账户与流水（T5）
CREATE TABLE IF NOT EXISTS `love_accounts` (
  `user_id`     BIGINT NOT NULL,
  `balance`     DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '余额 = 累计发放 − 累计消耗，保留两位小数',
  `total_in`    DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '累计发放，保留两位小数',
  `total_out`   DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '累计消耗，保留两位小数',
  /*
   * 透支标记（2026-12-04 补列）：退款回收可能把余额扣成负数，
   * loveValue 读 acc.overdraft 冻结捐赠/换零钱/抵扣。缺这一列时
   * 标记只活在请求快照里、从不落库 —— MySQL 驱动下恒为 undefined，
   * 「冻结消费 + 追偿未清不清旗」的规则实际退化成只认 balance<0。
   */
  `overdraft`   TINYINT NOT NULL DEFAULT 0 COMMENT '1=存在退款欠款，冻结消费直至补平',
  `version`     INT NOT NULL DEFAULT 0 COMMENT '乐观锁版本；并发资金变动时防止覆盖',
  `create_time` VARCHAR(32) NOT NULL DEFAULT '',
  `update_time` VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`user_id`),
  KEY `idx_balance` (`balance`)
) ENGINE=InnoDB COMMENT='爱心值账户（每用户一行）';

CREATE TABLE IF NOT EXISTS `love_transactions` (
  `id`             BIGINT NOT NULL COMMENT '应用侧 sequences.loveTx 生成',
  `user_id`        BIGINT NOT NULL,
  `type`           VARCHAR(32) NOT NULL DEFAULT '' COMMENT 'commission/referral/self_deduct/buy_bonus/exchange/order_deduct/order_deduct_refund 等爱心值流水类型',
  `type_text`      VARCHAR(32) NOT NULL DEFAULT '',
  `direction`      TINYINT NOT NULL DEFAULT 1 COMMENT '1 收入 / -1 支出（无负数冲正）',
  `direction_text` VARCHAR(8) NOT NULL DEFAULT '',
  `bucket`         VARCHAR(8) NOT NULL DEFAULT '' COMMENT 'cash/gift/welfare；空=老流水按旧规则重放',
  `amount`         DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '本次变动爱心值，保留两位小数',
  `balance_after`  DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '变动后余额（对账用），保留两位小数',
  `base_fen`       BIGINT NOT NULL DEFAULT 0 COMMENT '换算基数金额（分）',
  `love_rate`      BIGINT NOT NULL DEFAULT 0 COMMENT '换算快照：1 元 = N 爱心值',
  `ref_no`         VARCHAR(32) NOT NULL DEFAULT '' COMMENT '关联单号',
  `remark`         VARCHAR(128) NOT NULL DEFAULT '',
  `expire_at`      BIGINT NOT NULL DEFAULT 0 COMMENT '到期时间（毫秒时间戳）；0=永久有效（L8 爱心值有效期）',
  `create_time`    VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_user_type` (`user_id`, `type`),
  KEY `idx_ref` (`ref_no`)
) ENGINE=InnoDB COMMENT='爱心值全量流水';

INSERT IGNORE INTO `sequences` (`name`, `value`) VALUES ('loveTx', 0);

-- ---------------------------------------------------------------- 新表：爱心值兑换单（换零钱，批次 3）
/*
 * 为什么单列一张表而不是只看 love_transactions：
 * 扣爱心值是一条流水（type=exchange），但「这笔钱有没有真的打到用户手上」是另一条命
 * —— 流水只记「扣了多少」，记不下待打款 / 已打款 / 已拒绝，也没法挂通道单号与拒绝原因。
 * 所以兑换单是主表（状态机在这里），流水是它的账务投影（ref_no = exchange_no）。
 */
CREATE TABLE IF NOT EXISTS `love_exchanges` (
  `exchange_no`      VARCHAR(32) NOT NULL COMMENT '兑换单号 EX+日期+序号',
  `user_id`          BIGINT NOT NULL DEFAULT 0,
  `love_amount`      BIGINT NOT NULL DEFAULT 0 COMMENT '扣减爱心值（整数个，= amount_fen/100 × love_rate）',
  `amount_fen`       BIGINT NOT NULL DEFAULT 0 COMMENT '兑现金额（分，只允许整数元）',
  `love_rate`        BIGINT NOT NULL DEFAULT 0 COMMENT '换算快照：1 元 = N 爱心值（事后改汇率不影响已提交的单）',
  `channel`          VARCHAR(16) NOT NULL DEFAULT 'manual' COMMENT '出金通道：manual 人工打款 / wxpay 商家转账到零钱',
  `status`           TINYINT NOT NULL DEFAULT 0 COMMENT '0 待打款 / 1 已打款 / 2 已拒绝（爱心值已退回）',
  `channel_no`       VARCHAR(64) NOT NULL DEFAULT '' COMMENT '通道转账单号（人工打款可留空）',
  `voucher_url`      VARCHAR(512) NOT NULL DEFAULT '' COMMENT '打款凭证（确认打款必填）',
  `remark`           VARCHAR(128) NOT NULL DEFAULT '' COMMENT '用户备注 / 拒绝原因',
  `payee_type`       VARCHAR(16) NOT NULL DEFAULT '' COMMENT '收款方式 wechat 微信 / bank 银行卡（2026-11-13 起必填）',
  `payee_name`       VARCHAR(32) NOT NULL DEFAULT '' COMMENT '收款人真实姓名（打款核对用）',
  `payee_account`    VARCHAR(64) NOT NULL DEFAULT '' COMMENT '收款账号：微信号 / 手机号 / 银行卡号',
  `payee_phone`      VARCHAR(20) NOT NULL DEFAULT '' COMMENT '预留手机号（选填，打款失败联系用）',
  `audit_admin_id`   BIGINT NOT NULL DEFAULT 0 COMMENT '处理人',
  `audit_admin_name` VARCHAR(64) NOT NULL DEFAULT '',
  `audit_time`       VARCHAR(32) NOT NULL DEFAULT '',
  `create_time`      VARCHAR(32) NOT NULL DEFAULT '',
  `update_time`      VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`exchange_no`),
  KEY `idx_user_time` (`user_id`, `create_time`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB COMMENT='爱心值兑换单（换零钱）';

-- ============================================================================
-- 内容与荣誉（E 批次，2026-10-28）：曝光位管理 + 招商线索池
-- ============================================================================

CREATE TABLE IF NOT EXISTS `exposures` (
  `id`          INT NOT NULL,
  `farmer_id`   INT NOT NULL DEFAULT 0 COMMENT '购买农户（0=运营卡）',
  `shop_name`   VARCHAR(64) NOT NULL DEFAULT '' COMMENT '农户店铺名快照',
  `slot`        INT NOT NULL DEFAULT 0 COMMENT '0 穿插；2/5/8 固定推荐位',
  `order_no`    VARCHAR(32) NOT NULL DEFAULT '' COMMENT '曝光订单号',
  `cycle`       VARCHAR(8) NOT NULL DEFAULT '' COMMENT 'day/week/month',
  `amount_fen`  INT NOT NULL DEFAULT 0 COMMENT '订单金额（分，历史现金单）',
  `pay_type`    TINYINT NOT NULL DEFAULT 1 COMMENT '1 现金（历史）/ 2 爱心值',
  `love_cost`   INT NOT NULL DEFAULT 0 COMMENT '爱心值单价（个）',
  `love_paid_welfare` INT NOT NULL DEFAULT 0 COMMENT '实际扣的公益积分（审核驳回原路退回）',
  `love_paid_cash`    INT NOT NULL DEFAULT 0 COMMENT '实际扣的可兑爱心值（审核驳回原路退回）',
  `status`      TINYINT NOT NULL DEFAULT 2 COMMENT '0待支付/1待审核/2投放中/3已驳回/4已结束',
  `pay_time`    BIGINT NOT NULL DEFAULT 0,
  `audit_time`  BIGINT NOT NULL DEFAULT 0,
  `audit_note`  VARCHAR(200) NOT NULL DEFAULT '',
  `ad`          TINYINT NOT NULL DEFAULT 0 COMMENT '1=农户购买',
  `title`       VARCHAR(64) NOT NULL DEFAULT '' COMMENT '运营卡标题',
  `image`       VARCHAR(512) NOT NULL DEFAULT '' COMMENT '卡图',
  `link_type`   VARCHAR(16) NOT NULL DEFAULT 'none' COMMENT 'goods 商品详情 / form 供货表单 / none 纯展示',
  `link_value`  VARCHAR(128) NOT NULL DEFAULT '' COMMENT 'goodsId 或表单页路径',
  `sort`        INT NOT NULL DEFAULT 0 COMMENT '展示顺序（小在前），故事流每隔 FEED_INTERVAL 条插一张',
  `enabled`     TINYINT NOT NULL DEFAULT 1,
  `start_at`    BIGINT NOT NULL DEFAULT 0 COMMENT '生效开始（毫秒，0=不限）',
  `end_at`      BIGINT NOT NULL DEFAULT 0 COMMENT '生效结束（毫秒，0=不限）',
  `view_count`  INT NOT NULL DEFAULT 0 COMMENT '曝光次数（feed 下发即计）',
  `click_count` INT NOT NULL DEFAULT 0 COMMENT '点击次数',
  `create_time` VARCHAR(32) NOT NULL DEFAULT '',
  `update_time` VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_enabled_sort` (`enabled`, `sort`),
  KEY `idx_ad_status_slot` (`ad`, `status`, `slot`)
) ENGINE=InnoDB COMMENT='故事流曝光位（运营卡 + 农户购买推荐位）';

CREATE TABLE IF NOT EXISTS `leads` (
  `id`                INT NOT NULL,
  `name`              VARCHAR(64) NOT NULL DEFAULT '' COMMENT '供货人姓名',
  `phone`             VARCHAR(20) NOT NULL DEFAULT '',
  `region`            VARCHAR(128) NOT NULL DEFAULT '' COMMENT '所在村 / 地域',
  `category`          VARCHAR(64) NOT NULL DEFAULT '' COMMENT '经营品类',
  `scale`             VARCHAR(128) NOT NULL DEFAULT '' COMMENT '供货规模',
  `note`              VARCHAR(500) NOT NULL DEFAULT '' COMMENT '留言',
  `status`            TINYINT NOT NULL DEFAULT 0 COMMENT '0 待跟进 / 1 已联系 / 2 已入驻 / 3 无效',
  `follow_note`       VARCHAR(500) NOT NULL DEFAULT '' COMMENT '跟进备注',
  `follow_time`       VARCHAR(32) NOT NULL DEFAULT '',
  `follow_admin_name` VARCHAR(64) NOT NULL DEFAULT '',
  `from_user_id`      BIGINT NOT NULL DEFAULT 0 COMMENT '提交时的小程序登录用户（0=未登录）',
  /*
   * 毫秒时间戳（2026-11-23，plans/008 缺口 5）：限频与排序都要数值比较，
   * 而 create_time 是 'YYYY-MM-DD HH:mm' 的展示字符串，没法比大小。
   * 缺这列时 mp.account.js 的 24h 去重读回恒为 0 → 限频完全失效（同手机号可无限刷线索），
   * admin/content.js 的倒序也退化成按 id 顺序。0 = 老数据未回填。
   */
  `create_time_ms`    BIGINT NOT NULL DEFAULT 0 COMMENT '提交时间（毫秒），0=老数据未回填',
  `create_time`       VARCHAR(32) NOT NULL DEFAULT '',
  `update_time`       VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_status` (`status`),
  KEY `idx_phone` (`phone`)
) ENGINE=InnoDB COMMENT='招商线索（供货人联系平台的表单）';

-- ---------------------------------------------------------------------------
-- 内容与荣誉（F 批次，2026-10-28）：拍摄任务流（OP-3）
-- 素材文件线下微信传，系统只做任务台账 + 状态机 + 留痕
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS `shoot_tasks` (
  `id`           INT NOT NULL,
  `farmer_id`    BIGINT NOT NULL DEFAULT 0 COMMENT '关联农户',
  `goods_id`     BIGINT NOT NULL DEFAULT 0 COMMENT '关联商品（0=不关联）',
  `type`         TINYINT NOT NULL DEFAULT 1 COMMENT '1 商品图 / 2 故事视频 / 3 布景',
  `title`        VARCHAR(128) NOT NULL DEFAULT '' COMMENT '任务标题',
  `note`         VARCHAR(500) NOT NULL DEFAULT '' COMMENT '拍摄要求',
  `assignee`     VARCHAR(64) NOT NULL DEFAULT '' COMMENT '拍摄人（文本）',
  `due_date`     VARCHAR(32) NOT NULL DEFAULT '' COMMENT '截止日期 YYYY-MM-DD',
  `status`       TINYINT NOT NULL DEFAULT 0 COMMENT '0 待拍摄 / 1 已回传 / 2 已采用 / 3 已作废',
  `result_note`  VARCHAR(500) NOT NULL DEFAULT '' COMMENT '回传/采用备注',
  `result_time`  VARCHAR(32) NOT NULL DEFAULT '' COMMENT '最近一次状态流转时间',
  `create_time`  VARCHAR(32) NOT NULL DEFAULT '',
  `update_time`  VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_status` (`status`),
  KEY `idx_farmer` (`farmer_id`)
) ENGINE=InnoDB COMMENT='拍摄任务（素材线下传，台账+状态机）';

-- ---------------------------------------------------------------------------
-- 内容与荣誉（F 批次，2026-10-28）：爱心捐赠（20/80 拆分独立核算，不可撤回）
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS `donations` (
  `id`               INT NOT NULL,
  `donation_no`      VARCHAR(32) NOT NULL COMMENT '捐赠编号 DN+日期+6位',
  `user_id`          BIGINT NOT NULL,
  `love_amount`      INT NOT NULL DEFAULT 0 COMMENT '捐赠爱心值（整数个）',
  `gift_love`        INT NOT NULL DEFAULT 0 COMMENT '其中暖心值（签到积分）个数',
  `welfare_love`     INT NOT NULL DEFAULT 0 COMMENT '其中公益积分个数（P1 拆桶；余额可为小数，落库四舍五入，资金口径以 fen 列为准）',
  `cash_love`        INT NOT NULL DEFAULT 0 COMMENT '其中公益余额（可兑爱心值）个数',
  `amount_fen`       INT NOT NULL DEFAULT 0 COMMENT '折算金额（分）',
  `platform_fen`     INT NOT NULL DEFAULT 0 COMMENT '平台 20% 科目（分）',
  `merchant_fen`     INT NOT NULL DEFAULT 0 COMMENT '商家 80% 科目（分）',
  `merchant_gift_fen` BIGINT NOT NULL DEFAULT 0 COMMENT '暖心值来源的商户份额（进公益积分）',
  `merchant_welfare_fen` BIGINT NOT NULL DEFAULT 0 COMMENT '公益积分来源划给农户的份额（定向农户 100% / 项目 0，P1 R3）',
  `merchant_cash_fen` BIGINT NOT NULL DEFAULT 0 COMMENT '公益余额来源的商户份额（进可兑桶）',
  `love_rate`        INT NOT NULL DEFAULT 10 COMMENT '汇率快照',
  `target_farmer_id` BIGINT NOT NULL DEFAULT 0 COMMENT '定向农户（0=平台统筹）',
  `target_project_id` INT NOT NULL DEFAULT 0,
  `blessing`         VARCHAR(200) NOT NULL DEFAULT '' COMMENT '捐赠祝福语（只留档，不公示）',
  `create_time`      VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_donation_no` (`donation_no`),
  KEY `idx_user` (`user_id`)
) ENGINE=InnoDB COMMENT='爱心捐赠台账（平台/商家两科目独立核算）';

-- ---------------------------------------------------------------------------
-- 爱心值 P0（2026-11-30）：商家自捐拦截风控事件（只增不改的审计台账）
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS `risk_events` (
  `event_id`          INT NOT NULL COMMENT '显式分配（d.seq.riskEvent），非自增：同 donations 的做法，缺主键会被 tracker 静默忽略',
  `type`              VARCHAR(32) NOT NULL DEFAULT 'self_donation' COMMENT '事件类型（P0 仅自捐，P1 扩聚类规则时追加）',
  `rule`              VARCHAR(32) NOT NULL DEFAULT '' COMMENT '命中规则：SELF_DONATION_DIRECT / SELF_DONATION_SHOP_OWNER / SELF_DONATION_DELEGATE',
  `user_id`           BIGINT NOT NULL DEFAULT 0 COMMENT '发起捐赠的用户',
  `target_farmer_id`  BIGINT NOT NULL DEFAULT 0 COMMENT '目标农户（0=未定向农户）',
  `target_project_id` INT NOT NULL DEFAULT 0 COMMENT '目标公益项目（0=非项目）',
  `amount`            DECIMAL(12,2) NOT NULL DEFAULT 0 COMMENT '尝试捐赠的爱心值个数（拦截点在金额校验前，原样留痕）',
  `blocked`           TINYINT NOT NULL DEFAULT 1 COMMENT '1 已拦截（P0 事件恒为 1；留列兼容 P1「放行但记录」）',
  `status`            TINYINT NOT NULL DEFAULT 0 COMMENT '复核状态：0 待复核 / 1 确认违规 / 2 误报放行（P1 B 端复核页写入）',
  `review_note`       VARCHAR(255) NOT NULL DEFAULT '' COMMENT '复核意见',
  `review_admin_id`   BIGINT NOT NULL DEFAULT 0 COMMENT '复核操作人 ID',
  `review_admin_name` VARCHAR(64) NOT NULL DEFAULT '' COMMENT '复核操作人姓名',
  `review_time`       VARCHAR(32) NOT NULL DEFAULT '' COMMENT '复核时间',
  `create_time`       VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`event_id`),
  KEY `idx_user` (`user_id`),
  KEY `idx_rule` (`rule`)
) ENGINE=InnoDB COMMENT='爱心风控事件（商家自捐拦截，供运营复核页查询）';

-- 公益时长账本（2026-11-12：购物自动发放 + 运营发放；历史爱心值兑换单保留只读/审核）
CREATE TABLE IF NOT EXISTS `duration_orders` (
  `id`                INT NOT NULL,
  `user_id`           BIGINT NOT NULL,
  `amount`            INT NOT NULL DEFAULT 0 COMMENT '历史爱心值兑换消耗（新记录恒 0）',
  `hours`             INT NOT NULL DEFAULT 0 COMMENT '公益时长（小时，正数；方向看 direction）',
  `status`            TINYINT NOT NULL DEFAULT 0 COMMENT '0 待审核 / 1 已发放 / 2 已拒绝',
  `source`            VARCHAR(24) NOT NULL DEFAULT 'love_exchange' COMMENT 'order 购物 / admin_grant 运营发放 / order_refund 退款收回 / love_exchange 历史兑换 / service 服务兑换',
  `direction`         TINYINT NOT NULL DEFAULT 1 COMMENT '1 入账 / -1 出账',
  `ref_no`            VARCHAR(64) NOT NULL DEFAULT '' COMMENT '关联单号（订单号 / 发放编号），同来源幂等',
  `remark`            VARCHAR(255) NOT NULL DEFAULT '' COMMENT '备注（购物金额 / 发放原因 / 退款收回）',
  `code`              VARCHAR(32) NOT NULL DEFAULT '' COMMENT '发放编号 GD+日期+6位',
  `review_note`       VARCHAR(128) NOT NULL DEFAULT '' COMMENT '审核备注/拒绝原因',
  `review_time`       VARCHAR(32) NOT NULL DEFAULT '',
  `review_admin_id`   BIGINT NOT NULL DEFAULT 0,
  `review_admin_name` VARCHAR(64) NOT NULL DEFAULT '',
  `create_time`       VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_user` (`user_id`),
  KEY `idx_status` (`status`),
  KEY `idx_user_source` (`user_id`, `source`),
  KEY `idx_ref_no` (`ref_no`)
) ENGINE=InnoDB COMMENT='公益时长账本（购物自动发放 / 运营发放 / 退款收回 / 历史兑换）';

-- F 批次：捐赠证书（编号体系 CERT-YYYY-序号；幂等键 type+refNo；作废不回收编号）
-- 2026-11-02：证书收口为捐赠场景，type 恒为 1（爱心关爱/推广/农户荣誉已下线）
CREATE TABLE IF NOT EXISTS `certificates` (
  `id`                INT NOT NULL,
  `cert_no`           VARCHAR(32) NOT NULL COMMENT '编号 CERT-YYYY-XXXX，全局唯一不复用',
  `user_id`           BIGINT NOT NULL DEFAULT 0 COMMENT '持有人账号（0=无账号的持有人）',
  `holder_name`       VARCHAR(64) NOT NULL DEFAULT '' COMMENT '持有人名称（印在证书上）',
  `type`              TINYINT NOT NULL COMMENT '1 捐赠证书（唯一类型）',
  `ref_no`            VARCHAR(64) NOT NULL DEFAULT '' COMMENT '业务单号（捐赠编号等，幂等键）',
  `title`             VARCHAR(64) NOT NULL DEFAULT '' COMMENT '证书事由',
  `issue_time`        VARCHAR(32) NOT NULL DEFAULT '',
  `status`            TINYINT NOT NULL DEFAULT 1 COMMENT '1 有效 / 0 已作废',
  `revoke_note`       VARCHAR(128) NOT NULL DEFAULT '',
  `revoke_admin_name` VARCHAR(64) NOT NULL DEFAULT '',
  `create_time`       VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_cert_no` (`cert_no`),
  KEY `idx_user` (`user_id`),
  KEY `idx_type_ref` (`type`, `ref_no`)
) ENGINE=InnoDB COMMENT='捐赠证书（编号体系 + 捐赠联动）';

-- ---- 关爱他一下（2026-10-29）：关爱流水 + 静默关注 ----
CREATE TABLE IF NOT EXISTS `care_log` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` INT UNSIGNED NOT NULL COMMENT '关爱人 mp_users.id',
  `farmer_id` INT UNSIGNED NOT NULL COMMENT '被关爱的农户 farmers.id',
  `care_date` CHAR(10) NOT NULL COMMENT '关爱自然日（Asia/Shanghai，防刷口径）',
  `care_no` VARCHAR(24) NOT NULL COMMENT '关爱编号 CARE-XXXXXX，兼证书幂等 refNo',
  `create_time` CHAR(19) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_user_farmer_date` (`user_id`, `farmer_id`, `care_date`),
  KEY `idx_farmer` (`farmer_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='关爱流水：同一用户同一农户每天限 1 次';

CREATE TABLE IF NOT EXISTS `follows` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id` INT UNSIGNED NOT NULL COMMENT '关注人 mp_users.id',
  `farmer_id` INT UNSIGNED NOT NULL COMMENT '被关注的农户 farmers.id',
  `follow_time` BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '关注时间戳（ms）',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_user_farmer` (`user_id`, `farmer_id`),
  KEY `idx_farmer` (`farmer_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='关注关系：关爱时静默写入';

-- ---- 勋章（批次 G，2026-10-30）：点亮记录（幂等键 code + holder）----
CREATE TABLE IF NOT EXISTS `medals` (
  `id` INT UNSIGNED NOT NULL,
  `code` VARCHAR(40) NOT NULL COMMENT '勋章编码（medal.js MEDALS）',
  `holder_kind` VARCHAR(10) NOT NULL DEFAULT 'user' COMMENT 'user 用户 / farmer 残友',
  `holder_id` BIGINT UNSIGNED NOT NULL COMMENT 'userId 或 farmerId',
  `holder_key` VARCHAR(48) NOT NULL DEFAULT '' COMMENT 'kind:id 冗余幂等键',
  `ref_no` VARCHAR(64) NOT NULL DEFAULT '' COMMENT '触发事实（订单号等）',
  `granted_at` VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_holder_code` (`holder_key`, `code`),
  KEY `idx_code` (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='勋章点亮记录：同一持有者同一勋章仅一次';

-- ==================================================================
-- 跨端数据一致性（2026-11-03）
-- 这三张表/字段是「三端状态一致」的证据链，缺了就只能靠三端各说各话：
--   order_status_log    每次状态变更留痕（谁、从哪端、从什么状态到什么状态）
--   stock_rollback_log  取消/退款的库存回滚流水（唯一键保证回滚幂等，防重复加库存超卖）
--   orders.version      乐观锁：并发状态变更只有一次能成功，不会互覆写
--   orders.status_before_refund  进入售后时定格的状态，驳回只能回退到它
-- ==================================================================

CREATE TABLE IF NOT EXISTS `order_status_log` (
  `id`          BIGINT NOT NULL AUTO_INCREMENT,
  `order_no`    VARCHAR(32) NOT NULL,
  `from_status` TINYINT NOT NULL DEFAULT -1 COMMENT '-1 表示订单创建',
  `to_status`   TINYINT NOT NULL,
  `trigger_end` VARCHAR(16) NOT NULL DEFAULT '' COMMENT 'MP 小程序 / MERCHANT 商家端 / OPS 运营端 / SYSTEM',
  `operator_id` INT NOT NULL DEFAULT 0,
  `biz_seq`     VARCHAR(64) NOT NULL DEFAULT '' COMMENT '关联支付/退款单号',
  `remark`      VARCHAR(255) NOT NULL DEFAULT '',
  `created_at`  VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_order` (`order_no`),
  KEY `idx_to` (`to_status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='订单状态流水：跨端一致性的第一证据';

CREATE TABLE IF NOT EXISTS `stock_rollback_log` (
  `id`       BIGINT NOT NULL AUTO_INCREMENT,
  `order_no` VARCHAR(32) NOT NULL,
  `goods_id` INT NOT NULL DEFAULT 0,
  `sku_id`   INT NOT NULL DEFAULT 0,
  `qty`      INT NOT NULL DEFAULT 0,
  `reason`   VARCHAR(32) NOT NULL DEFAULT '' COMMENT 'cancel 主动取消 / timeout 超时取消 / refund 退款',
  `created_at` VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_order_goods` (`order_no`, `goods_id`, `sku_id`, `reason`),
  KEY `idx_order` (`order_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='库存回滚流水：唯一键保证同一单同一原因只回滚一次';

-- ==================================================================
-- M5 归档表（2026-11-24）
--
-- 归档 ≠ 删除：只增表超过保留期后，数据由 tools/archive_logs.js 从在线表
-- 搬到归档表，在线行数下降而总量守恒。读路径（listOrderStatusLogs /
-- listNotifyEvents）用 UNION 把归档表接回来，所以「老订单流水」「半年前的
-- 回调事件」仍然查得到。
--
-- 用 LIKE 复制结构而不是手写列：在线表加列/改索引时归档表自动跟上，
-- 不会出现「归档表少一列、INSERT SELECT 直接报错」这类漂移。
--
-- 保留期（可用环境变量覆盖）：
--   order_status_log       12 个月  XZ_ARCHIVE_ORDER_LOG_MONTHS
--   payment_notify_events   6 个月  XZ_ARCHIVE_NOTIFY_MONTHS
--   refund_transactions / platform_ledger 不归档（资金凭证须全量可查）
-- ==================================================================

CREATE TABLE IF NOT EXISTS `order_status_log_archive` LIKE `order_status_log`;
CREATE TABLE IF NOT EXISTS `payment_notify_events_archive` LIKE `payment_notify_events`;

-- ==================================================================
-- 平台设置（设计稿 A45）：全站级配置（费率、时效、合规开关）
-- 单行表：id 恒为 1，写入即覆盖；历史留痕走 audit_logs
-- ==================================================================
CREATE TABLE IF NOT EXISTS `platform_settings` (
  `id`                     INT NOT NULL DEFAULT 1,
  `platform_name`          VARCHAR(64)  NOT NULL DEFAULT '乡善集',
  `app_id`                 VARCHAR(64)  NOT NULL DEFAULT '',
  `operator_subject`       VARCHAR(128) NOT NULL DEFAULT '',
  `icp_no`                 VARCHAR(64)  NOT NULL DEFAULT '',
  `service_fee_bp`         INT NOT NULL DEFAULT 500 COMMENT '平台服务费万分比，500=5%',
  `tech_fee_mode`          VARCHAR(16) NOT NULL DEFAULT 'order' COMMENT 'order=订单金额 / paid=实付金额',
  `tax_rate_bp`            INT NOT NULL DEFAULT 150,
  `damage_window_days`     INT NOT NULL DEFAULT 7,
  `auto_confirm_days`      INT NOT NULL DEFAULT 7,
  `after_sale_days`        INT NOT NULL DEFAULT 15,
  `deliver_hours`          INT NOT NULL DEFAULT 48,
  `overtime_remind_hours`  INT NOT NULL DEFAULT 24,
  `express_whitelist`      VARCHAR(255) NOT NULL DEFAULT '中通,圆通,申通,韵达,极兔,邮政',
  `remote_provinces`       VARCHAR(255) NOT NULL DEFAULT '新疆,西藏,青海,内蒙古',
  `license_public`         TINYINT NOT NULL DEFAULT 1 COMMENT '经营主体证照公示',
  `food_qual_required`     TINYINT NOT NULL DEFAULT 1 COMMENT '食品经营资质必传',
  `material_auto_delete`   TINYINT NOT NULL DEFAULT 0 COMMENT '认证材料 24h 自动删除（法定必开）',
  `sensitive_mask`         TINYINT NOT NULL DEFAULT 1 COMMENT '敏感信息脱敏展示',
  `update_time`            VARCHAR(32) NOT NULL DEFAULT '',
  -- 内容运营（A45 / M29 启动页 / M47 证书 / M52 开屏活动位）
  `launch_slogan_top`      VARCHAR(120) NOT NULL DEFAULT '' COMMENT '启动页左上纸胶带标语，可含换行',
  `launch_hero_title`      VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '启动页竖排主张',
  `launch_hero_side`       VARCHAR(120) NOT NULL DEFAULT '' COMMENT '启动页竖排副句',
  `launch_note1`           VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '启动页便签1「字|说明」',
  `launch_note2`           VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '启动页便签2',
  `launch_note3`           VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '启动页便签3',
  `launch_go_text`         VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '启动页入口按钮文案',
  `launch_foot_tip`        VARCHAR(80)  NOT NULL DEFAULT '' COMMENT '启动页底部提示',
  `app_subtitle`           VARCHAR(80)  NOT NULL DEFAULT '' COMMENT '平台副标（品牌落款下方）',
  `cert_slogan`            VARCHAR(80)  NOT NULL DEFAULT '' COMMENT '证书朱红圆章落款标语',
  `cert_hero_slogan`       VARCHAR(48)  NOT NULL DEFAULT '' COMMENT '证书封面手写大字',
  `cert_copy_tpl`          VARCHAR(240) NOT NULL DEFAULT '' COMMENT '证书寄语模板，占位符 {name}/{action}/{seq}',
  `stay_tip_suffix`        VARCHAR(80)  NOT NULL DEFAULT '' COMMENT '首页每日暖心横幅后缀',
  `splash_campaign_url`    VARCHAR(512) NOT NULL DEFAULT '' COMMENT '开屏活动位跳转路径',
  `splash_campaign_enabled` TINYINT NOT NULL DEFAULT 0 COMMENT '开屏活动位开关',
  -- 客服与主体公示
  `service_phone`          VARCHAR(48)  NOT NULL DEFAULT '' COMMENT '客服电话',
  `service_wechat`         VARCHAR(128) NOT NULL DEFAULT '' COMMENT '客服微信号',
  `service_qr_url`         VARCHAR(512) NOT NULL DEFAULT '' COMMENT '客服二维码图片地址',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB COMMENT='平台设置（单行）';

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `version`      VARCHAR(128) NOT NULL,
  `applied_at`   BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (`version`)
) ENGINE=InnoDB COMMENT='已执行数据库迁移记录（tools/migrate_all.js）';


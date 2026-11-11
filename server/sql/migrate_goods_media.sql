-- ============================================================================
-- 商品多媒体（goods_media）
--
-- 背景：《商品详情处理方案》第二阶段 —— 把「主图 + 副图 + 商品视频」三个独立
-- 字段升级为统一媒体列表，支撑详情页视频/图片混播、拖拽排序、封面指定，
-- 以及商品视频异步转码（720×720 + 10% 位置抽帧封面）。
--
-- 兼容策略（不破坏任何既有功能）：
--   goods.main_image / images / video_url / video_poster 继续保留并保持同步，
--   商品列表、分享卡片、购物车批量接口、旧客户端全部沿用老字段。
--
-- 幂等：CREATE TABLE IF NOT EXISTS + NOT EXISTS 回填，可重复执行。
-- 回填口径：
--   1. main_image        → role_type=cover    图片记录，sort=10
--   2. images（排除主图）→ role_type=gallery  图片记录，sort=20,30,…
--   3. video_url         → role_type=product_video 视频记录，sort=0
--   已有媒体记录的商品不重复回填。
-- ============================================================================

USE `xiangzhu_youxuan`;

CREATE TABLE IF NOT EXISTS `goods_media` (
  `id`            BIGINT NOT NULL AUTO_INCREMENT,
  `goods_id`      INT NOT NULL DEFAULT 0 COMMENT '所属商品；0=运营端草稿（尚未保存商品）',
  `media_type`    VARCHAR(16) NOT NULL COMMENT 'image / video',
  `role_type`     VARCHAR(16) NOT NULL DEFAULT 'gallery' COMMENT 'cover / gallery / product_video',
  `url`           VARCHAR(512) NOT NULL COMMENT '图片或成品视频地址',
  `poster_url`    VARCHAR(512) NOT NULL DEFAULT '' COMMENT '视频封面（自动抽帧或运营上传）',
  `thumbnail_url` VARCHAR(512) NOT NULL DEFAULT '' COMMENT '列表缩略图（留空回退 url）',
  `duration_ms`   INT NOT NULL DEFAULT 0 COMMENT '视频时长（毫秒）',
  `width`         INT NOT NULL DEFAULT 0,
  `height`        INT NOT NULL DEFAULT 0,
  `size_bytes`    BIGINT NOT NULL DEFAULT 0,
  `mime_type`     VARCHAR(64) NOT NULL DEFAULT '',
  `sort`          INT NOT NULL DEFAULT 0 COMMENT '展示顺序，越小越靠前（0 通常为视频首屏）',
  `status`        VARCHAR(24) NOT NULL DEFAULT 'ready' COMMENT 'uploaded/queued/processing/ready/failed',
  `error_message` VARCHAR(255) NOT NULL DEFAULT '',
  `source_url`    VARCHAR(512) NOT NULL DEFAULT '' COMMENT '视频原始素材（转码用，成功后清理）',
  `attempt_count` INT NOT NULL DEFAULT 0,
  `lease_until`   BIGINT NOT NULL DEFAULT 0 COMMENT '转码租约，防多实例重复处理',
  `create_time`   DATETIME NOT NULL,
  `update_time`   DATETIME NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_goods_sort` (`goods_id`, `sort`),
  KEY `idx_status` (`status`, `media_type`)
) ENGINE=InnoDB COMMENT='商品多媒体（图片/视频统一轮播）';

-- ---------------------------------------------------------------- 旧数据回填

-- 1) 主图 → cover
INSERT INTO `goods_media` (`goods_id`, `media_type`, `role_type`, `url`, `sort`, `status`, `create_time`, `update_time`)
SELECT g.`goods_id`, 'image', 'cover', g.`main_image`, 10, 'ready', NOW(), NOW()
FROM `goods` g
WHERE g.`main_image` <> ''
  AND NOT EXISTS (SELECT 1 FROM `goods_media` m WHERE m.`goods_id` = g.`goods_id`);

-- 2) 副图 → gallery（排除与主图重复的第一张；JSON_TABLE 需要 MySQL 8.0.4+）
INSERT INTO `goods_media` (`goods_id`, `media_type`, `role_type`, `url`, `sort`, `status`, `create_time`, `update_time`)
SELECT g.`goods_id`, 'image', 'gallery', jt.url, 20 + (jt.ord - 1) * 10, 'ready', NOW(), NOW()
FROM `goods` g
JOIN JSON_TABLE(
  IF(JSON_VALID(g.`images`), g.`images`, JSON_ARRAY()),
  '$[*]' COLUMNS (
    ord FOR ORDINALITY,
    url VARCHAR(512) PATH '$'
  )
) jt
WHERE jt.`url` <> ''
  AND BINARY jt.`url` <> BINARY g.`main_image`
  AND NOT EXISTS (
    SELECT 1 FROM `goods_media` m
    WHERE m.`goods_id` = g.`goods_id` AND BINARY m.`url` = BINARY jt.`url`
  );

-- 3) 商品视频 → product_video（排第一）
INSERT INTO `goods_media` (`goods_id`, `media_type`, `role_type`, `url`, `poster_url`, `sort`, `status`, `create_time`, `update_time`)
SELECT g.`goods_id`, 'video', 'product_video', g.`video_url`, IFNULL(g.`video_poster`, ''), 0, 'ready', NOW(), NOW()
FROM `goods` g
WHERE g.`video_url` <> ''
  AND NOT EXISTS (
    SELECT 1 FROM `goods_media` m
    WHERE m.`goods_id` = g.`goods_id` AND m.`media_type` = 'video'
  );

-- ============================================================================
-- 运费模板（运营端可配）
--
-- shops.freight_template_id → freight_templates.id；为 0 时回退到门店自身
-- 的 delivery_fee_fen / free_delivery_fen / min_order_fen（兼容旧数据）。
-- ============================================================================

USE `xiangzhu_youxuan`;

CREATE TABLE IF NOT EXISTS `freight_templates` (
  `id`                  INT NOT NULL,
  `name`                VARCHAR(64) NOT NULL,
  `base_fee_fen`        BIGINT NOT NULL DEFAULT 300,
  `free_threshold_fen`  BIGINT NOT NULL DEFAULT 4900,
  `min_order_fen`       BIGINT NOT NULL DEFAULT 0,
  `remote_provinces`    VARCHAR(255) NOT NULL DEFAULT '新疆,西藏,内蒙古,青海,宁夏,海南',
  `remote_surcharge_fen` BIGINT NOT NULL DEFAULT 800,
  `enabled`             TINYINT NOT NULL DEFAULT 1,
  `create_time`         VARCHAR(32) NOT NULL DEFAULT '',
  `update_time`         VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB COMMENT='运费模板（基础运费/包邮门槛/偏远附加）';

ALTER TABLE `shops`
  ADD COLUMN `freight_template_id` INT NOT NULL DEFAULT 0 COMMENT '运费模板，0=用门店自身字段' AFTER `min_order_fen`;

INSERT INTO `freight_templates`
  (`id`, `name`, `base_fee_fen`, `free_threshold_fen`, `min_order_fen`, `remote_provinces`, `remote_surcharge_fen`, `enabled`, `create_time`, `update_time`)
VALUES
  (1, '标准快递（满 49 包邮）', 300, 4900, 0, '新疆,西藏,内蒙古,青海,宁夏,海南', 800, 1, '2026-10-29 00:00:00', '2026-10-29 00:00:00')
ON DUPLICATE KEY UPDATE `name` = VALUES(`name`);

UPDATE `shops` SET `freight_template_id` = 1 WHERE `freight_template_id` = 0;

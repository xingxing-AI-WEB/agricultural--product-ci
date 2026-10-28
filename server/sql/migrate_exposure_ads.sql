-- ============================================================================
-- 曝光位售卖（农户购买故事流推荐位）
--
-- 复用 exposures 表承载两类卡：
--   ad=0  运营手工穿插卡（原有行为，默认 status=2 表示直接生效）
--   ad=1  农户购买的推荐位订单：status 0 待支付 / 1 待审核 / 2 投放中 / 3 已驳回 / 4 已结束
--
-- slot：0=普通穿插卡；2/5/8=故事流固定推荐位（第 N 条故事之后）
-- ============================================================================

USE `xiangzhu_youxuan`;

ALTER TABLE `exposures`
  ADD COLUMN `farmer_id`  INT NOT NULL DEFAULT 0 COMMENT '购买农户（0=运营卡）' AFTER `id`,
  ADD COLUMN `shop_name`  VARCHAR(64) NOT NULL DEFAULT '' COMMENT '农户店铺名快照' AFTER `farmer_id`,
  ADD COLUMN `slot`       INT NOT NULL DEFAULT 0 COMMENT '0 穿插；2/5/8 固定推荐位' AFTER `shop_name`,
  ADD COLUMN `order_no`   VARCHAR(32) NOT NULL DEFAULT '' COMMENT '曝光订单号' AFTER `slot`,
  ADD COLUMN `cycle`      VARCHAR(8) NOT NULL DEFAULT '' COMMENT 'day/week/month' AFTER `order_no`,
  ADD COLUMN `amount_fen` INT NOT NULL DEFAULT 0 COMMENT '订单金额（分）' AFTER `cycle`,
  ADD COLUMN `status`     TINYINT NOT NULL DEFAULT 2 COMMENT '0待支付/1待审核/2投放中/3已驳回/4已结束' AFTER `amount_fen`,
  ADD COLUMN `pay_time`   BIGINT NOT NULL DEFAULT 0 AFTER `status`,
  ADD COLUMN `audit_time` BIGINT NOT NULL DEFAULT 0 AFTER `pay_time`,
  ADD COLUMN `audit_note` VARCHAR(200) NOT NULL DEFAULT '' AFTER `audit_time`,
  ADD COLUMN `ad`         TINYINT NOT NULL DEFAULT 0 COMMENT '1=农户购买' AFTER `audit_note`;

ALTER TABLE `exposures`
  ADD KEY `idx_ad_status_slot` (`ad`, `status`, `slot`);

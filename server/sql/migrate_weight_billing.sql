-- ============================================================================
-- 重量计费：商品重量 + 运费模板首重/续重
-- weight_billing=1 时：基础运费按首重收取，超出部分按每 first_weight_g 加收
-- ============================================================================
USE `xiangzhu_youxuan`;

ALTER TABLE `goods`
  ADD COLUMN `weight_g` INT NOT NULL DEFAULT 0 COMMENT '单件重量（克），0=未维护按不计重' AFTER `stock`;

ALTER TABLE `freight_templates`
  ADD COLUMN `weight_billing` TINYINT NOT NULL DEFAULT 0 COMMENT '1=启用重量计费' AFTER `min_order_fen`,
  ADD COLUMN `first_weight_g` INT NOT NULL DEFAULT 1000 COMMENT '首重（克）' AFTER `weight_billing`,
  ADD COLUMN `extra_weight_fee_fen` BIGINT NOT NULL DEFAULT 0 COMMENT '每续重单位加收（分）' AFTER `first_weight_g`;

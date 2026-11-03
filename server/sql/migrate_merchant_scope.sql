-- =============================================================
-- 商家端数据域落地：给运营端账号增加门店 / 农户归属
--
-- 背景：merchantScope 靠 admin.shopId / admin.farmerId 判断数据域，
--       但 admin_users 表根本没有这两列，所以任何 AU（商家）账号登录后
--       都会落到 kind='unbound'，被 40304「账号未绑定门店」挡住，
--       商品 / 订单 / 发货全部不可用 —— 商家端实际是没接通的。
--
-- MySQL 不支持 ADD COLUMN IF NOT EXISTS，这里用动态 SQL 保证幂等（可重复执行）
-- =============================================================

SET @s := (SELECT IF(COUNT(*) = 0,
  'ALTER TABLE `admin_users` ADD COLUMN `shop_id` INT NOT NULL DEFAULT 0 COMMENT ''归属门店：>0 即商家账号，数据域收窄到本店；0=平台账号'' AFTER `org_name`',
  'SELECT ''shop_id 已存在，跳过'' AS msg')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'admin_users' AND COLUMN_NAME = 'shop_id');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @s := (SELECT IF(COUNT(*) = 0,
  'ALTER TABLE `admin_users` ADD COLUMN `farmer_id` INT NOT NULL DEFAULT 0 COMMENT ''归属助残农户：>0 即农户账号；0=未绑定'' AFTER `shop_id`',
  'SELECT ''farmer_id 已存在，跳过'' AS msg')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'admin_users' AND COLUMN_NAME = 'farmer_id');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 索引：按门店查账号（一个门店可能挂多个子账号），同样做存在性判断
SET @s := (SELECT IF(COUNT(*) = 0,
  'ALTER TABLE `admin_users` ADD INDEX `idx_admin_shop` (`shop_id`)',
  'SELECT ''idx_admin_shop 已存在，跳过'' AS msg')
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'admin_users' AND INDEX_NAME = 'idx_admin_shop');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- 校验：应看到两列
SELECT COLUMN_NAME, COLUMN_TYPE, COLUMN_DEFAULT
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'admin_users'
  AND COLUMN_NAME IN ('shop_id', 'farmer_id');

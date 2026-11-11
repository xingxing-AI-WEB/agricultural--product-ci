-- 2026-11-11 资金对账补充：爱心值换零钱打款凭证
--
-- 背景：确认打款从「只登记通道单号」收紧为「必须上传打款凭证」，
-- 与商家结算「登记打款」保持同一资金证据口径。
-- 可重复执行：列已存在时只执行 SELECT 1，不报错。

SET @has_col := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'love_exchanges'
    AND COLUMN_NAME = 'voucher_url'
);
SET @ddl := IF(
  @has_col = 0,
  'ALTER TABLE `love_exchanges` ADD COLUMN `voucher_url` VARCHAR(512) NOT NULL DEFAULT '''' AFTER `channel_no`',
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 平台台账：人工冲正的并发抢占标记
SET @has_adjusted := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'platform_ledger'
    AND COLUMN_NAME = 'adjusted_by'
);
SET @ddl2 := IF(
  @has_adjusted = 0,
  'ALTER TABLE `platform_ledger` ADD COLUMN `adjusted_by` BIGINT NOT NULL DEFAULT 0 COMMENT ''被人工冲正时指向反向分录 id；0=未冲正（并发抢占用）'' AFTER `reverse_of`',
  'SELECT 1'
);
PREPARE stmt2 FROM @ddl2;
EXECUTE stmt2;
DEALLOCATE PREPARE stmt2;

-- 商品视频草稿归属：草稿行只能由上传者本人挂载/删除/重转码
SET @has_uploader := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'goods_media'
    AND COLUMN_NAME = 'uploader_admin_id'
);
SET @ddl3 := IF(
  @has_uploader = 0,
  'ALTER TABLE `goods_media` ADD COLUMN `uploader_admin_id` INT NOT NULL DEFAULT 0 COMMENT ''上传者账号 id；草稿行只能由本人操作'' AFTER `source_url`',
  'SELECT 1'
);
PREPARE stmt3 FROM @ddl3;
EXECUTE stmt3;
DEALLOCATE PREPARE stmt3;

-- 站内信业务幂等键：重复操作不叠加消息
SET @has_msg_key := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'messages' AND COLUMN_NAME = 'notice_key'
);
SET @ddl4 := IF(
  @has_msg_key = 0,
  'ALTER TABLE `messages` ADD COLUMN `notice_key` VARCHAR(128) NOT NULL DEFAULT '''' COMMENT ''业务幂等键；同用户同键只推一条''',
  'SELECT 1'
);
PREPARE stmt4 FROM @ddl4;
EXECUTE stmt4;
DEALLOCATE PREPARE stmt4;

SET @has_admin_msg_key := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'admin_messages' AND COLUMN_NAME = 'notice_key'
);
SET @ddl5 := IF(
  @has_admin_msg_key = 0,
  'ALTER TABLE `admin_messages` ADD COLUMN `notice_key` VARCHAR(128) NOT NULL DEFAULT '''' COMMENT ''业务幂等键；同键只推一条''',
  'SELECT 1'
);
PREPARE stmt5 FROM @ddl5;
EXECUTE stmt5;
DEALLOCATE PREPARE stmt5;

-- ============================================================================
-- 换零钱补收款账户（2026-11-13）
--
-- 背景：love_exchanges 只有「兑多少钱」，没有「打给谁」。
-- 运营拿到待打款单只能看到一串 user_id，打款动作无法完成 —— 兑换单永久积压。
--
-- 本次新增四列：
--   payee_type    收款方式 wechat / bank
--   payee_name    收款人真实姓名（打款核对）
--   payee_account 账号（微信号 / 绑定微信手机号 / 银行卡号）
--   payee_phone   预留手机号（选填）
--
-- 存量数据处理：
--   历史待打款单（status=0）这四列为空，运营端会标「缺收款账户」，
--   需通过 POST /api/admin/love/exchanges/payee 补录后才能打款。
--   已打款 / 已拒绝的单不回填，保留空值以反映当时的真实状态。
--
-- 幂等：可重复执行（逐列判断后再 ADD）。
-- ============================================================================

SET @db := DATABASE();

-- payee_type ---------------------------------------------------------------
SET @s := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'love_exchanges' AND COLUMN_NAME = 'payee_type'),
  'SELECT 1',
  "ALTER TABLE `love_exchanges` ADD COLUMN `payee_type` VARCHAR(16) NOT NULL DEFAULT '' COMMENT '收款方式 wechat 微信 / bank 银行卡' AFTER `remark`"
));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- payee_name ---------------------------------------------------------------
SET @s := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'love_exchanges' AND COLUMN_NAME = 'payee_name'),
  'SELECT 1',
  "ALTER TABLE `love_exchanges` ADD COLUMN `payee_name` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '收款人真实姓名' AFTER `payee_type`"
));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- payee_account ------------------------------------------------------------
SET @s := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'love_exchanges' AND COLUMN_NAME = 'payee_account'),
  'SELECT 1',
  "ALTER TABLE `love_exchanges` ADD COLUMN `payee_account` VARCHAR(64) NOT NULL DEFAULT '' COMMENT '收款账号：微信号/手机号/银行卡号' AFTER `payee_name`"
));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- payee_phone --------------------------------------------------------------
SET @s := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'love_exchanges' AND COLUMN_NAME = 'payee_phone'),
  'SELECT 1',
  "ALTER TABLE `love_exchanges` ADD COLUMN `payee_phone` VARCHAR(20) NOT NULL DEFAULT '' COMMENT '预留手机号（选填）' AFTER `payee_account`"
));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 存量待打款单体检：上线后先跑这一条，看有多少张单打不出去
-- SELECT COUNT(*) AS pending_without_payee
--   FROM `love_exchanges` WHERE `status` = 0 AND (`payee_type` = '' OR `payee_account` = '');

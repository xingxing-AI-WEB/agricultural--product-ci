-- ============================================================================
-- merchant_settlements.data_version 补进 schema.sql（2026-12-04）
--
-- 背景：`data_version`（1=新数据 / 0=老系统迁移数据）在三张结算表都存在：
--   settlements（schema.sql 有）、debts（有）、merchant_settlements（**没有**）。
--   merchant_settlements 这一列只登记在 mysqlStore.js 的 COLUMN_MIGRATIONS，
--   靠应用启动时 ensureColumns() 补。
--
-- 风险：
--   全新环境若「只导 schema.sql 给 DBA 执行、不经应用启动」，
--   该表就缺 data_version → 查询层按 data_version 过滤时报 Unknown column。
--   同一批迁移，三张表写法不一致本身就是隐患。
--
-- 本次已把该列写进 server/sql/schema.sql 的建表语句；本脚本供**已在跑的老库**
-- 显式留档执行（生产上线流程：先跑 migrate，再发版）。
--
-- 幂等：可重复执行。
-- ============================================================================

SET @db := DATABASE();

SET @s := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'merchant_settlements'
           AND COLUMN_NAME = 'data_version'),
  'SELECT 1',
  "ALTER TABLE `merchant_settlements` ADD COLUMN `data_version` INT NOT NULL DEFAULT 1 COMMENT '1=新数据 / 0=老系统迁移数据'"
));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 体检：三张结算表的 data_version 应同时存在
-- SELECT TABLE_NAME, COUNT(*) AS has_col
--   FROM information_schema.COLUMNS
--  WHERE TABLE_SCHEMA = @db AND COLUMN_NAME = 'data_version'
--    AND TABLE_NAME IN ('settlements','debts','merchant_settlements')
--  GROUP BY TABLE_NAME;

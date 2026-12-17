-- ============================================================================
-- 2026-12-07  shops.notice（店铺公告）
--
-- 背景：设计稿 M44 店铺主页底部有一条店铺公告（如「冬季蜜源少，本月每日限
-- 20 瓶，拍完等下一季」）。shops 表此前没有这个字段，商家无处可发；
-- 而 mysqlStore 的整行写入只处理已登记的列，缺列会让 notice 静默丢弃。
--
-- 幂等：用 information_schema 判存，可重复执行。
-- ============================================================================

SET @db := DATABASE();

SET @sql := (
  SELECT IF(
    COUNT(*) = 0,
    'ALTER TABLE `shops` ADD COLUMN `notice` VARCHAR(255) NOT NULL DEFAULT '''' COMMENT ''店铺公告（C 端店铺主页展示）''',
    'SELECT ''skip: shops.notice 已存在'''
  )
  FROM information_schema.columns
  WHERE table_schema = @db
    AND table_name = 'shops'
    AND column_name = 'notice'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

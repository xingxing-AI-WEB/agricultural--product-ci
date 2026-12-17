-- ============================================================================
-- 爱心值账户透支标记（2026-12-04）
--
-- 背景：loveValue.js 一直在读 acc.overdraft —— 退款回收把余额扣成负数时置 true，
--   用来冻结该用户的捐赠 / 换零钱 / 下单抵扣，直到运营补平欠款。
--   但 love_accounts 表**从来没有这一列**，mysqlStore 的 to()/from() 也不映射。
--
-- 后果：
--   ① JSON 驱动：整份落盘，字段自动存下，看起来正常；
--   ② MySQL 驱动：每次请求重新查库，acc.overdraft 恒为 undefined，
--      「冻结消费」实际退化成只认 balance < 0 这一条；
--   ③ 一旦余额被补回 ≥0，透支旗标（本来就没存过）等于自动消失，
--      没有「追偿未清不清旗」的保障。
--
-- 为什么必须落库而不是内存派生子字段：
--   「是否仍欠款」是业务状态，不是余额的函数 —— 余额被补平不等于追偿已结算，
--   运营侧还有独立的追偿工单流程。放在内存里等于把风控判断绑死在余额符号上。
--
-- 幂等：可重复执行（先查 information_schema 再 ADD）。
-- ============================================================================

SET @db := DATABASE();

SET @s := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'love_accounts'
           AND COLUMN_NAME = 'overdraft'),
  'SELECT 1',
  "ALTER TABLE `love_accounts` ADD COLUMN `overdraft` TINYINT NOT NULL DEFAULT 0 COMMENT '1=存在退款欠款，冻结消费直至补平' AFTER `total_out`"
));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 体检：回填历史透支状态（余额为负的账户必然是透支户）
-- 注意：只补「从来没被标记过」的行，不覆盖已由业务写入的旗标。
UPDATE `love_accounts` SET `overdraft` = 1
 WHERE `overdraft` = 0 AND `balance` < 0;

-- 体检：确认无负余额未标记
-- SELECT COUNT(*) AS negative_but_not_flagged
--   FROM `love_accounts` WHERE `balance` < 0 AND `overdraft` = 0;

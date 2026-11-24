-- ============================================================================
-- 结算快照的三科目取整尾差（2026-11-24）
--
-- 背景：settlementSnapshot.record() 从上线起就在写 `roundingFen`（三科目按比例拆分后
--   的取整尾差合计，负数表示从三方合计里减掉），但 settlement_snapshots 表**没有这一列**，
--   mysqlStore 的 SPECS 也没映射。
--
-- 为什么一直没被发现：
--   ① JSON 驱动不经过映射层，字段一直在；
--   ② MySQL 下映射缺字段会被**静默丢弃**，不报错；
--   ③ 种子里 settlementSnapshots 原本是空数组，从来没有数据能被 audit_roundtrip 扫到。
--   2026-11-24 给 6 笔已支付的历史订单补了演示快照后，`schema roundtrip` 门禁立刻报出
--   6 处「业务写了、映射没带」。
--
-- 为什么加列而不是登记派生字段：
--   它是**金额留痕**。分账三方按比例拆钱必然有取整尾差，事后要能回答
--   「这笔订单当时尾差多少、由谁承担」。丢了就是审计信息缺失，不能靠现算补。
--
-- 幂等：可重复执行（先查 information_schema 再 ADD）。
-- ============================================================================

SET @db := DATABASE();

SET @s := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'settlement_snapshots'
           AND COLUMN_NAME = 'rounding_fen'),
  'SELECT 1',
  "ALTER TABLE `settlement_snapshots` ADD COLUMN `rounding_fen` INT NOT NULL DEFAULT 0 COMMENT '三科目取整尾差合计（负数=从三方合计里减掉的尾差）；审计留痕，不参与结算计算' AFTER `subsidy_fen`"
));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 体检：存量快照的尾差分布（正常应该都是 0 或很小的正负值；绝对值大于 3 分说明拆分口径可疑）
-- SELECT COUNT(*) AS total,
--        SUM(ABS(`rounding_fen`)) AS abs_rounding_total,
--        MAX(ABS(`rounding_fen`)) AS max_abs_rounding
--   FROM `settlement_snapshots`;

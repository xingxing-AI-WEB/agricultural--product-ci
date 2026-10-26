-- T6 增量列：结算快照的爱心值汇率、异常挂起原因、分账时间、补算时间
--
-- 新库不用跑本文件（sql/schema.sql 已含这些列）。
-- 已建库的环境执行**一次**即可，重复执行会报「列已存在」，属正常。

ALTER TABLE `settlement_snapshots`
  ADD COLUMN `love_rate` BIGINT NULL
  COMMENT '爱心值汇率快照（1 元 = N 爱心值）'
  AFTER `subsidy_fen`;

ALTER TABLE `settlement_snapshots`
  ADD COLUMN `hold_reason` VARCHAR(160) NOT NULL DEFAULT ''
  COMMENT '异常挂起原因（待人工真实性审核）'
  AFTER `status`;

ALTER TABLE `settlement_snapshots`
  ADD COLUMN `settle_time` VARCHAR(32) NOT NULL DEFAULT ''
  COMMENT '分账落账时间'
  AFTER `hold_reason`;

ALTER TABLE `settlement_snapshots`
  ADD COLUMN `recalc_at` VARCHAR(32) NOT NULL DEFAULT ''
  COMMENT '补算时间（非成交时点口径）'
  AFTER `settle_time`;

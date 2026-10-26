-- T4 增量列：佣金池拆分角色 + 自购标记
--
-- 新库不用跑本文件（sql/schema.sql 已含这两列）。
-- 已建库的环境执行**一次**即可，重复执行会报「列已存在」，属正常。
--
-- 用途：
--   commission_records.share_role —— 单轨口径下区分「直接推广员自己的份额」与「直属上级的推荐奖励」；
--   同一订单会因此出现两行分销佣金（本人 + 上级），旧数据为空串。
--   settlement_snapshots.self_buy  —— 该单是否推广员自购（享佣金池全额抵扣）。

ALTER TABLE `commission_records`
  ADD COLUMN `share_role` VARCHAR(16) NOT NULL DEFAULT ''
  COMMENT '佣金池份额角色：self 推广份额 / upline 推荐奖励（空=旧口径）'
  AFTER `dist_level`;

ALTER TABLE `settlement_snapshots`
  ADD COLUMN `self_buy` TINYINT NOT NULL DEFAULT 0
  COMMENT '是否自购（推广员复购，享佣金池全额抵扣）'
  AFTER `subsidy_fen`;

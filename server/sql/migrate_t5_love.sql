-- 爱心值账户与流水（T5）
-- 幂等：可重复执行；新库直接跑 sql/schema.sql 即可（两表已并入主 schema）

CREATE TABLE IF NOT EXISTS `love_accounts` (
  `user_id`     BIGINT NOT NULL,
  `balance`     BIGINT NOT NULL DEFAULT 0 COMMENT '余额 = 累计发放 − 累计消耗',
  `total_in`    BIGINT NOT NULL DEFAULT 0 COMMENT '累计发放',
  `total_out`   BIGINT NOT NULL DEFAULT 0 COMMENT '累计消耗（兑换/捐赠）',
  `create_time` VARCHAR(32) NOT NULL DEFAULT '',
  `update_time` VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`user_id`),
  KEY `idx_balance` (`balance`)
) ENGINE=InnoDB COMMENT='爱心值账户（每用户一行）';

CREATE TABLE IF NOT EXISTS `love_transactions` (
  `id`             BIGINT NOT NULL COMMENT '应用侧 sequences.loveTx 生成',
  `user_id`        BIGINT NOT NULL,
  `type`           VARCHAR(16) NOT NULL DEFAULT '' COMMENT 'commission 卖货佣金/referral 推荐奖励/self_deduct 自购抵扣/buy_bonus 买货赠送/exchange 兑换消耗',
  `type_text`      VARCHAR(32) NOT NULL DEFAULT '',
  `direction`      TINYINT NOT NULL DEFAULT 1 COMMENT '1 收入 / -1 支出（无负数冲正）',
  `direction_text` VARCHAR(8) NOT NULL DEFAULT '',
  `amount`         BIGINT NOT NULL DEFAULT 0 COMMENT '本次变动爱心值',
  `balance_after`  BIGINT NOT NULL DEFAULT 0 COMMENT '变动后余额（对账用）',
  `base_fen`       BIGINT NOT NULL DEFAULT 0 COMMENT '换算基数金额（分）',
  `love_rate`      BIGINT NOT NULL DEFAULT 0 COMMENT '换算快照：1 元 = N 爱心值',
  `ref_no`         VARCHAR(32) NOT NULL DEFAULT '' COMMENT '关联单号',
  `remark`         VARCHAR(128) NOT NULL DEFAULT '',
  `create_time`    VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_user_type` (`user_id`, `type`),
  KEY `idx_ref` (`ref_no`)
) ENGINE=InnoDB COMMENT='爱心值全量流水';

INSERT IGNORE INTO `sequences` (`name`, `value`) VALUES ('loveTx', 0);

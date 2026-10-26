-- 分账配置表（v1）：三层就近生效 + 只增不删的版本记录
-- 幂等：可重复执行；新库直接跑 sql/schema.sql 即可（表已并入主 schema）

CREATE TABLE IF NOT EXISTS `settlement_configs` (
  `id`            BIGINT NOT NULL COMMENT '应用侧 sequences.settlementConfig 生成',
  `level`         TINYINT NOT NULL COMMENT '1 全局 / 2 品类 / 3 单品',
  `scope_id`      VARCHAR(64) NOT NULL DEFAULT '0' COMMENT '层级关联：0 / 品类 key / SKU',
  `config_json`   TEXT NOT NULL COMMENT '三科目比例、佣金池、T+N、汇率等（万分比整数）',
  `version`       INT NOT NULL DEFAULT 1 COMMENT '同层同适用范围递增，只增不删',
  `operator_id`   BIGINT NOT NULL DEFAULT 0,
  `operator_name` VARCHAR(64) NOT NULL DEFAULT '',
  `create_time`   VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_level_scope` (`level`, `scope_id`, `version`)
) ENGINE=InnoDB COMMENT='分账配置版本记录';

INSERT IGNORE INTO `sequences` (`name`, `value`) VALUES ('settlementConfig', 100);

-- 结算快照（T3）
CREATE TABLE IF NOT EXISTS `settlement_snapshots` (
  `order_no`      VARCHAR(32) NOT NULL,
  `user_id`       BIGINT NOT NULL DEFAULT 0,
  `shop_id`       INT NOT NULL DEFAULT 0,
  `amount_fen`    BIGINT NOT NULL DEFAULT 0 COMMENT '商品金额（不含运费）',
  `amount_mismatch_fen` BIGINT NOT NULL DEFAULT 0 COMMENT '行合计与实付差额（对账用）',
  `freight_fen`   BIGINT NOT NULL DEFAULT 0,
  `supplier_fen`  BIGINT NULL COMMENT '供货方科目（未配置挂起时为 NULL）',
  `platform_fen`  BIGINT NULL,
  `promoter_fen`  BIGINT NULL COMMENT '推广员科目（单轨：不发现金，转爱心值）',
  `pool_fen`      BIGINT NULL COMMENT '佣金池',
  `subsidy_fen`   BIGINT NOT NULL DEFAULT 0 COMMENT '自购抵扣额',
  `settle_days`   INT NULL COMMENT 'T+N 快照（未配置挂起时为 NULL，补算时回填）',
  `status`        TINYINT NOT NULL DEFAULT 0 COMMENT '0 未配置挂起/1 已配置/2 已分账/3 已回冲',
  `chain_json`    TEXT NOT NULL COMMENT '命中配置链（层级+字段清单）',
  `lines_json`    TEXT NOT NULL COMMENT '明细行拆分',
  `create_time`   VARCHAR(32) NOT NULL DEFAULT '',
  `update_time`   VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`order_no`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB COMMENT='结算快照';

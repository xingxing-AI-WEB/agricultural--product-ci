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

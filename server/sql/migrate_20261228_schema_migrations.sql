-- 2026-12-28 schema_migrations：统一迁移执行器的幂等记录表
CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `version`      VARCHAR(128) NOT NULL,
  `applied_at`   BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (`version`)
) ENGINE=InnoDB COMMENT='已执行数据库迁移记录（tools/migrate_all.js）';

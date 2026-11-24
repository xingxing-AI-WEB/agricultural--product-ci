-- ============================================================================
-- 招商线索毫秒时间戳（2026-11-23，plans/008 缺口 5）
--
-- 背景：leads 表只有 create_time（VARCHAR(32)，'YYYY-MM-DD HH:mm'），但业务侧
--   一直按毫秒比较时间：
--     · routes/mp.account.js  24h 内同手机号只收一条（读 l.createTimeMs）
--     · routes/admin/content.js 线索列表按 createTimeMs 倒序
--   而 mysqlStore 的 leads SPECS（to/from）此前不映射 createTimeMs —— 写入被静默
--   丢弃，读回恒为 0。后果：
--     ① 限频完全失效：同一手机号可无限重复提交，线索池被刷，运营被无效电话淹没；
--     ② 线索池倒序失效：退化成按 id 顺序，最新线索排到最后。
--   JSON 驱动不经过映射层，所以这两个缺陷只在 MySQL 部署下出现。
--
-- 新增一列：
--   create_time_ms  BIGINT  提交时间（毫秒），0 = 老数据未回填
--
-- 幂等：可重复执行（先查 information_schema 再 ADD）。
-- ============================================================================

SET @db := DATABASE();

-- create_time_ms ------------------------------------------------------------
SET @s := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'leads' AND COLUMN_NAME = 'create_time_ms'),
  'SELECT 1',
  "ALTER TABLE `leads` ADD COLUMN `create_time_ms` BIGINT NOT NULL DEFAULT 0 COMMENT '提交时间（毫秒），0=老数据未回填' AFTER `from_user_id`"
));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ----------------------------------------------------------------------------
-- 存量回填：从 create_time 反推毫秒。
--
-- 三点说明：
--   1) IFNULL 必须加 —— 格式异常时 STR_TO_DATE 返回 NULL，直接写进 NOT NULL 列
--      会让整条 UPDATE 报错回滚，而不是只跳过那一行。
--   2) 时区偏差：create_time 是服务器本地时间字符串（util.formatTime），
--      UNIX_TIMESTAMP 按 MySQL 会话 time_zone 解析，回填值可能有小时级偏移。
--      它只用于「24h 限频」与「倒序排序」，阈值 86400000ms 远大于该偏差，不影响判定。
--   3) 回填只补 create_time_ms = 0 的行，重复执行不会覆盖已正确写入的新数据。
-- ----------------------------------------------------------------------------
UPDATE `leads`
   SET `create_time_ms` = IFNULL(
         UNIX_TIMESTAMP(STR_TO_DATE(NULLIF(`create_time`, ''), '%Y-%m-%d %H:%i')) * 1000, 0)
 WHERE `create_time_ms` = 0
   AND `create_time` <> '';

-- 体检：上线后跑这一条，看还有多少线索没时间戳（理想为 0）
-- SELECT COUNT(*) AS leads_without_ms FROM `leads` WHERE `create_time_ms` = 0;

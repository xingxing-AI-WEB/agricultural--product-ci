-- ============================================================================
-- 门店入驻审核结果（2026-11-23，plans/008 缺口 4）
--
-- 背景：shops 表只有证照核验的 license_reject_reason，没有入驻审核的结论字段。
--   但 routes/admin/shop.js 一直在读写 s.auditReason / s.auditTime：
--     · 审核驳回时 s.auditReason = reason（运营填的原因）
--     · 门店详情把 auditReason / auditTime 下发给运营端
--     · 重新提交的幂等键 = 'shop-resubmit:'+shopId+':'+(auditTime||auditReason)
--   而 mysqlStore 的 shops SPECS（to/from）不映射这两个字段 —— 写入被静默丢弃，
--   读回恒为 ''。后果：
--     ① 运营端门店详情永远看不到驳回原因，客服无法向商家解释；
--     ② 幂等键退化成 Date.now()，重复点「重新提交」会重复推送运营消息。
--   JSON 驱动不经过映射层，所以只在 MySQL 部署下出现。
--
-- 新增两列：
--   audit_reason  VARCHAR(255)  入驻审核驳回原因；审核通过时清空
--   audit_time    VARCHAR(32)   最近一次审核时间（YYYY-MM-DD HH:mm:ss，与 create_time 同风格）
--
-- 与 license_reject_reason 的区别：后者是「主体证照核验」的驳回原因（shopLicense 链路），
-- 前者是「店铺能不能开业」的入驻审核结论。两者独立，不可互相复用。
--
-- 存量数据：历史驳回原因在 MySQL 里**已经永久丢失**，无从回填。
--   若确实需要追溯某家店当初为什么被驳，旁证在 operation_logs：
--     SELECT admin_name, action, detail, create_time FROM operation_logs
--      WHERE module = '店铺管理' AND action = '店铺审核驳回' AND target_id = '<shopId>';
--   其中 detail 是 JSON 文本，含 { status, reason }。
--
-- 幂等：可重复执行（先查 information_schema 再 ADD）。
-- ============================================================================

SET @db := DATABASE();

-- audit_reason --------------------------------------------------------------
SET @s := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'shops' AND COLUMN_NAME = 'audit_reason'),
  'SELECT 1',
  "ALTER TABLE `shops` ADD COLUMN `audit_reason` VARCHAR(255) NOT NULL DEFAULT '' COMMENT '入驻审核驳回原因；审核通过时清空' AFTER `license_reject_reason`"
));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- audit_time ----------------------------------------------------------------
SET @s := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'shops' AND COLUMN_NAME = 'audit_time'),
  'SELECT 1',
  "ALTER TABLE `shops` ADD COLUMN `audit_time` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '最近一次入驻审核时间（YYYY-MM-DD HH:mm:ss）' AFTER `audit_reason`"
));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 体检：上线后跑这一条，看有没有「已驳回但没原因」的店（理想为 0，非 0 说明是历史数据）
-- SELECT COUNT(*) AS rejected_without_reason FROM `shops` WHERE `status` = 2 AND `audit_reason` = '';

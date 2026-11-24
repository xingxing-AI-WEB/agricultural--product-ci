-- ============================================================================
-- 后台账号绑定小程序用户（2026-11-23，plans/008 缺口 3）
--
-- 背景：merchantOwnership.js 的 identityOf() 读 admin.mpUserId / mp_user_id 判断
--   「这个后台账号对应哪个微信用户」，命中则把主店铺的数据域复用给它，从而
--   禁止该微信账号购买本店商品。但：
--     · admin_users 表没有 mp_user_id 列
--     · mysqlStore 的 adminUsers SPECS（to/from）也不映射该字段
--   于是写进去被静默丢弃、读回来不存在。
--
--   注意：JSON 快照里本来就有这个字段，所以 JSON 驱动下测试是全绿的，
--   缺口只在 MySQL 部署暴露。
--
-- 新增一列：
--   mp_user_id  BIGINT  绑定的 mp_users.user_id，0 = 未绑定
--
-- 为什么不加唯一索引：存量数据全为 0，MySQL 唯一索引遇到重复的具体值（0）
-- 会直接建失败；改成 NULL 默认值又要动业务判断。改由绑定接口做应用层占用校验。
--
-- 存量数据：无历史绑定，不需要回填。所有既有账号 mp_user_id = 0。
--
-- ⚠️ 本脚本只解决「字段能落库」。生产环境目前**没有任何接口写入该字段**
--   （全项目 grep mpUserId 只有读取处与注释）。加完列之后测试能通过，
--   但功能仍然不可用 —— 该列在所有生产库里恒为 0。
--
--   更关键的是：**当前产品模型里不存在需要绑定的对象**。
--   系统口径是一家店一个工号（merchantAccount.openForSubject 同主体复用、异主体报 40031），
--   店主本人靠 farmers.user_id 就能被自购拦截识别，不需要这一列。
--
--   真实需求是「家人代管」（助残农户常由家人代为管店），但那需要
--   「一个店铺多个操作人」的模型，单列存不下（换一次微信就丢上一个身份），
--   且小程序商家工作台只认 farmers.user_id，绑了也进不去工作台。
--   → 见 plans/009，先定模型再动手。不要拿「门禁绿了」当成「自购拦截已生效」。
--
-- 幂等：可重复执行（先查 information_schema 再 ADD）。
-- ============================================================================

SET @db := DATABASE();

SET @s := (SELECT IF(
  EXISTS(SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'admin_users' AND COLUMN_NAME = 'mp_user_id'),
  'SELECT 1',
  "ALTER TABLE `admin_users` ADD COLUMN `mp_user_id` BIGINT NOT NULL DEFAULT 0 COMMENT '绑定的小程序用户 mp_users.user_id，0=未绑定。当前零写入方，为「家人代管」预留，见 plans/009' AFTER `activate_expire_at`"
));
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 体检：上线后跑这一条。当前预期是「所有商家账号都是 0」——这是符合现状的，
-- 不是数据异常。等 plans/009 的绑定能力上线后，这条才变成「未绑定才算异常」。
-- SELECT admin_id, account, name, shop_id FROM `admin_users`
--  WHERE `status` = 1 AND `shop_id` > 0 AND `mp_user_id` = 0;

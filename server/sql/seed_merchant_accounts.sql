-- =============================================================
-- 建两个商家账号（AU）并绑定门店，用于打通商家端 + 验证数据域隔离
--
-- 依赖：shop_id/farmer_id 列（见 migrate_merchant_scope.sql）
-- 密码复用 operator 的哈希（同为 123456），避免明文落库
-- 幂等：可重复执行
-- =============================================================

INSERT INTO `admin_users`
  (`admin_id`,`account`,`password`,`name`,`org_name`,`shop_id`,`farmer_id`,
   `status`,`mfa_enabled`,`last_login_time`,`mfa_secret`,`fail_count`,`locked_until`,`password_updated_at`)
SELECT 4, 'merchant1', u.`password`, '一号门店商家', '李大哥家庭农场·社区直供点', 1, 0,
       1, 0, '', '', 0, 0, ''
FROM `admin_users` u WHERE u.`account` = 'operator'
ON DUPLICATE KEY UPDATE `shop_id` = 1, `org_name` = VALUES(`org_name`), `name` = VALUES(`name`);

INSERT INTO `admin_users`
  (`admin_id`,`account`,`password`,`name`,`org_name`,`shop_id`,`farmer_id`,
   `status`,`mfa_enabled`,`last_login_time`,`mfa_secret`,`fail_count`,`locked_until`,`password_updated_at`)
SELECT 5, 'merchant2', u.`password`, '二号门店商家', '王阿姨蔬菜基地·社区直供点', 2, 0,
       1, 0, '', '', 0, 0, ''
FROM `admin_users` u WHERE u.`account` = 'operator'
ON DUPLICATE KEY UPDATE `shop_id` = 2, `org_name` = VALUES(`org_name`), `name` = VALUES(`name`);

-- 角色：AU（商家）
INSERT INTO `admin_roles` (`admin_id`,`role_code`) VALUES (4,'AU'),(5,'AU')
ON DUPLICATE KEY UPDATE `role_code` = VALUES(`role_code`);

-- 校验
SELECT a.admin_id, a.account, a.name, a.shop_id, a.farmer_id, r.role_code, s.name AS shop_name
FROM admin_users a
LEFT JOIN admin_roles r ON r.admin_id = a.admin_id
LEFT JOIN shops s ON s.shop_id = a.shop_id
WHERE a.account IN ('merchant1','merchant2');

-- =============================================================
-- 补建「商家（AU）」角色及其权限
--
-- 背景：seed.js 里定义了 AU 角色（9 个权限码），但库里的 roles / role_permissions
--       只有 SUPER_ADMIN / OPERATOR / AUDITOR 三个角色 —— AU 是后来加到 seed 的，
--       库没同步。结果商家账号登录后虽然身份正确，却因权限码为空处处 40302，
--       连自己店里商品都改不了。
--
-- 权限码取自 server/src/seed.js ROLES 中 AU 的定义（保持一致）
-- 幂等：可重复执行
-- =============================================================

INSERT INTO `roles` (`id`,`role_code`,`role_name`,`builtin`,`status`,`remark`)
VALUES (4,'AU','商家',0,1,'门店商家 / 助残农户：只看自己这家店，负责上货、发货、售后、看经营与结算')
ON DUPLICATE KEY UPDATE `role_name` = VALUES(`role_name`), `status` = 1, `remark` = VALUES(`remark`);

INSERT INTO `role_permissions` (`role_code`,`permission`) VALUES
  ('AU','merchant:merchant:view'),
  ('AU','merchant:shop:save'),
  ('AU','goods:goods:view'),
  ('AU','goods:goods:save'),
  ('AU','goods:goods:status'),
  ('AU','order:order:view'),
  ('AU','order:order:urge'),
  ('AU','order:order:aftersale'),
  ('AU','order:fulfill:accept')
ON DUPLICATE KEY UPDATE `permission` = VALUES(`permission`);

-- 校验
SELECT r.role_code, r.role_name, COUNT(p.permission) AS perm_cnt
FROM roles r LEFT JOIN role_permissions p ON p.role_code = r.role_code
GROUP BY r.role_code, r.role_name
ORDER BY r.id;

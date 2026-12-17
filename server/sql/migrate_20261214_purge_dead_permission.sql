-- ============================================================================
-- 2026-12-14  清理失效权限码
--
-- 背景：功能下线时通常只删了权限树里的节点，没删库里的 role_permissions 行。
-- 这些残留会累积，而 role 保存接口严格按 PERMISSION_TREE 校验，
-- 结果就是「某个内置角色在角色管理里改不动，一保存报 40011」。
--
-- ⚠️ 2026-12-14 实际部署时发现：生产库里真正残留的不是
--    order:fulfill:verify（自提核销），而是 **order:order:ship**（旧发货码）。
--    所以本脚本两个都清，避免下次又在别的环境踩同一个坑。
--
-- 更推荐的做法：用 tools/purge_dead_permissions.js 按当前权限树自动比对清理
--   node tools/purge_dead_permissions.js           # dry-run，先看
--   node tools/purge_dead_permissions.js --apply   # 再删
-- 那个工具不依赖硬编码清单，权限树再变也不会漏。
--
-- 幂等：DELETE 天然可重复执行。
-- ============================================================================

DELETE FROM `role_permissions`
WHERE `permission` IN ('order:fulfill:verify', 'order:order:ship');
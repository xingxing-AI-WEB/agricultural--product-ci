-- ============================================================================
-- 代改农户商品权限（goods:goods:onbehalf）
--
-- 背景：运营需要代农户改价/改文案，但「编辑农户商品」不能等同于普通商品编辑。
-- 本次给「运营专员」补两项权限：
--   goods:goods:save      允许进入编辑并保存
--   goods:goods:onbehalf  允许编辑已归属农户的商品（必须填代改原因）
--
-- 幂等：INSERT IGNORE，重复执行不报错。
-- ============================================================================

USE `xiangzhu_youxuan`;

INSERT IGNORE INTO `role_permissions` (`role_code`, `permission`) VALUES
  ('OPERATOR', 'goods:goods:save'),
  ('OPERATOR', 'goods:goods:onbehalf');

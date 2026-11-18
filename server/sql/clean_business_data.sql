-- ============================================================================
-- 乡善集 · 生产环境业务数据清理脚本
--
-- 用途：正式上线前清空全部测试业务数据，保留基础配置（角色/权限/账号/分账参数/类目/违禁词）。
-- 适用：MySQL 驱动（DB_DRIVER=mysql）
--
-- ⚠️ 执行前必须：
--   1. 已完成全量备份并校验（见 docs/乡善集-生产环境初始化与数据清理SOP-v1.md 第 1 节）
--   2. 已停止后端服务（避免快照回写把数据写回）
--   3. 已确认当前库不是生产正在跑的库
--
-- 执行方式：
--   mysql -h HOST -u USER -p DB_NAME < sql/clean_business_data.sql
--
-- 本脚本不可回滚（TRUNCATE 隐式提交）。回滚只能靠备份还原。
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 第 0 步：关闭外键检查
--
-- 全库仅 3 个真外键，但 TRUNCATE 被引用表时会直接报错：
--   fk_sku_goods    : skus.goods_id      -> goods.goods_id      (ON DELETE CASCADE)
--   fk_item_order   : order_items.order_no -> orders.order_no    (ON DELETE CASCADE)
--   fk_admin_role   : admin_roles.admin_id -> admin_users.admin_id (ON DELETE CASCADE)
--
-- 注意：admin_users 与 admin_roles 都要保留，所以第 3 节不清理这两张表，
-- 但仍需关闭检查，否则清空 goods / orders 时会被前两个外键拦住。
-- ---------------------------------------------------------------------------
SET FOREIGN_KEY_CHECKS = 0;

-- ---------------------------------------------------------------------------
-- 第 1 步：交易链路（先子后主，虽然关了外键检查，顺序仍按依赖排列便于审阅）
-- ---------------------------------------------------------------------------
TRUNCATE TABLE `order_items`;
TRUNCATE TABLE `order_status_log`;
TRUNCATE TABLE `stock_rollback_log`;
TRUNCATE TABLE `orders`;

-- 支付与退款流水：必须清空，否则测试流水会进入真实结算判断
TRUNCATE TABLE `payment_transactions`;
TRUNCATE TABLE `payment_notify_events`;
TRUNCATE TABLE `refund_transactions`;
TRUNCATE TABLE `idempotents`;

-- 购物车与收货地址（用户私有业务数据）
TRUNCATE TABLE `carts`;
TRUNCATE TABLE `addresses`;

-- ---------------------------------------------------------------------------
-- 第 2 步：商品与内容
-- ---------------------------------------------------------------------------
TRUNCATE TABLE `skus`;                        -- 依赖 goods，先清
TRUNCATE TABLE `goods_media`;
TRUNCATE TABLE `goods_qualification_bindings`;
TRUNCATE TABLE `reviews`;
TRUNCATE TABLE `goods`;

-- 短视频（农户故事流）
TRUNCATE TABLE `story_video_goods`;
TRUNCATE TABLE `story_videos`;

-- 曝光 / 线索 / 拍摄任务（投放类测试数据）
TRUNCATE TABLE `exposures`;
TRUNCATE TABLE `leads`;
TRUNCATE TABLE `shoot_tasks`;

-- ---------------------------------------------------------------------------
-- 第 3 步：农户域
--
-- ⚠️ farmers.income_total 是「历史基线/演示」静态字段，不会随真实订单更新。
--    本脚本整表清空 farmers，所以该字段一并消失；
--    若你采用「保留真实农户、只清收益」的部分清理模式，
--    必须额外执行：UPDATE `farmers` SET `income_total` = 0;
--    否则助残专区农户卡片会显示虚假累计收益（rules.farmerBrief 直接读该字段）。
-- ---------------------------------------------------------------------------
TRUNCATE TABLE `farmer_cert_records`;         -- 认证材料记录（JSON 里的 farmerMaterials）
TRUNCATE TABLE `farmer_qualifications`;       -- 资质材料
TRUNCATE TABLE `farmer_income`;               -- 收益账单：清空后平台「助残增收」归零
TRUNCATE TABLE `farmer_profiles`;             -- 入驻申请档案
TRUNCATE TABLE `farmer_stores`;
TRUNCATE TABLE `farmers`;

-- ---------------------------------------------------------------------------
-- 第 4 步：店铺与分销
-- ---------------------------------------------------------------------------
TRUNCATE TABLE `pickup_points`;               -- 自提点（已随批次 4 下线，保留空表）
TRUNCATE TABLE `shops`;
TRUNCATE TABLE `distributors`;
TRUNCATE TABLE `commission_records`;

-- 账号保留，但必须清掉已指向不存在店铺 / 农户的归属，否则重新启用后会得到幽灵数据域。
UPDATE `admin_users` SET `shop_id` = 0 WHERE `shop_id` > 0;
UPDATE `admin_users` SET `farmer_id` = 0 WHERE `farmer_id` > 0;

-- ---------------------------------------------------------------------------
-- 第 5 步：结算与资金台账
--
-- merchant_settlements / platform_ledger / settlement_snapshots 是任务书明确
-- 要求清空的「关联清理」项，防止测试流水进入真实结算判断。
-- settlement_configs（分账参数）**不在这里**，它在第 7 节保留清单里。
-- ---------------------------------------------------------------------------
TRUNCATE TABLE `settlement_snapshots`;
TRUNCATE TABLE `settlements`;
TRUNCATE TABLE `merchant_settlements`;
TRUNCATE TABLE `platform_ledger`;
TRUNCATE TABLE `debts`;

-- ---------------------------------------------------------------------------
-- 第 6 步：用户、爱心值、公益
-- ---------------------------------------------------------------------------
TRUNCATE TABLE `follows`;
TRUNCATE TABLE `mp_users`;

TRUNCATE TABLE `love_transactions`;           -- 爱心值流水
TRUNCATE TABLE `love_exchanges`;              -- 爱心值兑换记录
TRUNCATE TABLE `love_accounts`;               -- 爱心值账户余额（归零）

TRUNCATE TABLE `donations`;
TRUNCATE TABLE `duration_orders`;             -- 公益时长订单
TRUNCATE TABLE `certificates`;
TRUNCATE TABLE `care_log`;
TRUNCATE TABLE `charity_projects`;
TRUNCATE TABLE `medals`;

-- ---------------------------------------------------------------------------
-- 第 7 步：消息与审计
--
-- 审计日志清空后「操作留痕」从零开始，这是上线前的预期状态。
-- 若合规要求保留测试期审计记录，把 operation_logs 移到归档库而不是留在这里。
-- ---------------------------------------------------------------------------
TRUNCATE TABLE `messages`;
TRUNCATE TABLE `admin_messages`;
TRUNCATE TABLE `material_logs`;               -- 材料访问留痕（清，避免孤儿引用）
TRUNCATE TABLE `track_events`;
TRUNCATE TABLE `operation_log_redactions`;
TRUNCATE TABLE `operation_logs`;

-- ---------------------------------------------------------------------------
-- 第 8 步：号段重置
--
-- sequences 存的是各业务自增号（订单号/结算单号/地址 id 等）。
-- 不重置会导致首个真实订单号从测试期末尾继续，比如 XZ20261118000123 这种
-- 看起来像「已卖过 122 单」，对账和客服排查都会误导。
-- 这里只删除行，表结构保留；下次写入时由应用侧按默认值 100 重新起号。
-- ---------------------------------------------------------------------------
TRUNCATE TABLE `sequences`;

-- ---------------------------------------------------------------------------
-- 第 9 步：恢复外键检查
-- ---------------------------------------------------------------------------
SET FOREIGN_KEY_CHECKS = 1;

-- ============================================================================
-- 保留清单（本脚本刻意不触碰，删了系统会坏）
--
--   roles                 角色定义（SUPER_ADMIN / OPERATOR / AUDITOR / AU）
--   role_permissions      角色权限码
--   admin_users           管理员账号（密码在第 4 节单独重置）
--   admin_roles           账号-角色关联
--   settlement_configs    分账参数（任务书明确要求保留）
--   categories            商品类目树（三级类目，重建成本极高）
--   banned_words          违禁词库（风控基础数据）
--   freight_templates     运费模板（运营配置，建议上线前复核后保留）
--   banners               轮播图（运营内容，按需保留或重录）
--   contents              内容位（运营内容，按需保留或重录）
-- ============================================================================

-- ============================================================================
-- 核验查询：执行后跑这一段，全部应为 0（除保留表）
-- ============================================================================
-- SELECT 'orders' AS t, COUNT(*) AS n FROM `orders`
-- UNION ALL SELECT 'order_items', COUNT(*) FROM `order_items`
-- UNION ALL SELECT 'goods', COUNT(*) FROM `goods`
-- UNION ALL SELECT 'skus', COUNT(*) FROM `skus`
-- UNION ALL SELECT 'farmers', COUNT(*) FROM `farmers`
-- UNION ALL SELECT 'farmer_income', COUNT(*) FROM `farmer_income`
-- UNION ALL SELECT 'payment_transactions', COUNT(*) FROM `payment_transactions`
-- UNION ALL SELECT 'merchant_settlements', COUNT(*) FROM `merchant_settlements`
-- UNION ALL SELECT 'platform_ledger', COUNT(*) FROM `platform_ledger`
-- UNION ALL SELECT 'love_accounts', COUNT(*) FROM `love_accounts`
-- UNION ALL SELECT 'love_transactions', COUNT(*) FROM `love_transactions`
-- UNION ALL SELECT 'mp_users', COUNT(*) FROM `mp_users`
-- UNION ALL SELECT 'operation_logs', COUNT(*) FROM `operation_logs`
-- UNION ALL SELECT 'material_logs', COUNT(*) FROM `material_logs`
-- UNION ALL SELECT 'shops', COUNT(*) FROM `shops`
-- UNION ALL SELECT 'sequences', COUNT(*) FROM `sequences`;
--
-- 保留表应有数据：
-- SELECT 'roles' AS t, COUNT(*) FROM `roles`                    -- 期望 >= 4
-- UNION ALL SELECT 'role_permissions', COUNT(*) FROM `role_permissions`
-- UNION ALL SELECT 'admin_users', COUNT(*) FROM `admin_users`   -- 期望 >= 1（超管）
-- UNION ALL SELECT 'categories', COUNT(*) FROM `categories`     -- 期望 >= 16
-- UNION ALL SELECT 'banned_words', COUNT(*) FROM `banned_words`;

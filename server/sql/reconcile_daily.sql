-- =============================================================================
-- 乡善集 · 资金每日对账（每天凌晨 02:00 自动跑批）
--
-- 目标：找出「已支付」订单中金额构成不平的记录，并写入 operation_logs 供运营查看：
--   订单总金额 ≠ 平台分账 + 商家分账 + 推广员分账 + 优惠抵扣
--
-- 口径：
--   total_amount    商品总额（不含运费）
--   supplier_fen    商家（供货方）分账
--   platform_fen    平台分账（含爱心值抵扣冲减）
--   promoter_fen    推广员分账（自购抵扣已冲减）
--   discount_fen    平台优惠（券/活动）
--   deduct_fen      自购抵扣（佣金池）
--   discount_detail.loveDeductFen 爱心值抵扣（MySQL 无独立列，取 JSON）
--   运费在恒等式两边各出现一次，已约去。
--
-- 为什么写 operation_logs 而不是 audit_logs：
--   库里的审计表就是 operation_logs（JSON 演示库侧叫 auditLogs），没有 audit_logs 表。
--   写入行 alert=1，运营端「系统管理 → 审计日志」可直接筛出。
--
-- 使用方式（任选其一）：
--   1) mysql -u<user> -p <database> < reconcile_daily.sql
--      —— 建事件，之后每天 02:00 自动执行；
--   2) 只用 SQL 不建事件：把 SET @day ... 到 INSERT 结束的语句放进外部 cron / 调度平台；
--   3) 应用内已内置同一口径：server/src/fundAudit.js，由 sweep.js 在每天 02:00 后首次扫描触发。
--      本 SQL 与应用内跑批都按「日期 + 模块 + 动作」幂等，谁先跑谁写，不会重复。
-- =============================================================================

DELIMITER $$

DROP EVENT IF EXISTS `ev_fund_daily_reconcile`$$

CREATE EVENT `ev_fund_daily_reconcile`
ON SCHEDULE EVERY 1 DAY
STARTS (CURRENT_DATE + INTERVAL 1 DAY + INTERVAL 2 HOUR)
COMMENT '资金每日对账：写入 operation_logs（alert=1）'
DO
BEGIN
  DECLARE v_day VARCHAR(32);
  DECLARE v_base INT;
  DECLARE v_done INT;

  SET v_day := DATE_FORMAT(CURDATE(), '%Y-%m-%d');
  SET v_done := (
    SELECT COUNT(*) FROM `operation_logs`
    WHERE `module` = '资金对账' AND `action` = '每日对账' AND `target_id` = v_day
  );

  IF v_done = 0 THEN
    SET v_base := (SELECT COALESCE(MAX(`id`), 0) FROM `operation_logs`);

    DROP TEMPORARY TABLE IF EXISTS `tmp_fund_recon`;
    CREATE TEMPORARY TABLE `tmp_fund_recon` AS
    SELECT
      o.`order_no`,
      o.`total_amount`,
      o.`freight_amount`,
      o.`discount_fen`,
      o.`deduct_fen`,
      COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(o.`discount_detail`, '$.loveDeductFen')) AS SIGNED), 0) AS love_deduct_fen,
      s.`supplier_fen`,
      s.`platform_fen`,
      s.`promoter_fen`,
      (
        COALESCE(s.`supplier_fen`, 0) + COALESCE(s.`platform_fen`, 0) + COALESCE(s.`promoter_fen`, 0) +
        COALESCE(o.`discount_fen`, 0) + COALESCE(o.`deduct_fen`, 0) +
        COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(o.`discount_detail`, '$.loveDeductFen')) AS SIGNED), 0)
      ) AS split_plus_discount_fen
    FROM `orders` o
    INNER JOIN `settlement_snapshots` s ON s.`order_no` = o.`order_no`
    WHERE
      -- 已支付：状态已推进，或支付状态已成功/退款中/已退款
      (o.`status` IN (1, 2, 3, 5, 6)
       OR o.`payment_status` IN ('paid', 'refunding', 'refunded'))
      -- 快照必须已配置（未配置挂起由应用层单独告警）
      AND s.`status` <> 0
      AND s.`supplier_fen` IS NOT NULL
      -- 核心恒等式：商品总额 vs 三方分账 + 各项优惠抵扣
      AND COALESCE(o.`total_amount`, 0) <> (
        COALESCE(s.`supplier_fen`, 0) + COALESCE(s.`platform_fen`, 0) + COALESCE(s.`promoter_fen`, 0) +
        COALESCE(o.`discount_fen`, 0) + COALESCE(o.`deduct_fen`, 0) +
        COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(o.`discount_detail`, '$.loveDeductFen')) AS SIGNED), 0)
      )
      -- 同一天不重复写同一订单
      AND NOT EXISTS (
        SELECT 1 FROM `operation_logs` l
        WHERE l.`module` = '资金对账' AND l.`action` = '对账异常'
          AND l.`target_id` = o.`order_no`
          AND l.`create_time` LIKE CONCAT(v_day, '%')
      );

    -- 每日汇总行：供应用层/运营确认“今天跑过”
    INSERT INTO `operation_logs`
      (`id`, `admin_id`, `admin_name`, `module`, `action`, `target_id`, `target_desc`,
       `before_json`, `after_json`, `ip`, `location`, `alert`, `create_time`, `ts`)
    SELECT
      v_base + 1, 0, '系统对账', '资金对账', '每日对账', v_day,
      CONCAT('每日 02:00 资金对账：金额构成异常 ', COUNT(*), ' 笔'),
      JSON_OBJECT('day', v_day),
      JSON_OBJECT('issueCount', COUNT(*), 'rule', 'total_amount != split + discount'),
      '', '', IF(COUNT(*) > 0, 1, 0), DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s'), UNIX_TIMESTAMP() * 1000
    FROM `tmp_fund_recon`;

    -- 逐笔异常：alert=1，运营端审计日志可筛「告警」
    INSERT INTO `operation_logs`
      (`id`, `admin_id`, `admin_name`, `module`, `action`, `target_id`, `target_desc`,
       `before_json`, `after_json`, `ip`, `location`, `alert`, `create_time`, `ts`)
    SELECT
      v_base + 1 + ROW_NUMBER() OVER (ORDER BY r.`order_no`),
      0, '系统对账', '资金对账', '对账异常', r.`order_no`,
      CONCAT(
        '[严重] 订单金额构成不平：商品总额 ', r.`total_amount`, ' 分 ≠ 三方分账+优惠抵扣 ',
        r.`split_plus_discount_fen`, ' 分（差额 ', r.`total_amount` - r.`split_plus_discount_fen`, ' 分）'
      ),
      JSON_OBJECT('rule', 'total_amount != split + discount'),
      JSON_OBJECT(
        'orderNo', r.`order_no`,
        'totalAmountFen', r.`total_amount`,
        'freightFen', r.`freight_amount`,
        'supplierFen', r.`supplier_fen`,
        'platformFen', r.`platform_fen`,
        'promoterFen', r.`promoter_fen`,
        'discountFen', r.`discount_fen`,
        'deductFen', r.`deduct_fen`,
        'loveDeductFen', r.`love_deduct_fen`,
        'diffFen', r.`total_amount` - r.`split_plus_discount_fen`
      ),
      '', '', 1, DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s'), UNIX_TIMESTAMP() * 1000
    FROM `tmp_fund_recon` r;

    DROP TEMPORARY TABLE IF EXISTS `tmp_fund_recon`;
  END IF;
END$$

DELIMITER ;

-- 事件调度器必须开启（生产用配置项持久化）：
--   SET GLOBAL event_scheduler = ON;
-- 查看事件：
--   SHOW EVENTS LIKE 'ev_fund_daily_reconcile';
-- 手工立即跑一次（排障）：
--   ALTER EVENT `ev_fund_daily_reconcile` ON SCHEDULE EVERY 1 DAY STARTS (NOW() + INTERVAL 5 SECOND);
--   -- 跑完后再改回固定 02:00：
--   ALTER EVENT `ev_fund_daily_reconcile` ON SCHEDULE EVERY 1 DAY
--     STARTS (CURRENT_DATE + INTERVAL 1 DAY + INTERVAL 2 HOUR);

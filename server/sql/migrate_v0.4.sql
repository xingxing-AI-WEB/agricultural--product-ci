-- ============================================================================
-- 乡助优选 · 社区电商转型增量迁移 v0.4
-- 依赖：原 schema.sql（27 张表）
-- 策略：纯新增 + 字段追加，老数据 / 老接口 / 老路径全部保留
-- 适用：MySQL 8.0
-- ============================================================================

USE `xiangzhu_youxuan`;

-- ---------------------------------------------------------------- 老表字段增量
-- goods：挂门店（保留原 farmer_id 兼容老路径）
ALTER TABLE `goods`
  ADD COLUMN `shop_id` INT NOT NULL DEFAULT 0 COMMENT '所属门店 ID（转型后主挂点；0=老农产路径）',
  ADD COLUMN `lng`     DECIMAL(10,7) NOT NULL DEFAULT 0 COMMENT '经度（GCJ-02）',
  ADD COLUMN `lat`     DECIMAL(10,7) NOT NULL DEFAULT 0 COMMENT '纬度（GCJ-02）',
  ADD COLUMN `geo_hash` VARCHAR(16) NOT NULL DEFAULT '' COMMENT 'Geohash（范围粗筛）',
  ADD COLUMN `fulfill_types` JSON NULL COMMENT '履约方式：["pickup","delivery"]',
  ADD KEY `idx_shop` (`shop_id`),
  ADD KEY `idx_geo` (`geo_hash`);

-- orders：履约方式 + 自提/配送字段（保留 express 以便兼容老数据）
ALTER TABLE `orders`
  ADD COLUMN `shop_id`        INT NOT NULL DEFAULT 0,
  ADD COLUMN `fulfill_type`   TINYINT NOT NULL DEFAULT 0 COMMENT '0 老路径/1 自提/2 配送',
  ADD COLUMN `pickup_code`    VARCHAR(12) NOT NULL DEFAULT '' COMMENT '自提码（6 位数字）',
  ADD COLUMN `pickup_time`    BIGINT NULL,
  ADD COLUMN `deliver_time`   BIGINT NULL,
  ADD COLUMN `delivery_fee`   BIGINT NOT NULL DEFAULT 0 COMMENT '配送费（分）',
  ADD COLUMN `distance_m`     INT NOT NULL DEFAULT 0 COMMENT '下单时用户↔门店距离（米）',
  ADD COLUMN `parent_order_no` VARCHAR(32) NOT NULL DEFAULT '' COMMENT '拆单时的父单号（本期未启用，预留）',
  ADD COLUMN `inviter_user_id` INT NOT NULL DEFAULT 0 COMMENT '邀请人快照（分销冻结/解冻用）',
  ADD KEY `idx_shop` (`shop_id`),
  ADD KEY `idx_inviter` (`inviter_user_id`);

-- mp_users：邀请码 + 上级 + 代理归属
ALTER TABLE `mp_users`
  ADD COLUMN `invite_code`      VARCHAR(16) NOT NULL DEFAULT '' COMMENT '用户专属邀请码',
  ADD COLUMN `inviter_user_id`  INT NOT NULL DEFAULT 0,
  ADD KEY `idx_invite_code` (`invite_code`);

-- addresses：仅配送场景使用，但 lng/lat 是配送链路的前置条件
-- v0.4 起配送距离以「收货地址坐标」为准（不采信前端传的定位）：
-- 缺坐标时服务端会拒绝配送，而不是退到兜底坐标算出假距离。
-- 所以这两列不是可选项，MySQL 驱动必须与 JSON 驱动保持一致。
ALTER TABLE `addresses`
  ADD COLUMN `addr_type` TINYINT NOT NULL DEFAULT 1 COMMENT '1 配送地址/2 自提点（自提点本期不用）',
  ADD COLUMN `lng` DECIMAL(10,7) NOT NULL DEFAULT 0 COMMENT 'GCJ-02 经度；0=未知',
  ADD COLUMN `lat` DECIMAL(10,7) NOT NULL DEFAULT 0 COMMENT 'GCJ-02 纬度；0=未知',
  ADD KEY `idx_geo` (`lng`, `lat`);

-- ---------------------------------------------------------------- 新表：商家/门店
CREATE TABLE IF NOT EXISTS `shops` (
  `shop_id`           INT NOT NULL,
  `name`              VARCHAR(128) NOT NULL,
  `owner_user_id`     INT NOT NULL DEFAULT 0,
  `shop_type`         TINYINT NOT NULL DEFAULT 1 COMMENT '1 社区水果店/2 便利店/3 农场直供点/4 纯自提点',
  `logo`              VARCHAR(512) NOT NULL DEFAULT '',
  `cover`             JSON NULL,
  `intro`             VARCHAR(512) NOT NULL DEFAULT '',
  `phone`             VARCHAR(20) NOT NULL DEFAULT '',
  `province`          VARCHAR(32) NOT NULL DEFAULT '',
  `city`              VARCHAR(32) NOT NULL DEFAULT '',
  `district`          VARCHAR(32) NOT NULL DEFAULT '',
  `address`           VARCHAR(255) NOT NULL DEFAULT '',
  `lng`               DECIMAL(10,7) NOT NULL DEFAULT 0,
  `lat`               DECIMAL(10,7) NOT NULL DEFAULT 0,
  `geo_hash`          VARCHAR(16) NOT NULL DEFAULT '',
  `delivery_enabled`  TINYINT NOT NULL DEFAULT 1,
  `pickup_enabled`    TINYINT NOT NULL DEFAULT 1,
  `delivery_range_m`  INT NOT NULL DEFAULT 2000,
  `delivery_fee_fen`  BIGINT NOT NULL DEFAULT 300,
  `free_delivery_fen` BIGINT NOT NULL DEFAULT 0,
  `min_order_fen`     BIGINT NOT NULL DEFAULT 0,
  `business_hours`    VARCHAR(64) NOT NULL DEFAULT '08:00-21:00',
  `avg_prepare_min`   INT NOT NULL DEFAULT 20,
  `agent_id`          INT NOT NULL DEFAULT 0,
  `platform_rate`     DECIMAL(5,4) NOT NULL DEFAULT 0.0600 COMMENT '平台技术服务费（建议 6%，HARDCODED v0.4）',
  `settle_cycle`      VARCHAR(16) NOT NULL DEFAULT 'T+1',
  `status`            TINYINT NOT NULL DEFAULT 1 COMMENT '0 待审核/1 营业中/2 已驳回/3 已停业',
  `score`             DECIMAL(3,2) NOT NULL DEFAULT 5.00,
  `sold_count`        INT NOT NULL DEFAULT 0,
  `create_time`       VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`shop_id`),
  KEY `idx_geo` (`geo_hash`),
  KEY `idx_agent` (`agent_id`),
  KEY `idx_status` (`status`)
) ENGINE=InnoDB COMMENT='商家/门店（含自提点）';

-- ---------------------------------------------------------------- 新表：区域代理人
CREATE TABLE IF NOT EXISTS `agents` (
  `agent_id`            INT NOT NULL,
  `user_id`             INT NOT NULL DEFAULT 0,
  `name`                VARCHAR(128) NOT NULL DEFAULT '',
  `contact`             VARCHAR(64) NOT NULL DEFAULT '',
  `phone`               VARCHAR(20) NOT NULL DEFAULT '',
  `agent_level`         TINYINT NOT NULL DEFAULT 2 COMMENT '区域粒度 1 城市/2 区县/3 街道（非代理层级）',
  `region_code`         VARCHAR(32) NOT NULL DEFAULT '',
  `region_name`         VARCHAR(128) NOT NULL DEFAULT '',
  `boundary`            JSON NULL,
  `parent_agent_id`     INT NOT NULL DEFAULT 0,
  `commission_rate`     DECIMAL(5,4) NOT NULL DEFAULT 0.0200 COMMENT '区域流水返点（建议 2%，HARDCODED v0.4）',
  `entry_bonus_fen`     BIGINT NOT NULL DEFAULT 20000 COMMENT '商家入驻奖励（分）',
  `fulfill_bonus_fen`   BIGINT NOT NULL DEFAULT 50 COMMENT '履约补贴（分/单）',
  `referral_bonus_fen`  BIGINT NOT NULL DEFAULT 0,
  `deposit_fen`         BIGINT NOT NULL DEFAULT 1000000 COMMENT '保证金（默认 ¥10,000）',
  `settle_cycle`        VARCHAR(16) NOT NULL DEFAULT 'T+1',
  `status`              TINYINT NOT NULL DEFAULT 0 COMMENT '0 待审核/1 正常/2 停用/3 已解约',
  `create_time`         VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`agent_id`),
  KEY `idx_region` (`region_code`, `agent_level`),
  KEY `idx_user` (`user_id`)
) ENGINE=InnoDB COMMENT='区域代理人（仅一级代理）';

-- ---------------------------------------------------------------- 新表：分销关系（一级）
CREATE TABLE IF NOT EXISTS `distributors` (
  `user_id`        INT NOT NULL,
  `invite_code`    VARCHAR(16) NOT NULL,
  `inviter_user_id` INT NOT NULL DEFAULT 0 COMMENT '上级邀请人（一级）',
  `bind_time`      BIGINT NOT NULL DEFAULT 0,
  `bind_source`    VARCHAR(32) NOT NULL DEFAULT 'link',
  `is_locked`      TINYINT NOT NULL DEFAULT 1,
  `status`         TINYINT NOT NULL DEFAULT 1,
  PRIMARY KEY (`user_id`),
  UNIQUE KEY `uk_invite_code` (`invite_code`),
  KEY `idx_inviter` (`inviter_user_id`)
) ENGINE=InnoDB COMMENT='用户分销关系（仅一级）';

-- ---------------------------------------------------------------- 新表：佣金流水（统一台账）
CREATE TABLE IF NOT EXISTS `commission_records` (
  `id`              BIGINT NOT NULL COMMENT '应用侧 sequences.commission 生成',
  `order_no`        VARCHAR(32) NOT NULL,
  `order_item_id`   BIGINT NOT NULL DEFAULT 0,
  `from_user_id`    INT NOT NULL DEFAULT 0,
  `to_user_id`      INT NOT NULL DEFAULT 0,
  `commission_type` TINYINT NOT NULL DEFAULT 1 COMMENT '1 分销/2 区域代理/3 履约补贴/4 入驻奖励/5 拉新奖励',
  `dist_level`      TINYINT NOT NULL DEFAULT 1 COMMENT '计佣层级（本期固定 1）',
  `agent_id`        INT NOT NULL DEFAULT 0,
  `shop_id`         INT NOT NULL DEFAULT 0,
  `base_fen`        BIGINT NOT NULL DEFAULT 0,
  `rate`            DECIMAL(5,4) NOT NULL DEFAULT 0,
  `amount_fen`      BIGINT NOT NULL DEFAULT 0,
  `status`          TINYINT NOT NULL DEFAULT 0 COMMENT '0 冻结中/1 可提现/2 已结算/3 已失效',
  `freeze_until`    BIGINT NOT NULL DEFAULT 0,
  `settle_id`       VARCHAR(32) NOT NULL DEFAULT '',
  `create_time`     VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_to_user` (`to_user_id`, `status`),
  KEY `idx_order` (`order_no`),
  KEY `idx_agent` (`agent_id`)
) ENGINE=InnoDB COMMENT='佣金流水（分销+代理统一台账）';

-- ---------------------------------------------------------------- 新表：商家结算单（本期无打款，仅台账/账单/导出）
CREATE TABLE IF NOT EXISTS `merchant_settlements` (
  `settlement_no`   VARCHAR(32) NOT NULL,
  `shop_id`         INT NOT NULL,
  `shop_name`       VARCHAR(128) NOT NULL DEFAULT '',
  `period_start`    VARCHAR(16) NOT NULL DEFAULT '',
  `period_end`      VARCHAR(16) NOT NULL DEFAULT '',
  `order_count`     INT NOT NULL DEFAULT 0,
  `gmv_fen`         BIGINT NOT NULL DEFAULT 0,
  `platform_fee_fen` BIGINT NOT NULL DEFAULT 0,
  `dist_fee_fen`    BIGINT NOT NULL DEFAULT 0,
  `agent_fee_fen`   BIGINT NOT NULL DEFAULT 0,
  `deduct_debt_fen` BIGINT NOT NULL DEFAULT 0,
  `actual_fen`      BIGINT NOT NULL DEFAULT 0,
  `pay_channel`     VARCHAR(16) NOT NULL DEFAULT 'pending',
  `status`          TINYINT NOT NULL DEFAULT 0 COMMENT '0 待确认/1 已确认/2 已打款/3 已结算',
  `voucher_url`     VARCHAR(512) NOT NULL DEFAULT '',
  `remark`          VARCHAR(255) NOT NULL DEFAULT '',
  `operator_id`     INT NULL,
  `settle_time`     VARCHAR(32) NOT NULL DEFAULT '',
  `create_time`     VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`settlement_no`),
  KEY `idx_shop` (`shop_id`)
) ENGINE=InnoDB COMMENT='商家结算单（本期仅台账）';

-- ---------------------------------------------------------------- 新表：平台资金台账
CREATE TABLE IF NOT EXISTS `platform_ledger` (
  `id`           BIGINT NOT NULL COMMENT '应用侧 sequences.platformLedger 生成',
  `biz_type`     VARCHAR(32) NOT NULL COMMENT 'order_in/refund_out/platform_fee/dist_commission/agent_bonus/shop_settle/withdraw',
  `order_no`     VARCHAR(32) NOT NULL DEFAULT '',
  `shop_id`      INT NOT NULL DEFAULT 0,
  `agent_id`     INT NOT NULL DEFAULT 0,
  `user_id`      INT NOT NULL DEFAULT 0,
  `direction`    TINYINT NOT NULL DEFAULT 1 COMMENT '1 入账/-1 出账',
  `amount_fen`   BIGINT NOT NULL DEFAULT 0,
  `balance_fen`  BIGINT NOT NULL DEFAULT 0,
  `remark`       VARCHAR(255) NOT NULL DEFAULT '',
  `create_time`  VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_biz` (`biz_type`),
  KEY `idx_order` (`order_no`)
) ENGINE=InnoDB COMMENT='平台资金台账（可对账/可审计）';

-- ---------------------------------------------------------------- 新表：自提核销
CREATE TABLE IF NOT EXISTS `pickup_records` (
  `id`            BIGINT NOT NULL COMMENT '应用侧 sequences.pickup 生成',
  `order_no`      VARCHAR(32) NOT NULL,
  `shop_id`       INT NOT NULL,
  `pickup_code`   VARCHAR(12) NOT NULL,
  `verify_time`   VARCHAR(32) NOT NULL DEFAULT '',
  `verify_by`     INT NOT NULL DEFAULT 0,
  `status`        TINYINT NOT NULL DEFAULT 0 COMMENT '0 待核销/1 已核销/2 已过期',
  PRIMARY KEY (`id`),
  KEY `idx_order` (`order_no`),
  KEY `idx_code` (`pickup_code`)
) ENGINE=InnoDB COMMENT='自提核销记录';

-- ---------------------------------------------------------------- sequences：补新自增号
INSERT IGNORE INTO `sequences` (`name`, `value`) VALUES
  ('shop', 100),
  ('agent', 100),
  ('pickup', 100),
  ('platformLedger', 0),
  ('commission', 0);

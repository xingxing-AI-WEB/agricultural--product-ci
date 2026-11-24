-- ============================================================================
-- 商家代管人（2026-11-23，plans/009）
--
-- 业务背景：助残农户本人操作不便，实际发货的是配偶/子女/亲属。
--   但系统只认 farmers.user_id 一个人，家人用自己微信登录进不了商家版，
--   而且自购拦截也不覆盖家人 → 家人可以买自家商品刷单。
--
-- 本脚本只做一件事：建两张新表。**不改任何存量表**。
--   merchant_members   代管关系（谁能代表哪家店，role=deliver 只能发货）
--   merchant_invites   一次性邀请码（32 位 hex，24h，用完即作废）
--
-- 为什么不用 admin_users.mp_user_id（plans/008 加的那列）：
--   ① 单列只能存最后一个微信，家人换人后前一个身份丢失，又能买自家商品；
--   ② admin_users 是「后台账号」表，一对多关系塞进一列语义错位；
--   ③ 工作台是「拿 userId 找商家」，单列无索引要全表扫。
--   那列保留、注释改为「已被取代」，不删（删列要停机，且零成本）。
--
-- 为什么邀请码不复用 admin_users.activate_code：
--   那个码的用途是「给这个后台账号首设密码」，兑换后立刻清空。
--   两个一次性动作共用一个码必然打架（家人兑了码 → 店主密码设不成，反之亦然）。
--
-- 不加 UNIQUE(mp_user_id)：解绑要保留历史行（status=0），唯一索引会挡住第二次绑定。
--   「同一时刻只能有一个有效绑定」由应用层校验（delegate/accept 里查 status=1）。
--
-- 幂等：全部 CREATE TABLE IF NOT EXISTS，可重复执行。
-- 回滚：DROP TABLE `merchant_invites`; DROP TABLE `merchant_members`;
--   （上线前无其它表引用它们，直接删即可；上线后需先清掉在用的代管关系）
-- ============================================================================

CREATE TABLE IF NOT EXISTS `merchant_members` (
  `member_id`    BIGINT      NOT NULL AUTO_INCREMENT,
  `mp_user_id`   BIGINT      NOT NULL DEFAULT 0 COMMENT '代管人的小程序用户 mp_users.user_id',
  `admin_id`     INT         NOT NULL DEFAULT 0 COMMENT '发起邀请的 admin_users.admin_id，0=自助绑定',
  `shop_id`      INT         NOT NULL DEFAULT 0 COMMENT '冗余主店铺，供工作台反查',
  `farmer_id`    INT         NOT NULL DEFAULT 0 COMMENT '店主 farmer_id（代管人自身不是 farmer）',
  `role`         VARCHAR(16) NOT NULL DEFAULT 'deliver' COMMENT 'deliver=只能发货（D1 已确认，当前唯一档位）',
  `status`       TINYINT     NOT NULL DEFAULT 1 COMMENT '1=有效 0=已解绑',
  `bind_time`    BIGINT      NOT NULL DEFAULT 0 COMMENT '绑定时间（毫秒时间戳）',
  `unbind_time`  BIGINT      NOT NULL DEFAULT 0 COMMENT '解绑时间（毫秒时间戳），0=未解绑',
  `bind_by`      INT         NOT NULL DEFAULT 0 COMMENT '操作人 admin_id，0=自助绑定',
  PRIMARY KEY (`member_id`),
  KEY `idx_mp_user` (`mp_user_id`, `status`),
  KEY `idx_shop` (`shop_id`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='商家代管人（家人/亲属）';

CREATE TABLE IF NOT EXISTS `merchant_invites` (
  `invite_id`    BIGINT      NOT NULL AUTO_INCREMENT,
  `code`         VARCHAR(64) NOT NULL DEFAULT '' COMMENT '一次性邀请码，32 位十六进制',
  `shop_id`      INT         NOT NULL DEFAULT 0,
  `farmer_id`    INT         NOT NULL DEFAULT 0,
  `admin_id`     INT         NOT NULL DEFAULT 0 COMMENT '发起邀请的商家后台账号，0=小程序店主自己发起',
  `expire_at`    BIGINT      NOT NULL DEFAULT 0 COMMENT '到期时间（毫秒时间戳）',
  `used_at`      BIGINT      NOT NULL DEFAULT 0 COMMENT '使用时间（毫秒时间戳），0=未使用',
  `used_by`      BIGINT      NOT NULL DEFAULT 0 COMMENT '兑换人的 mp_user_id',
  PRIMARY KEY (`invite_id`),
  UNIQUE KEY `uniq_code` (`code`),
  KEY `idx_shop` (`shop_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='商家代管邀请码';

-- 体检：跑完确认两张表都在（预期各 10 列 / 8 列）
-- SELECT table_name, COUNT(*) AS cols FROM information_schema.COLUMNS
--  WHERE table_schema = DATABASE()
--    AND table_name IN ('merchant_members','merchant_invites')
--  GROUP BY table_name;

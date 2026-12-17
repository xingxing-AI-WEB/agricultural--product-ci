-- ============================================================================
-- 2026-12-10  agreement_consents（协议同意记录）
--
-- 背景：小程序在用 wx.chooseMedia / chooseAvatar 等微信隐私强校验接口，
-- 但全仓库没有任何「用户同意过哪一版协议」的留痕 —— 既过不了微信审核
-- （要求隐私指引可查看、可撤回、有同意动作），也无法在监管问询/投诉时自证。
--
-- 设计（2026-12-10 与需求方确认）：
--   1) 粒度：只记「全量同意」一条总记录（不逐份记录），
--      但把当时生效的各文档版本号**快照进同一行**，后续可精确复原用户同意的是哪一版。
--   2) 版本升级：bundle_version 变化即视为「需要重新同意」，
--      是否强制由服务端 requireReconsent() 判定（重要条款更新 → 强制）。
--   3) 只增不改：同一用户每次重新同意写一条新行，保留完整历史；
--      最新一条（create_time 最大）代表当前生效的同意。
--
-- 幂等：IF NOT EXISTS，可重复执行。
-- ============================================================================

CREATE TABLE IF NOT EXISTS `agreement_consents` (
  `consent_id`      BIGINT       NOT NULL AUTO_INCREMENT,
  `user_id`         BIGINT       NOT NULL DEFAULT 0 COMMENT '同意人 mp_users.user_id（0=未登录时的匿名同意，仅记录不追溯）',
  `bundle_version`  VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '同意时的协议版本组合指纹（如 service@v1.2|privacy@v1.3|love@v1.1）',
  `versions_json`   TEXT         NULL COMMENT '各文档版本快照 JSON：[{key,title,version}]',
  `source`          VARCHAR(24)  NOT NULL DEFAULT 'mp' COMMENT '来源：mp=小程序 / admin=运营端代录 / api=接口调用',
  `scene`           VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '场景：first_launch=首次进入 / reconsent=条款更新后重签 / settings=设置页补签',
  `ip`              VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '同意时的客户端 IP（合规留痕用，已截断）',
  `ua`              VARCHAR(255) NOT NULL DEFAULT '' COMMENT '客户端 UA（截断 255）',
  `revoked`         TINYINT      NOT NULL DEFAULT 0 COMMENT '1=用户已撤回同意（撤回不等于删除记录，合规要求保留）',
  `revoke_time`     BIGINT       NOT NULL DEFAULT 0 COMMENT '撤回时间（毫秒时间戳），0=未撤回',
  `create_time`     BIGINT       NOT NULL DEFAULT 0 COMMENT '同意时间（毫秒时间戳）',
  PRIMARY KEY (`consent_id`),
  KEY `idx_user_time` (`user_id`, `create_time`),
  KEY `idx_bundle` (`bundle_version`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='协议同意记录（只增不改，最新一条为当前生效）';

/**
 * 运营端路由汇总
 * 模块划分与 admin/src/api/*.ts 一一对应，便于对照维护。
 *
 * 2026-11-11：代理概念彻底下线 —— 运营端页面/路由/API 已删除，
 * 后端 /api/admin/agent/* 路由文件已移除，不再保留恢复开关。
 */

module.exports = Object.assign(
  {},
  require('./auth'),
  require('./dashboard'),
  require('./merchant'),
  require('./goods'),
  require('./bannedWords'),
  require('./order'),
  require('./fulfill'),
  require('./commission'),
  require('./shop'),
  require('./stores'),
  require('./search'),
  require('./freight'),
  require('./finance'),
  require('./fundAudit'),
  require('./payment'),
  require('./farmer'),
  // 用户聚合（只读）：此前没有「人」的维度，客服补补偿要在 4 本台账间手工拼人
  require('./user'),
  require('./charity'),
  require('./stats'),
  require('./settlement'),
  require('./settlementConfig'),
  require('./settlementSnapshot'),
  require('./love'),
  require('./ai'),
  require('./video'),
  require('./uploadChunk'),
  require('./content'),
  require('./storyVideos'),
  require('./message'),
  require('./system')
);

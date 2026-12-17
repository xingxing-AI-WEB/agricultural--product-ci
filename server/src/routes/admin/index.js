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
  // 风控事件复核（P1 T3.2）：自捐拦截事件的 B 端复核页；riskEvents.js（P0）只增不改
  require('./risk'),
  require('./stats'),
  // 内容数据看板（S3/C3）：完播/停留/进店/下单归因 + 视频加热档位 ROI
  require('./contentStats'),
  require('./settlement'),
  require('./settlementConfig'),
  require('./settlementSnapshot'),
  require('./love'),
  require('./ai'),
  require('./video'),
  require('./uploadChunk'),
  require('./content'),
  require('./storyVideos'),
  // 内容审核（设计稿 A40）：跨商品/视频/评价的违禁词命中聚合与审核留痕
  require('./contentAudit'),
  require('./message'),
  // 平台设置（设计稿 A45）：单行表，读写全站级配置
  require('./platformSettings'),
  // 协议同意记录（2026-12-10）：只读查询，用于应对投诉与监管问询
  require('./agreement'),
  require('./system')
);

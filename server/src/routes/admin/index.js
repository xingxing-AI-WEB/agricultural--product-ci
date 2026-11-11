/**
 * 运营端路由汇总
 * 模块划分与 admin/src/api/*.ts 一一对应，便于对照维护。
 *
 * P1-14（2026-11-04）：代理商端本期明确下线 ——
 *   - 运营端侧栏入口已隐藏（admin/src/config/menu.ts「已隐藏」注释段）
 *   - 后端 5 个 /api/admin/agent/* 路由默认停用（请求 404），代码原样保留
 *   - 恢复方式：env 设 XZ_AGENT_ENABLED=1 重启即可，无需改代码
 */
const AGENT_ENABLED = process.env.XZ_AGENT_ENABLED === '1';

module.exports = Object.assign(
  {},
  require('./auth'),
  require('./dashboard'),
  require('./merchant'),
  require('./goods'),
  require('./order'),
  require('./fulfill'),
  require('./commission'),
  require('./shop'),
  require('./stores'),
  require('./search'),
  require('./freight'),
  AGENT_ENABLED ? require('./agent') : {},
  require('./finance'),
  require('./payment'),
  require('./farmer'),
  require('./charity'),
  require('./stats'),
  require('./settlement'),
  require('./settlementConfig'),
  require('./settlementSnapshot'),
  require('./love'),
  require('./content'),
  require('./storyVideos'),
  require('./message'),
  require('./system')
);

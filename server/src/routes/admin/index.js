/**
 * 运营端路由汇总
 * 模块划分与 admin/src/api/*.ts 一一对应，便于对照维护。
 */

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
  require('./freight'),
  require('./agent'),
  require('./finance'),
  require('./farmer'),
  require('./charity'),
  require('./stats'),
  require('./settlement'),
  require('./settlementConfig'),
  require('./settlementSnapshot'),
  require('./love'),
  require('./content'),
  require('./message'),
  require('./system')
);

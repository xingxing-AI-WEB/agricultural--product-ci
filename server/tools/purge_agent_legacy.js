/**
 * 代理历史数据归档与清理（一次性）
 *
 * 背景：业务已确认“只有一级推广，无区域代理”。
 * 代码层已无代理分润；本工具清理历史 agents 主数据和引用字段。
 *
 * 安全约定：
 *   - 先把 agents 行导出到 server/data/archive/agents-<时间>.json；
 *   - 默认只预演，必须显式 --apply 才写库；
 *   - 只清代理主数据与 agent_id / agent_fee_fen 引用，不删除历史资金台账行
 *     （platform_ledger.agent_bonus / commission_records.type=2 仍保留，查询层继续过滤）。
 *
 * 用法：
 *   node tools/purge_agent_legacy.js
 *   node tools/purge_agent_legacy.js --apply
 */

const fs = require('fs');
const path = require('path');
const store = require('../src/store');
const util = require('../src/util');

const APPLY = process.argv.indexOf('--apply') > -1;

function archivePath() {
  const dir = path.join(__dirname, '..', 'data', 'archive');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'agents-' + util.formatTime(Date.now(), 'YYYYMMDD_HHmmss') + '.json');
}

async function main() {
  await store.init();

  if (store.driverName === 'mysql') {
    if (typeof store.query !== 'function') throw new Error('MySQL query 不可用');
    let agents = [];
    try {
      const rows = await store.query('SELECT * FROM `agents`');
      agents = rows || [];
    } catch (e) {
      if (Number(e.errno) !== 1146) throw e; // 表已不存在视为已清理
    }
    const shops = await store.query('SELECT COUNT(*) AS n FROM `shops` WHERE `agent_id` <> 0')
      .catch(function () { return [{ n: 0 }]; });
    const ledger = await store.query('SELECT COUNT(*) AS n FROM `platform_ledger` WHERE `biz_type` = \'agent_bonus\' OR `agent_id` <> 0')
      .catch(function () { return [{ n: 0 }]; });
    const commissions = await store.query('SELECT COUNT(*) AS n FROM `commission_records` WHERE `commission_type` = 2 OR `agent_id` <> 0')
      .catch(function () { return [{ n: 0 }]; });

    console.log('代理主数据 ' + agents.length + ' 行');
    console.log('门店 agent_id 非 0：' + Number(shops[0].n || 0));
    console.log('台账 agent_bonus/agent_id：' + Number(ledger[0].n || 0));
    console.log('佣金 type=2/agent_id：' + Number(commissions[0].n || 0));

    if (!APPLY) {
      console.log('预演结束；确认后加 --apply。');
      return;
    }
    if (agents.length) fs.writeFileSync(archivePath(), JSON.stringify(agents, null, 2), 'utf8');

    await store.query('DELETE FROM `agents`').catch(function (e) {
      if (Number(e.errno) !== 1146) throw e;
    });
    // 表已无映射、无代码读取；归档后直接物理删除，避免以后被误启用
    await store.query('DROP TABLE IF EXISTS `agents`').catch(function () {});
    await store.query('UPDATE `shops` SET `agent_id` = 0 WHERE `agent_id` <> 0').catch(function () {});
    await store.query('UPDATE `platform_ledger` SET `agent_id` = 0 WHERE `agent_id` <> 0').catch(function () {});
    await store.query('UPDATE `commission_records` SET `agent_id` = 0 WHERE `agent_id` <> 0').catch(function () {});
    await store.query('UPDATE `merchant_settlements` SET `agent_fee_fen` = 0 WHERE `agent_fee_fen` <> 0').catch(function () {});
    console.log('已归档并清理代理主数据；历史台账行保留，查询层继续过滤。');
    return;
  }

  // JSON
  const sc = await store.readScope();
  const d = sc.data;
  const agents = d.agents || [];
  console.log('代理主数据 ' + agents.length + ' 行');
  if (!APPLY) {
    console.log('预演结束；确认后加 --apply。');
    return;
  }
  if (agents.length) fs.writeFileSync(archivePath(), JSON.stringify(agents, null, 2), 'utf8');
  d.agents = [];
  (d.shops || []).forEach(function (s) { if (s.agentId) s.agentId = 0; });
  (d.platformLedger || []).forEach(function (r) { if (r.agentId) r.agentId = 0; });
  (d.commissionRecords || []).forEach(function (c) { if (c.agentId) c.agentId = 0; });
  (d.merchantSettlements || []).forEach(function (m) { if (m.agentFeeFen) m.agentFeeFen = 0; });
  await sc.commit();
  console.log('已归档并清理代理主数据；历史台账行保留，查询层继续过滤。');
}

main().catch(function (e) {
  console.error('[FAIL] ' + (e && e.message));
  process.exitCode = 1;
}).then(function () {
  return Promise.resolve(store.close()).catch(function () {});
});

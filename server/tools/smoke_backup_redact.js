#!/usr/bin/env node
/**
 * 备份脱敏自测（S0-3）
 *
 * 锁定「按表+列」的脱敏口径，避免有人改回全文正则 —— 全文正则会把订单号
 * 里的 11 位数字当手机号截断，也会漏掉 JSON 列里的转义姓名。
 *
 * 断言：
 *  1. 每类掩码格式固定（手机号 / 身份证 / 姓名 / 地址 / openid / 收款账号 / 口令）
 *  2. 覆盖表清单里列出的敏感列全部被脱敏
 *  3. 未登记的列/表原样保留（否则恢复会坏）
 *  4. 幂等（重复脱敏结果一致）
 *  5. 备份文件头带「已脱敏、不可整库恢复」提示
 */

const assert = require('assert');
const red = require('../src/backupRedact');

let passed = 0;
function ok(message) {
  passed += 1;
  console.log('  [PASS] ' + message);
}

(function run() {
  console.log('数据库备份脱敏专项（S0-3）');
  console.log('========================================================');

  /* ① 掩码格式 */
  assert.strictEqual(red.maskPhone('13877218899'), '138****8899');
  assert.strictEqual(red.maskPhone(''), '');
  assert.strictEqual(red.maskIdCard('433101198001018899'), '433***********8899');
  assert.strictEqual(red.maskName('李大哥家庭农场'), '李**场');
  assert.strictEqual(red.maskName('张三'), '张*');
  assert.strictEqual(red.maskAddress('湖南省长沙市岳麓区麓谷大道 88 号 12F'), '湖南省长沙市***');
  assert.strictEqual(red.maskOpenid('oAbCdEfGhIjKlMnO12345'), 'oAbCdE****2345');
  assert.strictEqual(red.maskAccount('6222021234567890123'), '6222****0123');
  ok('掩码格式：手机/身份证/姓名/地址/openid/收款账号');

  /* ② 表+列规则覆盖：抽查关键表的敏感列都被脱敏（列名取 schema 的 snake_case） */
  const farmer = red.redactRow('farmers', {
    farmer_id: 1, name: '李大哥家庭农场', phone: '13877218899',
    id_card_no: '433101198001018899', disability_card_no: 'CJ43010000001',
  });
  assert.strictEqual(farmer.phone, '138****8899');
  assert.strictEqual(farmer.id_card_no, '433***********8899');
  assert.strictEqual(farmer.disability_card_no, 'CJ4******0001');
  assert.strictEqual(farmer.name, '李大哥家庭农场', 'farmers.name 是店名/故事名，不是个人信息，不该脱敏');
  assert.strictEqual(farmer.farmer_id, 1, '非敏感字段必须原样保留');

  const order = red.redactRow('orders', {
    order_no: 'XZ20261215000001', receiver_name: '梁云涛',
    receiver_phone: '19331275663', receiver_address: '湖南省长沙市岳麓区某路 8 号',
    pay_amount: 12345,
  });
  assert.strictEqual(order.receiver_name, '梁*涛');
  assert.strictEqual(order.receiver_phone, '193****5663');
  assert.strictEqual(order.receiver_address, '湖南省长沙市***');
  assert.strictEqual(order.order_no, 'XZ20261215000001', '订单号不得被当手机号截断');
  assert.strictEqual(order.pay_amount, 12345, '金额原样保留');

  const exch = red.redactRow('love_exchanges', {
    payee_name: '张三', payee_account: '6222021234567890123', payee_phone: '13800001111',
  });
  assert.strictEqual(exch.payee_name, '张*');
  assert.strictEqual(exch.payee_account, '6222****0123');
  assert.strictEqual(exch.payee_phone, '138****1111');

  const admin = red.redactRow('admin_users', {
    account: 'superadmin', password: 'scrypt$abc', mfa_secret: '', activate_code: 'CODE-1',
  });
  assert.strictEqual(admin.password, '[REDACTED]');
  assert.strictEqual(admin.activate_code, '[REDACTED]');
  assert.strictEqual(admin.account, 'superadmin', '登录账号要保留（恢复后还要用）');

  const user = red.redactRow('mp_users', { openid: 'oAbCdEfGhIjKlMnO12345', nickname: '爱心用户 1234' });
  assert.strictEqual(user.openid, 'oAbCdE****2345', 'openid 必须脱敏（可关联微信身份）');
  ok('按表+列覆盖：农户证件/订单收件/换零钱收款/管理员口令/openid');

  /* ③ 未登记表与列原样保留（否则恢复会坏） */
  const goods = red.redactRow('goods', { goodsId: 1, name: '土鸡蛋', phone: 'not-a-column' });
  assert.strictEqual(goods.phone, 'not-a-column', 'goods 表不在规则里，不应改动');
  assert.strictEqual(red.hasRules('goods'), false);
  assert.strictEqual(red.hasRules('orders'), true);
  ok('未登记的表不做任何改动（避免误伤业务字段）');

  /* ④ 空值不产生 '*' 噪音 */
  const empty = red.redactRow('farmers', { phone: '', id_card_no: null });
  assert.strictEqual(empty.phone, '');
  assert.strictEqual(empty.id_card_no, null);
  ok('空值与 null 保持原样');

  /* ⑤ 幂等：对已脱敏行再跑一次结果不变 */
  const twice = red.redactRow('orders', red.redactRow('orders', {
    receiver_phone: '19331275663', receiver_name: '梁云涛', receiver_address: '湖南省长沙市岳麓区某路 8 号',
  }));
  assert.strictEqual(twice.receiver_phone, '193****5663');
  assert.strictEqual(twice.receiver_name, '梁*涛');
  ok('重复脱敏幂等');

  /* ⑥ 批量：redactRows 不改入参，返回新数组 */
  const rows = [{ phone: '13877218899' }];
  const out = red.redactRows('farmers', rows);
  assert.strictEqual(rows[0].phone, '13877218899', '不得修改原数组对象');
  assert.strictEqual(out[0].phone, '138****8899');
  assert.ok(Array.isArray(out));
  ok('批量脱敏返回新数组，不修改入参');

  /* ⑦ 文件头警示 —— 明确标注「不可整库恢复」 */
  assert.ok(red.banner().indexOf('已脱敏') > -1);
  assert.ok(red.banner().indexOf('不能') > -1 && red.banner().indexOf('整库恢复') > -1);
  ok('脱敏备份文件头带「已脱敏 / 不可整库恢复」警示');

  /*
   * ⑧ 走真实导出函数 exportByJs（伪造 mysql 连接）：
   *    脱敏模式下生成的文件不得含明文手机号/姓名，结构仍然完整（可导入）。
   *    用 REDACT=true 重新加载模块（REDACT 是模块加载时按 argv 固定的）。
   */
  async function runExport(redact) {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    process.argv = process.argv.filter(function (a) { return a !== '--redact'; });
    if (redact) process.argv.push('--redact');
    delete require.cache[require.resolve('./backup_db.js')];
    const backup = require('./backup_db.js');
    const tables = ['farmers', 'orders', 'goods'];
    const rowsByTable = {
      farmers: [{ farmer_id: 1, name: '李大哥', phone: '13877218899', id_card_no: '433101198001018899' }],
      orders: [{ order_no: 'XZ1', receiver_name: '梁云涛', receiver_phone: '19331275663' }],
      goods: [{ goods_id: 1, name: '土鸡蛋', price: 3000 }],
    };
    const fake = {
      query: async function (sql) {
        if (/information_schema/.test(sql)) return [tables.map(function (t) { return { t: t }; })];
        if (/^SHOW CREATE TABLE/.test(sql)) {
          const t = sql.match(/`([a-z_]+)`/)[1];
          return [[{ 'Create Table': 'CREATE TABLE `' + t + '` (\n  `id` int\n) ENGINE=InnoDB' }]];
        }
        const m = sql.match(/^SELECT \* FROM `([a-z_]+)`/);
        return [rowsByTable[m[1]] || []];
      },
    };
    const tmp = path.join(os.tmpdir(), 'xz-backup-test-' + Date.now() + '-' + redact + '.sql');
    await backup.exportByJs(fake, tmp);
    const text = fs.readFileSync(tmp, 'utf8');
    fs.unlinkSync(tmp);
    return text;
  }

  (async function () {
    const redactedSql = await runExport(true);
    const plainSql = await runExport(false);
    assert.ok(redactedSql.indexOf('13877218899') === -1, '脱敏备份不得含手机号明文');
    assert.ok(redactedSql.indexOf('433101198001018899') === -1, '脱敏备份不得含身份证号明文');
    assert.ok(redactedSql.indexOf('梁云涛') === -1, '脱敏备份不得含收件人姓名明文');
    assert.ok(redactedSql.indexOf('138****8899') > -1, '脱敏备份应留下掩码后的手机号');
    assert.ok(redactedSql.indexOf('CREATE TABLE') > -1, '脱敏备份仍须含建表语句（可导入）');
    assert.ok(redactedSql.indexOf('已脱敏') > -1, '文件头应有脱敏警示');
    // 对照：完整备份仍保留明文（不能把默认备份也脱敏了）
    assert.ok(plainSql.indexOf('13877218899') > -1, '未加 --redact 的备份应保持完整（可恢复）');
    assert.ok(plainSql.indexOf('已脱敏') === -1, '完整备份不应出现脱敏警示');
    ok('exportByJs：--redact 产出不含明文、结构完整；默认备份保持完整');

    console.log('========================================================');
    console.log('全部通过 ✅  共 ' + passed + ' 项断言');
  })().catch(function (e) {
    console.error(e);
    process.exit(1);
  });
})();

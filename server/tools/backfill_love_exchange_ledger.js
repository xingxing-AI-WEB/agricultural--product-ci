/**
 * 历史爱心值换零钱打款 → 平台资金台账补记（一次性、幂等）
 *
 * 背景：2026-11-11 之前「确认打款」只改兑换单状态，没有写平台台账。
 * 结果是已打款的兑换单在资金台账里看不到现金流出，台账余额与银行流水对不上。
 *
 * 口径：
 *   - 只处理 status=1（已打款）且没有对应 love_exchange_out 行的兑换单；
 *   - 金额取兑换单 amountFen，方向 -1（平台现金流出），orderNo 写兑换单号；
 *   - 追加到台账末尾（id/balance 由 appendLedger 链式补齐），remark 标「历史补记」；
 *   - 幂等：已有 love_exchange_out 的同单号不会再写。
 *
 * 用法：
 *   node tools/backfill_love_exchange_ledger.js            # 预演，只报告
 *   node tools/backfill_love_exchange_ledger.js --apply    # 写库
 *
 * JSON 驱动是进程内镜像：先停服务再跑最稳；MySQL 直接写库。
 */

const store = require('../src/store');
const engine = require('../src/settlementEngine');

const APPLY = process.argv.indexOf('--apply') > -1;

function hasOut(d, exchangeNo) {
  return (d.platformLedger || []).some(function (r) {
    return r.bizType === 'love_exchange_out' && String(r.orderNo) === String(exchangeNo);
  });
}

async function main() {
  await store.init();
  const sc = await store.readScope();
  const d = sc.data;

  const paid = (d.loveExchanges || []).filter(function (x) {
    return Number(x.status) === 1;
  });
  const missing = paid.filter(function (x) { return !hasOut(d, x.exchangeNo); });

  console.log('已打款兑换单 ' + paid.length + ' 张，缺少台账出账 ' + missing.length + ' 张');
  missing.slice(0, 20).forEach(function (x) {
    console.log('  - ' + x.exchangeNo + ' / 用户 ' + x.userId + ' / ¥' +
      (Number(x.amountFen || 0) / 100).toFixed(2) + ' / ' +
      (x.auditTime || x.updateTime || x.createTime || ''));
  });

  if (!missing.length) {
    console.log('没有需要补记的历史兑换单。');
    return;
  }
  if (!APPLY) {
    console.log('预演结束；确认无误后加 --apply 写库。');
    return;
  }

  // 按处理时间从早到晚补，台账尾行余额链保持单调
  missing.sort(function (a, b) {
    return String(a.auditTime || a.updateTime || a.createTime || '')
      .localeCompare(String(b.auditTime || b.updateTime || b.createTime || ''));
  });
  missing.forEach(function (x) {
    engine.appendLedger(d, {
      bizType: 'love_exchange_out',
      orderNo: x.exchangeNo,
      userId: x.userId,
      direction: -1,
      amountFen: x.amountFen,
      remark: '历史补记：爱心值换零钱打款 ¥' +
        (Number(x.amountFen || 0) / 100).toFixed(2) +
        '（' + Number(x.loveAmount || 0) + ' 爱心值，' + x.exchangeNo + '）',
      createTime: x.auditTime || x.updateTime || x.createTime || '',
    });
  });
  await sc.commit();
  console.log('已补记 ' + missing.length + ' 条平台台账出账。');
}

main().catch(function (e) {
  console.error('[FAIL] ' + (e && e.message));
  process.exitCode = 1;
}).then(function () {
  return Promise.resolve(store.close()).catch(function () {});
});

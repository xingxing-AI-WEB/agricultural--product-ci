/**
 * 运营端 UI 截图演示数据 —— 单进程宿主版
 *
 * 为什么要单进程：
 *   分销佣金靠 store.runInScope 写入才有效，而 runInScope 只对**同进程**的服务端
 *   有意义（独立脚本连 HTTP 改的是自己的副本，落盘后又被服务端内存覆盖回去）。
 *   之前踩了两次：① 佣金汇总恒为 0；② 直接改 db.json 后，服务重启时
 *   loadFile() 走 catch 分支 buildSeed() 覆盖，整个演示库被重置。
 *   所以这里由本脚本自己把服务拉起来，造完数据后保持进程存活，供 ui_check.js 截图。
 *
 * 数据来源分两类：
 *   履约类 —— 走真实 HTTP 链路（下单→支付→接单→核销/确认收货），数据可信；
 *   佣金类 —— 走真实计提链路（设置邀请关系→下单→完成→自动计提），
 *             再对少量记录做冻结期回拨，得到「已解冻/可提现」的历史档位。
 *
 * 用法：
 *   node tools/seed_ui_host.js            # 造数据后保持运行（供 ui_check 截图）
 *   node tools/seed_ui_host.js --serve    # 同上（显式声明）
 *   node tools/seed_ui_host.js --check    # 造完打印接口口径后退出
 */

const path = require('path');

const PORT = Number(process.env.UI_SEED_PORT || 8099);
const BASE = 'http://127.0.0.1:' + PORT;
const DATA_DIR = process.env.XZ_DATA_DIR ||
  path.join(require('os').tmpdir(), 'xz-admin-ui-' + PORT);
const CHECK_ONLY = process.argv.indexOf('--check') > -1;

// 必须在 require 服务端模块之前设置
process.env.PORT = String(PORT);
process.env.XZ_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = 'json';
process.env.XZ_JWT_SECRET = process.env.XZ_JWT_SECRET || 'ui-check-secret';
// 演示环境：支付后自动推进，避免手工点多步
process.env.XZ_DEMO_AUTO_SHIP = 'true';
process.env.XZ_DEMO_AUTO_CERT = 'true';

const ROOT = path.join(__dirname, '..');
const server = require(path.join(ROOT, 'src', 'app.js'));
const store = require(path.join(ROOT, 'src', 'drivers', 'jsonStore.js'));
const config = require(path.join(ROOT, 'src', 'config.js'));
const distribute = require(path.join(ROOT, 'src', 'distribute.js'));
const E = config.BIZ.enums;

let adminToken = null;
let mpToken = null;

async function call(method, url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + url, {
    method: method,
    headers: headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  if (json.code !== 0) throw new Error(method + ' ' + url + ' → ' + json.message);
  return json.data;
}

async function adminLogin() {
  let d = await call('POST', '/api/admin/auth/login', { account: 'superadmin', password: '123456' });
  if (!d.mfaRequired) return d.token;
  d = await call('POST', '/api/admin/auth/mfa', { mfaToken: d.mfaToken, code: '123456' });
  return d.token;
}

function waitHealthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    (function poll() {
      fetch(BASE + '/api/health')
        .then(function (r) { return r.json(); })
        .then(function (j) { return j.code === 0 ? resolve(j.data) : Promise.reject(new Error('health 异常')); })
        .catch(function (e) {
          if (Date.now() > deadline) return reject(new Error('服务启动超时：' + e.message));
          setTimeout(poll, 200);
        });
    })();
  });
}

/** 取门店某商品（按可用履约方式过滤） */
async function pickGoods(shopId, need) {
  const detail = await call('GET', '/api/mp/shop/detail?shopId=' + shopId, undefined, mpToken);
  const hit = (detail.goods || []).filter(function (g) {
    const t = g.fulfillTypes || [];
    return (!t.length || t.indexOf(need) > -1) && g.skus && g.skus.length && g.skus[0].stock > 0;
  })[0];
  if (!hit) throw new Error('门店 ' + shopId + ' 没有支持「' + need + '」的商品');
  return hit;
}

const created = [];
async function place(shop, need, fulfillType, qty, opts) {
  const g = await pickGoods(shop.shopId, need);
  const body = {
    fulfillType: fulfillType,
    shopId: shop.shopId,
    items: [{ goodsId: g.goodsId, skuId: g.skus[0].skuId, qty: qty }],
  };
  if (fulfillType === 2) {
    // 配送距离必须相对「收货地址」算，不能拿门店自己的坐标（那样恒为 0m）
    const addrs = await call('GET', '/api/mp/address/list', undefined, mpToken);
    const addr = addrs[0];
    if (!addr) throw new Error('配送订单需要收货地址，但当前用户没有地址');
    body.addressId = addr.addressId;
    body.lng = addr.lng;
    body.lat = addr.lat;
  }
  const o = await call('POST', '/api/mp/order/create', body, mpToken);
  await call('POST', '/api/mp/order/pay', { orderNo: o.orderNo }, mpToken);
  const acc = await call('POST', '/api/admin/fulfill/accept', { orderNo: o.orderNo }, adminToken);
  const row = {
    no: o.orderNo, label: '', pickupCode: acc.fulfill.pickupCode || '',
    pay: o.payAmount, dist: o.distanceM || 0,
  };
  if (fulfillType === 1) {
    if (opts && opts.finish) {
      await call('POST', '/api/admin/fulfill/verify', { pickupCode: row.pickupCode }, adminToken);
      row.label = '自提 · 已完成（核销）';
    } else {
      row.label = '自提 · 待取货';
    }
  } else {
    if (opts && opts.finish) {
      await call('POST', '/api/mp/order/confirm', { orderNo: o.orderNo }, mpToken);
      row.label = '配送 · 已完成';
    } else {
      row.label = '配送 · 待收货';
    }
  }
  created.push(row);
  return row;
}

(async function run() {
  console.log('运营端 UI 演示数据宿主');
  console.log('  数据目录 ' + DATA_DIR);
  console.log('  端口 ' + PORT);
  await waitHealthy(15000);
  console.log('  服务已就绪\n');

  // ── 1. 建演示邀请关系：4 个「邀请人」，让佣金台账的受益人榜有多行 ──
  //
  // JSON 驱动是单 C 端用户模型（d.user 单实体），所以这里的做法是：
  //   把 d.user.userId 设成「受邀方 B」，d.user.inviterUserId 设成「邀请人 A」，
  //   下单时服务端会真实快照 inviterUserId 到订单上并自动计提 —— 与线上链路一致。
  const INVITERS = [
    { userId: 9001, code: 'INVA01' },
    { userId: 9002, code: 'INVB02' },
    { userId: 9003, code: 'INVC03' },
  ];
  await store.runInScope(function (d) {
    INVITERS.forEach(function (i) {
      if (!d.distributors.some(function (r) { return Number(r.userId) === i.userId; })) {
        d.distributors.push({
          userId: i.userId,
          inviteCode: i.code,
          inviterUserId: 0,
          bindTime: Date.now() - 90 * 86400000,
          bindSource: 'code',
          isLocked: true,
          status: 1,
        });
      }
    });
    // 额外铺几笔历史分销身份，供「我邀请的人」列表有内容
    [9101, 9102, 9103, 9104].forEach(function (uid) {
      if (!d.distributors.some(function (r) { return Number(r.userId) === uid; })) {
        d.distributors.push({
          userId: uid, inviteCode: 'INV' + uid.toString().slice(-3),
          inviterUserId: 9001, bindTime: Date.now() - 30 * 86400000,
          bindSource: 'code', isLocked: true, status: 1,
        });
      }
    });
  });

  // ── 2. 造履约订单 ──
  mpToken = (await call('POST', '/api/mp/auth/login', { code: 'ui_seed' })).token;
  adminToken = await adminLogin();

  // 配送订单必须有收货地址，先建一个（走真实接口，不塞数据库）
  //
  // 地址必须带经纬度：服务端 v0.4 已改为「拿不到可信坐标就不给配送」，
  // 若这里不传 lng/lat，配送单会被正确拒绝（那是对的），但演示数据就没有配送单了。
  // 取麓山南路一侧坐标，与门店 9 约 0.9km、门店 12 约 0.5km，留足 2km 余量。
  if (!(await call('GET', '/api/mp/address/list', undefined, mpToken)).length) {
    await call('POST', '/api/mp/address/save', {
      name: '张阿姨', phone: '13800001234',
      province: '湖南省', city: '长沙市', district: '岳麓区',
      detail: '麓山南路 128 号 3 栋 502',
      lng: 112.9455, lat: 28.1785,
      addrType: 1, isDefault: 1,
    }, mpToken);
    console.log('已创建收货地址（含经纬度，配送订单前置）');
  }

  const shops = (await call('GET', '/api/mp/shop/list', undefined, mpToken)).list;
  const both = shops.filter(function (s) { return s.pickupEnabled === 1 && s.deliveryEnabled === 1; })[0];
  const pickupOnly = shops.filter(function (s) { return s.pickupEnabled === 1 && s.deliveryEnabled !== 1; })[0];
  if (!both) throw new Error('缺少支持自提+配送的门店');

  // 下单数量放大一些，让佣金金额在截图里是有业务量级感的钱（而非几毛钱）
  await place(both, 'pickup', 1, 2);                    // 自提 · 待取货
  await place(both, 'pickup', 1, 3, { finish: true });   // 自提 · 已完成
  await place(both, 'delivery', 2, 4);                   // 配送 · 待收货
  await place(both, 'delivery', 2, 3, { finish: true }); // 配送 · 已完成
  if (pickupOnly) await place(pickupOnly, 'pickup', 1, 1); // 纯自提点 · 待取货

  // 留一笔「已支付未接单」，让履约看板的「待接单」不为 0
  {
    const g = await pickGoods(both.shopId, 'pickup');
    const o = await call('POST', '/api/mp/order/create', {
      fulfillType: 1, shopId: both.shopId,
      items: [{ goodsId: g.goodsId, skuId: g.skus[0].skuId, qty: 1 }],
    }, mpToken);
    await call('POST', '/api/mp/order/pay', { orderNo: o.orderNo }, mpToken);
    created.push({ no: o.orderNo, label: '自提 · 待接单', pickupCode: '', pay: o.payAmount });
  }

  console.log('履约订单（真实链路）：');
  created.forEach(function (c) {
    console.log('  · ' + c.label + '  ' + c.no + (c.pickupCode ? '  自提码 ' + c.pickupCode : ''));
  });

  // ── 3. 造佣金台账 ──
  //
  // 口径唯一：金额、基数、冻结期全部由 distribute.createCommissionOnDone 计算，
  // 脚本不手写任何金额字段 —— 截图里的数就是线上会算出来的数。
  //
  // 做法：先走真实链路造一批「历史已完成订单」（下单→支付→接单→核销/确认收货，
  // 再把时间回拨到过去），然后补上邀请关系并重放计提。
  // 已完成订单之所以要补计提，是因为它们在「完成」那一刻还没绑邀请人。
  const DAY = 86400000;

  /** 造一笔已完成的历史订单（真实链路 + 时间回拨） */
  async function placeHistory(shop, need, fulfillType, qty, daysAgo) {
    const g = await pickGoods(shop.shopId, need);
    const body = {
      fulfillType: fulfillType,
      shopId: shop.shopId,
      items: [{ goodsId: g.goodsId, skuId: g.skus[0].skuId, qty: qty }],
    };
    if (fulfillType === 2) {
      const addrs = await call('GET', '/api/mp/address/list', undefined, mpToken);
      const addr = addrs[0];
      if (!addr) throw new Error('配送订单需要收货地址');
      body.addressId = addr.addressId;
      body.lng = addr.lng;
      body.lat = addr.lat;
    }
    const o = await call('POST', '/api/mp/order/create', body, mpToken);
    await call('POST', '/api/mp/order/pay', { orderNo: o.orderNo }, mpToken);
    const acc = await call('POST', '/api/admin/fulfill/accept', { orderNo: o.orderNo }, adminToken);
    if (fulfillType === 1) {
      await call('POST', '/api/admin/fulfill/verify', { pickupCode: acc.fulfill.pickupCode }, adminToken);
    } else {
      await call('POST', '/api/mp/order/confirm', { orderNo: o.orderNo }, mpToken);
    }
    await store.runInScope(function (d) {
      const hit = d.orders.filter(function (x) { return x.orderNo === o.orderNo; })[0];
      if (!hit) return;
      const ts = Date.now() - daysAgo * DAY;
      ['createTime', 'payTime', 'shipTime', 'pickupTime', 'deliverTime', 'receiveTime', 'finishTime']
        .forEach(function (k) { if (hit[k]) hit[k] = ts; });
    });
    return o;
  }

  // 档位覆盖「冻结中 / 可提现 / 已结算 / 退款失效」四种状态
  const history = [
    { days: 2, type: 1, qty: 2, inviter: 9001, note: '冻结中 · 还有 5 天解冻' },
    { days: 4, type: 2, qty: 3, inviter: 9001, note: '冻结中 · 还有 3 天解冻' },
    { days: 6, type: 1, qty: 5, inviter: 9003, note: '冻结中 · 明天解冻' },
    { days: 10, type: 2, qty: 4, inviter: 9001, note: '已解冻 → 可提现' },
    { days: 13, type: 1, qty: 6, inviter: 9002, note: '已解冻 → 可提现' },
    { days: 16, type: 2, qty: 2, inviter: 9003, note: '已解冻 → 可提现' },
    { days: 21, type: 1, qty: 8, inviter: 9001, note: '已结算（历史打款口径）' },
    { days: 25, type: 2, qty: 5, inviter: 9002, note: '已结算' },
    { days: 11, type: 1, qty: 3, inviter: 9002, note: '已退款 → 佣金失效' },
  ];
  const historyOrders = [];
  for (const h of history) {
    historyOrders.push(await placeHistory(both, h.type === 1 ? 'pickup' : 'delivery', h.type, h.qty, h.days));
  }
  console.log('\n历史已完成订单（真实链路 + 时间回拨）：' + historyOrders.length + ' 笔');

  // 补邀请关系 + 重放计提（金额由规则层算，不手写）
  await store.runInScope(function (d) {
    history.forEach(function (h, i) {
      const o = d.orders.filter(function (x) { return x.orderNo === historyOrders[i].orderNo; })[0];
      if (!o) return;
      o.inviterUserId = h.inviter;
      distribute.createCommissionOnDone({ d: d, save: function () {} }, o);
    });
  });

  // 冻结期回拨 → 得到不同档位（冻结期仍由规则层算，只是拨动时间轴）
  await store.runInScope(function (d) {
    const byNo = {};
    history.forEach(function (h, i) { byNo[historyOrders[i].orderNo] = h; });
    d.commissionRecords.forEach(function (rec) {
      const h = byNo[rec.orderNo];
      if (!h) return;
      // 计提时 freezeUntil = 完成时间 + 7 天；按「完成距今多少天」反推
      rec.freezeUntil = Date.now() - (h.days - 7) * DAY;
      // 计提时间也要跟着回拨，否则台账里会出现「9 月的订单、今天计提」的矛盾
      rec.createTime = new Date(Date.now() - h.days * DAY)
        .toISOString().slice(0, 19).replace('T', ' ');
      if (h.days >= 21) {
        rec.status = E.commissionStatus.SETTLED;
        rec.settleId = 'ST2026' + String(rec.id).padStart(6, '0');
      }
    });
  });

  // 最后一笔走真实退款链路 → 佣金自动失效（顺带验证失效逻辑）
  const refunded = historyOrders[historyOrders.length - 1];
  await call('POST', '/api/mp/order/refund', { orderNo: refunded.orderNo, reason: '到店核销时发现商品有损' }, mpToken);
  await call('POST', '/api/admin/order/aftersale/handle',
    { orderNo: refunded.orderNo, result: 'agree' }, adminToken);
  console.log('真实退款链路已跑通：' + refunded.orderNo + ' → 佣金自动置失效');

  // ── 4. 打印接口口径（真实读回，非本地推算）──
  const sum = await call('GET', '/api/admin/commission/summary', undefined, adminToken);
  const cl = await call('GET', '/api/admin/commission/list?pageSize=20', undefined, adminToken);
  const fl = await call('GET', '/api/admin/fulfill/summary', undefined, adminToken);

  console.log('\n佣金台账（接口口径）：');
  cl.list.forEach(function (c) {
    const note = (history.filter(function (h, i) {
      return historyOrders[i].orderNo === c.orderNo;
    })[0] || {}).note || '';
    console.log('  · ' + c.orderNo + '  ¥' + c.baseText + ' × ' + (c.rate * 100) +
      '% = ¥' + c.amountText + '  [' + c.statusText + ']  ' +
      c.fromUserName + ' → ' + c.toUserName + (note ? '   ← ' + note : ''));
  });
  console.log('  汇总：待解冻 ¥' + sum.pendingText + ' / 可提现 ¥' + sum.payableText +
    ' / 已失效 ¥' + sum.invalidText + '（withdrawEnabled=' + sum.withdrawEnabled + '）');
  console.log('  受益人 ' + sum.distributorCount + ' 人，记录 ' + cl.total + ' 条');

  console.log('\n履约看板（接口口径）：');
  console.log('  待接单 ' + fl.pendingAccept + ' / 待取货 ' + fl.pickupPending +
    ' / 待收货 ' + fl.deliveryPending + ' / 今日自提完成 ' + fl.pickupDoneToday +
    ' / 今日配送完成 ' + fl.deliveryDoneToday);

  // 截图前的硬校验：档位缺一项，截图就没法证明那个状态渲染对了
  const tiers = [0, 1, 2, 3].map(function (st) {
    return cl.list.filter(function (c) { return c.status === st; }).length;
  });
  const missing = ['冻结中', '可提现', '已结算', '已失效'].filter(function (n, i) { return tiers[i] === 0; });
  if (missing.length) {
    console.error('\n[WARN] 佣金档位缺失：' + missing.join('、') + ' —— 佣金页截图无法覆盖这些状态');
  } else {
    console.log('\n档位校验通过：冻结中 / 可提现 / 已结算 / 已失效 四种状态均有数据');
  }
  if (cl.total < 8) {
    console.error('[WARN] 佣金记录仅 ' + cl.total + ' 条，佣金页表格与 Top 榜会显得过空');
  }

  if (CHECK_ONLY) {
    server.close();
    setTimeout(function () { process.exit(0); }, 300);
    return;
  }

  console.log('\n数据就绪，保持进程运行。ui_check.js 可直接连 http://127.0.0.1:' + PORT);
  console.log('（Ctrl+C 或 kill 结束）');
})().catch(function (e) {
  console.error('\n[FAIL] ' + (e && e.message));
  console.error(e && e.stack);
  server.close();
  setTimeout(function () { process.exit(1); }, 300);
});
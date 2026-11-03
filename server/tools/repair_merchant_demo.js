/**
 * 商家端演示数据修复（幂等）
 *
 * 为什么需要：商家后台的「接单发货」是整条链路的核心动作，但当前库里
 * 门店 9（鲜果园·麓山店）的快递单**没有一单处于待接单** —— 商家登进来看到的是
 * 「待办 0 + 今日 0 + 7 日图表一条平线」，验收时连发货弹窗都点不开。
 * 同时还有两处脏数据让商家端看起来像坏的：货架上摆着冒烟测试商品，
 * 待接单里躺着两单永远推不动的历史自提单。
 *
 * 做三件事：
 *   1) 清测试残留商品：名字是乱码 `????-????` / 带「链路实测」前缀，且没有任何订单引用
 *   2) 收口历史自提单：自提链路 2026-10-27 整条删除，fulfillType=1 且 status=1 的单
 *      没有任何接口能推进，却一直挂在「待接单」里 → 置为已完成（线下已自提）
 *   3) 补 5 单近 7 天快递单（2 待接单 / 1 待收货 / 2 已完成），金额与运费按门店实际参数算
 *
 * 口径：只动 goods 里的测试残留、shop 9 的历史自提单、本脚本自己造的演示单。
 * 不碰真实订单、不动库存与销量（演示单不产生库存副作用）。
 *
 * 用法：
 *   node tools/repair_merchant_demo.js                    # 预演，只报告
 *   node tools/repair_merchant_demo.js --apply            # 真的写库
 *   node tools/repair_merchant_demo.js --apply --reset    # 先删本脚本造的演示单再重造
 *
 * JSON 驱动是进程内镜像：写完要重启后端才读得到（先停服务再跑最稳）。
 */

const store = require('../src/store');

const APPLY = process.argv.indexOf('--apply') > -1;
const RESET = process.argv.indexOf('--reset') > -1;

const SHOP_ID = 9;
const SEED_TAG = 'shop9-demo-v1';
const DELIVERY = 2;
const PICKUP = 1;

/** 演示单脚本：hoursAgo = 下单距现在的小时数 */
const PLAN = [
  { hoursAgo: 2, status: 1, goods: 104, qty: 3, receiver: '周慧', phone: '13807310021', addr: '湖南省 长沙市 岳麓区 麓山南路 199 号 3 栋 502', remark: '麻烦放门口，谢谢' },
  { hoursAgo: 26, status: 1, goods: 102, qty: 1, receiver: '李振宇', phone: '13907410066', addr: '湖南省 长沙市 岳麓区 麓谷大道 88 号 创客大厦 12F', remark: '' },
  { hoursAgo: 50, status: 2, goods: 101, qty: 2, receiver: '陈默', phone: '13787120033', addr: '湖南省 长沙市 岳麓区 枫林三路 1 号 湖南师大 学生公寓 6 栋', remark: '周末在家，随时可送', shipHoursAgo: 26 },
  // 售后演示：已发货后买家申请仅退款（status 5），商家在「订单发货 → 售后中」处理
  { hoursAgo: 8, status: 5, goods: 101, qty: 1, receiver: '孙倩', phone: '15073125566', addr: '湖南省 长沙市 天心区 新韶西路 66 号 保利花园 9 栋 1204', remark: '', shipHoursAgo: 5, refund: { reason: '买错了', desc: '拍成大份了，麻烦退一下，商品还没拆封' } },
  { hoursAgo: 98, status: 3, goods: 103, qty: 1, receiver: '吴桐', phone: '13508480019', addr: '湖南省 长沙市 岳麓区 后湖路 5 号 后湖小区 2 栋 301', remark: '', shipHoursAgo: 74, finishHoursAgo: 74 },
  { hoursAgo: 146, status: 3, goods: 104, qty: 2, receiver: '赵一鸣', phone: '18607310044', addr: '湖南省 长沙市 岳麓区 桐梓坡路 8 号 商学院 教职工宿舍', remark: '', shipHoursAgo: 122, finishHoursAgo: 122 },
];

const EXPRESS_COMPANIES = ['中通快递', '圆通速递', '韵达快递'];

function pad(n) {
  return n < 10 ? '0' + n : String(n);
}

function ymd(ts) {
  const d = new Date(ts);
  return String(d.getFullYear()) + pad(d.getMonth() + 1) + pad(d.getDate());
}

function fmt(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
    pad(d.getHours()) + ':' + pad(d.getMinutes());
}

const HOUR = 3600 * 1000;

async function main() {
  await store.init();
  const sc = await store.readScope();
  const d = sc.data;
  if (!d.orders) d.orders = [];
  if (!d.goods) d.goods = [];

  const shop = (d.shops || []).find(function (s) { return Number(s.shopId) === SHOP_ID; });
  if (!shop) throw new Error('找不到门店 ' + SHOP_ID + '，先跑 tools/seed_merchants.js --apply');

  const now = Date.now();
  const referenced = {};
  d.orders.forEach(function (o) {
    (o.items || []).forEach(function (i) { referenced[Number(i.goodsId)] = true; });
  });

  /* ---------- 1) 测试残留商品 ---------- */
  const junkNames = /^(?:\?|-)+[-?]*$|链路实测/;
  const junkGoods = d.goods.filter(function (g) {
    if (referenced[Number(g.goodsId)]) return false; // 有订单引用的不能删，否则订单详情点不开
    return junkNames.test(String(g.name || '').trim());
  });

  /* ---------- 2) 停在待接单的历史自提单 ---------- */
  const zombies = d.orders.filter(function (o) {
    return Number(o.shopId) === SHOP_ID && Number(o.fulfillType) === PICKUP && Number(o.status) === 1;
  });

  /* ---------- 3) 演示单 ---------- */
  const mine = d.orders.filter(function (o) { return o.seed === SEED_TAG; });

  const onSale = d.goods.filter(function (g) {
    return Number(g.shopId) === SHOP_ID && Number(g.status) === 1;
  });
  const missing = PLAN.filter(function (p) {
    return !onSale.some(function (g) { return Number(g.goodsId) === p.goods; });
  });
  if (missing.length) {
    throw new Error('门店 ' + SHOP_ID + ' 缺少在售商品 goodsId=' + missing.map(function (m) { return m.goods; }).join(',') + '，先确认货架');
  }

  const freightFen = Number(shop.deliveryFeeFen || 0);
  const planSum = PLAN.map(function (p) {
    const g = onSale.find(function (x) { return Number(x.goodsId) === p.goods; });
    const total = Number(g.price) * p.qty;
    return { ...p, goodsName: g.name, price: Number(g.price), total: total, pay: total + freightFen, image: g.mainImage, sku: (g.skus || [])[0] || null };
  });

  console.log('');
  console.log('  门店：' + shop.name + '（shopId=' + SHOP_ID + '，运费 ¥' + (freightFen / 100).toFixed(2) + '）');
  console.log('  ① 测试残留商品：' + (junkGoods.length
    ? junkGoods.map(function (g) { return g.goodsId + '「' + g.name + '」'; }).join('、')
    : '无'));
  console.log('  ② 待接单的历史自提单：' + (zombies.length
    ? zombies.map(function (o) { return o.orderNo; }).join('、') + ' → 置为已完成'
    : '无'));
  console.log('  ③ 演示快递单：' + (mine.length ? '已存在 ' + mine.length + ' 单（幂等，跳过）' : planSum.length + ' 单'));
  planSum.forEach(function (p) {
    console.log('       ' + p.hoursAgo + 'h 前 | ' + p.goodsName + ' ×' + p.qty + ' | ¥' + (p.pay / 100).toFixed(2) + ' | 状态 ' + p.status + ' | 收件人 ' + p.receiver);
  });

  /* ---------- 4) 货款结算台账（预演统计） ---------- */
  const rate = Number(shop.platformRate || 0);
  const settledOrders = d.orders.filter(function (o) {
    return Number(o.shopId) === SHOP_ID && Number(o.fulfillType) === DELIVERY && Number(o.status) === 3;
  });
  console.log('  ④ 货款结算台账：已完成快递单 ' + settledOrders.length + ' 单可入账（平台费率 ' + (rate * 100).toFixed(0) + '%）');
  console.log('');

  if (!APPLY) {
    console.log('  以上为预演，未修改任何数据。确认后执行：node tools/repair_merchant_demo.js --apply');
    return;
  }

  /* ---------- 执行 ---------- */
  let removedGoods = 0;
  if (junkGoods.length) {
    const ids = junkGoods.map(function (g) { return Number(g.goodsId); });
    d.goods = d.goods.filter(function (g) { return ids.indexOf(Number(g.goodsId)) === -1; });
    removedGoods = ids.length;
  }

  let closed = 0;
  zombies.forEach(function (o) {
    o.status = 3;
    // 自提单没有物流轨迹，finishTime 就是「线下取走」的时间；不编 shipTime，避免出现假快递
    o.receiveTime = Number(o.createTime) + 2 * HOUR;
    o.finishTime = Number(o.createTime) + 2 * HOUR;
    closed += 1;
  });

  if (RESET && mine.length) {
    d.orders = d.orders.filter(function (o) { return o.seed !== SEED_TAG; });
    console.log('  ↺ 已清理旧演示单 ' + mine.length + ' 单');
  }

  let created = 0;
  if (!mine.length || RESET) {
    const used = {};
    d.orders.forEach(function (o) { used[o.orderNo] = true; });
    const nextNo = function (ts) {
      for (let i = 0; i < 200; i++) {
        const n = ymd(ts) + String(10000 + Math.floor(Math.random() * 89999)).slice(0, 5);
        if (!used[n]) { used[n] = true; return n; }
      }
      throw new Error('订单号生成失败');
    };
    let maxId = d.orders.reduce(function (m, o) { return Math.max(m, Number(o.id) || 0); }, 0);

    planSum.forEach(function (p, idx) {
      const createTime = now - p.hoursAgo * HOUR;
      const orderNo = nextNo(createTime);
      const express = p.shipHoursAgo
        ? {
          company: EXPRESS_COMPANIES[idx % EXPRESS_COMPANIES.length],
          no: 'SF' + String(createTime).slice(-8) + idx,
          traces: [{ time: fmt(now - p.shipHoursAgo * HOUR), text: '【已发货】商家已交 ' + EXPRESS_COMPANIES[idx % EXPRESS_COMPANIES.length] + ' 揽收' }],
        }
        : null;
      const o = {
        orderNo: orderNo,
        userId: 1,
        status: p.status,
        createTime: createTime,
        payTime: createTime + 45 * 1000,
        shipTime: p.shipHoursAgo ? now - p.shipHoursAgo * HOUR : null,
        receiveTime: p.finishHoursAgo ? now - p.finishHoursAgo * HOUR : null,
        finishTime: p.finishHoursAgo ? now - p.finishHoursAgo * HOUR : null,
        cancelTime: null,
        totalAmount: p.total,
        freightAmount: freightFen,
        payAmount: p.pay,
        deductFen: 0,
        selfBuy: false,
        remark: p.remark,
        receiverName: p.receiver,
        receiverPhone: p.phone,
        receiverAddress: p.addr,
        express: express,
        refund: null,
        items: [{
          goodsId: p.goods,
          skuId: p.sku ? p.sku.skuId : 0,
          goodsName: p.goodsName,
          spec: p.sku ? p.sku.spec : '',
          image: p.image,
          price: p.price,
          qty: p.qty,
          // 门店自营商品没有农户，收益不进助残口径
          farmerId: 0,
          farmerName: shop.name,
          farmerIncome: 0,
        }],
        shopId: SHOP_ID,
        fulfillType: DELIVERY,
        deliverTime: p.shipHoursAgo ? now - p.shipHoursAgo * HOUR : null,
        deliveryFee: freightFen,
        parentOrderNo: '',
        inviterUserId: 0,
        seed: SEED_TAG,
      };
      if (p.refund) {
        // 与 /api/mp/order/refund 写入的字段同构（refundNo/reason/desc/amount/status/applyTime）
        o.refund = {
          refundNo: 'RF' + orderNo,
          reason: p.refund.reason,
          desc: p.refund.desc,
          images: [],
          amount: p.pay,
          status: 1, // 1 待审核
          applyTime: fmt(now - 1 * HOUR),
          applyAt: now - 1 * HOUR,
          finishTime: '',
        };
      }
      maxId += 1;
      o.id = maxId;
      d.orders.push(o);
      created += 1;
    });
  }

  /* ---------- 4) 货款结算台账：与 settlementEngine.settle() 同构，让「货款结算」页有东西看 ----------
   * settle() 只在分账时写 status=0（待打款），平台线下打款后置 1。
   * 演示口径：完成超 120h 的单视为已打款，其余保持待打款 —— 商家两种状态都能看到。
   */
  if (!Array.isArray(d.merchantSettlements)) d.merchantSettlements = [];
  if (RESET) {
    const beforeMs = d.merchantSettlements.length;
    d.merchantSettlements = d.merchantSettlements.filter(function (s) { return Number(s.shopId) !== SHOP_ID; });
    if (d.merchantSettlements.length !== beforeMs) console.log('  ↺ 已清理旧结算行');
  }
  let newRows = 0;
  // 重新取已完成快递单：必须包含本轮刚创建的演示单（预演段取的是旧快照）
  const settledOrders2 = d.orders.filter(function (o) {
    return Number(o.shopId) === SHOP_ID && Number(o.fulfillType) === DELIVERY && Number(o.status) === 3;
  });
  settledOrders2.forEach(function (o) {
    const no = 'MS' + o.orderNo;
    if (d.merchantSettlements.some(function (s) { return s.settlementNo === no; })) return;
    const amountFen = Number(o.payAmount || 0) - Number(o.freightAmount || 0); // 实付不含运费，与 settle() 口径一致
    const platformFen = Math.round(amountFen * rate);
    const finishTs = Number(o.finishTime || o.createTime);
    const paid = now - finishTs > 120 * HOUR;
    d.merchantSettlements.push({
      settlementNo: no,
      shopId: SHOP_ID,
      shopName: shop.name,
      periodStart: fmt(finishTs),
      periodEnd: fmt(finishTs),
      orderCount: 1,
      gmvFen: amountFen,
      platformFeeFen: platformFen,
      distFeeFen: 0,
      agentFeeFen: 0,
      deductDebtFen: 0,
      actualFen: amountFen - platformFen,
      payChannel: 'pending',
      status: paid ? 1 : 0,
      voucherUrl: '',
      remark: paid ? '已线下打款' : '按结算快照自动分账（待打款）',
      operatorId: null,
      settleTime: paid ? fmt(Math.min(now, finishTs + 96 * HOUR)) : '',
      createTime: fmt(Math.min(now, finishTs + 72 * HOUR)),
      seed: SEED_TAG,
    });
    newRows += 1;
  });

  await sc.commit();
  console.log('  ✅ 删除测试商品 ' + removedGoods + ' 件；收口自提单 ' + closed + ' 单；新增演示单 ' + created + ' 单；新增结算台账 ' + newRows + ' 行。');
  console.log('  下一步：重启后端（JSON 驱动有进程内快照）→ 用 merchant9 登录即可看到待办与图表。');
}

main().catch(function (e) {
  console.error('[FAIL] ' + (e && e.message));
  process.exitCode = 1;
}).then(function () {
  return Promise.resolve(store.close()).catch(function () {});
});
